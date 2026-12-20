import { codeForParserReason, needsHumanItem, sentenceRole, shownNeedsHuman, splitNeedsHuman } from '../domain/needsHuman';
import { parseSentence } from '../domain/parseFallback';
import { enforcementOf } from './enforcement';
import { MAX_RULE_BYTES, type Rule } from '../domain/rules';
import { PolicyTooLargeError, matchSentences, sameText, splitSentences, type Sentence } from '../domain/sentences';
import { NORMATIVE, buildRule, candidateOf, quote, type BuildProblem, type Catalogs as BuildCatalogs } from '../rules/builder';
import {
  PageTooLongError, PolicyLinkError, RovoInputError, assertLink, draftFromPage, pageIdOf, projectKeyOf, readPage,
  type Input, type RovoDeps,
} from '../rovo/actions';
import { AuthzError, callerFrom, isConsentError, type Caller } from '../security/authz';
import { LimitError, REFUSED, charged } from '../security/limits';
import { PlatformError, errorTag, failedCallOf } from '../platform/http';
import { storeWarmingRefusal } from '../store/warming';
import type { PageStorage } from '../platform/confluence';
import { StoreError, flaggingPending, stagingExpired, versionExpired, type Policy, type Staging, type StoredRule } from '../store/repo';
import type {
  RefusalCode, AdminProject, ApproveResult, CiteView, DraftResult, DraftStatus, FieldError, PolicyState, Result, RuleView, SentenceView, StagingView,
} from './editorTypes';

/**
 * Resolvers of the Confluence byline panel and the rule editor (Custom UI, `invoke(name, payload)`).
 *
 * Identity is `req.context.accountId` only (callerFrom). Every id in the payload is re-checked server-side: the page
 * is read as the caller, rules are looked up only among the rules of that page's policy (no IDOR), and every
 * mutation runs assertCanEditPage + assertProjectAdmin first. Edits and drafts go through the shared rule builder
 * (src/rules/builder.ts) and the shared draft save path (draftFromPage), so validation lives in one place.
 */

export type EditorDeps = RovoDeps & {
  /** Projects the caller can administer (as the caller, at most 50). */
  listAdminProjects(): Promise<AdminProject[]>;
  /** The page's current draft (`get-draft=true`), as the caller. Optional: without it no unpublished draft is read. */
  getDraftPage?(pageId: string): Promise<PageStorage>;
  /** getPolicyState waits this long for the draft read (default PAGE_DRAFT_BUDGET_MS); tests shorten it. */
  draftBudgetMs?: number;
};

/** A refusal whose message is safe to show as is. */
export class EditorInputError extends Error {
  /** A stable code for refusals the UI acts on (it matches codes, never message text). */
  constructor(message: string, public readonly code?: RefusalCode) {
    super(message);
    this.name = 'EditorInputError';
  }
}
/** A rule edit the builder refused: carries field-level problems for inline errors. */
export class RuleEditError extends Error {
  constructor(public readonly problems: BuildProblem[]) {
    super(`This rule can't be saved: ${problems.map((p) => p.message).join('; ')}.`);
    this.name = 'RuleEditError';
  }
}

const RULE_ID = /^[A-Za-z0-9-]{1,64}$/;
export const CHANGED_MEANWHILE = 'This rule was approved or removed meanwhile. Reload to see the current rules.';
export const MAX_APPROVE = 50;
const MAX_PATCH_BYTES = MAX_RULE_BYTES;

const ruleIdOf = (v: unknown): string => {
  if (typeof v !== 'string' || !RULE_ID.test(v)) throw new AuthzError();
  return v;
};

async function canDo(p: Promise<void>): Promise<boolean> {
  try {
    await p;
    return true;
  } catch (e) {
    if (e instanceof AuthzError) return false;
    throw e;
  }
}

export const asSentences = (list: unknown[]): Sentence[] =>
  list.filter((s): s is Sentence => !!s && typeof s === 'object' && typeof (s as Sentence).id === 'string' && typeof (s as Sentence).text === 'string');

export const stripMeta = ({ createdBy: _c, approvedBy: _b, approvedAt: _a, ...rule }: StoredRule): Rule => rule;

// ---------------------------------------------------------------------------------------------------------------
// getPolicyState

/** Current-page numbering for a rule's cited sentences (following "changed" sentences to their new text). */
function citesOf(rule: StoredRule, current: Map<string, Sentence>, renamed: Map<string, string>, drafted: Map<string, Sentence>): CiteView[] {
  return rule.sentenceIds.map((id) => {
    const now = current.get(id);
    if (now) return { sentenceId: id, n: now.index + 1, text: now.text, changed: false };
    const nextId = renamed.get(id);
    const next = nextId ? current.get(nextId) : undefined;
    if (next) return { sentenceId: id, n: next.index + 1, text: drafted.get(id)?.text ?? next.text, changed: true };
    return { sentenceId: id, n: null, text: drafted.get(id)?.text ?? '', changed: true };
  });
}

function ruleView(r: StoredRule, cites: CiteView[]): RuleView {
  return {
    id: r.id,
    version: r.version,
    status: r.status as RuleView['status'],
    sentenceIds: r.sentenceIds,
    cites,
    scope: r.scope,
    conditions: r.conditions,
    exceptions: r.exceptions,
    requirement: { group: r.requirement.group, minCount: r.requirement.minCount },
    ...(r.approvedAt ? { approvedAt: r.approvedAt } : {}),
  };
}

export function coverageText(mapped: number, total: number, needsHuman: number): string {
  const base = `${mapped} of ${total} sentence${total === 1 ? '' : 's'} mapped`;
  return needsHuman ? `${base} · ${needsHuman} need${needsHuman === 1 ? 's' : ''} a human` : base;
}

/**
 * The version a staged change becomes: one more than the latest drafted version (or the version in force, if higher).
 * THE target version (UI gate 2 C-B1a): getPolicyState sends it as `policy.nextVersion`, and startReplay and
 * stageChange number the new rules with it.
 */
export const nextVersionOf = (latest: number, activeVersion: number | null): number => Math.max(latest, activeVersion ?? 0) + 1;

/**
 * The flag counts of an active staging (task 16p). While the flag pass runs: `flagging` and the comments so far, never
 * a "not checked" count. A pass that never finished (stale) leaves its open requests not checked.
 */
function flagCounts(st: Staging, now: Date): Pick<StagingView, 'flagged' | 'unchecked' | 'flagging'> {
  const flagged = st.flagged ?? 0;
  if (flaggingPending(st, now)) return { flagging: true, flagged };
  const unfinished = st.flaggingSince && st.unchecked === undefined ? Math.max(0, new Set(st.openAffected).size - flagged) : 0;
  return { flagged, unchecked: st.unchecked ?? unfinished };
}

/** The latest staging while it matters: still staged, or active and still the version in force. */
export function stagingView(st: Staging | null, activeVersion: number | null, now: Date): StagingView | null {
  if (!st) return null;
  if (st.status === 'staged' || (st.status === 'active' && st.version === activeVersion)) {
    return {
      version: st.version, state: st.status, stagedAt: st.stagedAt, notPreviewed: st.notPreviewed.length, openAffected: st.openAffected.length,
      ...(st.status === 'staged' && st.publishedDiffers !== undefined ? { publishedDiffers: st.publishedDiffers } : {}),
      ...(st.activatedAt ? { activatedAt: st.activatedAt } : {}),
      ...(st.status === 'active' ? flagCounts(st, now) : {}),
      ...(stagingExpired(st, now) ? { expired: true } : {}),
      ...(st.status === 'active' && st.unstagedLate ? { unstagedLate: true } : {}),
    };
  }
  return null;
}

/**
 * A later version approved in the editor waits for the publish with no staging row. Once its version is older than
 * 14 days it can never activate (security gate 2 L9): shown like an expired staging, so the editor says "Preview again".
 */
export function approvedExpiredView(
  st: Staging | null, staged: StoredRule[], latest: number, version: { publishedAt: string } | null, now: Date,
): StagingView | null {
  if (!staged.length || !version || (st?.status === 'staged' && st.version === latest)) return null;
  if (!versionExpired(version.publishedAt, now)) return null;
  return { version: latest, state: 'staged', stagedAt: version.publishedAt, notPreviewed: 0, openAffected: 0, expired: true };
}

/** A staging view without its counts, for anyone but a page editor who administers the project (security gate 2 L3). */
export function withoutCounts(v: StagingView | null): StagingView | null {
  if (!v) return v;
  const { notPreviewed: _n, openAffected: _o, flagged: _f, unchecked: _u, ...rest } = v;
  return rest;
}

export async function getPolicyState(input: Input, context: unknown, deps: EditorDeps): Promise<PolicyState> {
  const caller = callerFrom(context as Record<string, any>);
  const pageId = pageIdOf(input);
  // One 'browse' point, reserved before any read (security gate 2 M1(a), L7).
  await deps.prepare?.();
  return charged(deps.guarded, { user: caller.accountId }, 'browse', () => policyState(caller, pageId, deps));
}

async function policyState(caller: Caller, pageId: string, deps: EditorDeps): Promise<PolicyState> {
  const startedAt = Date.now();
  // The page read (as the caller: no view, no state), the store lookup and the edit check run together; nothing is
  // returned unless the page read succeeds.
  const [{ page, sentences }, policy, canEditPage] = await Promise.all([
    readPage(deps, pageId),
    (async () => {
      await deps.prepare?.();
      return deps.repo.getPolicyByPage(pageId);
    })(),
    canDo(deps.assertCanEditPage(caller.accountId, pageId)),
  ]);
  const admin = policy?.projectKey && canEditPage ? await canDo(deps.assertProjectAdmin(caller.accountId, policy.projectKey)) : false;

  const current = new Map(sentences.map((s) => [s.id, s]));
  const empty = { draft: [] as RuleView[], staged: [] as RuleView[], active: [] as RuleView[] };
  const plain: SentenceView[] = sentences.map((s) => ({ id: s.id, n: s.index + 1, text: s.text, diff: 'new' }));
  if (!policy) {
    return {
      pageId, title: page.title, pageVersion: page.version.number, policy: null, rules: empty, needsHuman: [], sentences: plain,
      removedSentences: [], coverage: { version: null, mapped: 0, total: sentences.length, needsHuman: 0, text: coverageText(0, sentences.length, 0) },
      pageChanged: false, draftPending: false, canEdit: canEditPage, canEditPage, catalogs: null,
    };
  }

  const latest = await deps.repo.latestVersion(policy.id);
  const version = latest ? await deps.repo.getVersion(policy.id, latest) : null;
  const drafted = asSentences(version?.sentences ?? []);
  const draftedById = new Map(drafted.map((s) => [s.id, s]));
  const all = await deps.repo.listRules(policy.id);
  const active = all.filter((r) => r.status === 'active');
  const draft = all.filter((r) => r.status === 'draft' && r.version === latest);
  const staged = all.filter((r) => r.status === 'staged' && r.version === latest);
  const activeVersion = active.length ? Math.max(...active.map((r) => r.version)) : null;
  const approvedAts = active.filter((r) => r.version === activeVersion && r.approvedAt).map((r) => r.approvedAt!).sort();

  // Sentence diff: the drafted version against the current page.
  const diffs = version ? matchSentences(drafted, sentences) : [];
  const renamed = new Map<string, string>();
  const byNext = new Map<string, (typeof diffs)[number]>();
  for (const d of diffs) {
    if (d.nextId) byNext.set(d.nextId, d);
    if (d.kind === 'changed' && d.prevId && d.nextId) renamed.set(d.prevId, d.nextId);
  }
  const views: SentenceView[] = version
    ? sentences.map((s) => {
      const d = byNext.get(s.id);
      const kind = d?.kind ?? 'added';
      return { id: s.id, n: s.index + 1, text: s.text, diff: kind === 'removed' ? 'added' : kind, ...(kind === 'changed' ? { before: d?.before } : {}) };
    })
    : plain;
  // A removed sentence keeps its number in the drafted version, shown struck through.
  const draftedIndex = new Map(drafted.map((x, i) => [x.id, i + 1]));
  const removedSentences = diffs
    .filter((d) => d.kind === 'removed')
    .map((d) => ({ id: d.prevId!, text: d.before ?? '', ...(draftedIndex.has(d.prevId!) ? { n: draftedIndex.get(d.prevId!) } : {}) }));
  const pageChanged = diffs.some((d) => d.kind !== 'same');

  const view = (r: StoredRule) => ruleView(r, citesOf(r, current, renamed, draftedById));
  const rules = { draft: draft.map(view), staged: staged.map(view), active: active.map(view) };
  // Coverage counts the version being shown (the waiting draft, else the version in force), never a mix of versions.
  const shownVersion = draft.length || staged.length ? latest : activeVersion;
  const mappedIds = new Set<string>();
  for (const r of [...rules.draft, ...rules.staged, ...rules.active]) {
    if (r.version !== shownVersion) continue;
    for (const c of r.cites) if (c.n !== null) mappedIds.add(sentences[c.n - 1].id);
  }
  // Map on read (security gate 2 re-check 2, H1): only Rulebook's own copy is shown; stored free text reads as `other`.
  // Then only what really needs a human stays (judge fix 3): a sentence stating the self-approval rule is built in, and
  // one that states no requirement is said so; neither is counted or listed as needing a human.
  const split = splitNeedsHuman(shownNeedsHuman(version?.needsHuman ?? [], drafted), drafted);
  const needsHuman = split.needsHuman;
  const sentenceViews = version
    ? views.map((v) => {
      const role = sentenceRole(v.text, split, NORMATIVE.test(v.text));
      return role ? { ...v, role } : v;
    })
    : views;
  // A newer draft waits beside the rules in force (more drafts of the live version itself just add to it).
  const draftPending = activeVersion !== null && activeVersion !== latest && (draft.length > 0 || staged.length > 0);

  // An unpublished Confluence draft that differs from the version in force: the preview runs it at once. Read only for
  // an editor, with rules in force and nothing else already waiting; one 'read' point; silent fallback on any refusal.
  // It runs beside the catalogs and the staging read, within a time budget: the rules never wait on it or fail for it.
  let draftMs = 0;
  const draftRead = async (): Promise<Sentence[] | null> => {
    if (!(deps.getDraftPage && canEditPage && activeVersion !== null && !pageChanged && !draftPending)) return null;
    const t0 = Date.now();
    const inForce = activeVersion === latest ? drafted : asSentences((await deps.repo.getVersion(policy.id, activeVersion))?.sentences ?? []);
    const out = await withinBudget(unpublishedDraft(deps, caller, pageId, inForce), deps.draftBudgetMs ?? PAGE_DRAFT_BUDGET_MS);
    draftMs = Date.now() - t0;
    return out;
  };
  const catalogRead = async (): Promise<PolicyState['catalogs']> => {
    if (!(admin && policy.projectKey)) return null;
    const [fields, transitions, issueTypes, groups] = await Promise.all([
      deps.getFields(), deps.getTransitions(policy.projectKey), deps.getIssueTypes(policy.projectKey), deps.getGroups(),
    ]);
    return { fields, transitions, issueTypes, groups };
  };
  // The text in force, when a later version's rules are staged (for `stagedChange` below).
  const inForceRead = async (): Promise<Sentence[] | null> => {
    if (!(staged.length > 0 && activeVersion !== null && activeVersion !== latest)) return null;
    return asSentences((await deps.repo.getVersion(policy.id, activeVersion))?.sentences ?? []);
  };
  const [pageDraft, catalogs, latestStaging, inForce] = await Promise.all([
    draftRead(), catalogRead(), deps.repo.latestStaging(policy.id), inForceRead(),
  ]);
  console.log(`policy state: ${Date.now() - startedAt} ms${draftMs ? ` (page draft ${draftMs} ms)` : ''}`);
  // Task 16q: the latest version's rules are staged, waiting for the page to be published with its text (a "Stage
  // change", or a later version approved in the editor: fix round 1, with no live staging row), and the published page
  // still holds the text in force. The sentence diff above runs from the staged version to that page, which is then the
  // OLDER text: `stagedChange` tells the UI to read it the other way round (in force struck, staged underlined). Not
  // when the page was published with other text (publishedDiffers, or a page that is neither): the page is the newer
  // text then, and the diff reads as it is. A staged rule's sentence differing from the page is the change itself.
  const rowDiffers = latestStaging?.status === 'staged' && latestStaging.version === latest && latestStaging.publishedDiffers !== undefined;
  const stagedChange = staged.length > 0 && !rowDiffers && (
    inForce
      ? inForce.length > 0 && sameText(sentences, inForce)
      // nothing in force to compare with: only a live staging row says the page still waits for the staged text
      : activeVersion === null && latestStaging?.status === 'staged' && latestStaging.version === latest
  );
  if (stagedChange) rules.staged = rules.staged.map((r) => ({ ...r, cites: r.cites.map((c) => ({ ...c, changed: false })) }));

  return {
    staging: ((v: StagingView | null) => (canEditPage && admin ? v : withoutCounts(v)))(
      stagingView(latestStaging, activeVersion, deps.now()) ?? approvedExpiredView(latestStaging, staged, latest, version, deps.now()),
    ),
    pageId,
    title: page.title,
    pageVersion: page.version.number,
    policy: {
      id: policy.id,
      ...(policy.projectKey ? { projectKey: policy.projectKey } : {}),
      latestVersion: latest,
      nextVersion: nextVersionOf(latest, activeVersion),
      activeVersion,
      activeSince: approvedAts[0] ?? null,
      ...(version?.source ? { source: version.source } : {}),
      ...(version?.publishedAt ? { draftedAt: version.publishedAt } : {}),
    },
    rules,
    needsHuman,
    sentences: sentenceViews,
    removedSentences,
    coverage: {
      version: shownVersion ?? null, mapped: mappedIds.size, total: sentences.length, needsHuman: needsHuman.length,
      text: coverageText(mappedIds.size, sentences.length, needsHuman.length),
    },
    pageChanged,
    draftPending,
    ...(stagedChange ? { stagedChange: true } : {}),
    ...(pageDraft ? { pageDraftDiffers: true, draftSentences: pageDraft.map((x) => x.text) } : {}),
    // Unlinked: page editors may pick a project (the picker lists only projects they administer).
    canEdit: policy.projectKey ? canEditPage && admin : canEditPage,
    canEditPage,
    catalogs,
  };
}

/** How long getPolicyState waits for the unpublished-draft read before answering without it. */
export const PAGE_DRAFT_BUDGET_MS = 2500;

/** `p`, or null once `ms` have passed (a late rejection is swallowed: the answer has gone without it). */
function withinBudget<T>(p: Promise<T | null>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  p.catch(() => {});
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/**
 * The page's unpublished draft (`get-draft=true`, as the caller) when its sentences differ from `inForce`; null when
 * there is none, it matches, or it can't be read (400/403/404, too long, the read limiter): the state then reads as
 * before, never as an error.
 */
async function unpublishedDraft(deps: EditorDeps, caller: Caller, pageId: string, inForce: Sentence[]): Promise<Sentence[] | null> {
  try {
    // The draft is read with the caller's own token: a per-user charge only (security gate 2 L1).
    const out = await deps.guarded({ user: caller.accountId }, 'userRead', async () => {
      const d = await deps.getDraftPage!(pageId);
      return splitSentences(d.body?.storage?.value ?? '');
    });
    if (out === REFUSED) return null;
    return matchSentences(inForce, out).some((m) => m.kind !== 'same') ? out : null;
  } catch (e) {
    if (isConsentError(e)) throw e;
    if (e instanceof LimitError || e instanceof PolicyTooLargeError) return null;
    if (e instanceof PlatformError && [400, 403, 404].includes(e.status)) return null;
    console.warn(`policy state: page draft not read (${e instanceof Error ? e.name : 'UnknownError'})`);
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// getDraftStatus

/**
 * The cheap poll the editor runs while Rovo drafts or a staged change waits for the publish: can the caller view the
 * page (as the caller), and the policy's latest version, its source and the staging state. No catalogs, no admin
 * check, no sentences.
 */
export async function getDraftStatus(input: Input, context: unknown, deps: EditorDeps): Promise<DraftStatus> {
  const caller = callerFrom(context as Record<string, any>);
  const pageId = pageIdOf(input);
  await deps.prepare?.();
  // One 'browse' point, reserved before the page check and the store reads (security gate 2 M1(a)).
  return charged(deps.guarded, { user: caller.accountId }, 'browse', () => draftStatus(pageId, deps));
}

async function draftStatus(pageId: string, deps: EditorDeps): Promise<DraftStatus> {
  if (!(await deps.canViewPage(pageId))) throw new AuthzError();
  const policy = await deps.repo.getPolicyByPage(pageId);
  if (!policy) return { latestVersion: 0, staging: null };
  const latestVersion = await deps.repo.latestVersion(policy.id);
  const version = latestVersion ? await deps.repo.getVersion(policy.id, latestVersion) : null;
  const staging = await deps.repo.latestStaging(policy.id);
  // The version in force only matters for an active staging (is it still the one in force?).
  const activeVersion = staging?.status === 'active'
    ? Math.max(0, ...(await deps.repo.listRules(policy.id, 'active')).map((r) => r.version)) || null
    : null;
  // The cheap poll answers any page viewer: never the counts (security gate 2 L3); the full state reload has them.
  return { latestVersion, ...(version?.source ? { source: version.source } : {}), staging: withoutCounts(stagingView(staging, activeVersion, deps.now())) };
}

// ---------------------------------------------------------------------------------------------------------------
// listAdminProjects

export async function listAdminProjects(_input: Input, context: unknown, deps: EditorDeps): Promise<AdminProject[]> {
  callerFrom(context as Record<string, any>);
  return (await deps.listAdminProjects()).slice(0, 50);
}

// ---------------------------------------------------------------------------------------------------------------
// Mutations: shared checks

export type Owned = { caller: Caller; pageId: string; policy: Policy & { projectKey: string }; latest: number };

/** Page editor + admin of the page policy's linked project. Unknown or unlinked policy is a plain refusal. */
export async function ownedPolicy(input: Input, context: unknown, deps: EditorDeps): Promise<Owned> {
  const caller = callerFrom(context as Record<string, any>);
  const pageId = pageIdOf(input);
  await deps.assertCanEditPage(caller.accountId, pageId);
  await deps.prepare?.();
  const policy = await deps.repo.getPolicyByPage(pageId);
  if (!policy?.projectKey) throw new AuthzError();
  await deps.assertProjectAdmin(caller.accountId, policy.projectKey);
  const latest = await deps.repo.latestVersion(policy.id);
  return { caller, pageId, policy: policy as Owned['policy'], latest };
}

/** A draft rule of the latest version of this page's policy. Rules are only ever looked up within that policy. */
async function ownedDraft(o: Owned, ruleId: string, deps: EditorDeps): Promise<StoredRule> {
  const rules = (await deps.repo.listRules(o.policy.id)).filter((r) => r.id === ruleId);
  if (rules.length === 0) throw new AuthzError(); // another policy's rule, or none: same refusal
  const draft = rules.find((r) => r.status === 'draft' && r.version === o.latest);
  if (!draft) throw new EditorInputError('Only draft rules of the latest version can be changed. Reload to see the current rules.');
  return draft;
}

// ---------------------------------------------------------------------------------------------------------------
// updateRule

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Merges the editable parts of a patch onto the rule's candidate form. sentenceIds and everything server-owned stay. */
export function applyPatch(rule: StoredRule, patch: unknown): Record<string, any> {
  if (!isObj(patch)) throw new EditorInputError('Nothing to change.');
  if (Buffer.byteLength(JSON.stringify(patch), 'utf8') > MAX_PATCH_BYTES) throw new EditorInputError('This change is too large.');
  const c: Record<string, any> = candidateOf(rule);
  if (isObj(patch.scope)) {
    if (patch.scope.transitionId !== undefined) c.scope.transitionId = patch.scope.transitionId;
    if (patch.scope.issueTypeOrRequestType !== undefined) {
      if (patch.scope.issueTypeOrRequestType === '' || patch.scope.issueTypeOrRequestType === null) delete c.scope.issueTypeOrRequestType;
      else c.scope.issueTypeOrRequestType = patch.scope.issueTypeOrRequestType;
    }
  }
  if (patch.conditions !== undefined) c.conditions = patch.conditions;
  if (patch.exceptions !== undefined) c.exceptions = patch.exceptions;
  if (isObj(patch.requirement)) {
    if (patch.requirement.group !== undefined) c.requirement.group = patch.requirement.group;
    if (patch.requirement.minCount !== undefined) c.requirement.minCount = patch.requirement.minCount;
  }
  return c;
}

export async function updateRule(input: Input, context: unknown, deps: EditorDeps): Promise<RuleView> {
  const ruleId = ruleIdOf(input?.ruleId);
  const o = await ownedPolicy(input, context, deps);
  const rule = await ownedDraft(o, ruleId, deps);
  const candidate = applyPatch(rule, input?.patch);
  const version = await deps.repo.getVersion(o.policy.id, rule.version);
  const sentences = asSentences(version?.sentences ?? []);
  // One 'read' point, reserved before the catalog reads as the app (security gate 2 L7).
  const built = await charged(deps.guarded, { user: o.caller.accountId }, 'read', async () => {
    const [fields, transitions, issueTypes, groups] = await Promise.all([
      deps.getFields(), deps.getTransitions(o.policy.projectKey), deps.getIssueTypes(o.policy.projectKey), deps.getGroups(),
    ]);
    const cat: BuildCatalogs = { sentences: new Map(sentences.map((s) => [s.id, s])), fields, transitions, issueTypes, groups };
    // Edited string values follow the same rule as the agent's (security gate 2 H1): from the sentence or the options.
    return buildRule(candidate, 1, cat, { policyId: o.policy.id, version: rule.version, projectKey: o.policy.projectKey, id: rule.id }, { values: 'editor' });
  });
  if (!built.rule) throw new RuleEditError(built.problems);
  if (!(await deps.repo.writeDraft(built.rule))) throw new EditorInputError(CHANGED_MEANWHILE);
  const byId = new Map(sentences.map((s) => [s.id, s]));
  const cites = built.rule.sentenceIds.map((id) => ({ sentenceId: id, n: (byId.get(id)?.index ?? -1) + 1 || null, text: byId.get(id)?.text ?? '', changed: false }));
  return ruleView({ ...built.rule, createdBy: rule.createdBy }, cites);
}

// ---------------------------------------------------------------------------------------------------------------
// removeRule

export async function removeRule(input: Input, context: unknown, deps: EditorDeps): Promise<{ removed: string }> {
  const ruleId = ruleIdOf(input?.ruleId);
  const o = await ownedPolicy(input, context, deps);
  const rule = await ownedDraft(o, ruleId, deps);
  if (!(await deps.repo.writeDraft({ ...stripMeta(rule), status: 'retired' }))) throw new EditorInputError(CHANGED_MEANWHILE);
  return { removed: rule.id };
}

// ---------------------------------------------------------------------------------------------------------------
// approveRules

export async function approveRules(input: Input, context: unknown, deps: EditorDeps): Promise<ApproveResult> {
  const projectKey = projectKeyOf(input);
  const raw = input?.ruleIds;
  if (!Array.isArray(raw) || raw.length === 0) throw new EditorInputError('Choose at least one rule to approve.');
  if (raw.length > MAX_APPROVE) throw new EditorInputError(`At most ${MAX_APPROVE} rules can be approved at once.`);
  const ruleIds = [...new Set(raw.map(ruleIdOf))];
  const o = await ownedPolicy(input, context, deps);
  if (o.policy.projectKey !== projectKey) throw new PolicyLinkError();
  const all = await deps.repo.listRules(o.policy.id);
  for (const id of ruleIds) {
    const mine = all.filter((r) => r.id === id);
    if (mine.length === 0) throw new AuthzError();
    if (!mine.some((r) => r.status === 'draft' && r.version === o.latest)) {
      throw new EditorInputError('Only draft rules of the latest version can be approved. Reload to see the current rules.');
    }
  }
  // Whether Jira runs the check on the approved rules' transitions (the caller is an admin of the project: ownedPolicy).
  const approvedEnforcement = async () => {
    const approved = all.filter((r) => ruleIds.includes(r.id) && r.version === o.latest);
    // An admin approving may just have added the check: read the workflow afresh (N2 cache invalidated).
    await deps.repo.clearWorkflowCache(projectKey).catch(() => {});
    const map = await enforcementOf(deps, o.caller, [{ projectKey, transitions: approved.map((r) => ({ id: r.scope.transitionId, name: r.scope.transitionName, toStatusId: r.scope.toStatusId })) }]);
    return map.get(projectKey) ?? [];
  };
  // Only rules in force of OTHER versions make this a later version. Approving more rules of the version that is
  // already live adds them to it at once (it retires nothing of its own version).
  const laterVersion = all.some((r) => r.status === 'active' && r.version !== o.latest);
  if (laterVersion) {
    // Staging a later version replaces a set staged earlier ("Stage change" or an older approval) of other versions.
    if (!all.some((r) => r.status === 'staged' && r.version === o.latest)) {
      const others = all.filter((r) => r.status === 'staged' && r.version !== o.latest);
      if (others.length) await deps.repo.retireStagedRules(o.policy.id);
      await deps.repo.supersedeStagings(o.policy.id);
    }
    const staged = await deps.repo.stageRules(o.policy.id, o.latest, ruleIds, o.caller.accountId);
    return { staged, activated: 0, activatesOnPublish: true, enforcement: await approvedEnforcement() };
  }
  // First (or already live) version: draft -> active in one statement, so nothing is ever left half-staged.
  const { activated } = await deps.repo.activateDrafts(o.policy.id, o.latest, ruleIds, o.caller.accountId);
  return { staged: activated, activated, activatesOnPublish: false, enforcement: await approvedEnforcement() };
}

// ---------------------------------------------------------------------------------------------------------------
// draftWithoutRovo

/** Rulebook's strict sentence parser over every sentence; requirement-like sentences it can't map need a human. */
export function fallbackCandidates(sentences: Sentence[], cat: BuildCatalogs, projectKey: string) {
  const candidates: unknown[] = [];
  const needsHuman: string[] = [];
  for (const s of sentences) {
    const parsed = parseSentence(s, cat.fields, cat.transitions, { groups: cat.groups, projectKey });
    if (parsed.rule) candidates.push(candidateOf(parsed.rule));
    else if (parsed.needsHuman && NORMATIVE.test(s.text)) needsHuman.push(needsHumanItem(s, codeForParserReason(parsed.needsHuman)));
  }
  return { candidates, needsHuman };
}

export async function draftWithoutRovo(input: Input, context: unknown, deps: EditorDeps): Promise<DraftResult> {
  const caller = callerFrom(context as Record<string, any>);
  const pageId = pageIdOf(input);
  const projectKey = projectKeyOf(input);
  await deps.assertCanEditPage(caller.accountId, pageId);
  await deps.assertProjectAdmin(caller.accountId, projectKey);
  await deps.prepare?.();
  await assertLink(deps, pageId, projectKey);
  const out = await draftFromPage(deps, caller, pageId, projectKey, 'fallback', (sentences, cat) => fallbackCandidates(sentences, cat, projectKey));
  return { saved: out.saved, needsHuman: out.needsHuman.length, policyVersion: out.policyVersion, message: out.message };
}

// ---------------------------------------------------------------------------------------------------------------
// Resolver wrapper

const SAFE = [AuthzError, LimitError, RovoInputError, PolicyLinkError, PageTooLongError, EditorInputError];
export const EDITOR_GENERIC = "Rulebook couldn't do that right now. Try again in a moment.";

/** `(req) => Result<T>`: typed refusals keep their plain message; field problems come back as fieldErrors. */
export function editorResolver<T, D extends EditorDeps = EditorDeps>(
  fn: (input: Input, context: unknown, deps: D) => Promise<T>,
  depsFactory: (context?: unknown) => D,
): (req: { payload?: unknown; context?: unknown }) => Promise<Result<T>> {
  return async (req) => {
    let deps: D | undefined;
    try {
      // The factory gets the platform context too: the image filter pins the installation's own site (S16k-1).
      deps = depsFactory(req?.context);
      const data = await fn((req?.payload ?? {}) as Input, req?.context, deps);
      return { ok: true, data };
    } catch (e) {
      if (isConsentError(e)) throw e;
      if (e instanceof RuleEditError) {
        return { ok: false, error: e.message, fieldErrors: e.problems.map((p): FieldError => ({ path: p.path, message: p.message })) };
      }
      if (e instanceof EditorInputError && e.code) return { ok: false, error: e.message, code: e.code };
      if (SAFE.some((E) => e instanceof E)) return { ok: false, error: (e as Error).message };
      if (e instanceof StoreError && e.code === 'RULE_CAP') return { ok: false, error: e.message };
      // a brand-new installation's database still being set up (Task 16n): a code the UI waits on, logged as info
      const warming = storeWarmingRefusal(e, deps?.storeWarming, 'editor resolver');
      if (warming) return warming;
      console.error(`editor resolver failed (${errorTag(e)})`);
      const failed = failedCallOf(e);
      return { ok: false, error: EDITOR_GENERIC, ...(failed ? { failed } : {}) };
    }
  };
}
