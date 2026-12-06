import { describeConditions, evaluateRule, type EvalResult } from '../domain/evaluate';
import { buildEvidence, type BuiltEvidence } from '../domain/evidence';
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
 * Fails OPEN (allows, logs `not_checked`) on everything else it can't check: other platform errors, store
 * errors, an invalid rule row (that rule only), an evaluator throw (that rule only), the time guard, a rule
 * field that doesn't exist on the issue (configuration), a payload without a destination status.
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
  now: () => Date;
  /** Relative Jira URL of the Rulebook global page, or undefined when it can't be built. */
  homeUrl?: () => string | undefined;
  /** Called before anything touches the store (ensureSchema in production). */
  prepare?: () => Promise<void>;
  evaluate?: (rule: Rule, ev: Evidence) => EvalResult;
  timeoutMs?: number;
  /** Upper bound for the fail-open decision writes after a failure or timeout. */
  logTimeoutMs?: number;
};

/** Below the Forge function runtime limit (25 s), so the validator answers before the platform kills it. */
export const VALIDATOR_TIMEOUT_MS = 20_000;
export const FORGE_RUNTIME_MS = 25_000;
export const FAIL_OPEN_LOG_MS = 3_000;
export const MAX_APPROVERS = 20;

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

function inTypeScope(rule: Rule, stored: Record<string, unknown>, requestTypeField?: string): boolean {
  const wanted = rule.scope.issueTypeOrRequestType;
  if (!wanted) return true;
  const issueType = (stored.issuetype as { name?: unknown } | undefined)?.name;
  const rt = requestTypeField ? (stored[requestTypeField] as { requestType?: { name?: unknown } } | undefined)?.requestType?.name : undefined;
  return [issueType, rt].some((n) => typeof n === 'string' && lc(n) === lc(wanted));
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

async function messageFor(o: Outcome, deps: ValidatorDeps, more: number): Promise<string> {
  const rule = o.rule!;
  const [policy, version] = await Promise.all([deps.repo.getPolicy(rule.policyId), deps.repo.getVersion(rule.policyId, rule.version)]);
  const idx = (version?.sentences ?? []).findIndex((s) => isObj(s) && s.id === rule.sentenceIds[0]);
  const head = `Rulebook: ${policy?.title ?? 'Rulebook policy'} v${rule.version} §${idx >= 0 ? idx + 1 : '?'}`;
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
      const cond = describeConditions(rule) || 'every issue';
      const missing = (o.missing ?? o.reason).replace(/\.$/, '');
      let home: string | undefined;
      try {
        home = deps.homeUrl?.();
      } catch {
        home = undefined;
      }
      return (
        `${head} requires ${rule.requirement.group} approval before ${rule.scope.transitionName} for ${cond}. ${missing}.` +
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
  hooks: { onScoped?: (refs: RuleRef[]) => void } = {},
): Promise<CheckResult> {
  const evaluate = deps.evaluate ?? evaluateRule;
  const transitionAt = target.at;
  const { toStatusId, transitionId } = target;
  const invalidHere = listed.invalid.filter((i) => i.projectKey === projectKey);
  const candidates = listed.rules.filter(
    (r) => r.scope.toStatusId === toStatusId && (transitionId === undefined || r.scope.transitionId === transitionId),
  );
  const outcomes: Outcome[] = invalidHere.map((i) => ({
    ref: refOf(i), result: 'not_checked', reason: "Couldn't check: rule data is invalid.",
  }));
  let scoped = outcomes.map((o) => o.ref);
  hooks.onScoped?.(scoped);
  if (candidates.length === 0) return { outcomes, evaluated: false, approverAccountIds: [], approvals: [] };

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
    if (r instanceof Error) return set(rule, { result: 'not_checked', reason: `Couldn't check: ${errorClass(r)}.` });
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
  const state = { abandoned: false, scoped: [] as RuleRef[] };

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
  /** Real decision writes: stop as soon as the time guard has fired (its not_checked rows take over). */
  const write = async (ds: Decision[]) => {
    for (const d of ds) {
      if (state.abandoned) return;
      await deps.repo.logDecision(d);
    }
  };

  const run = async (): Promise<ValidatorResult> => {
    await deps.prepare?.();

    // 1. Scope from the store and the payload, before any Jira call. The key prefix is the project key;
    //    it is confirmed against the stored issue in checkIssueAgainstRules.
    const projectKey = key.slice(0, dash);
    const listed = await deps.repo.listActiveRulesForProject(projectKey);
    const invalidHere = listed.invalid.filter((i) => i.projectKey === projectKey);
    if (listed.rules.length === 0 && invalidHere.length === 0) return { result: true };
    const toStatusId = str(payload.transition?.to?.id);
    if (!toStatusId) {
      await write([decision({ result: 'not_checked', reason: "Couldn't match the transition." })]);
      return { result: true };
    }
    const tid = payload.transition?.id;
    const transitionId = tid === undefined || tid === null || tid === '' ? undefined : String(tid);

    // 2-5. Match and evaluate (shared with the Rovo check-policy dry run).
    const checked = await checkIssueAgainstRules(
      key, projectKey, listed, { toStatusId, transitionId, modifiedFields: payload.modifiedFields, at: transitionAt }, deps,
      { onScoped: (refs) => { state.scoped = refs; } },
    );
    if (!checked.evaluated) {
      await write(checked.outcomes.map((o) => decision({ ref: o.ref, result: o.result, reason: o.reason })));
      return { result: true };
    }

    // 6. Message (first refusing rule, in listing order), then the decision log.
    const ordered = checked.outcomes;
    const refusing = ordered.filter((o) => o.result === 'block' || o.result === 'indeterminate');
    const errorMessage = refusing.length ? await messageFor(refusing[0], deps, refusing.length - 1) : undefined;
    const { approverAccountIds, approvals } = checked;
    await write(
      ordered
        .filter((o) => o.result !== 'not_applicable')
        .map((o) => decision({
          ref: o.ref, result: o.result, reason: o.reason,
          ev: {
            fieldValues: o.fieldValues ?? {}, approverAccountIds, timestamps: { transitionAt },
            ...(o.rule && approvals.length ? { approvals: approvalsFor(o.rule, approvals) } : {}),
          },
        })),
    );
    if (state.abandoned) throw new ValidatorTimeoutError();
    return errorMessage ? { result: false, errorMessage } : { result: true };
  };

  try {
    return await race(run(), deps.timeoutMs ?? VALIDATOR_TIMEOUT_MS, () => {
      state.abandoned = true;
    });
  } catch (e) {
    state.abandoned = true;
    const reason = `Couldn't check: ${errorClass(e)}.`;
    const targets: (RuleRef | undefined)[] = state.scoped.length ? state.scoped : [undefined];
    const budget = Math.max(0, Math.min(deps.logTimeoutMs ?? FAIL_OPEN_LOG_MS, FORGE_RUNTIME_MS - (Date.now() - started)));
    try {
      await race(
        (async () => {
          for (const ref of targets) await deps.repo.logDecision(decision({ ref, result: 'not_checked', reason }));
        })(),
        budget,
        () => {},
      );
    } catch (logErr) {
      console.error(`validator: decision log failed (${errorClass(logErr)})`);
    }
    console.warn(`validator: failed open on ${key} (${reason})`);
    return { result: true };
  }
}
