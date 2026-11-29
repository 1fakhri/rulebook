import type { FieldCatalog, TransitionCatalog } from '../domain/parseFallback';
import { RuleSchema, MAX_RULE_BYTES, type Condition, type Rule } from '../domain/rules';
import { PolicyTooLargeError, splitSentences, type Sentence } from '../domain/sentences';
import type { PageStorage } from '../platform/confluence';
import { PlatformError } from '../platform/http';
import { AuthzError, callerFrom, type Caller } from '../security/authz';
import { LimitError, REFUSED, type GuardResult, type LimitKey, type LimitKind } from '../security/limits';
import { StoreError, newId, type Policy, type Repo, type StoredRule } from '../store/repo';
import { checkIssueAgainstRules, type CheckDeps, type Outcome } from '../validator/governedTransition';

/**
 * Rovo actions of the Rulebook agent (manifest `action` modules, functions wired in src/index.ts).
 *
 * - read-policy-page (GET): the page's sentences (stable ids) and the catalogs the agent may draft from.
 * - save-draft-rules (CREATE): validates the agent's drafted rules server-side and saves them as drafts.
 *   Nothing here activates a rule: a person approves drafts in the Rulebook editor.
 * - check-policy (GET, reusable by other agents): "is this issue allowed under policy, and why?", a dry run of the
 *   workflow validator that never logs a decision.
 *
 * Identity: a Forge function receives `(payload, context)`. The payload is the action inputs (chosen by the LLM,
 * so never trusted for identity) plus a platform `context` object (cloudId, moduleKey, jira/confluence). The
 * second argument is the Forge invocation context `{installContext, principal?: {accountId}, installation, ...}`;
 * the invoking user is `context.principal.accountId` (`context.accountId` accepted as the same object's
 * alternative spelling). Nothing in the payload is ever read for identity. All Jira/Confluence reads that decide
 * access go through `asUser()`, whose token is the invoking user's, so the checks bind to the real user anyway.
 */

export const POLICY_LINK_MESSAGE = 'This policy is linked to another project.';
export const PAGE_TOO_LONG_MESSAGE = 'This page is too long for Rulebook (limit 200 sentences).';
export const UNKNOWN_SENTENCE_MESSAGE = "Rule cites a sentence that isn't on the page.";
/** What a governing policy is called when the caller can't view its page: no title, no sentence text. */
export const HIDDEN_POLICY = 'A Rulebook policy';
export const GENERIC_MESSAGE = "Rulebook couldn't do that right now. Try again in a moment.";

export const MAX_DRAFT_RULES = 50;
export const MAX_RULES_INPUT_BYTES = MAX_DRAFT_RULES * MAX_RULE_BYTES;
const MAX_NEEDS_HUMAN = 100;
const MAX_NEEDS_HUMAN_CHARS = 1000;
/** Raw cap for the needsHuman input, checked before parsing (100 items x 1000 chars, plus JSON overhead). */
export const MAX_NEEDS_HUMAN_INPUT_BYTES = 110_000;
const MAX_APPROVER_COUNT = 20;

/** A refusal whose message is safe to show the user as is. */
export class RovoInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RovoInputError';
  }
}
export class PolicyLinkError extends Error {
  constructor() {
    super(POLICY_LINK_MESSAGE);
    this.name = 'PolicyLinkError';
  }
}
export class PageTooLongError extends Error {
  constructor() {
    super(PAGE_TOO_LONG_MESSAGE);
    this.name = 'PageTooLongError';
  }
}

export type RovoDeps = {
  repo: Repo;
  /** ensureSchema in production. */
  prepare?: () => Promise<void>;
  guarded<T>(key: LimitKey, kind: LimitKind, run: () => Promise<GuardResult<T>>): Promise<GuardResult<T>>;
  assertCanEditPage(accountId: string, pageId: string): Promise<void>;
  assertProjectAdmin(accountId: string, projectKey: string): Promise<void>;
  assertCanViewIssue(accountId: string, issueKey: string): Promise<void>;
  /** The published page, read as the caller. */
  getPage(pageId: string): Promise<PageStorage>;
  getSpaceKey(spaceId: string): Promise<string>;
  getFields(): Promise<FieldCatalog>;
  getTransitions(projectKey: string): Promise<TransitionCatalog>;
  /** The project's issue type names plus its JSM request type names. */
  getIssueTypes(projectKey: string): Promise<string[]>;
  getGroups(): Promise<string[]>;
  /** Whether the caller can view a Confluence page (as the caller; false on any failure). */
  canViewPage(pageId: string): Promise<boolean>;
  /** The issue's stored project key, read as the caller. */
  getIssueProject(issueKey: string): Promise<string>;
  /** Reads for the check-policy dry run (as the app, like the validator). */
  check: CheckDeps;
  now(): Date;
};

type Ctx = Record<string, any> | undefined | null;
type Input = Record<string, unknown> | undefined | null;

/** The invoking user, from the Forge invocation context only (see the module comment). */
export function rovoCaller(context: unknown): Caller {
  const c = (context && typeof context === 'object' ? context : {}) as Record<string, any>;
  const accountId = c.principal?.accountId ?? c.accountId;
  return callerFrom({ accountId, installContext: c.installContext, cloudId: c.cloudId, installation: c.installation });
}

const PAGE_ID = /^\d{1,20}$/;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,9}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,9}-\d{1,12}$/;

const text = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');

function pageIdOf(input: Input): string {
  const id = text(input?.pageId);
  if (!PAGE_ID.test(id)) throw new RovoInputError('Give the Confluence page id (the number in the page URL).');
  return id;
}
function projectKeyOf(input: Input): string {
  const key = text(input?.projectKey).toUpperCase();
  if (!PROJECT_KEY.test(key)) throw new RovoInputError('Give the key of the Jira project this policy governs (for example RFS).');
  return key;
}
function issueKeyOf(input: Input): string {
  const key = text(input?.issueKey).toUpperCase();
  if (!ISSUE_KEY.test(key)) throw new RovoInputError('Give a Jira issue key (for example REF-12).');
  return key;
}

/** A page the caller can't read looks like any other refusal; other platform errors propagate. */
async function readPage(deps: RovoDeps, pageId: string): Promise<{ page: PageStorage; sentences: Sentence[] }> {
  let page: PageStorage;
  try {
    page = await deps.getPage(pageId);
  } catch (e) {
    if (e instanceof PlatformError && [401, 403, 404].includes(e.status)) throw new AuthzError();
    throw e;
  }
  try {
    return { page, sentences: splitSentences(page.body?.storage?.value ?? '') };
  } catch (e) {
    if (e instanceof PolicyTooLargeError) throw new PageTooLongError();
    throw e;
  }
}

/** upsertPolicy whose atomic project link refusal (StoreError POLICY_LINKED) becomes the plain PolicyLinkError. */
async function upsertLinked(repo: Repo, p: Policy): Promise<Policy> {
  try {
    return await repo.upsertPolicy(p);
  } catch (e) {
    if (e instanceof StoreError && e.code === 'POLICY_LINKED') throw new PolicyLinkError();
    throw e;
  }
}

async function assertLink(deps: RovoDeps, pageId: string, projectKey: string): Promise<Policy | null> {
  const existing = await deps.repo.getPolicyByPage(pageId);
  if (existing?.projectKey && existing.projectKey !== projectKey) throw new PolicyLinkError();
  return existing;
}

// ---------------------------------------------------------------------------------------------------------------
// read-policy-page

export type ReadPolicyPageResult = {
  pageId: string;
  projectKey: string;
  title: string;
  pageVersion: number;
  sentences: Sentence[];
  fields: FieldCatalog;
  transitions: TransitionCatalog;
  /** Issue type and JSM request type names a rule may be limited to. */
  issueTypes: string[];
  groups: string[];
};

export async function readPolicyPage(input: Input, context: unknown, deps: RovoDeps): Promise<ReadPolicyPageResult> {
  const caller = rovoCaller(context);
  const pageId = pageIdOf(input);
  const projectKey = projectKeyOf(input);
  await deps.assertProjectAdmin(caller.accountId, projectKey);
  const { page, sentences } = await readPage(deps, pageId);
  await deps.prepare?.();
  await assertLink(deps, pageId, projectKey);
  const [fields, transitions, issueTypes, groups] = await Promise.all([
    deps.getFields(), deps.getTransitions(projectKey), deps.getIssueTypes(projectKey), deps.getGroups(),
  ]);
  return { pageId, projectKey, title: page.title, pageVersion: page.version.number, sentences, fields, transitions, issueTypes, groups };
}

// ---------------------------------------------------------------------------------------------------------------
// save-draft-rules

export type SaveDraftRulesResult = { saved: number; needsHuman: string[]; policyVersion?: number; message: string };

/** `rules` must be a string (the manifest input type); its raw size is capped before it is parsed. */
function parseRules(raw: unknown): unknown[] {
  const bad = () => new RovoInputError('The rules must be a JSON array of rule objects, sent as a string.');
  if (typeof raw !== 'string') throw bad();
  if (Buffer.byteLength(raw, 'utf8') > MAX_RULES_INPUT_BYTES) {
    throw new RovoInputError(`The rules are too large (at most ${MAX_DRAFT_RULES} rules of 8 KB each).`);
  }
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    throw bad();
  }
  if (!Array.isArray(list)) throw bad();
  if (list.length > MAX_DRAFT_RULES) throw new RovoInputError(`At most ${MAX_DRAFT_RULES} rules can be saved at once.`);
  return list;
}

/**
 * The agent's own "needs a human" items: a string holding a JSON array of strings, or one plain string. The raw
 * size is capped before parsing; then items are capped in number and length.
 */
function parseNeedsHuman(raw: unknown): string[] {
  if (raw === undefined || raw === null || raw === '') return [];
  if (typeof raw !== 'string') throw new RovoInputError('needsHuman must be a JSON array of strings, sent as a string.');
  if (Buffer.byteLength(raw, 'utf8') > MAX_NEEDS_HUMAN_INPUT_BYTES) {
    throw new RovoInputError(`The needs-a-human list is too large (at most ${MAX_NEEDS_HUMAN} items of ${MAX_NEEDS_HUMAN_CHARS} characters).`);
  }
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    list = [raw];
  }
  const items = (Array.isArray(list) ? list : [list]).map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean);
  return items.slice(0, MAX_NEEDS_HUMAN).map((s) => s.slice(0, MAX_NEEDS_HUMAN_CHARS));
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const quote = (s: string) => `"${s.length > 300 ? `${s.slice(0, 297)}...` : s}"`;
const NUMERIC_OPS = ['>', '>=', '<', '<='];

type Catalogs = {
  sentences: Map<string, Sentence>;
  fields: FieldCatalog;
  transitions: TransitionCatalog;
  issueTypes: string[];
  groups: string[];
};
type Built = { rule: Rule; problems?: undefined } | { rule?: undefined; problems: string[] };

/**
 * One candidate → a full draft Rule, with every server-owned field filled or overridden from the catalogs:
 * id, policyId, version, status, scope.projectKey/transitionName/toStatusId and condition fieldNames.
 */
function buildRule(c: unknown, n: number, cat: Catalogs, base: { policyId: string; version: number; projectKey: string }): Built {
  if (!isObj(c)) return { problems: [`Rule ${n} is not a rule object.`] };
  const ids: unknown[] = Array.isArray(c.sentenceIds) ? c.sentenceIds : [];
  if (ids.length === 0) return { problems: [`Rule ${n} doesn't cite a sentence from the page.`] };
  if (!ids.every((id) => typeof id === 'string' && cat.sentences.has(id))) return { problems: [UNKNOWN_SENTENCE_MESSAGE] };
  const sentenceIds = [...new Set(ids as string[])];
  const label = quote(cat.sentences.get(sentenceIds[0])!.text);
  const problems: string[] = [];

  const scopeIn = isObj(c.scope) ? c.scope : {};
  const transitionId = text(scopeIn.transitionId ?? c.transitionId);
  const matches = cat.transitions.filter((t) => t.id === transitionId);
  const destinations = [...new Set(matches.map((t) => t.toStatusId))];
  if (!transitionId) problems.push('no transition was given');
  else if (matches.length === 0) problems.push(`transition ${transitionId} isn't in project ${base.projectKey}'s workflow`);
  else if (destinations.length > 1) problems.push(`transition ${transitionId} leads to different statuses in different workflows`);
  const typeIn = text(scopeIn.issueTypeOrRequestType);
  const issueType = typeIn ? cat.issueTypes.find((t) => t.toLowerCase() === typeIn.toLowerCase()) : undefined;
  if (typeIn && !issueType) problems.push(`${quote(typeIn)} isn't an issue type or request type of project ${base.projectKey}`);

  const conditionsOf = (list: unknown, what: string): Condition[] => {
    if (list === undefined || list === null) return [];
    if (!Array.isArray(list)) {
      problems.push(`the ${what} are not a list`);
      return [];
    }
    const out: Condition[] = [];
    for (const raw of list) {
      if (!isObj(raw)) {
        problems.push(`a ${what.replace(/s$/, '')} is not an object`);
        continue;
      }
      const fieldId = text(raw.fieldId);
      const field = cat.fields.find((f) => f.id === fieldId);
      if (!field) {
        problems.push(`field ${fieldId || '(none)'} isn't one of this project's fields`);
        continue;
      }
      if (NUMERIC_OPS.includes(raw.op) && field.type !== 'number') {
        problems.push(`${field.name} is not a number field, so "${raw.op}" can't be used`);
        continue;
      }
      out.push({ fieldId: field.id, fieldName: field.name, op: raw.op, value: raw.value } as Condition);
    }
    return out;
  };
  const conditions = conditionsOf(c.conditions, 'conditions');
  const exceptions = conditionsOf(c.exceptions, 'exceptions');

  const req = isObj(c.requirement) ? c.requirement : {};
  const groupIn = text(req.group);
  const group = cat.groups.find((g) => g.toLowerCase() === groupIn.toLowerCase());
  if (!group) problems.push(`group ${groupIn ? quote(groupIn) : '(none)'} isn't a Jira group`);
  const minCount = req.minCount === undefined ? 1 : Number(req.minCount);
  if (!Number.isInteger(minCount) || minCount < 1 || minCount > MAX_APPROVER_COUNT) {
    problems.push(`approver count ${String(req.minCount)} is not between 1 and ${MAX_APPROVER_COUNT}`);
  }
  if (req.type !== undefined && req.type !== 'approval') problems.push('only approval requirements are supported');
  if (req.timing !== undefined && req.timing !== 'before_transition') problems.push('approvals must come before the transition');

  if (problems.length) return { problems: [`${label}: ${problems.join('; ')}.`] };
  const t = matches[0];
  const parsed = RuleSchema.safeParse({
    id: newId(),
    policyId: base.policyId,
    version: base.version,
    status: 'draft',
    sentenceIds,
    scope: {
      projectKey: base.projectKey,
      ...(issueType ? { issueTypeOrRequestType: issueType } : {}),
      transitionId: t.id,
      transitionName: t.name,
      toStatusId: t.toStatusId,
    },
    conditions,
    exceptions,
    requirement: { type: 'approval', group, minCount, timing: 'before_transition' },
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { problems: [`${label}: the drafted rule isn't valid (${issue?.message ?? 'invalid'}).`] };
  }
  return { rule: parsed.data };
}

export async function saveDraftRules(input: Input, context: unknown, deps: RovoDeps): Promise<SaveDraftRulesResult> {
  const caller = rovoCaller(context);
  const pageId = pageIdOf(input);
  const projectKey = projectKeyOf(input);
  // Cheap refusals first: none of these touch the limiter or the platform.
  const candidates = parseRules(input?.rules);
  const agentItems = parseNeedsHuman(input?.needsHuman);
  await deps.assertCanEditPage(caller.accountId, pageId);
  await deps.assertProjectAdmin(caller.accountId, projectKey);
  await deps.prepare?.();
  await assertLink(deps, pageId, projectKey);

  const pageError: { e?: Error } = {};
  const result = await deps.guarded({ user: caller.accountId }, 'draft', async (): Promise<GuardResult<SaveDraftRulesResult>> => {
    let read: Awaited<ReturnType<typeof readPage>>;
    try {
      read = await readPage(deps, pageId);
    } catch (e) {
      if (e instanceof AuthzError || e instanceof PageTooLongError) {
        pageError.e = e; // refused before any write: give the point back
        return REFUSED;
      }
      throw e;
    }
    const { page, sentences } = read;
    const [fields, transitions, issueTypes, groups] = await Promise.all([
      deps.getFields(), deps.getTransitions(projectKey), deps.getIssueTypes(projectKey), deps.getGroups(),
    ]);
    const existing = await assertLink(deps, pageId, projectKey);
    const policyId = existing?.id ?? newId();
    const version = (existing ? await deps.repo.latestVersion(policyId) : 0) + 1;
    const cat: Catalogs = { sentences: new Map(sentences.map((s) => [s.id, s])), fields, transitions, issueTypes, groups };

    const rules: Rule[] = [];
    const needsHuman = [...agentItems];
    candidates.forEach((c, i) => {
      const built = buildRule(c, i + 1, cat, { policyId, version, projectKey });
      if (built.rule) rules.push(built.rule);
      else needsHuman.push(...built.problems);
    });
    if (rules.length === 0 && needsHuman.length === 0) {
      return { saved: 0, needsHuman, message: 'Nothing to save: no rules and nothing that needs a human.' };
    }

    const now = deps.now().toISOString();
    let spaceKey = '';
    if (page.spaceId) spaceKey = await deps.getSpaceKey(page.spaceId).catch(() => '');
    const policy = await upsertLinked(deps.repo, {
      id: policyId,
      pageId,
      spaceKey: spaceKey || existing?.spaceKey || '',
      title: page.title,
      currentVersion: existing?.currentVersion ?? 0,
      ownerAccountId: existing?.ownerAccountId ?? caller.accountId,
      createdAt: existing?.createdAt ?? now,
      projectKey,
    });
    await deps.repo.saveVersion({
      id: newId(), policyId: policy.id, version, pageVersion: page.version.number, sentences, publishedAt: now, needsHuman,
    });
    if (rules.length) await deps.repo.saveRules(rules, { createdBy: caller.accountId });
    const n = rules.length;
    return {
      saved: n,
      needsHuman,
      policyVersion: version,
      message:
        `Saved ${n} draft rule${n === 1 ? '' : 's'} for ${projectKey}` +
        (needsHuman.length ? `; ${needsHuman.length} item${needsHuman.length === 1 ? '' : 's'} need a human` : '') +
        '. Drafts are not enforced until a person approves them in Rulebook.',
    };
  });
  if (result === REFUSED) throw pageError.e ?? new AuthzError();
  return result;
}

// ---------------------------------------------------------------------------------------------------------------
// check-policy

export type GovernedRule = {
  ruleId: string;
  policy: string;
  /** "v<policy version> §<sentence number>" */
  citation: string;
  sentence: string;
  transition: string;
  requires: string;
  result: Outcome['result'];
  reason: string;
};
export type CheckPolicyResult = {
  issueKey: string;
  governedBy: GovernedRule[];
  lastDecision: { result: string; reason: string; at: string } | null;
  /** null when Rulebook couldn't run the check right now. */
  wouldPassNow: boolean | null;
  reason: string;
};

export async function checkPolicy(input: Input, context: unknown, deps: RovoDeps): Promise<CheckPolicyResult> {
  const caller = rovoCaller(context);
  const issueKey = issueKeyOf(input);
  await deps.assertCanViewIssue(caller.accountId, issueKey);
  await deps.prepare?.();

  let projectKey: string;
  try {
    projectKey = await deps.getIssueProject(issueKey);
  } catch (e) {
    if (e instanceof PlatformError && [401, 403, 404].includes(e.status)) throw new AuthzError();
    throw e;
  }
  if (!PROJECT_KEY.test(projectKey)) throw new AuthzError();
  const [listed, decisions] = await Promise.all([
    deps.repo.listActiveRulesForProject(projectKey),
    deps.repo.listDecisions({ issueKey, limit: 1 }),
  ]);
  const last = decisions[0];
  const lastDecision = last ? { result: last.result, reason: last.reason, at: last.at } : null;
  const invalidCount = listed.invalid.filter((i) => i.projectKey === projectKey).length;

  // Each rule is checked as if its own transition were happening now: group rules by transition.
  const at = deps.now().toISOString();
  const groups = new Map<string, StoredRule[]>();
  for (const r of listed.rules) {
    const k = `${r.scope.toStatusId}|${r.scope.transitionId}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const outcomes: Outcome[] = [];
  let failed = 0;
  for (const rules of groups.values()) {
    const { toStatusId, transitionId } = rules[0].scope;
    try {
      const out = await checkIssueAgainstRules(issueKey, projectKey, { rules, invalid: [] }, { toStatusId, transitionId, at }, deps.check);
      outcomes.push(...out.outcomes.filter((o) => o.rule));
    } catch (e) {
      failed++;
      console.warn(`check-policy: dry run failed for ${issueKey} (${e instanceof Error ? e.name : 'UnknownError'})`);
    }
  }

  // Citations: policy title and the cited sentence's number in that policy version.
  // Title and sentence text only when the caller can view the policy page (cached per page for this call);
  // otherwise the entry is "A Rulebook policy v<n> §<N>" with no title or text.
  const titles = new Map<string, string | undefined>();
  const viewable = new Map<string, boolean>();
  const visibleTitle = async (policyId: string): Promise<string | undefined> => {
    if (titles.has(policyId)) return titles.get(policyId);
    const policy = await deps.repo.getPolicy(policyId);
    let title: string | undefined;
    if (policy) {
      if (!viewable.has(policy.pageId)) viewable.set(policy.pageId, await deps.canViewPage(policy.pageId).catch(() => false));
      title = viewable.get(policy.pageId) ? policy.title : undefined;
    }
    titles.set(policyId, title);
    return title;
  };
  const versions = new Map<string, unknown[]>();
  const governedBy: GovernedRule[] = [];
  for (const o of outcomes) {
    const rule = o.rule!;
    const title = await visibleTitle(rule.policyId);
    const vk = `${rule.policyId}|${rule.version}`;
    if (!versions.has(vk)) versions.set(vk, (await deps.repo.getVersion(rule.policyId, rule.version))?.sentences ?? []);
    const sentences = versions.get(vk)!;
    const idx = sentences.findIndex((s) => isObj(s) && s.id === rule.sentenceIds[0]);
    const cited = idx >= 0 ? (sentences[idx] as { text?: unknown }).text : undefined;
    const { group, minCount } = rule.requirement;
    governedBy.push({
      ruleId: rule.id,
      policy: title ?? HIDDEN_POLICY,
      citation: `v${rule.version} §${idx >= 0 ? idx + 1 : '?'}`,
      sentence: title !== undefined && typeof cited === 'string' ? cited : '',
      transition: rule.scope.transitionName,
      requires: `${minCount} ${group} approval${minCount > 1 ? 's' : ''} before ${rule.scope.transitionName}`,
      result: o.result,
      reason: o.reason,
    });
  }

  const refusing = governedBy.filter((g) => g.result === 'block' || g.result === 'indeterminate');
  const where = (g: GovernedRule) => `${g.policy} ${g.citation}${g.sentence ? ` ("${g.sentence}")` : ''}`;
  const unread = invalidCount ? ` ${invalidCount} rule${invalidCount === 1 ? '' : 's'} of this project couldn't be read; ask a Jira admin.` : '';
  let wouldPassNow: boolean | null;
  let reason: string;
  if (refusing.length) {
    wouldPassNow = false;
    const g = refusing[0];
    const more = refusing.length > 1 ? ` (and ${refusing.length - 1} more)` : '';
    reason = `No. Rulebook would refuse ${g.transition} on ${issueKey} now. ${where(g)}: ${g.reason}${more}`;
  } else if (failed) {
    wouldPassNow = null;
    reason = `Rulebook couldn't check ${issueKey} right now (Jira didn't answer). Try again in a moment.`;
  } else if (governedBy.length === 0) {
    wouldPassNow = true;
    reason = listed.rules.length
      ? `Yes. No active Rulebook rule covers ${issueKey} (its issue type is out of the rules' scope), so Rulebook would not block it.`
      : `Yes. No active Rulebook rule governs project ${projectKey}, so Rulebook would not block ${issueKey}.`;
  } else {
    wouldPassNow = true;
    const applies = governedBy.filter((g) => g.result === 'pass');
    const g = applies[0] ?? governedBy[0];
    reason = applies.length
      ? `Yes. ${issueKey} meets every rule that applies. ${where(g)}: ${g.reason}`
      : `Yes. No rule applies to ${issueKey} right now. ${where(g)}: ${g.reason}`;
  }
  return { issueKey, governedBy, lastDecision, wouldPassNow, reason: reason + unread };
}

// ---------------------------------------------------------------------------------------------------------------
// Forge handler wrapper

const SAFE_ERRORS = [AuthzError, LimitError, RovoInputError, PolicyLinkError, PageTooLongError];
let loggedContextShape = false;

/**
 * Wraps an action for Forge: `(payload, context)` in, JSON out. Typed refusals come back as `{error}` with their
 * plain message, so the agent can tell the user; anything else is logged by class only and answered generically.
 */
export function rovoAction<T>(
  fn: (input: Input, context: unknown, deps: RovoDeps) => Promise<T>,
  depsFactory: () => RovoDeps,
): (payload: unknown, context: unknown) => Promise<T | { error: string }> {
  return async (payload, context) => {
    if (!loggedContextShape) {
      loggedContextShape = true;
      // Key names only (no values): confirms where the platform puts the invoking user.
      const c = (context && typeof context === 'object' ? context : {}) as Ctx;
      const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, any>;
      console.log(
        `rovo action context keys=[${Object.keys(c ?? {}).join(',')}] principal=${Boolean(c?.principal?.accountId)} ` +
        `payload.context keys=[${Object.keys(p.context ?? {}).join(',')}]`,
      );
    }
    try {
      return await fn((payload ?? {}) as Input, context, depsFactory());
    } catch (e) {
      if (SAFE_ERRORS.some((E) => e instanceof E)) return { error: (e as Error).message };
      if (e instanceof StoreError && e.code === 'RULE_CAP') return { error: e.message };
      console.error(`rovo action failed (${e instanceof Error ? e.name : 'UnknownError'})`);
      return { error: GENERIC_MESSAGE };
    }
  };
}
