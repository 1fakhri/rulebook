import { describeConditions, evaluateRule, type EvalResult } from '../domain/evaluate';
import { buildEvidence, type BuiltEvidence } from '../domain/evidence';
import type { Evidence, Rule } from '../domain/rules';
import type { HistoryEntry, JiraIssue } from '../platform/jira';
import type { JsmApprovals } from '../platform/jsm';
import type { Decision, DecisionEvidence, Repo, StoredRule } from '../store/repo';

/**
 * Forge `jira:workflowValidator` (function) handler: the first enforcement point.
 *
 * Returns `{result:false, errorMessage}` to refuse the transition, `{result:true}` to let it through.
 * Fails OPEN on anything it can't check (platform errors, truncated history, store errors, evaluator throws,
 * timeouts, too many approvers, a rule field that doesn't exist on the issue) and logs `not_checked`.
 * Fails CLOSED (refuses) when a rule field exists but is empty: missing data must not pass silently.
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
  getIssue(key: string): Promise<JiraIssue>;
  getTransitionsHistory(key: string): Promise<HistoryEntry[]>;
  getApprovals(key: string): Promise<JsmApprovals>;
  getUserGroups(accountId: string): Promise<string[]>;
  /** Fallback when the payload has no transition id: ids of the issue's transitions into this status. */
  getTransitionIdsTo(key: string, toStatusId: string): Promise<string[]>;
  now: () => Date;
  /** Relative Jira URL of the Rulebook global page, or undefined when it can't be built. */
  homeUrl?: () => string | undefined;
  /** Called before anything touches the store (ensureSchema in production). */
  prepare?: () => Promise<void>;
  evaluate?: (rule: Rule, ev: Evidence) => EvalResult;
  timeoutMs?: number;
};

/** Below the Forge function runtime limit (25 s), so the validator answers before the platform kills it. */
export const VALIDATOR_TIMEOUT_MS = 20_000;
export const MAX_APPROVERS = 20;

export class ValidatorTimeoutError extends Error {
  constructor() {
    super('validator timed out');
    this.name = 'ValidatorTimeoutError';
  }
}

/** Fail-open signal for a whole check (logged as not_checked with this exact reason). */
class NotChecked extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = 'NotChecked';
  }
}

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const lc = (s: string) => s.trim().toLowerCase();

function errorClass(e: unknown): string {
  if (!(e instanceof Error)) return 'UnknownError';
  if (e.name && e.name !== 'Error') return e.name;
  return e.constructor?.name || 'Error';
}

/** JSM request type name, if the issue carries one (the Request Type custom field holds {requestType:{name}}). */
function requestTypeName(fields: Record<string, unknown>): string | undefined {
  for (const v of Object.values(fields)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const rt = (v as { requestType?: { name?: unknown } }).requestType;
      if (rt && typeof rt.name === 'string') return rt.name;
    }
  }
  return undefined;
}

function inTypeScope(rule: Rule, fields: Record<string, unknown>): boolean {
  const wanted = rule.scope.issueTypeOrRequestType;
  if (!wanted) return true;
  const issueType = (fields.issuetype as { name?: unknown } | undefined)?.name;
  const names = [typeof issueType === 'string' ? issueType : undefined, requestTypeName(fields)];
  return names.some((n) => n !== undefined && lc(n) === lc(wanted));
}

/** Compact a Jira field value for the decision log: option/user objects become their scalar. */
function compact(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(compact);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    for (const k of ['value', 'name', 'accountId', 'key', 'id']) if (o[k] !== undefined && o[k] !== null) return o[k];
    const s = JSON.stringify(v);
    return s.length > 200 ? s.slice(0, 200) : v;
  }
  return v;
}

function usedFieldValues(rule: Rule, fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of [...rule.conditions, ...rule.exceptions]) {
    if (Object.prototype.hasOwnProperty.call(fields, c.fieldId)) out[c.fieldId] = compact(fields[c.fieldId]);
  }
  return out;
}

type Outcome = {
  rule: StoredRule;
  result: EvalResult['result'] | 'not_checked';
  reason: string;
  missing?: string;
  fieldValues?: Record<string, unknown>;
};

async function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new ValidatorTimeoutError());
    }, ms);
  });
  try {
    return await Promise.race([p, t]);
  } finally {
    clearTimeout(timer);
  }
}

async function sectionOf(repo: Repo, rule: Rule): Promise<{ title: string; section: string }> {
  const [policy, version] = await Promise.all([repo.getPolicy(rule.policyId), repo.getVersion(rule.policyId, rule.version)]);
  const idx = (version?.sentences ?? []).findIndex(
    (s) => !!s && typeof s === 'object' && (s as { id?: unknown }).id === rule.sentenceIds[0],
  );
  return { title: policy?.title ?? 'Rulebook policy', section: idx >= 0 ? String(idx + 1) : '?' };
}

async function messageFor(o: Outcome, deps: ValidatorDeps): Promise<string> {
  const { rule } = o;
  const { title, section } = await sectionOf(deps.repo, rule);
  const head = `Rulebook: ${title} v${rule.version} §${section}`;
  if (o.result === 'indeterminate') {
    const field = o.missing ?? 'a required field';
    return /is not a number$/.test(o.reason)
      ? `${head} can't be checked because ${field} is not a number. Fix it and retry.`
      : `${head} can't be checked because ${field} is empty. Fill it in and retry.`;
  }
  const cond = describeConditions(rule) || 'every issue';
  const missing = (o.missing ?? o.reason).replace(/\.$/, '');
  let msg = `${head} requires ${rule.requirement.group} approval before ${rule.scope.transitionName} for ${cond}. ${missing}.`;
  let home: string | undefined;
  try {
    home = deps.homeUrl?.();
  } catch {
    home = undefined;
  }
  if (home) msg += ` View rule → ${home}#rule=${rule.id}`;
  return msg;
}

export async function validateTransition(payload: ValidatorPayload, deps: ValidatorDeps): Promise<ValidatorResult> {
  const key = str(payload?.issue?.key);
  if (!key) return { result: true }; // nothing to check or log against
  const transitionAt = deps.now().toISOString();
  const actorAccountId = payload.user?.accountId || undefined;
  const evaluate = deps.evaluate ?? evaluateRule;
  let inScope: StoredRule[] = [];
  let abandoned = false;

  const decision = (o: Pick<Outcome, 'result' | 'reason'> & { rule?: StoredRule; ev?: DecisionEvidence }): Decision => ({
    issueKey: key,
    policyId: o.rule?.policyId,
    ruleId: o.rule?.id,
    ruleVersion: o.rule?.version,
    policyVersion: o.rule?.version,
    result: o.result,
    reason: o.reason,
    evidence: o.ev ?? { timestamps: { transitionAt } },
    actorAccountId,
    at: transitionAt,
  });

  const run = async (): Promise<ValidatorResult> => {
    await deps.prepare?.();
    const issue = await deps.getIssue(key);
    const fields: Record<string, unknown> = { ...issue.fields, ...(payload.modifiedFields ?? {}) };
    const projectKey = str((fields.project as { key?: unknown } | undefined)?.key);
    const toStatusId = str(payload.transition?.to?.id);

    const candidates = projectKey ? await deps.repo.listActiveRulesForProject(projectKey) : [];
    const typed = candidates.filter((r) => inTypeScope(r, fields));
    if (typed.length === 0) return { result: true };
    const transitionIds =
      payload.transition?.id !== undefined && payload.transition.id !== null
        ? [String(payload.transition.id)]
        : toStatusId
          ? await deps.getTransitionIdsTo(key, toStatusId)
          : [];
    inScope = typed.filter((r) => transitionIds.includes(r.scope.transitionId));
    if (inScope.length === 0) return { result: true };

    // A condition field that doesn't exist on this issue: fail open for that rule.
    const outcomes: Outcome[] = [];
    const checkable: StoredRule[] = [];
    for (const rule of inScope) {
      const absent = rule.conditions.find((c) => !Object.prototype.hasOwnProperty.call(fields, c.fieldId));
      if (absent) {
        outcomes.push({ rule, result: 'not_checked', reason: `Field ${absent.fieldName} was not found on this issue.`, fieldValues: usedFieldValues(rule, fields) });
      } else checkable.push(rule);
    }

    let evidence: BuiltEvidence | undefined;
    if (checkable.length) {
      const [history, jsm] = await Promise.all([deps.getTransitionsHistory(key), deps.getApprovals(key)]);
      const approvers = new Set<string>();
      if (jsm.present) for (const a of jsm.entries) if (a.decision !== 'pending' && a.accountId) approvers.add(a.accountId);
      if (!jsm.present) for (const h of history) if (lc(h.toName) === 'approved' && h.accountId) approvers.add(h.accountId);
      if (approvers.size > MAX_APPROVERS) throw new NotChecked('Too many approvers to check.');
      const ids = [...approvers];
      const groups = await Promise.all(ids.map((id) => deps.getUserGroups(id)));
      const groupsByUser = Object.fromEntries(ids.map((id, i) => [id, groups[i]]));
      evidence = buildEvidence({ ...issue, fields }, history, jsm, groupsByUser, { toStatusId, at: transitionAt });
      for (const rule of checkable) {
        const r = evaluate(rule, evidence);
        outcomes.push({ rule, result: r.result, reason: r.reason, missing: r.missing, fieldValues: usedFieldValues(rule, fields) });
      }
    }
    // Keep the rule listing order for the message.
    outcomes.sort((a, b) => inScope.indexOf(a.rule) - inScope.indexOf(b.rule));

    const approverAccountIds = evidence
      ? [...new Set(evidence.approvals.filter((a) => a.decision === 'approved' && !a.late).map((a) => a.accountId))]
      : [];
    const refusing = outcomes.filter((o) => o.result === 'block' || o.result === 'indeterminate');
    let errorMessage: string | undefined;
    if (refusing.length) {
      errorMessage = await messageFor(refusing[0], deps);
      if (refusing.length > 1) errorMessage += ` (and ${refusing.length - 1} more)`;
    }
    if (abandoned) throw new ValidatorTimeoutError();
    for (const o of outcomes) {
      if (o.result === 'not_applicable') continue;
      await deps.repo.logDecision(
        decision({ ...o, ev: { fieldValues: o.fieldValues ?? {}, approverAccountIds, timestamps: { transitionAt } } }),
      );
    }
    return errorMessage ? { result: false, errorMessage } : { result: true };
  };

  try {
    return await withTimeout(run(), deps.timeoutMs ?? VALIDATOR_TIMEOUT_MS, () => {
      abandoned = true;
    });
  } catch (e) {
    const reason = e instanceof NotChecked ? e.reason : `Couldn't check: ${errorClass(e)}.`;
    try {
      const targets: (StoredRule | undefined)[] = inScope.length ? inScope : [undefined];
      for (const rule of targets) await deps.repo.logDecision(decision({ rule, result: 'not_checked', reason }));
    } catch (logErr) {
      console.error(`validator: decision log failed (${errorClass(logErr)})`);
    }
    console.warn(`validator: failed open on ${key} (${reason})`);
    return { result: true };
  }
}
