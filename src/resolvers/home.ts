import type { Condition, Rule } from '../domain/rules';
import { PlatformError } from '../platform/http';
import type { ApprovalRequestMark, IssueTypeInfo, UserInfo } from '../platform/jira';
import type { Outcome } from '../validator/governedTransition';
import {
  HIDDEN_POLICY, ISSUE_KEY, RovoInputError, governingOutcomes, hiddenReason, issueKeyOf, issueProjectOf, policyCiter, type Citation, type Input,
  type RovoDeps,
} from '../rovo/actions';
import { AuthzError, callerFrom, isConsentError } from '../security/authz';
import { adminProjects, enforcementOf } from './enforcement';
import { LimitError, REFUSED, charged } from '../security/limits';
import { storeWarmingRefusal } from '../store/warming';
import {
  MAX_DECISIONS_LIMIT, MAX_POLICIES_LISTED, cutoffIso, windowStartIso, type DecisionResult, type Policy, type PolicyVersion, type StoredDecision, type StoredRule,
} from '../store/repo';
import type { Result } from './editorTypes';
import type {
  ActivityCounts, ApprovalView, CheckView, CitationView, DecisionPage, DecisionResultView, DecisionView, FieldValueView, GovernedRuleView, IssueGovernance,
  PrecheckView, PolicyActivity, PolicyList, PolicyRow, PolicyRuleView, PolicyRules, RequestApprovalResult, RuleFocus, RuleWordsView,
} from './homeTypes';

/**
 * Resolvers of the Jira issue panel ("which policy version governed this request, and what did Rulebook decide, on
 * what evidence?") and the Rulebook home (Policies, Decisions).
 *
 * Identity is `req.context.accountId` only (callerFrom); nothing in the payload is trusted. Every answer is filtered to
 * what the caller may see:
 * - an issue: assertCanViewIssue first, before any store read; its project comes from the stored issue (as the caller);
 * - a policy's title, sentence and decision reasons: only when the caller can view the policy page (policyCiter);
 *   otherwise "A Rulebook policy v<n> §<N>" and a neutral reason;
 * - audit rows: ONE JQL search as the caller per page of 50 (`key in (...)`); rows on issues they can't view are
 *   dropped and never returned.
 */

export type HomeDeps = RovoDeps & {
  /** Which of these keys the caller can view (one JQL search as the caller). */
  visibleIssueKeys(keys: string[]): Promise<Set<string>>;
  getMyDisplayName(): Promise<string>;
  /** Display names as the caller; missing accounts are absent. */
  getUserDisplayNames(accountIds: string[]): Promise<Record<string, string>>;
  /**
   * The same read with avatars (taste-3 ruling 2), when wired: used instead of getUserDisplayNames, never as well.
   */
  getUsers?(accountIds: string[]): Promise<Record<string, UserInfo>>;
  /**
   * visibleIssueKeys' own search, also returning each visible issue's type (taste-3 ruling 2), when wired: used instead
   * of visibleIssueKeys, never as well, so the caller's visibility check is the same one search.
   */
  visibleIssues?(keys: string[]): Promise<Map<string, IssueTypeInfo | null>>;
  recentApprovalRequests(issueKey: string): Promise<ApprovalRequestMark[]>;
  /** Posts the comment AS THE CALLER. */
  postApprovalRequest(issueKey: string, text: string, ruleId: string): Promise<void>;
};

/** A refusal whose message is safe to show as is. */
export class HomeInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HomeInputError';
  }
}

export const HISTORY_LIMIT = 20;
export const DECISION_PAGE = 50;
export const REQUEST_REPEAT_MS = 10 * 60_000;
export const NOT_BLOCKED_MESSAGE = "Rulebook hasn't refused a transition on this request, so no approval is needed.";
export const RULE_GONE_MESSAGE = 'The rule that refused this request is no longer in force.';
export const ALREADY_REQUESTED_MESSAGE = 'Approval was already requested on this request in the last 10 minutes.';
export const HIDDEN_POLICY_LOWER = 'a Rulebook policy';
export const HIDDEN_RULE_MESSAGE =
  "The rule that refused this request is on a policy page you can't view, so Rulebook can't ask for its approval for you. Ask the policy owner.";
export const CANT_COMMENT_MESSAGE = "You can't comment on this request, so Rulebook couldn't ask for approval. Ask someone who can.";

const ID = /^[A-Za-z0-9-]{1,64}$/;
const RESULTS: DecisionResult[] = ['pass', 'block', 'not_applicable', 'indeterminate', 'not_checked', 'override'];
/** How a result reads in a neutral (page-gated) reason: shared with check-policy (src/rovo/actions.ts). */
export { hiddenReason };
/** Most severe first: a check's result is its most severe decision. */
const SEVERITY: DecisionResult[] = ['block', 'indeterminate', 'not_checked', 'override', 'pass', 'not_applicable'];

// ---------------------------------------------------------------------------------------------------------------
// Shared view building

const NUMBER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

function valueText(v: unknown, fieldName: string): string {
  if (v === null || v === undefined || v === '') return 'empty';
  if (typeof v === 'number') return /\bamount\b/i.test(fieldName) ? `$${NUMBER.format(v)}` : NUMBER.format(v);
  if (typeof v === 'string' || typeof v === 'boolean') return String(v).slice(0, 200);
  if (Array.isArray(v)) return v.map((x) => valueText(x, fieldName)).join(', ').slice(0, 200);
  return JSON.stringify(v).slice(0, 80);
}

function citationView(rule: Pick<Rule, 'policyId' | 'version'>, c: Citation, pageId?: string): CitationView {
  return {
    policyId: rule.policyId, policy: c.policy, visible: c.visible, version: rule.version, n: c.n, sentence: c.sentence,
    ns: c.ns, sentences: c.sentences, ...(c.visible && pageId ? { pageId } : {}),
  };
}

const citeText = (c: Pick<CitationView, 'version' | 'ns'>) => `v${c.version} ${c.ns.map((n) => `§${n ?? '?'}`).join(' ')}`;

/** The rule's structure for THE rule sentence (UI: RuleSentence). Only for callers who can view its page. */
export function ruleWordsOf(r: Pick<Rule, 'conditions' | 'exceptions' | 'requirement' | 'scope'>): RuleWordsView {
  const cond = (c: Condition) => ({ fieldId: c.fieldId, fieldName: c.fieldName, op: c.op, value: c.value });
  return {
    conditions: r.conditions.map(cond),
    exceptions: r.exceptions.map(cond),
    requirement: { group: r.requirement.group, minCount: r.requirement.minCount },
    scope: { transitionName: r.scope.transitionName, ...(r.scope.issueTypeOrRequestType ? { issueTypeOrRequestType: r.scope.issueTypeOrRequestType } : {}) },
  };
}

export { outcomeClause } from '../domain/outcome';
import { outcomeClause } from '../domain/outcome';
import { HOST_PREFIX } from '../domain/ruleWords';

/**
 * The issue panel's pre-check, from the dry run (the validator's own matching and evaluation, nothing written):
 * "would be blocked: no Finance approval yet", "would pass: Finance approval found". Null for a rule the dry run
 * couldn't place (not checked).
 */
export function precheckClause(o: Pick<Outcome, 'result' | 'reason'>, rule: { requirement: { group: string; minCount: number } }): PrecheckView | null {
  const { group, minCount } = rule.requirement;
  const reason = (o.reason ?? '').trim().replace(/[.\s]+$/, '');
  if (o.result === 'block') {
    const parsed = /only (\d+) valid approval/.exec(reason);
    const valid = parsed ? Number(parsed[1]) : 0;
    return {
      verdict: 'block',
      text: valid === 0 ? `would be blocked: no ${group} approval yet` : `would be blocked: only ${valid} of ${minCount} ${group} approvals so far`,
    };
  }
  if (o.result === 'indeterminate') {
    // Field names keep their case: "Amount is empty", "Amount has a value Rulebook can't read".
    const why = reason.replace(/^Can't be checked: /i, '') || "Rulebook can't read a value the rule needs";
    return { verdict: 'block', text: `would be blocked: ${why}` };
  }
  if (o.result === 'pass') {
    return { verdict: 'pass', text: minCount === 1 ? `would pass: ${group} approval found` : `would pass: ${minCount} ${group} approvals found` };
  }
  if (o.result === 'not_applicable') {
    const cond = /condition "(.+)" is not met/.exec(reason);
    if (cond) return { verdict: 'pass', text: `would pass: the rule doesn't apply (“${cond[1]}” isn't true)` };
    const exc = /exception "(.+)"/.exec(reason);
    if (exc) return { verdict: 'pass', text: `would pass: the rule doesn't apply (the exception “${exc[1]}” matches)` };
    return { verdict: 'pass', text: "would pass: the rule doesn't apply" };
  }
  return null;
}

/**
 * Decision rows as the caller may see them: citations page-gated, reasons neutral when the page is hidden, approvals
 * (name, group, time) and the field values used. Rules are read from the store (any status: old decisions cite
 * retired versions); names come from the evidence, else one user lookup as the caller.
 */
async function decisionViews(
  deps: HomeDeps, rows: StoredDecision[], citer: ReturnType<typeof policyCiter>, types?: Map<string, IssueTypeInfo | null>,
): Promise<DecisionView[]> {
  // The rules of every policy on the page: one set query (security gate 2 M1(b)).
  const policyIds = [...new Set(rows.filter((d) => d.policyId && d.ruleId).map((d) => d.policyId!))];
  const allRules = policyIds.length ? await deps.repo.listRulesForPolicies(policyIds).catch(() => [] as StoredRule[]) : [];
  const ruleOf = async (d: StoredDecision): Promise<StoredRule | undefined> => {
    if (!d.policyId || !d.ruleId) return undefined;
    return allRules.find((r) => r.policyId === d.policyId && r.id === d.ruleId && (d.ruleVersion === undefined || r.version === d.ruleVersion));
  };
  const ids = new Set<string>();
  for (const d of rows) {
    if (d.actorAccountId) ids.add(d.actorAccountId);
    if (!d.evidence?.approvals) for (const a of d.evidence?.approverAccountIds ?? []) ids.add(a);
  }
  const users = ids.size ? await usersOf(deps, [...ids]) : {};
  const names: Record<string, string> = Object.fromEntries(Object.entries(users).map(([id, u]) => [id, u.displayName]));

  const out: DecisionView[] = [];
  for (const d of rows) {
    const rule = await ruleOf(d);
    let cite: CitationView | undefined;
    if (rule) {
      const c = await citer.cite(rule);
      const p = await citer.policy(rule.policyId);
      cite = citationView(rule, c, p.pageId);
    }
    // Rule details (transition, group, field names, the rule) come only with a visible citation: they are policy content.
    const shown = cite?.visible === true;
    let reason = outcomeClause(d, shown ? rule : undefined);
    if (cite && !cite.visible) reason = hiddenReason(d.result, citeText(cite));
    else if (!cite && d.policyId && !(await citer.policy(d.policyId)).visible) reason = hiddenReason(d.result);
    const fieldNames = new Map<string, string>();
    if (shown) for (const c of [...(rule?.conditions ?? []), ...(rule?.exceptions ?? [])] as Condition[]) fieldNames.set(c.fieldId, c.fieldName);
    const fieldValues: FieldValueView[] = Object.entries(d.evidence?.fieldValues ?? {})
      .slice(0, 10)
      .map(([id, v]) => {
        const name = fieldNames.get(id) ?? id;
        return { id, name, value: valueText(v, name) };
      });

    const group = shown ? rule?.requirement.group : undefined;
    const approvals: ApprovalView[] = d.evidence?.approvals
      ? d.evidence.approvals.slice(0, 20).map((a) => ({
          displayName: a.displayName || 'A Jira user',
          at: a.at,
          // group membership only with a visible policy: the group is policy content (review fix S6)
          ...(shown ? { inGroup: a.inGroup } : {}),
          ...(a.requester ? { requester: true as const } : a.inGroup && group ? { group } : {}),
        }))
      : (d.evidence?.approverAccountIds ?? []).slice(0, 20).map((id) => ({ displayName: names[id] ?? 'A Jira user' }));

    const issueType = types?.get(d.issueKey);
    const actorAvatar = d.actorAccountId ? users[d.actorAccountId]?.avatarUrl : undefined;
    out.push({
      id: d.id,
      issueKey: d.issueKey,
      ...(issueType ? { issueType } : {}),
      at: d.at,
      result: d.result,
      reason,
      ...(d.ruleId ? { ruleId: d.ruleId } : {}),
      ...(cite ? { cite } : {}),
      ...(rule && shown ? { transitionName: rule.scope.transitionName, group: rule.requirement.group, rule: ruleWordsOf(rule) } : {}),
      ...(d.actorAccountId && names[d.actorAccountId] ? { actor: names[d.actorAccountId], ...(actorAvatar ? { actorAvatar } : {}) } : {}),
      approvals,
      fieldValues,
    });
  }
  return out;
}

/** Names (and avatars, when wired) of these accounts as the caller; a failed read is no names, never an error. */
async function usersOf(deps: HomeDeps, ids: string[]): Promise<Record<string, UserInfo>> {
  if (deps.getUsers) return deps.getUsers(ids).catch(() => ({}));
  const names = await deps.getUserDisplayNames(ids).catch(() => ({}) as Record<string, string>);
  return Object.fromEntries(Object.entries(names).map(([id, displayName]) => [id, { displayName }]));
}

/**
 * Which of these keys the caller can view, with each one's type when visibleIssues is wired: THE visibility check
 * (one search as the caller per call), in either form. A key absent from the map is not visible.
 */
export async function seeIssues(deps: Pick<HomeDeps, 'visibleIssueKeys' | 'visibleIssues'>, keys: string[]): Promise<Map<string, IssueTypeInfo | null>> {
  if (deps.visibleIssues) return deps.visibleIssues(keys);
  return new Map([...(await deps.visibleIssueKeys(keys))].map((k) => [k, null]));
}

/** Decisions of one issue grouped by transition (same time), newest first; each check takes its most severe result. */
export function groupChecks(views: DecisionView[]): CheckView[] {
  const checks: CheckView[] = [];
  for (const v of views) {
    const last = checks[checks.length - 1];
    if (last && last.at === v.at) last.decisions.push(v);
    else checks.push({ at: v.at, result: v.result, decisions: [v] });
  }
  for (const c of checks) {
    c.result = SEVERITY.find((r) => c.decisions.some((d) => d.result === r)) ?? c.decisions[0].result;
    c.decisions.sort((a, b) => SEVERITY.indexOf(a.result) - SEVERITY.indexOf(b.result));
  }
  return checks;
}

/** The block of the issue's latest check, when its rule (same id and version) is still active in the project. */
async function blockingRule(deps: HomeDeps, rows: StoredDecision[], projectKey: string): Promise<StoredRule | null> {
  const latest = rows[0];
  if (!latest) return null;
  const block = rows.find((d) => d.at === latest.at && d.result === 'block' && d.ruleId);
  if (!block) return null;
  const { rules } = await deps.repo.listActiveRulesForProject(projectKey);
  return rules.find((r) => r.id === block.ruleId && (block.ruleVersion === undefined || r.version === block.ruleVersion)) ?? null;
}

// ---------------------------------------------------------------------------------------------------------------
// Issue panel

export async function getIssueGovernance(input: Input, context: unknown, deps: HomeDeps): Promise<IssueGovernance> {
  const caller = callerFrom(context as Record<string, any>);
  const issueKey = issueKeyOf(input);
  await deps.assertCanViewIssue(caller.accountId, issueKey);
  await deps.prepare?.();
  const projectKey = await issueProjectOf(deps, issueKey);
  const [listed, rows] = await Promise.all([
    deps.repo.listActiveRulesForProject(projectKey),
    deps.repo.listDecisions({ issueKey, limit: HISTORY_LIMIT }),
  ]);
  // The dry run reads the issue, its history, approvals and groups as the app: one 'panel' point per panel load (its
  // own kind, sized to panel traffic: security gate 2 L1). Over the limit the panel still answers from the store
  // (every project rule listed, no pre-check).
  let dry: Awaited<ReturnType<typeof governingOutcomes>>;
  try {
    const out = await deps.guarded({ user: caller.accountId }, 'panel', () =>
      governingOutcomes(deps, issueKey, projectKey, listed.rules, deps.now().toISOString()),
    );
    dry = out === REFUSED ? { outcomes: [], failed: 0, unchecked: listed.rules } : out;
  } catch (e) {
    if (!(e instanceof LimitError)) throw e;
    dry = { outcomes: [], failed: 0, unchecked: listed.rules };
  }
  const { outcomes, unchecked } = dry;
  const citer = policyCiter(deps);

  const governing: { rule: StoredRule; outcome?: Outcome }[] = [...outcomes.map((o) => ({ rule: o.rule!, outcome: o })), ...unchecked.map((rule) => ({ rule }))];
  const governedBy: GovernedRuleView[] = [];
  for (const { rule, outcome } of governing) {
    const c = await citer.cite(rule);
    const p = await citer.policy(rule.policyId);
    // The pre-check names the group and transition, so it is shown only with the rule (a page the caller can view).
    const pre = c.visible && outcome ? precheckClause(outcome, rule) : null;
    governedBy.push({
      ruleId: rule.id,
      cite: citationView(rule, c, p.pageId),
      minCount: rule.requirement.minCount,
      ...(c.visible ? { transitionName: rule.scope.transitionName, group: rule.requirement.group, rule: ruleWordsOf(rule) } : {}),
      ...(pre ? { precheck: pre } : {}),
    });
  }

  const checks = groupChecks(await decisionViews(deps, rows, citer));
  const blocking = await blockingRule(deps, rows, projectKey);
  const blockingShown = blocking ? (await citer.policy(blocking.policyId)).visible : false;
  return {
    issueKey,
    projectKey,
    governedBy,
    scopeUncertain: unchecked.length > 0,
    lastCheck: checks[0] ?? null,
    history: checks.slice(1),
    canRequestApproval: blocking !== null && blockingShown,
    ...(blocking && blockingShown ? { request: { group: blocking.requirement.group, transitionName: blocking.scope.transitionName } } : {}),
  };
}

/**
 * "Request <group> approval": ONE plain-text Jira comment as the caller, only while the issue's last check was
 * refused by a rule that is still active. A repeat within 10 minutes is refused: Rulebook's own earlier comment (marked
 * with an entity property) is looked for, and a store counter per issue and rule closes the race between two clicks.
 */
export async function requestApproval(input: Input, context: unknown, deps: HomeDeps): Promise<RequestApprovalResult> {
  const caller = callerFrom(context as Record<string, any>);
  const issueKey = issueKeyOf(input);
  await deps.assertCanViewIssue(caller.accountId, issueKey);
  await deps.prepare?.();
  const projectKey = await issueProjectOf(deps, issueKey);
  const rows = await deps.repo.listDecisions({ issueKey, limit: HISTORY_LIMIT });
  const latest = rows[0];
  if (!latest || !rows.some((d) => d.at === latest.at && d.result === 'block')) throw new HomeInputError(NOT_BLOCKED_MESSAGE);
  const rule = await blockingRule(deps, rows, projectKey);
  if (!rule) throw new HomeInputError(RULE_GONE_MESSAGE);
  // Only a caller who can view the rule's policy page may post its group and transition on the issue.
  const citer = policyCiter(deps);
  const c = await citer.cite(rule);
  if (!c.visible) throw new HomeInputError(HIDDEN_RULE_MESSAGE);

  // Reserve first (security gate 2 L2): the per-issue/rule guard, then one per-user 'read' point, both before the
  // app reads this issue's comments. A repeat refused by the guard never reaches Jira.
  const now = deps.now();
  const bucket = `approval-request:${issueKey}:${rule.id}`;
  const ws = windowStartIso(now, REQUEST_REPEAT_MS / 1000);
  if ((await deps.repo.reserveLimit(bucket, ws)) > 1) {
    await deps.repo.refundLimit(bucket, ws);
    throw new HomeInputError(ALREADY_REQUESTED_MESSAGE);
  }

  try {
    return await charged(deps.guarded, { user: caller.accountId }, 'read', async () => {
      const marks = await deps.recentApprovalRequests(issueKey);
      if (marks.some((m) => m.ruleId === rule.id && now.getTime() - Date.parse(m.created) < REQUEST_REPEAT_MS)) {
        throw new HomeInputError(ALREADY_REQUESTED_MESSAGE);
      }
      const name = await deps.getMyDisplayName();
      const { group } = rule.requirement;
      // Ruling: the comment never names the policy. Comment readers are issue viewers, not necessarily page viewers.
      const text =
        `${HOST_PREFIX} ${group} approval is needed before ${rule.scope.transitionName} ` +
        `(${HIDDEN_POLICY_LOWER} ${c.citation}). Requested by ${name}.`;
      await deps.postApprovalRequest(issueKey, text, rule.id);
      return { posted: true, message: `Asked for ${group} approval in a comment on ${issueKey}.` };
    });
  } catch (e) {
    // Nothing was posted: the guard goes back (a Rulebook comment found within 10 minutes keeps refusing on its own).
    await deps.repo.refundLimit(bucket, ws).catch(() => {});
    if (e instanceof PlatformError && (e.status === 401 || e.status === 403)) throw new HomeInputError(CANT_COMMENT_MESSAGE);
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Home: Policies

/** Can the caller view each policy's page? One asUser check per distinct page, in parallel, failures read as "no". */
async function viewablePolicies(deps: HomeDeps, policies: Policy[]): Promise<Policy[]> {
  const byPage = new Map<string, Promise<boolean>>();
  for (const p of policies) if (!byPage.has(p.pageId)) byPage.set(p.pageId, deps.canViewPage(p.pageId).catch(() => false));
  const ok = await Promise.all(policies.map((p) => byPage.get(p.pageId)!));
  return policies.filter((_, i) => ok[i]);
}

/** Days the Policies home's decision strip covers (taste-2 ruling 5). */
export const ACTIVITY_DAYS = 30;
/** Distinct requests checked for visibility per list at most: two searches of 100 as the caller. */
export const MAX_ACTIVITY_ISSUES = 200;
/** Requests per visibility search (platform/jira.ts MAX_VISIBILITY_KEYS). */
const VISIBILITY_BATCH = 100;
const DAY_MS = 86_400_000;

/** Which of these keys the caller can view: the Decisions view's filter (one search as the caller), per 100 keys. */
async function visibleIn(deps: HomeDeps, keys: string[]): Promise<Map<string, IssueTypeInfo | null>> {
  const batches: string[][] = [];
  for (let i = 0; i < keys.length; i += VISIBILITY_BATCH) batches.push(keys.slice(i, i + VISIBILITY_BATCH));
  const out = new Map<string, IssueTypeInfo | null>();
  for (const seen of await Promise.all(batches.map((b) => seeIssues(deps, b)))) for (const [k, t] of seen) out.set(k, t);
  return out;
}

/** Distinct issue keys of these rows, newest first (rows come newest first); keys that aren't issue keys never count. */
const keysOf = (rows: { issueKey: string }[]) => [...new Set(rows.map((d) => d.issueKey).filter((k) => ISSUE_KEY.test(k)))];

const noActivity = (): ActivityCounts => ({ blocked: 0, passed: 0, notChecked: 0 });
const activityKind = (r: DecisionResult): keyof ActivityCounts | null =>
  r === 'block' ? 'blocked' : r === 'pass' ? 'passed' : r === 'not_checked' || r === 'indeterminate' ? 'notChecked' : null;

/**
 * Each policy's last 30 days (taste-2 ruling 5), from decisions ALREADY filtered to requests the caller can view: the
 * counts by outcome, and per day. Day i covers [since + i days, since + i + 1 days). Other outcomes (didn't apply,
 * override) aren't drawn. Every policy id given gets an entry, all zeros when it has no decisions.
 */
export function activityOf(rows: Pick<StoredDecision, 'policyId' | 'result' | 'at'>[], policyIds: Iterable<string>, since: string, days = ACTIVITY_DAYS): Map<string, PolicyActivity> {
  const out = new Map<string, PolicyActivity>();
  for (const id of policyIds) out.set(id, { ...noActivity(), days: Array.from({ length: days }, noActivity) });
  const start = Date.parse(since);
  for (const d of rows) {
    const a = d.policyId ? out.get(d.policyId) : undefined;
    const kind = activityKind(d.result);
    const t = Date.parse(d.at);
    if (!a || !kind || !Number.isFinite(t) || t < start) continue;
    a[kind]++;
    a.days[Math.min(days - 1, Math.floor((t - start) / DAY_MS))][kind]++;
  }
  return out;
}

/** Recent decisions on the Policies home (taste-3 ruling 4): the newest this many rows are read, this many shown. */
export const RECENT_READ = 25;
export const RECENT_SHOWN = 5;

/** The outcomes the activity draws (activityKind): the lean read asks for these only. */
const ACTIVITY_RESULTS: DecisionResult[] = ['block', 'pass', 'not_checked', 'indeterminate'];

/**
 * The last 30 days of decisions as the caller may see them, with ONE visibility pass (the Decisions view's filter):
 * - notChecked30d: transitions that couldn't be checked (Rulebook let them through), counted once per transition (issue
 *   and time), only on issues the caller can view and only for policies they can see (or no policy at all, when
 *   Rulebook failed before matching one); its newest 100 issues are looked at;
 * - activity: each visible policy's decisions on issues the caller can view (activityOf), from the lean read
 *   (repo.listActivity: only visible policies and the drawn outcomes, so hidden policies never use up its 500). At most
 *   MAX_ACTIVITY_ISSUES issues are checked in all: `partial` when a cap cut something.
 * The two reads are settled separately: one failing leaves the other's figure (null for the failed one). Decisions on
 * issues the caller can't view are never counted. A failed visibility search fails both (the caller fails closed).
 */
async function recentDecisions(deps: HomeDeps, since: string, visiblePolicyIds: Set<string>) {
  const [nc, act, newest] = await Promise.allSettled([
    deps.repo.listDecisions({ result: 'not_checked', from: since, limit: 500 }),
    visiblePolicyIds.size
      ? deps.repo.listActivity({ policyIds: [...visiblePolicyIds], results: ACTIVITY_RESULTS, from: since, limit: MAX_DECISIONS_LIMIT })
      : Promise.resolve([]),
    // the Recent decisions list (taste-3 ruling 4): the newest rows of any policy, any date, as the Decisions view reads them
    // only the policies the caller can see (and decisions that matched none), so hidden ones never use up its rows
    deps.repo.listDecisions({ policyIds: [...visiblePolicyIds], orNoPolicy: true, limit: RECENT_READ }),
  ]);
  for (const r of [nc, act, newest]) {
    if (r.status === 'rejected') console.warn(`home: a recent-decisions read failed (${r.reason instanceof Error ? r.reason.name : 'UnknownError'})`);
  }
  const notChecked = nc.status === 'fulfilled' ? nc.value.filter((d) => !d.policyId || visiblePolicyIds.has(d.policyId)) : null;
  const recent = act.status === 'fulfilled' ? act.value : null;
  const mine = recent?.filter((d) => visiblePolicyIds.has(d.policyId)) ?? [];
  const activityKeys = keysOf(mine);
  const latest = newest.status === 'fulfilled' ? newest.value : null;
  // the same ONE visibility pass covers the recent rows: their keys go first, so the cap never drops them
  const keys = [...new Set([...keysOf(latest ?? []), ...keysOf(notChecked ?? []).slice(0, VISIBILITY_BATCH), ...activityKeys])].slice(0, MAX_ACTIVITY_ISSUES);
  const seen = keys.length ? await visibleIn(deps, keys) : new Map<string, IssueTypeInfo | null>();
  const asked = new Set(keys);
  return {
    seen,
    latest: latest ? latest.filter((d) => seen.has(d.issueKey)).slice(0, RECENT_SHOWN) : null,
    notChecked30d: notChecked ? new Set(notChecked.filter((d) => seen.has(d.issueKey)).map((d) => `${d.issueKey}|${d.at}`)).size : null,
    activity: recent ? activityOf(mine.filter((d) => seen.has(d.issueKey)), visiblePolicyIds, since) : null,
    partial: !!recent && (recent.length >= MAX_DECISIONS_LIMIT || activityKeys.some((k) => !asked.has(k))),
  };
}

/** The version a policy row shows: the one in force, else the latest draft. */
const shownVersionOf = (s: { activeVersion?: number | null; latestVersion?: number | null } | undefined) => s?.activeVersion ?? s?.latestVersion ?? null;

/** Sentences of the shown version cited by that version's rules, of all its sentences (pure: the reads are batched). */
function coverageFrom(
  v: PolicyVersion | undefined, rules: StoredRule[], s: { activeVersion?: number | null; latestVersion?: number | null } | undefined,
): { mapped: number; total: number } {
  const version = shownVersionOf(s);
  if (!version) return { mapped: 0, total: 0 };
  const ids = new Set((v?.sentences ?? []).map((x) => (x && typeof x === 'object' ? (x as { id?: unknown }).id : undefined)).filter((x): x is string => typeof x === 'string'));
  const inForce = s?.activeVersion === version;
  const mapped = new Set<string>();
  for (const r of rules) {
    if (r.version !== version || (inForce ? r.status !== 'active' : r.status === 'retired')) continue;
    for (const id of r.sentenceIds) if (ids.has(id)) mapped.add(id);
  }
  return { mapped: mapped.size, total: ids.size };
}

async function focusOf(deps: HomeDeps, ruleId: string, visible: Set<string>): Promise<RuleFocus> {
  const rule = await deps.repo.findRule(ruleId);
  if (!rule) return { hidden: true };
  if (visible.has(rule.policyId)) return { policyId: rule.policyId, ruleId: rule.id };
  const policy = await deps.repo.getPolicy(rule.policyId);
  if (policy && (await deps.canViewPage(policy.pageId).catch(() => false))) return { policyId: rule.policyId, ruleId: rule.id };
  return { hidden: true };
}

/**
 * For the in-force policies of projects the caller administers (at most 5 projects, asked as the caller): whether the
 * workflow runs Rulebook's check on each transition its rules in force name. One 'read' point; never fails the list.
 */
async function policyEnforcement(
  deps: HomeDeps, caller: ReturnType<typeof callerFrom>, policies: Policy[], inForce: (p: Policy) => boolean, rulesBy: Map<string, StoredRule[]>,
) {
  const candidates = policies.filter((p) => p.projectKey && inForce(p));
  if (!candidates.length || !deps.getWorkflowTransitions) return new Map<string, PolicyRow['enforcement']>();
  const admin = await adminProjects(deps, caller, candidates.map((p) => p.projectKey!));
  const mine = candidates.filter((p) => admin.has(p.projectKey!));
  const rulesOf = new Map(mine.map((p) => [p.id, (rulesBy.get(p.id) ?? []).filter((r) => r.status === 'active')] as const));
  const byProject = new Map<string, { id: string; name: string; toStatusId?: string }[]>();
  for (const p of mine) {
    const list = byProject.get(p.projectKey!) ?? [];
    for (const r of rulesOf.get(p.id) ?? []) list.push({ id: r.scope.transitionId, name: r.scope.transitionName, toStatusId: r.scope.toStatusId });
    byProject.set(p.projectKey!, list);
  }
  const states = await enforcementOf(deps, caller, [...byProject].map(([projectKey, transitions]) => ({ projectKey, transitions })));
  const out = new Map<string, PolicyRow['enforcement']>();
  for (const p of mine) {
    const ids = new Set((rulesOf.get(p.id) ?? []).map((r) => r.scope.transitionId));
    out.set(p.id, (states.get(p.projectKey!) ?? []).filter((e) => ids.has(e.transitionId)));
  }
  return out;
}

export async function listPolicies(input: Input, context: unknown, deps: HomeDeps): Promise<PolicyList> {
  const caller = callerFrom(context as Record<string, any>);
  const focusRuleId = typeof input?.focusRuleId === 'string' && ID.test(input.focusRuleId) ? input.focusRuleId : undefined;
  await deps.prepare?.();
  // One 'browse' point, reserved before any read (security gate 2 M1(a)).
  return charged(deps.guarded, { user: caller.accountId }, 'browse', () => policyList(caller, focusRuleId, deps));
}

async function policyList(caller: ReturnType<typeof callerFrom>, focusRuleId: string | undefined, deps: HomeDeps): Promise<PolicyList> {
  const all = await deps.repo.listPolicies(MAX_POLICIES_LISTED + 1);
  const truncated = all.length > MAX_POLICIES_LISTED;
  const since = cutoffIso(deps.now(), 30);
  const [visible, stats] = await Promise.all([viewablePolicies(deps, all.slice(0, MAX_POLICIES_LISTED)), deps.repo.policyStats(since)]);
  const ids = new Set(visible.map((p) => p.id));

  let notChecked30d = 0;
  let recent: Awaited<ReturnType<typeof recentDecisions>> | null = null;
  try {
    recent = await recentDecisions(deps, since, ids);
    notChecked30d = recent.notChecked30d ?? 0;
  } catch (e) {
    if (isConsentError(e)) throw e;
    console.warn(`home: recent decisions unavailable (${e instanceof Error ? e.name : 'UnknownError'})`);
  }

  // Recent decisions (taste-3 ruling 4): the Decisions view's own row shape, page-gated the same way. Never fails the list.
  let recentRows: DecisionView[] | null = null;
  if (recent?.latest) {
    try {
      recentRows = await decisionViews(deps, recent.latest, policyCiter(deps), recent.seen);
    } catch (e) {
      if (isConsentError(e)) throw e;
      console.warn(`home: recent decisions unavailable (${e instanceof Error ? e.name : 'UnknownError'})`);
    }
  }

  // Rules and shown versions of every listed policy: one set query each, never one per policy (security gate 2 M1(b)).
  const rulesBy = new Map<string, StoredRule[]>();
  const versionsBy = new Map<string, PolicyVersion>();
  try {
    const keys = visible.flatMap((p) => {
      const v = shownVersionOf(stats[p.id]);
      return v ? [{ policyId: p.id, version: v }] : [];
    });
    const [rules, versions] = visible.length
      ? await Promise.all([deps.repo.listRulesForPolicies(visible.map((p) => p.id)), keys.length ? deps.repo.getVersions(keys) : []])
      : [[], []];
    for (const r of rules) rulesBy.set(r.policyId, [...(rulesBy.get(r.policyId) ?? []), r]);
    for (const v of versions) versionsBy.set(v.policyId, v);
  } catch (e) {
    console.warn(`home: coverage unavailable (${e instanceof Error ? e.name : 'UnknownError'})`);
  }
  const coverage = visible.map((p) => coverageFrom(versionsBy.get(p.id), rulesBy.get(p.id) ?? [], stats[p.id]));
  const [enforcement] = await Promise.all([
    policyEnforcement(deps, caller, visible, (p) => (stats[p.id]?.activeRules ?? 0) > 0, rulesBy).catch((e) => {
      if (isConsentError(e)) throw e;
      return new Map<string, PolicyRow['enforcement']>();
    }),
  ]);
  const policies: PolicyRow[] = visible.map((p, i) => {
    const s = stats[p.id];
    return {
      coverage: coverage[i],
      id: p.id,
      title: p.title,
      pageId: p.pageId,
      ...(p.projectKey ? { projectKey: p.projectKey } : {}),
      version: s?.activeVersion ?? s?.latestVersion ?? 0,
      inForce: (s?.activeRules ?? 0) > 0,
      activeRules: s?.activeRules ?? 0,
      lastChange: s?.lastChange ?? null,
      decisions30d: s?.decisions ?? 0,
      ...(recent?.activity ? { activity30d: recent.activity.get(p.id) } : {}),
      ...(enforcement.get(p.id)?.length ? { enforcement: enforcement.get(p.id) } : {}),
    };
  });
  return {
    policies,
    notChecked30d,
    truncated,
    anyPolicies: all.length > 0,
    ...(recent?.activity ? { activitySince: since, ...(recent.partial ? { activityPartial: true } : {}) } : {}),
    ...(recentRows ? { recent: recentRows } : {}),
    ...(focusRuleId ? { focus: await focusOf(deps, focusRuleId, ids) } : {}),
  };
}

/** The rules in force of one policy whose page the caller can view (else the generic refusal). */
export async function getPolicyRules(input: Input, context: unknown, deps: HomeDeps): Promise<PolicyRules> {
  callerFrom(context as Record<string, any>);
  const policyId = typeof input?.policyId === 'string' && ID.test(input.policyId) ? input.policyId : '';
  if (!policyId) throw new AuthzError();
  await deps.prepare?.();
  const policy = await deps.repo.getPolicy(policyId);
  if (!policy || !(await deps.canViewPage(policy.pageId).catch(() => false))) throw new AuthzError();
  const citer = policyCiter(deps);
  const rules: PolicyRuleView[] = [];
  for (const r of await deps.repo.listRules(policyId, 'active')) {
    const c = await citer.cite(r);
    rules.push({ id: r.id, version: r.version, n: c.n, sentence: c.sentence, ns: c.ns, sentences: c.sentences, rule: ruleWordsOf(r) });
  }
  rules.sort((a, b) => (a.n ?? 999) - (b.n ?? 999));
  return { policyId, rules };
}

// ---------------------------------------------------------------------------------------------------------------
// Home: Decisions (the audit)

const isoOf = (v: unknown): string | undefined => {
  if (typeof v !== 'string' || v.length > 40) return undefined;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
};

export function encodeCursor(d: { at: string; id: string }): string {
  return Buffer.from(JSON.stringify({ at: d.at, id: d.id }), 'utf8').toString('base64url');
}
export function decodeCursor(v: unknown): { at: string; id: string } | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const bad = () => new HomeInputError('That page of decisions is no longer available. Reload the list.');
  if (typeof v !== 'string' || v.length > 300) throw bad();
  try {
    const o = JSON.parse(Buffer.from(v, 'base64url').toString('utf8')) as { at?: unknown; id?: unknown };
    if (typeof o.at === 'string' && o.at.length <= 40 && typeof o.id === 'string' && ID.test(o.id)) return { at: o.at, id: o.id };
  } catch {
    // fall through
  }
  throw bad();
}

export async function listDecisions(input: Input, context: unknown, deps: HomeDeps): Promise<DecisionPage> {
  const caller = callerFrom(context as Record<string, any>);
  const policyId = typeof input?.policyId === 'string' && ID.test(input.policyId) ? input.policyId : undefined;
  const result = RESULTS.find((r) => r === input?.result) as DecisionResultView | undefined;
  const from = isoOf(input?.from);
  const to = isoOf(input?.to);
  const before = decodeCursor(input?.cursor);
  await deps.prepare?.();
  // One 'browse' point, reserved before any read (security gate 2 M1(a)); input checks above are never charged.
  return charged(deps.guarded, { user: caller.accountId }, 'browse', () => decisionPage(deps, { policyId, result, from, to, before }));
}

async function decisionPage(
  deps: HomeDeps,
  { policyId, result, from, to, before }: { policyId?: string; result?: DecisionResultView; from?: string; to?: string; before?: { at: string; id: string } },
): Promise<DecisionPage> {
  if (policyId) {
    // Filtering by a policy the caller can't see would reveal which issues it governs: refused like any hidden policy.
    const policy = await deps.repo.getPolicy(policyId);
    if (!policy || !(await deps.canViewPage(policy.pageId).catch(() => false))) throw new AuthzError();
  }
  const rows = await deps.repo.listDecisions({ policyId, result, from, to, before, limit: DECISION_PAGE });
  // ONE search as the caller for the whole page; rows on issues they can't view are dropped here.
  const visible = rows.length ? await seeIssues(deps, rows.map((d) => d.issueKey)) : new Map<string, IssueTypeInfo | null>();
  const kept = rows.filter((d) => visible.has(d.issueKey));
  const decisions = await decisionViews(deps, kept, policyCiter(deps), visible);
  const nextCursor = rows.length === DECISION_PAGE ? encodeCursor(rows[rows.length - 1]) : null;
  return { decisions, morePages: nextCursor !== null, nextCursor };
}

// ---------------------------------------------------------------------------------------------------------------
// Resolver wrapper

const SAFE = [AuthzError, LimitError, RovoInputError, HomeInputError];
export const HOME_GENERIC = "Rulebook couldn't do that right now. Try again in a moment.";

/** `(req) => Result<T>`: typed refusals keep their plain message; the consent error reaches the platform. */
export function homeResolver<T>(
  fn: (input: Input, context: unknown, deps: HomeDeps) => Promise<T>,
  depsFactory: (context?: unknown) => HomeDeps,
): (req: { payload?: unknown; context?: unknown }) => Promise<Result<T>> {
  return async (req) => {
    let deps: HomeDeps | undefined;
    try {
      // The factory gets the platform context too: the image filter pins the installation's own site (S16k-1).
      deps = depsFactory(req?.context);
      return { ok: true, data: await fn((req?.payload ?? {}) as Input, req?.context, deps) };
    } catch (e) {
      if (isConsentError(e)) throw e;
      if (SAFE.some((E) => e instanceof E)) return { ok: false, error: (e as Error).message };
      // a brand-new installation's database still being set up (Task 16n): a code the UI waits on, logged as info
      const warming = storeWarmingRefusal(e, deps?.storeWarming, 'home resolver');
      if (warming) return warming;
      console.error(`home resolver failed (${e instanceof Error ? e.name : 'UnknownError'})`);
      return { ok: false, error: HOME_GENERIC };
    }
  };
}
