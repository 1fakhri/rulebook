import { describeConditions, evaluateRule, type EvalResult } from '../domain/evaluate';
import { NOT_CHECKED_INTERNAL, NOT_CHECKED_INVALID, NOT_CHECKED_PLATFORM, NOT_CHECKED_STORE, requirementWords } from '../domain/ruleWords';
import { buildEvidence, type BuiltEvidence } from '../domain/evidence';
import { inTypeScope } from '../domain/scope';
import type { Evidence, Rule } from '../domain/rules';
import type { HistoryEntry, JiraIssue } from '../platform/jira';
import type { JsmApprovals } from '../platform/jsm';
import type { ActiveRules, Decision, DecisionEvidence, InvalidRuleRow, Repo, StoredRule } from '../store/repo';

/**
 * Forge `jira:workflowValidator` (function) handler: the first enforcement point.
 *
 * Returns `{result:false, errorMessage}` to refuse the transition, `{result:true}` to let it through.
 *
 * Matching: the Forge payload carries only from/to status ids (no transition id), so a rule is in scope when
 * its project is the issue's project (stored issue, never the payload), its `toStatusId` is the payload's
 * destination status, its `transitionId` equals the payload's transition id when one is present, and its
 * issue/request type (stored issue) matches when set.
 *
 * Fails CLOSED (refuses, logs `indeterminate`) on issue-data causes: an empty or unreadable condition field,
 * truncated issue history or approvals, more than 20 approvers.
 * Fails CLOSED with "can't be checked right now. Retry in a minute." (logs `indeterminate`) once rules for this
 * transition are known (the store listed rules for this project and destination status) on anything outside our
 * code: a platform call that throws (PlatformError of any status incl. 429/5xx, Forge fetch/rate-limit errors,
 * network errors) and the time guard. An attacker can cause those (security review M1), so they never allow.
 * Fails CLOSED with STORE_RETRY_MESSAGE (logs `indeterminate` when logging works) when the first store read
 * (prepare, listActiveRulesForProject) fails with a platform or Forge SQL error, a throttle (429) or the time guard:
 * the validator runs only on transitions an admin chose to govern, and an attacker who can load the store must not
 * turn enforcement off (security gate 2 M1(c), re-ruling gate 1 M1).
 * Fails OPEN (allows, logs `not_checked`) only on our own code errors: anything thrown that isn't a platform or SQL
 * error (on the first store read too), an invalid rule row (that rule only), an evaluator throw (that rule only), a
 * rule field that doesn't exist on the issue (configuration), a payload without a destination status.
 *
 * The result is decided first; decision writes are best-effort afterwards and never change it (a failing or slow
 * logDecision still returns the computed refusal).
 *
 * The policy title appears in a refusal only when the acting user can view the policy page (checked as the app,
 * once per page per invocation, bounded in time); otherwise HIDDEN_POLICY (security review L1).
 */

export type ValidatorPayload = {
  issue?: { id?: string; key?: string };
  transition?: { id?: string | number; name?: string; from?: { id?: string | number }; to?: { id?: string | number } };
  modifiedFields?: Record<string, unknown>;
  user?: { accountId?: string };
  configuration?: unknown;
  context?: unknown;
  contextToken?: string;
};

export type ValidatorResult = { result: boolean; errorMessage?: string };

export type ValidatorDeps = {
  repo: Repo;
  /** Fetch the issue (as the app) with exactly these fields. */
  getIssue(key: string, fields: string[]): Promise<JiraIssue>;
  getTransitionsHistory(key: string): Promise<HistoryEntry[]>;
  getApprovals(key: string): Promise<JsmApprovals>;
  getUserGroups(accountId: string): Promise<string[]>;
  /** Id of the JSM Request Type field, or undefined without JSM. Only called when a rule is type-scoped. */
  getRequestTypeFieldId(): Promise<string | undefined>;
  /**
   * Whether this user can view this Confluence page (asked as the app). false or a throw = no. Without it the
   * refusal never shows a policy title.
   */
  canUserViewPage?: (pageId: string, accountId: string) => Promise<boolean>;
  now: () => Date;
  /** Relative Jira URL of the Rulebook global page, or undefined when it can't be built. */
  homeUrl?: () => string | undefined;
  /** Called before anything touches the store (ensureSchema in production). */
  prepare?: () => Promise<void>;
  evaluate?: (rule: Rule, ev: Evidence) => EvalResult;
  timeoutMs?: number;
  /** Minimum budget for decision writes (and the platform-refusal message) after the result is known. */
  logTimeoutMs?: number;
  /** Upper bound for the page-view check behind a policy title (then the title is hidden). */
  pageCheckMs?: number;
};

/** Below the Forge function runtime limit (25 s), so the validator answers before the platform kills it. */
export const VALIDATOR_TIMEOUT_MS = 20_000;
export const FORGE_RUNTIME_MS = 25_000;
export const FAIL_OPEN_LOG_MS = 3_000;
export const MAX_APPROVERS = 20;
export const PAGE_CHECK_MS = 3_000;
/** What a governing policy is called when the user can't view its page: no title. */
export const HIDDEN_POLICY = 'A Rulebook policy';
export const RETRY_TAIL = "can't be checked right now. Retry in a minute.";
/** The refusal when Rulebook can't read its own rules (no rule known yet, so no policy to name). */
export const STORE_RETRY_MESSAGE = "Rulebook can't check this right now. Try again in a moment.";

export class ValidatorTimeoutError extends Error {
  constructor() {
    super('validator timed out');
    this.name = 'ValidatorTimeoutError';
  }
}

const IDENTITY_FIELDS = ['project', 'issuetype', 'reporter', 'creator'];
const UNREADABLE = Symbol('unreadable');
const SCALAR_KEYS = ['value', 'name', 'accountId'];

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const lc = (s: string) => s.trim().toLowerCase();
const has = (o: object | undefined, k: string) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function errorClass(e: unknown): string {
  if (!(e instanceof Error)) return 'UnknownError';
  if (e.name && e.name !== 'Error') return e.name;
  return e.constructor?.name || 'Error';
}

const isTruncated = (e: unknown): e is { what: string } =>
  isObj(e) && (e as { code?: unknown }).code === 'TRUNCATED' && (e as { name?: unknown }).name === 'PlatformError';

/** Errors raised by the Forge platform client (by name: @forge/api's classes are not exported for instanceof). */
const PLATFORM_ERROR_NAMES = new Set([
  'PlatformError', 'ValidatorTimeoutError', 'FetchError', 'HttpError', 'ProxyRequestError', 'ApiNotReadyError',
  'TooManyRequestsError', 'RateLimitError',
]);
/** Errors raised by @forge/sql: ForgeSQLError and its subclasses (ForgeSQLAPIError, migration errors) keep this name. */
const SQL_ERROR_NAMES = new Set(['ForgeSQLError', 'ForgeSQLAPIError', 'MigrationExecutionError', 'MigrationCheckPointError']);

/** A throttle answer, whatever the class: `status` (PlatformError, fetch errors) or `responseDetails.status` (Forge SQL). */
function isThrottle(e: unknown): boolean {
  if (!isObj(e) && !(e instanceof Error)) return false;
  const o = e as { status?: unknown; responseDetails?: { status?: unknown } };
  return o.status === 429 || o.responseDetails?.status === 429;
}

/** A failure of the first store read that isn't our code: the platform, Forge SQL, a throttle, or the time guard. */
export function isStoreFailure(e: unknown): boolean {
  if (e instanceof ValidatorTimeoutError || isThrottle(e)) return true;
  return e instanceof Error && (PLATFORM_ERROR_NAMES.has(e.name) || SQL_ERROR_NAMES.has(e.name));
}

/**
 * A transition-screen value overlaid on a stored field. Jira sends options/users sometimes as id-only objects:
 * such a value is accepted only when its id is the stored value's id (then the stored value is used).
 */
function resolveModified(raw: unknown, stored: unknown): unknown {
  const one = (v: unknown, s: unknown): unknown => {
    if (!isObj(v) || SCALAR_KEYS.some((k) => v[k] !== undefined && v[k] !== null)) return v;
    if (v.id !== undefined && isObj(s) && s.id !== undefined && String(s.id) === String(v.id)) return s;
    return UNREADABLE;
  };
  if (Array.isArray(raw)) {
    const storedList = Array.isArray(stored) ? stored : [];
    const out = raw.map((v) => one(v, isObj(v) ? storedList.find((s) => isObj(s) && String(s.id) === String(v.id)) : undefined));
    return out.includes(UNREADABLE) ? UNREADABLE : out;
  }
  return one(raw, stored);
}

/** Compact a Jira field value for the decision log: option/user objects become their scalar. */
function compact(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(compact);
  if (isObj(v)) {
    for (const k of ['value', 'name', 'accountId', 'key', 'id']) if (v[k] !== undefined && v[k] !== null) return v[k];
    const s = JSON.stringify(v);
    return s.length > 200 ? s.slice(0, 200) : v;
  }
  return v;
}

function usedFieldValues(rule: Rule, fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of [...rule.conditions, ...rule.exceptions]) if (has(fields, c.fieldId)) out[c.fieldId] = compact(fields[c.fieldId]);
  return out;
}

export type RuleRef = { id: string; policyId: string; version: number };
export type MessageKind = 'block' | 'empty' | 'nan' | 'unreadable' | 'cause';
export type Outcome = {
  ref: RuleRef;
  rule?: StoredRule;
  result: EvalResult['result'] | 'not_checked';
  reason: string;
  kind?: MessageKind;
  missing?: string;
  cause?: string;
  fieldValues?: Record<string, unknown>;
};

const refOf = (r: Rule | InvalidRuleRow): RuleRef => ({ id: r.id, policyId: r.policyId, version: r.version });

function race<T>(p: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new ValidatorTimeoutError());
    }, ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

/** p, or `fallback` when p rejects or takes longer than ms. Never rejects. */
async function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), Math.max(0, ms));
  });
  return Promise.race([p.catch(() => fallback), t]).finally(() => clearTimeout(timer));
}

/** Per-invocation context for refusal messages: the acting user and the page-view answers already asked. */
type MessageCtx = { actor?: string; views: Map<string, Promise<boolean>> };

/**
 * "Rulebook: <title> v<n> §<N>", best-effort: a store failure gives HIDDEN_POLICY / §?, never a throw. The title is
 * shown only when the acting user can view the policy page (one bounded check per page per invocation).
 */
async function headFor(rule: Rule, deps: ValidatorDeps, ctx: MessageCtx): Promise<string> {
  const [policy, version] = await Promise.all([
    deps.repo.getPolicy(rule.policyId).catch(() => null),
    deps.repo.getVersion(rule.policyId, rule.version).catch(() => null),
  ]);
  const idx = (version?.sentences ?? []).findIndex((s) => isObj(s) && s.id === rule.sentenceIds[0]);
  let title = HIDDEN_POLICY;
  const check = deps.canUserViewPage;
  if (policy?.title && policy.pageId && ctx.actor && check) {
    if (!ctx.views.has(policy.pageId)) {
      const actor = ctx.actor;
      ctx.views.set(policy.pageId, within(Promise.resolve().then(() => check(policy.pageId, actor)), deps.pageCheckMs ?? PAGE_CHECK_MS, false));
    }
    if ((await ctx.views.get(policy.pageId)!) === true) title = policy.title;
  }
  return `Rulebook: ${title} v${rule.version} §${idx >= 0 ? idx + 1 : '?'}`;
}

/** The refusal text for one outcome, given its head ("Rulebook: <title> v<n> §<N>"). */
function messageFor(o: Outcome, deps: ValidatorDeps, head: string, more: number): string {
  const rule = o.rule!;
  const tail = more > 0 ? ` (and ${more} more)` : '';
  const field = o.missing ?? 'a required field';
  switch (o.kind) {
    case 'cause':
      return `${head} can't be checked: ${o.cause}. Ask a Jira admin.${tail}`;
    case 'unreadable':
      return `${head} can't be checked because ${field} has a value Rulebook can't read. Set ${field} on the issue, then retry.${tail}`;
    case 'nan':
      return `${head} can't be checked because ${field} is not a number. Fix it and retry.${tail}`;
    case 'empty':
      return `${head} can't be checked because ${field} is empty. Fill it in and retry.${tail}`;
    default: {
      const cond = describeConditions(rule);
      const missing = (o.missing ?? o.reason).replace(/\.$/, '');
      let home: string | undefined;
      try {
        home = deps.homeUrl?.();
      } catch {
        home = undefined;
      }
      return (
        `${head} requires ${requirementWords(rule)}${cond ? ` when ${cond}` : ''}. ${missing}.` +
        tail + (home ? ` View rule → ${home}#rule=${rule.id}` : '')
      );
    }
  }
}

/** What checkIssueAgainstRules needs: the read side of ValidatorDeps (no store, no clock). */
export type CheckDeps = Pick<
  ValidatorDeps,
  'getIssue' | 'getTransitionsHistory' | 'getApprovals' | 'getUserGroups' | 'getRequestTypeFieldId' | 'evaluate'
>;

/** The transition being checked: its destination status, its id when known, screen values, and when it happens. */
export type CheckTarget = {
  toStatusId: string;
  transitionId?: string;
  modifiedFields?: Record<string, unknown>;
  at: string;
};

export type CheckResult = {
  /** Invalid rows of this project first, then each in-scope rule's outcome (listing order). */
  outcomes: Outcome[];
  /** False when nothing was evaluated (no candidate or no in-scope rule): outcomes are only the invalid rows. */
  evaluated: boolean;
  /** Approvers whose approval counted (approved, not late), for the decision evidence. */
  approverAccountIds: string[];
  /** Each approver's latest decision at or before the transition, when it is an approval (name, time, groups). */
  approvals: EvidenceApprovalSummary[];
};

/** An approval as the decision evidence keeps it: who (name), when, and their groups (only for the per-rule check). */
export type EvidenceApprovalSummary = { accountId: string; displayName: string; at: string; groups: string[] };

/** Latest decision per approver at or before the transition; approvals only (what the evaluator can count). */
function latestApprovals(approvals: BuiltEvidence['approvals']): EvidenceApprovalSummary[] {
  const latest = new Map<string, BuiltEvidence['approvals'][number]>();
  for (const a of approvals) {
    if (a.late || !a.accountId) continue;
    const cur = latest.get(a.accountId);
    if (!cur || Date.parse(a.at) >= Date.parse(cur.at)) latest.set(a.accountId, a);
  }
  return [...latest.values()]
    .filter((a) => a.decision === 'approved')
    .map((a) => ({ accountId: a.accountId, displayName: a.displayName, at: a.at, groups: a.groups }));
}

/** The approvals for one rule's decision row: whether each approver is in the rule's group (no other group names). */
export function approvalsFor(rule: Rule | undefined, list: EvidenceApprovalSummary[]): NonNullable<DecisionEvidence['approvals']> {
  const wanted = rule?.requirement.group.toLowerCase();
  return list.slice(0, MAX_APPROVERS).map((a) => ({
    accountId: a.accountId,
    displayName: a.displayName.slice(0, 200),
    at: a.at,
    inGroup: wanted !== undefined && a.groups.some((g) => g.toLowerCase() === wanted),
  }));
}

/**
 * The validator's matching and evaluation, without logging or messages: shared by the workflow validator (which
 * logs and refuses) and the Rovo `check-policy` action (a dry run). `listed` is the project's active rules from the
 * store; `projectKey` is the issue key prefix (confirmed against the stored issue). Throws on platform errors; the
 * caller decides whether that fails open (validator) or is reported (dry run).
 */
export async function checkIssueAgainstRules(
  key: string,
  projectKey: string,
  listed: ActiveRules,
  target: CheckTarget,
  deps: CheckDeps,
  hooks: {
    onScoped?: (refs: RuleRef[]) => void;
    /**
     * The rules whose outcome still depends on platform calls: the candidates (project + destination status, from
     * the store) before the issue is read, then the in-scope rules, then those that need the approval evidence.
     */
    onPending?: (rules: StoredRule[]) => void;
  } = {},
): Promise<CheckResult> {
  const evaluate = deps.evaluate ?? evaluateRule;
  const transitionAt = target.at;
  const { toStatusId, transitionId } = target;
  const invalidHere = listed.invalid.filter((i) => i.projectKey === projectKey);
  const candidates = listed.rules.filter(
    (r) => r.scope.toStatusId === toStatusId && (transitionId === undefined || r.scope.transitionId === transitionId),
  );
  const outcomes: Outcome[] = invalidHere.map((i) => ({
    ref: refOf(i), result: 'not_checked', reason: NOT_CHECKED_INVALID,
  }));
  let scoped = outcomes.map((o) => o.ref);
  hooks.onScoped?.(scoped);
  if (candidates.length === 0) return { outcomes, evaluated: false, approverAccountIds: [], approvals: [] };
  hooks.onPending?.(candidates);

  // 2. The stored issue, with explicit fields so existing-but-empty fields come back null.
  const ruleFieldIds = [...new Set(candidates.flatMap((r) => [...r.conditions, ...r.exceptions].map((c) => c.fieldId)))];
  const requestTypeField = candidates.some((r) => r.scope.issueTypeOrRequestType) ? await deps.getRequestTypeFieldId() : undefined;
  const wanted = [...new Set([...IDENTITY_FIELDS, ...ruleFieldIds, ...(requestTypeField ? [requestTypeField] : [])])];
  const issue = await deps.getIssue(key, wanted);
  const stored = issue.fields ?? {};
  const storedProject = str((stored.project as { key?: unknown } | undefined)?.key);
  const inScope = candidates.filter((r) => r.scope.projectKey === storedProject && inTypeScope(r, stored, requestTypeField));
  scoped = [...scoped, ...inScope.map(refOf)];
  hooks.onScoped?.(scoped);
  if (inScope.length === 0) return { outcomes, evaluated: false, approverAccountIds: [], approvals: [] };
  hooks.onPending?.(inScope);

  // 3. Fields: stored values, with transition-screen values overlaid ONLY for rule condition/exception fields.
  //    Identity (project, type, reporter, creator) always stays the stored value.
  const fields: Record<string, unknown> = { ...stored };
  const unreadable = new Set<string>();
  const modified = target.modifiedFields;
  const overlayIds = new Set(inScope.flatMap((r) => [...r.conditions, ...r.exceptions].map((c) => c.fieldId)));
  for (const id of overlayIds) {
    if (IDENTITY_FIELDS.includes(id) || id === requestTypeField || !has(modified, id)) continue;
    const v = resolveModified(modified![id], stored[id]);
    if (v === UNREADABLE) {
      unreadable.add(id);
      fields[id] = null;
    } else fields[id] = v;
  }
  for (const id of IDENTITY_FIELDS) fields[id] = stored[id];

  const safeEval = (rule: StoredRule, ev: Evidence): EvalResult | Error => {
    try {
      return evaluate(rule, ev);
    } catch (e) {
      return e instanceof Error ? e : new Error(String(e));
    }
  };
  const results = new Map<StoredRule, Outcome>();
  const set = (rule: StoredRule, o: Omit<Outcome, 'ref' | 'rule' | 'fieldValues'>) =>
    results.set(rule, { ref: refOf(rule), rule, fieldValues: usedFieldValues(rule, fields), ...o });
  const fromEval = (rule: StoredRule, r: EvalResult | Error) => {
    if (r instanceof Error) {
      console.warn(`validator: rule ${rule.id} not checked (${errorClass(r)})`); // the class stays in the logs, not the audit
      return set(rule, { result: 'not_checked', reason: NOT_CHECKED_INTERNAL });
    }
    if (r.result === 'indeterminate') {
      const cond = rule.conditions.find((c) => c.fieldName === r.missing && unreadable.has(c.fieldId));
      const kind: MessageKind = cond ? 'unreadable' : /is not a number$/.test(r.reason) ? 'nan' : 'empty';
      const reason = cond ? `${cond.fieldName} has a value Rulebook can't read` : r.reason;
      return set(rule, { result: 'indeterminate', reason, kind, missing: r.missing });
    }
    // A blocking rule whose exception can't be read: the exception can't be ruled out, so can't check.
    // Only a block can be turned around by an exception; a pass or not_applicable stands.
    const exc = r.result === 'block' ? rule.exceptions.find((c) => unreadable.has(c.fieldId)) : undefined;
    if (exc) {
      return set(rule, { result: 'indeterminate', reason: `${exc.fieldName} has a value Rulebook can't read`, kind: 'unreadable', missing: exc.fieldName });
    }
    return set(rule, { result: r.result, reason: r.reason, missing: r.missing, kind: r.result === 'block' ? 'block' : undefined });
  };

  // 4. Field-only pass (no approvals): not_applicable and indeterminate don't depend on approvals, so those
  //    rules never need the history and can't be refused for history-related causes.
  const needEvidence: StoredRule[] = [];
  for (const rule of inScope) {
    const absent = rule.conditions.find((c) => !has(stored, c.fieldId));
    if (absent) {
      set(rule, { result: 'not_checked', reason: `Field ${absent.fieldName} was not found on this issue.` });
      continue;
    }
    const pre = safeEval(rule, { fields, approvals: [], requesterAccountId: '', transitionAt });
    if (pre instanceof Error || pre.result === 'not_applicable' || pre.result === 'indeterminate') fromEval(rule, pre);
    else needEvidence.push(rule);
  }

  // 5. Evidence for the rest.
  let evidence: BuiltEvidence | undefined;
  if (needEvidence.length) {
    hooks.onPending?.(needEvidence);
    let cause: string | undefined;
    const [h, j] = await Promise.allSettled([deps.getTransitionsHistory(key), deps.getApprovals(key)]);
    if ((h.status === 'rejected' && isTruncated(h.reason)) || (j.status === 'rejected' && isTruncated(j.reason))) {
      cause = h.status === 'rejected' && isTruncated(h.reason) ? 'the issue history is too long' : 'too many approvers';
    } else if (h.status === 'rejected') throw h.reason;
    else if (j.status === 'rejected') throw j.reason;
    if (!cause && h.status === 'fulfilled' && j.status === 'fulfilled') {
      const history = h.value;
      const jsm = j.value;
      const approvers = new Set<string>();
      if (jsm.present) {
        for (const a of jsm.entries) if (a.decision !== 'pending' && a.accountId) approvers.add(a.accountId);
      } else {
        for (const e of history) if (lc(e.toName) === 'approved' && e.accountId) approvers.add(e.accountId);
      }
      if (approvers.size > MAX_APPROVERS) cause = 'too many approvers';
      else {
        const ids = [...approvers];
        const groups = await Promise.all(ids.map((id) => deps.getUserGroups(id)));
        const groupsByUser = Object.fromEntries(ids.map((id, i) => [id, groups[i]]));
        evidence = buildEvidence({ ...issue, fields }, history, jsm, groupsByUser, { toStatusId, at: transitionAt });
        for (const rule of needEvidence) fromEval(rule, safeEval(rule, evidence));
      }
    }
    if (cause) {
      for (const rule of needEvidence) set(rule, { result: 'indeterminate', reason: `Can't be checked: ${cause}.`, kind: 'cause', cause });
    }
  }

  const approverAccountIds = evidence
    ? [...new Set(evidence.approvals.filter((a) => a.decision === 'approved' && !a.late).map((a) => a.accountId))]
    : [];
  const approvals = evidence ? latestApprovals(evidence.approvals) : [];
  return { outcomes: [...outcomes, ...inScope.map((r) => results.get(r)!)], evaluated: true, approverAccountIds, approvals };
}

export async function validateTransition(payload: ValidatorPayload, deps: ValidatorDeps): Promise<ValidatorResult> {
  const key = str(payload?.issue?.key);
  const dash = key.lastIndexOf('-');
  if (!key || dash < 1) return { result: true }; // nothing to check or log against
  const started = Date.now();
  const transitionAt = deps.now().toISOString();
  const actorAccountId = payload.user?.accountId || undefined;
  const timeoutMs = deps.timeoutMs ?? VALIDATOR_TIMEOUT_MS;
  const logMs = deps.logTimeoutMs ?? FAIL_OPEN_LOG_MS;
  const state = { storeRead: false, scoped: [] as RuleRef[], invalid: [] as RuleRef[], pending: [] as StoredRule[] };
  const msgCtx: MessageCtx = { actor: actorAccountId, views: new Map() };

  const decision = (o: { ref?: RuleRef; result: Outcome['result']; reason: string; ev?: DecisionEvidence }): Decision => ({
    issueKey: key,
    policyId: o.ref?.policyId || undefined,
    ruleId: o.ref?.id,
    ruleVersion: o.ref?.version,
    policyVersion: o.ref?.version,
    result: o.result,
    reason: o.reason,
    evidence: o.ev ?? { timestamps: { transitionAt } },
    actorAccountId,
    at: transitionAt,
  });

  /** Time left before the Forge runtime kills the function (a small margin kept for the return). */
  const runtimeLeft = () => FORGE_RUNTIME_MS - 500 - (Date.now() - started);

  /**
   * Best-effort decision writes, after the result is decided: a write that throws is logged and skipped; once
   * `budgetMs` has passed no further write starts (a stalled write that wakes up later writes nothing more).
   */
  const writeAll = async (ds: Decision[], budgetMs: number): Promise<void> => {
    if (ds.length === 0) return;
    const w = { stop: false };
    try {
      await race(
        (async () => {
          for (const d of ds) {
            if (w.stop) return;
            try {
              await deps.repo.logDecision(d);
            } catch (err) {
              console.error(`validator: decision log failed (${errorClass(err)})`);
            }
          }
        })(),
        Math.max(0, budgetMs),
        () => { w.stop = true; },
      );
    } catch {
      console.error('validator: decision log stopped by the time guard');
    }
  };

  // Every platform call goes through `platform`: whatever it throws is a platform failure (not our code), whatever
  // its class (PlatformError, Forge fetch errors, network errors, malformed answers).
  const platformErrors = new WeakSet<object>();
  const tag = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
    try {
      return await f(...a);
    } catch (e) {
      const err = e !== null && typeof e === 'object' ? e : new Error(String(e));
      platformErrors.add(err);
      throw err;
    }
  };
  const platform: CheckDeps = {
    getIssue: tag(deps.getIssue),
    getTransitionsHistory: tag(deps.getTransitionsHistory),
    getApprovals: tag(deps.getApprovals),
    getUserGroups: tag(deps.getUserGroups),
    getRequestTypeFieldId: tag(deps.getRequestTypeFieldId),
    evaluate: deps.evaluate,
  };
  const isPlatformFailure = (e: unknown) =>
    (e !== null && typeof e === 'object' && platformErrors.has(e)) ||
    e instanceof ValidatorTimeoutError ||
    (e instanceof Error && PLATFORM_ERROR_NAMES.has(e.name));

  /** The decided result: `refusing` is the first refusing outcome (none = allow) and how many more refuse. */
  type Computed = { refusing?: Outcome; more: number; decisions: Decision[] };
  const allow = (decisions: Decision[] = []): Computed => ({ more: 0, decisions });

  const run = async (): Promise<Computed> => {
    // 1. Scope from the store and the payload, before any Jira call. The key prefix is the project key;
    //    it is confirmed against the stored issue in checkIssueAgainstRules.
    const projectKey = key.slice(0, dash);
    state.storeRead = true;
    await deps.prepare?.();
    const listed = await deps.repo.listActiveRulesForProject(projectKey);
    state.storeRead = false;
    const invalidHere = listed.invalid.filter((i) => i.projectKey === projectKey);
    state.invalid = invalidHere.map(refOf);
    if (listed.rules.length === 0 && invalidHere.length === 0) return allow();
    const toStatusId = str(payload.transition?.to?.id);
    if (!toStatusId) return allow([decision({ result: 'not_checked', reason: "Couldn't match the transition." })]);
    const tid = payload.transition?.id;
    const transitionId = tid === undefined || tid === null || tid === '' ? undefined : String(tid);

    // 2-5. Match and evaluate (shared with the Rovo check-policy dry run).
    const checked = await checkIssueAgainstRules(
      key, projectKey, listed, { toStatusId, transitionId, modifiedFields: payload.modifiedFields, at: transitionAt }, platform,
      { onScoped: (refs) => { state.scoped = refs; }, onPending: (rules) => { state.pending = rules; } },
    );
    if (!checked.evaluated) return allow(checked.outcomes.map((o) => decision({ ref: o.ref, result: o.result, reason: o.reason })));

    // 6. Decide (first refusing rule, in listing order, gives the message), then the decision rows to write.
    const ordered = checked.outcomes;
    const refusing = ordered.filter((o) => o.result === 'block' || o.result === 'indeterminate');
    const { approverAccountIds, approvals } = checked;
    const decisions = ordered
      .filter((o) => o.result !== 'not_applicable')
      .map((o) => decision({
        ref: o.ref, result: o.result, reason: o.reason,
        ev: {
          fieldValues: o.fieldValues ?? {}, approverAccountIds, timestamps: { transitionAt },
          ...(o.rule && approvals.length ? { approvals: approvalsFor(o.rule, approvals) } : {}),
        },
      }));
    return { refusing: refusing[0], more: Math.max(0, refusing.length - 1), decisions };
  };

  let computed: Computed;
  try {
    computed = await race(run(), timeoutMs, () => {});
  } catch (e) {
    const cls = errorClass(e);
    const budget = Math.max(0, Math.min(logMs, runtimeLeft()));

    // After rules for this transition are known, a platform failure or the time guard refuses (M1).
    if (state.pending.length && isPlatformFailure(e)) {
      const rules = state.pending;
      const pendingIds = new Set(rules.map((r) => r.id));
      const reason = NOT_CHECKED_PLATFORM;
      const fallback = `Rulebook: ${HIDDEN_POLICY} v${rules[0].version} §? ${RETRY_TAIL}`;
      const [errorMessage] = await Promise.all([
        within(headFor(rules[0], deps, msgCtx).then((h) => `${h} ${RETRY_TAIL}`), budget, fallback),
        writeAll([
          ...state.invalid.filter((r) => !pendingIds.has(r.id))
            .map((ref) => decision({ ref, result: 'not_checked', reason: NOT_CHECKED_INVALID })),
          ...rules.map((r) => decision({ ref: refOf(r), result: 'indeterminate', reason })),
        ], budget),
      ]);
      console.warn(`validator: refused ${key}, can't check right now (${cls})`);
      return { result: false, errorMessage };
    }

    // The first store read failed outside our code (platform, Forge SQL, throttle, time guard): refuse (M1(c)).
    if (state.storeRead && isStoreFailure(e)) {
      await writeAll([decision({ result: 'indeterminate', reason: NOT_CHECKED_STORE })], budget);
      console.warn(`validator: refused ${key}, can't read the rules right now (${cls})`);
      return { result: false, errorMessage: STORE_RETRY_MESSAGE };
    }

    // Our own code errors: fail open.
    const reason = NOT_CHECKED_INTERNAL;
    const targets: (RuleRef | undefined)[] = state.scoped.length ? state.scoped : [undefined];
    await writeAll(targets.map((ref) => decision({ ref, result: 'not_checked', reason })), budget);
    console.warn(`validator: failed open on ${key} (${cls})`);
    return { result: true };
  }

  // The result is decided; neither the message's reads nor the writes can change it. Both get what is left of the
  // time guard, at least the log budget, never past the Forge runtime limit.
  const budget = () => Math.max(0, Math.min(Math.max(timeoutMs - (Date.now() - started), logMs), runtimeLeft()));
  const { refusing, more } = computed;
  const [head] = await Promise.all([
    refusing ? within(headFor(refusing.rule!, deps, msgCtx), budget(), `Rulebook: ${HIDDEN_POLICY} v${refusing.rule!.version} §?`) : undefined,
    writeAll(computed.decisions, budget()),
  ]);
  return refusing ? { result: false, errorMessage: messageFor(refusing, deps, head!, more) } : { result: true };
}
