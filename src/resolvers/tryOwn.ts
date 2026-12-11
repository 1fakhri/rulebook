import { codeForParserReason, needsHumanItem } from '../domain/needsHuman';
import { NO_TRANSITION_REASON, parseSentence, type TransitionCatalog } from '../domain/parseFallback';
import { ruleSentence } from '../domain/ruleWords';
import { PolicyTooLargeError, splitSentences, type Sentence } from '../domain/sentences';
import {
  MAX_TRY_CHARS, TRY_EMPTY_MESSAGE, plainSentence, policyTitle, sentenceStorage, tryLength, tryManyMessage, tryTooLongMessage, withTransition,
} from '../domain/trySentence';
import { TitleTakenError } from '../platform/confluence';
import { PlatformError } from '../platform/http';
import { buildRule, candidateOf, quote, type Catalogs } from '../rules/builder';
import { PROJECT_KEY, saveDraftVersion, type DraftCandidates, type Input } from '../rovo/actions';
import { AuthzError, callerFrom, type Caller } from '../security/authz';
import { REFUSED, type GuardResult } from '../security/limits';
import { EditorInputError, asSentences, type EditorDeps } from './editor';
import { enforcementOf } from './enforcement';
import { ruleWordsOf } from './home';
import type { TryCreated, TryDraft, TrySpaces, TryTransitions } from './tryTypes';

/**
 * Try your own sentence (Rulebook home, Jira): a person pastes one sentence from their own policy, picks a project they
 * administer and one of its transitions, and sees the rule Rulebook drafts from it, against that project's own fields,
 * groups and transitions. "Create policy page" then makes the page the source of truth: a Confluence page with the
 * sentence (created as the caller), linked to the project, its rule saved as a DRAFT through the one save path.
 *
 * Checks, in order and before anything costly: identity from the context only (callerFrom); the text (one sentence,
 * at most 500 characters, refused and never cut); the ids' format; assertProjectAdmin (as the caller). Only then the
 * draft limiter (guarded 'draft'), inside which the catalogs are read and the transition must be one of the
 * project's. Nothing here is enforced: a person approves the draft in the editor.
 */

export type TryDeps = EditorDeps & {
  /** The project's display name, as the caller. */
  getProjectName(projectKey: string): Promise<string>;
  /** Current spaces the caller can see, at most 50. */
  listSpaces(): Promise<{ id: string; key: string; name: string }[]>;
  /** Whether the caller can create pages in the space (its permitted operations, as the caller). */
  canCreatePageIn(spaceId: string): Promise<boolean>;
  /** Whether a page with this title is in the space (as the caller). */
  pageTitleTaken(spaceId: string, title: string): Promise<boolean>;
  /** Creates a published page as the caller; TitleTakenError when Confluence refuses the title. */
  createPage(spaceId: string, title: string, storage: string): Promise<{ id: string }>;
};

const TRANSITION_ID = /^[0-9A-Za-z_-]{1,40}$/;
const SPACE_ID = /^\d{1,20}$/;
export const MAX_TITLE_TRIES = 10;
export const NOT_IN_WORKFLOW = (projectKey: string) => `That transition isn't in project ${projectKey}'s workflow. Pick one from the list.`;
export const PICK_TRANSITION = 'Pick the transition this rule applies to.';
export const PICK_SPACE = 'Pick the Confluence space for the policy page.';
export const NO_CREATE_IN_SPACE = "You can't add pages in that Confluence space. Pick another space.";
export const NEEDS_HUMAN_CREATE = "Rulebook can't turn this sentence into a rule yet, so it didn't create a page. Draft it again to see why.";

// ---------------------------------------------------------------------------------------------------------------
// Input

/** The sentence as Rulebook reads it: one sentence, at most 500 characters (refused, never cut). */
export function trySentenceOf(input: Input): { text: string; sentence: Sentence } {
  const raw = input?.text;
  if (typeof raw !== 'string' || plainSentence(raw) === '') throw new EditorInputError(TRY_EMPTY_MESSAGE);
  const n = tryLength(raw);
  if (n > MAX_TRY_CHARS) throw new EditorInputError(tryTooLongMessage(n));
  const text = plainSentence(raw);
  const sentences = splitOne(text);
  if (sentences.length === 0) throw new EditorInputError(TRY_EMPTY_MESSAGE);
  if (sentences.length > 1) throw new EditorInputError(tryManyMessage(sentences.length));
  return { text, sentence: sentences[0] };
}

function splitOne(text: string): Sentence[] {
  try {
    return splitSentences(sentenceStorage(text));
  } catch (e) {
    if (e instanceof PolicyTooLargeError) throw new EditorInputError(tryTooLongMessage(tryLength(text)));
    throw e;
  }
}

const projectOf = (input: Input): string => {
  const key = typeof input?.projectKey === 'string' ? input.projectKey.trim().toUpperCase() : '';
  if (!PROJECT_KEY.test(key)) throw new EditorInputError('Pick a Jira project you administer.');
  return key;
};
const transitionOf = (input: Input): string => {
  const id = typeof input?.transitionId === 'string' || typeof input?.transitionId === 'number' ? String(input.transitionId).trim() : '';
  if (!TRANSITION_ID.test(id)) throw new EditorInputError(PICK_TRANSITION);
  return id;
};

type Checked = { caller: Caller; text: string; sentence: Sentence; projectKey: string; transitionId: string };

/** Every check that comes before the limiter: identity, the text, the ids, then project admin (as the caller). */
async function checked(input: Input, context: unknown, deps: TryDeps, more?: () => void): Promise<Checked> {
  const caller = callerFrom(context as Record<string, any>);
  const { text, sentence } = trySentenceOf(input);
  const projectKey = projectOf(input);
  const transitionId = transitionOf(input);
  more?.();
  await deps.assertProjectAdmin(caller.accountId, projectKey);
  await deps.prepare?.();
  return { caller, text, sentence, projectKey, transitionId };
}

// ---------------------------------------------------------------------------------------------------------------
// Drafting one sentence (shared by the preview and the page's saved draft)

/** Transitions a rule can name: one destination per id (an id leading to different statuses can't be a rule's scope). */
export function governable(transitions: TransitionCatalog): TransitionCatalog {
  const dest = new Map<string, Set<string>>();
  for (const t of transitions) dest.set(t.id, (dest.get(t.id) ?? new Set()).add(t.toStatusId));
  const seen = new Set<string>();
  return transitions.filter((t) => dest.get(t.id)!.size === 1 && !seen.has(t.id) && seen.add(t.id));
}

export type SentenceDraft =
  | { candidate: ReturnType<typeof candidateOf>; sentence: Sentence; completed: boolean; reason?: undefined }
  | { reason: string; sentence: Sentence; candidate?: undefined };

/**
 * The strict parser (parseSentence) on one sentence, scoped to the picked transition. A sentence that names no step
 * gets " before <picked transition>" added (the page then carries the completed sentence, so it stays the source of
 * truth); a sentence that names another step is not silently moved to the picked one.
 */
export function draftSentence(
  sentence: Sentence,
  cat: Pick<Catalogs, 'fields' | 'transitions' | 'groups'>,
  projectKey: string,
  transitionId: string,
): SentenceDraft {
  const picked = cat.transitions.filter((t) => t.id === transitionId);
  const opts = { groups: cat.groups, projectKey };
  const first = parseSentence(sentence, cat.fields, cat.transitions, opts);
  if (first.rule) {
    if (first.rule.scope.transitionId !== transitionId) {
      return {
        sentence,
        reason: `it names the step “${first.rule.scope.transitionName}”, but you picked “${picked[0]?.name ?? transitionId}”. Pick that transition, or change the sentence`,
      };
    }
    return { sentence, candidate: candidateOf(first.rule), completed: false };
  }
  if (first.needsHuman !== NO_TRANSITION_REASON || !picked[0]) return { sentence, reason: first.needsHuman ?? 'it could not be read' };
  const completedText = withTransition(sentence.text, picked[0].name);
  const [completed] = splitOne(completedText);
  if (!completed) return { sentence, reason: first.needsHuman };
  const second = parseSentence(completed, cat.fields, picked, opts);
  if (second.rule) return { sentence: completed, candidate: candidateOf(second.rule), completed: true };
  return { sentence: completed, reason: second.needsHuman ?? 'it could not be read' };
}

const problemsText = (problems: { message: string }[]) => problems.map((p) => p.message).join('; ');

/** These runs never refuse before their costly step (no refund case), so REFUSED can't come back from the limiter. */
function settled<T>(out: GuardResult<T>): T {
  if (out === REFUSED) throw new Error('unexpected limiter refusal');
  return out;
}

/** Forge's consent prompt must reach the UI ("Allow access"), never be read as a plain "no". */
const isConsent = (e: unknown) => (e as { name?: unknown } | null)?.name === 'NEEDS_AUTHENTICATION_ERR';

// ---------------------------------------------------------------------------------------------------------------
// listTryTransitions

/** The picker's transitions for a project the caller administers (catalog read as the app, under the read limiter). */
export async function listTryTransitions(input: Input, context: unknown, deps: TryDeps): Promise<TryTransitions> {
  const caller = callerFrom(context as Record<string, any>);
  const projectKey = projectOf(input);
  await deps.assertProjectAdmin(caller.accountId, projectKey);
  await deps.prepare?.();
  return settled(
    await deps.guarded({ user: caller.accountId }, 'read', async () => {
      const transitions = governable(await deps.getTransitions(projectKey));
      return { projectKey, transitions: transitions.map((t) => ({ id: t.id, name: t.name })) };
    }),
  );
}

// ---------------------------------------------------------------------------------------------------------------
// draftFromSentence

type Drafted = { draft: SentenceDraft; cat: Catalogs };

/** Inside the limiter: the catalogs, the transition check, the parse and the shared builder. */
async function draftIn(c: Checked, deps: TryDeps): Promise<Drafted> {
  const [fields, transitions, issueTypes, groups] = await Promise.all([
    deps.getFields(), deps.getTransitions(c.projectKey), deps.getIssueTypes(c.projectKey), deps.getGroups(),
  ]);
  const usable = governable(transitions);
  if (!usable.some((t) => t.id === c.transitionId)) throw new EditorInputError(NOT_IN_WORKFLOW(c.projectKey));
  const draft = draftSentence(c.sentence, { fields, transitions: usable, groups }, c.projectKey, c.transitionId);
  const cat: Catalogs = { sentences: new Map([[draft.sentence.id, draft.sentence]]), fields, transitions: usable, issueTypes, groups };
  return { draft, cat };
}

export async function draftFromSentence(input: Input, context: unknown, deps: TryDeps): Promise<TryDraft> {
  const c = await checked(input, context, deps);
  const out = await deps.guarded({ user: c.caller.accountId }, 'draft', async (): Promise<GuardResult<TryDraft>> => {
    const { draft, cat } = await draftIn(c, deps);
    if (!draft.candidate) return { needsHuman: draft.reason, sentence: draft.sentence.text };
    // The shared builder, exactly as a saved draft is built (catalog-checked fields, groups and transition).
    const built = buildRule(draft.candidate, 1, cat, { policyId: 'try-your-own', version: 1, projectKey: c.projectKey });
    if (!built.rule) return { needsHuman: problemsText(built.problems), sentence: draft.sentence.text };
    const words = ruleWordsOf(built.rule);
    return { rule: words, ruleText: ruleSentence(words), sentence: draft.sentence.text, completed: draft.completed };
  });
  return settled(out);
}

// ---------------------------------------------------------------------------------------------------------------
// listCreatableSpaces

/** assertProjectAdmin as a yes/no: a refusal is "no"; Forge's consent error still reaches the platform. */
async function isProjectAdmin(deps: TryDeps, caller: Caller, projectKey: string): Promise<boolean> {
  try {
    await deps.assertProjectAdmin(caller.accountId, projectKey);
    return true;
  } catch (e) {
    if (e instanceof AuthzError) return false;
    throw e;
  }
}

const CONCURRENCY = 10;

/** Spaces the caller can create pages in (each space's permitted operations, as the caller), at most 50. */
export async function listCreatableSpaces(input: Input, context: unknown, deps: TryDeps): Promise<TrySpaces> {
  const caller = callerFrom(context as Record<string, any>);
  const key = typeof input?.projectKey === 'string' ? input.projectKey.trim().toUpperCase() : '';
  const projectKey = PROJECT_KEY.test(key) ? key : undefined;
  await deps.prepare?.();
  const canCreate = (spaceId: string) =>
    deps.canCreatePageIn(spaceId).catch((e) => {
      if (isConsent(e)) throw e;
      return false;
    });
  // Spaces and create permissions are read with the caller's own token: a per-user charge only (security gate 2 L1).
  const out = await deps.guarded({ user: caller.accountId }, 'userRead', async () => {
    const all = (await deps.listSpaces()).slice(0, 50);
    const allowed: boolean[] = [];
    for (let i = 0; i < all.length; i += CONCURRENCY) {
      allowed.push(...(await Promise.all(all.slice(i, i + CONCURRENCY).map((s) => canCreate(s.id)))));
    }
    const spaces = all.filter((_, i) => allowed[i]);
    // Default: the space of a policy already linked to this project, only for an admin of that project (as the
    // caller) and only among the caller's own creatable spaces. Anyone else gets the list without that default.
    let defaultSpaceId = spaces[0]?.id ?? null;
    if (projectKey && spaces.length && (await isProjectAdmin(deps, caller, projectKey))) {
      const linked = (await deps.repo.listPolicies(50)).find((p) => p.projectKey === projectKey && p.spaceKey);
      const hit = linked && spaces.find((s) => s.key === linked.spaceKey);
      if (hit) defaultSpaceId = hit.id;
    }
    return { spaces, defaultSpaceId };
  });
  return settled(out);
}

// ---------------------------------------------------------------------------------------------------------------
// createPolicyFromSentence

/**
 * The visible-title pre-check. When it fails, the title counts as free: Confluence still refuses a taken title on create
 * (TitleTakenError, then the next number), so a failed lookup never stops the page.
 */
async function titleTaken(deps: TryDeps, spaceId: string, title: string): Promise<boolean> {
  try {
    return await deps.pageTitleTaken(spaceId, title);
  } catch (e) {
    if (isConsent(e)) throw e;
    return false;
  }
}

/** The first free "Policy: <project> (Rulebook)[ n]" title, creating the page as the caller. */
async function createTitled(deps: TryDeps, spaceId: string, projectName: string, storage: string): Promise<{ id: string; title: string }> {
  for (let n = 1; n <= MAX_TITLE_TRIES; n++) {
    const title = policyTitle(projectName, n);
    if (await titleTaken(deps, spaceId, title)) continue;
    try {
      const page = await deps.createPage(spaceId, title, storage);
      return { id: page.id, title };
    } catch (e) {
      if (e instanceof TitleTakenError) continue; // a page the caller can't see has it
      if (e instanceof PlatformError && (e.status === 401 || e.status === 403)) throw new EditorInputError(NO_CREATE_IN_SPACE);
      throw e;
    }
  }
  throw new EditorInputError(`Too many pages called “${policyTitle(projectName)}” already exist in that space. Pick another space.`);
}

/** A title Try your own gives its pages: "Policy: <project> (Rulebook)", "… (Rulebook) 2". */
const TRY_TITLE = /^Policy: .+ \(Rulebook\)(?: \d+)?$/;

/**
 * A page the caller made earlier with Try your own for this sentence, project and space (from Rulebook's own policy
 * records: a Rulebook-titled page the caller owns, linked to the project, whose drafted text is exactly this one
 * sentence) that the caller can still view. Another person's page never counts: they get their own. A reload or a retry then opens it instead of creating "… (Rulebook) 2".
 */
async function earlierPage(deps: TryDeps, ownerAccountId: string, projectKey: string, spaceKey: string, sentence: string): Promise<TryCreated | null> {
  if (!spaceKey) return null;
  const want = plainSentence(sentence);
  const candidates = (await deps.repo.listPolicies(50)).filter(
    (p) => p.ownerAccountId === ownerAccountId && p.projectKey === projectKey && p.spaceKey === spaceKey && TRY_TITLE.test(p.title),
  );
  for (const p of candidates) {
    const first = await deps.repo.getVersion(p.id, 1);
    const texts = asSentences(first?.sentences ?? []).map((x) => plainSentence(x.text));
    if (texts.length !== 1 || texts[0] !== want) continue;
    if (!(await deps.canViewPage(p.pageId).catch(() => false))) continue;
    const rules = (await deps.repo.listRules(p.id)).filter((r) => r.status !== 'retired');
    return {
      pageId: p.pageId, title: p.title, spaceKey, saved: rules.length, existing: true,
      message: 'Rulebook made a page for this sentence earlier, so it opened that one instead of creating another.',
    };
  }
  return null;
}

export async function createPolicyFromSentence(input: Input, context: unknown, deps: TryDeps): Promise<TryCreated> {
  const spaceId = typeof input?.spaceId === 'string' || typeof input?.spaceId === 'number' ? String(input.spaceId).trim() : '';
  const c = await checked(input, context, deps, () => {
    if (!SPACE_ID.test(spaceId)) throw new EditorInputError(PICK_SPACE);
  });
  // The picked transition as the guarded draft read it: its name and destination status for the check below, with no
  // second (unguarded) transition read (review 16b round 1, finding 3).
  let target: { id: string; name: string; toStatusId?: string } = { id: c.transitionId, name: '' };
  // One point for the whole: the draft, the page and its saved draft (the same save path as Draft without Rovo).
  const out = await deps.guarded({ user: c.caller.accountId }, 'draft', async (): Promise<GuardResult<TryCreated>> => {
    const { draft, cat } = await draftIn(c, deps);
    if (!draft.candidate) throw new EditorInputError(NEEDS_HUMAN_CREATE);
    const built = buildRule(draft.candidate, 1, cat, { policyId: 'try-your-own', version: 1, projectKey: c.projectKey });
    if (!built.rule) throw new EditorInputError(NEEDS_HUMAN_CREATE);
    target = { id: built.rule.scope.transitionId, name: built.rule.scope.transitionName, toStatusId: built.rule.scope.toStatusId };

    const spaceKey = await deps.getSpaceKey(spaceId).catch(() => '');
    const before = await earlierPage(deps, c.caller.accountId, c.projectKey, spaceKey, draft.sentence.text);
    if (before) return before;
    const projectName = await deps.getProjectName(c.projectKey);
    const page = await createTitled(deps, spaceId, projectName, sentenceStorage(draft.sentence.text));
    // The page is the source of truth: its own sentences are drafted, each with the same reading as the preview.
    const fromPage = (sentences: Sentence[], pageCat: Catalogs): DraftCandidates => {
      const candidates: unknown[] = [];
      const needsHuman: string[] = [];
      for (const s of sentences) {
        const d = draftSentence(s, pageCat, c.projectKey, c.transitionId);
        if (d.candidate) candidates.push(d.candidate);
        else needsHuman.push(needsHumanItem(s, codeForParserReason(d.reason))); // the server's copy (re-check 2, H1)
      }
      return { candidates, needsHuman };
    };
    let saved;
    try {
      await deps.assertCanEditPage(c.caller.accountId, page.id);
      saved = await saveDraftVersion(deps, c.caller, page.id, c.projectKey, 'fallback', fromPage);
    } catch (e) {
      if (isConsent(e)) throw e;
      console.error(`try your own: page created, draft not saved (${e instanceof Error ? e.name : 'UnknownError'})`);
      throw new EditorInputError(
        `Rulebook created the page “${page.title}” but couldn't save its rule. Open the page and choose Rulebook in its byline, then Turn into rules.`,
      );
    }
    return { pageId: page.id, title: page.title, spaceKey, saved: saved.saved, ...(saved.policyVersion ? { policyVersion: saved.policyVersion } : {}), message: saved.message };
  });
  const created = settled(out);
  // Whether Jira will run the check on the picked transition (the caller administers the project: checked above).
  await deps.repo.clearWorkflowCache(c.projectKey).catch(() => {}); // read afresh after a create (N2)
  const map = await enforcementOf(deps, c.caller, [{ projectKey: c.projectKey, transitions: [target] }]);
  const enforcement = map.get(c.projectKey)?.[0];
  return enforcement ? { ...created, enforcement } : created;
}
