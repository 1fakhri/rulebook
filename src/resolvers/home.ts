import { NOT_CHECKED_INTERNAL, NOT_CHECKED_INVALID, NOT_CHECKED_PLATFORM } from '../domain/ruleWords';
import type { Condition, Rule } from '../domain/rules';
import { PlatformError } from '../platform/http';
import type { ApprovalRequestMark } from '../platform/jira';
import type { Outcome } from '../validator/governedTransition';
import {
  HIDDEN_POLICY, ISSUE_KEY, RovoInputError, governingOutcomes, issueKeyOf, issueProjectOf, policyCiter, type Citation, type Input,
  type RovoDeps,
} from '../rovo/actions';
import { AuthzError, callerFrom, isConsentError } from '../security/authz';
import { adminProjects, enforcementOf } from './enforcement';
import { LimitError, REFUSED } from '../security/limits';
import {
  MAX_POLICIES_LISTED, cutoffIso, windowStartIso, type DecisionResult, type Policy, type StoredDecision, type StoredRule,
} from '../store/repo';
import type { Result } from './editorTypes';
import type {
  ApprovalView, CheckView, CitationView, DecisionPage, DecisionResultView, DecisionView, FieldValueView, GovernedRuleView, IssueGovernance,
  PrecheckView, PolicyList, PolicyRow, PolicyRuleView, PolicyRules, RequestApprovalResult, RuleFocus, RuleWordsView,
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
/** How a result reads in a neutral (page-gated) reason. */
export const RESULT_WORDS: Record<DecisionResult, string> = {
  pass: 'passed',
  block: 'blocked',
  not_applicable: 'did not apply',
  indeterminate: "couldn't be checked, so it was refused",
  not_checked: "not checked, so Rulebook let it through",
  override: 'overridden',
};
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

/**
 * What a decision found, read after the rule sentence: "No Finance approval found.", "Didn't apply: …", or a plain
 * explanation when Rulebook couldn't check. Old stored reasons ("Couldn't check: TypeError.") map to the same copy.
 */
export function outcomeClause(d: Pick<StoredDecision, 'result' | 'reason' | 'evidence'>, rule?: { requirement: { group: string; minCount: number } }): string {
  const reason = (d.reason ?? '').trim();
  if (/^Not checked:/.test(reason)) return reason;
  if (d.result === 'not_checked') return /rule data is invalid/i.test(reason) ? NOT_CHECKED_INVALID : NOT_CHECKED_INTERNAL;
  if (d.result === 'indeterminate') {
    if (/^Couldn't check right now/i.test(reason) || !reason) return NOT_CHECKED_PLATFORM;
    return `Not checked: ${reason.replace(/[.\s]+$/, '')}, so Rulebook refused the transition.`;
  }
  if (d.result === 'not_applicable') {
    const cond = /condition "(.+)" is not met/.exec(reason);
    if (cond) return `Didn't apply: “${cond[1]}” wasn't true.`;
    const exc = /exception "(.+)"/.exec(reason);
    if (exc) return `Didn't apply: the exception “${exc[1]}” matched.`;
    return "Didn't apply to this request.";
  }
  if (!rule || (d.result !== 'block' && d.result !== 'pass')) return reason;
  const { group, minCount } = rule.requirement;
  const recorded = d.evidence?.approvals;
  const parsed = /only (\d+) valid approval/.exec(reason);
  const valid = recorded ? recorded.filter((a) => a.inGroup).length : parsed ? Number(parsed[1]) : d.result === 'pass' ? minCount : 0;
  if (d.result === 'pass') return minCount === 1 ? `${group} approval found.` : `${Math.max(valid, minCount)} ${group} approvals found.`;
  if (valid === 0) return `No ${group} approval found.`;
  return `Only ${valid} of ${minCount} ${group} approvals found.`;
}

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
async function decisionViews(deps: HomeDeps, rows: StoredDecision[], citer: ReturnType<typeof policyCiter>): Promise<DecisionView[]> {
  const rulesByPolicy = new Map<string, Promise<StoredRule[]>>();
  const ruleOf = async (d: StoredDecision): Promise<StoredRule | undefined> => {
    if (!d.policyId || !d.ruleId) return undefined;
    if (!rulesByPolicy.has(d.policyId)) rulesByPolicy.set(d.policyId, deps.repo.listRules(d.policyId).catch(() => []));
    const list = await rulesByPolicy.get(d.policyId)!;
    return list.find((r) => r.id === d.ruleId && (d.ruleVersion === undefined || r.version === d.ruleVersion));
  };
  const ids = new Set<string>();
  for (const d of rows) {
    if (d.actorAccountId) ids.add(d.actorAccountId);
    if (!d.evidence?.approvals) for (const a of d.evidence?.approverAccountIds ?? []) ids.add(a);
  }
  const names = ids.size ? await deps.getUserDisplayNames([...ids]).catch(() => ({}) as Record<string, string>) : {};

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
    if (cite && !cite.visible) reason = `Checked against ${HIDDEN_POLICY} ${citeText(cite)}: ${RESULT_WORDS[d.result]}.`;
    else if (!cite && d.policyId && !(await citer.policy(d.policyId)).visible) reason = `Checked against ${HIDDEN_POLICY}: ${RESULT_WORDS[d.result]}.`;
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
          inGroup: a.inGroup,
          ...(a.inGroup && group ? { group } : {}),
        }))
      : (d.evidence?.approverAccountIds ?? []).slice(0, 20).map((id) => ({ displayName: names[id] ?? 'A Jira user' }));

    out.push({
      id: d.id,
      issueKey: d.issueKey,
      at: d.at,
      result: d.result,
      reason,
      ...(d.ruleId ? { ruleId: d.ruleId } : {}),
      ...(cite ? { cite } : {}),
      ...(rule && shown ? { transitionName: rule.scope.transitionName, group: rule.requirement.group, rule: ruleWordsOf(rule) } : {}),
      ...(d.actorAccountId && names[d.actorAccountId] ? { actor: names[d.actorAccountId] } : {}),
      approvals,
      fieldValues,
    });
  }
  return out;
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
  // The dry run reads the issue, its history, approvals and groups as the app: one 'read' point per panel load. Over
  // the limit the panel still answers from the store (every project rule listed, no pre-check).
  let dry: Awaited<ReturnType<typeof governingOutcomes>>;
  try {
    const out = await deps.guarded({ user: caller.accountId }, 'read', () =>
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

  const now = deps.now();
  const marks = await deps.recentApprovalRequests(issueKey);
  if (marks.some((m) => m.ruleId === rule.id && now.getTime() - Date.parse(m.created) < REQUEST_REPEAT_MS)) {
    throw new HomeInputError(ALREADY_REQUESTED_MESSAGE);
  }
  const bucket = `approval-request:${issueKey}:${rule.id}`;
  const ws = windowStartIso(now, REQUEST_REPEAT_MS / 1000);
  if ((await deps.repo.reserveLimit(bucket, ws)) > 1) {
    await deps.repo.refundLimit(bucket, ws);
    throw new HomeInputError(ALREADY_REQUESTED_MESSAGE);
  }

  try {
    const name = await deps.getMyDisplayName();
    const { group } = rule.requirement;
    // Ruling: the comment never names the policy. Comment readers are issue viewers, not necessarily page viewers.
    const text =
      `Rulebook: ${group} approval is needed before ${rule.scope.transitionName} ` +
      `(${HIDDEN_POLICY_LOWER} ${c.citation}). Requested by ${name}.`;
    await deps.postApprovalRequest(issueKey, text, rule.id);
    return { posted: true, message: `Asked for ${group} approval in a comment on ${issueKey}.` };
  } catch (e) {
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

/**
 * Transitions in the last 30 days that couldn't be checked (Rulebook let them through), counted once per transition
 * (issue and time), only on issues the caller can view and only for policies they can see (or no policy at all, when
 * Rulebook failed before matching one). At most the newest 100 issues are looked at (one JQL search).
 */
async function notCheckedCount(deps: HomeDeps, since: string, visiblePolicyIds: Set<string>): Promise<number> {
  const rows = (await deps.repo.listDecisions({ result: 'not_checked', from: since, limit: 500 }))
    .filter((d) => !d.policyId || visiblePolicyIds.has(d.policyId));
  if (rows.length === 0) return 0;
  const keys = [...new Set(rows.map((d) => d.issueKey).filter((k) => ISSUE_KEY.test(k)))].slice(0, 100);
  const visible = await deps.visibleIssueKeys(keys);
  return new Set(rows.filter((d) => visible.has(d.issueKey)).map((d) => `${d.issueKey}|${d.at}`)).size;
}

/** Sentences of the shown version (in force, else the latest draft) cited by that version's rules, of all its sentences. */
async function coverageOf(
  deps: HomeDeps, policyId: string, s: { activeVersion?: number | null; latestVersion?: number | null } | undefined,
): Promise<{ mapped: number; total: number }> {
  const version = s?.activeVersion ?? s?.latestVersion;
  if (!version) return { mapped: 0, total: 0 };
  const [v, rules] = await Promise.all([deps.repo.getVersion(policyId, version), deps.repo.listRules(policyId)]);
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
async function policyEnforcement(deps: HomeDeps, caller: ReturnType<typeof callerFrom>, policies: Policy[], inForce: (p: Policy) => boolean) {
  const candidates = policies.filter((p) => p.projectKey && inForce(p));
  if (!candidates.length || !deps.getWorkflowTransitions) return new Map<string, PolicyRow['enforcement']>();
  const admin = await adminProjects(deps, caller, candidates.map((p) => p.projectKey!));
  const mine = candidates.filter((p) => admin.has(p.projectKey!));
  const rulesOf = new Map(await Promise.all(mine.map(async (p) => [p.id, await deps.repo.listRules(p.id, 'active')] as const)));
  const byProject = new Map<string, { id: string; name: string }[]>();
  for (const p of mine) {
    const list = byProject.get(p.projectKey!) ?? [];
    for (const r of rulesOf.get(p.id) ?? []) list.push({ id: r.scope.transitionId, name: r.scope.transitionName });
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
  const all = await deps.repo.listPolicies(MAX_POLICIES_LISTED + 1);
  const truncated = all.length > MAX_POLICIES_LISTED;
  const since = cutoffIso(deps.now(), 30);
  const [visible, stats] = await Promise.all([viewablePolicies(deps, all.slice(0, MAX_POLICIES_LISTED)), deps.repo.policyStats(since)]);
  const ids = new Set(visible.map((p) => p.id));

  let notChecked30d = 0;
  try {
    notChecked30d = await notCheckedCount(deps, since, ids);
  } catch (e) {
    if (isConsentError(e)) throw e;
    console.warn(`home: not-checked count unavailable (${e instanceof Error ? e.name : 'UnknownError'})`);
  }

  const [coverage, enforcement] = await Promise.all([
    Promise.all(visible.map((p) => coverageOf(deps, p.id, stats[p.id]).catch(() => ({ mapped: 0, total: 0 })))),
    policyEnforcement(deps, caller, visible, (p) => (stats[p.id]?.activeRules ?? 0) > 0).catch((e) => {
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
      ...(enforcement.get(p.id)?.length ? { enforcement: enforcement.get(p.id) } : {}),
    };
  });
  return {
    policies,
    notChecked30d,
    truncated,
    anyPolicies: all.length > 0,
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
  callerFrom(context as Record<string, any>);
  const policyId = typeof input?.policyId === 'string' && ID.test(input.policyId) ? input.policyId : undefined;
  const result = RESULTS.find((r) => r === input?.result) as DecisionResultView | undefined;
  const from = isoOf(input?.from);
  const to = isoOf(input?.to);
  const before = decodeCursor(input?.cursor);
  await deps.prepare?.();
  if (policyId) {
    // Filtering by a policy the caller can't see would reveal which issues it governs: refused like any hidden policy.
    const policy = await deps.repo.getPolicy(policyId);
    if (!policy || !(await deps.canViewPage(policy.pageId).catch(() => false))) throw new AuthzError();
  }
  const rows = await deps.repo.listDecisions({ policyId, result, from, to, before, limit: DECISION_PAGE });
  // ONE search as the caller for the whole page; rows on issues they can't view are dropped here.
  const visible = rows.length ? await deps.visibleIssueKeys(rows.map((d) => d.issueKey)) : new Set<string>();
  const kept = rows.filter((d) => visible.has(d.issueKey));
  const decisions = await decisionViews(deps, kept, policyCiter(deps));
  return { decisions, scanned: rows.length, nextCursor: rows.length === DECISION_PAGE ? encodeCursor(rows[rows.length - 1]) : null };
}

// ---------------------------------------------------------------------------------------------------------------
// Resolver wrapper

const SAFE = [AuthzError, LimitError, RovoInputError, HomeInputError];
export const HOME_GENERIC = "Rulebook couldn't do that right now. Try again in a moment.";

/** `(req) => Result<T>`: typed refusals keep their plain message; the consent error reaches the platform. */
export function homeResolver<T>(
  fn: (input: Input, context: unknown, deps: HomeDeps) => Promise<T>,
  depsFactory: () => HomeDeps,
): (req: { payload?: unknown; context?: unknown }) => Promise<Result<T>> {
  return async (req) => {
    try {
      return { ok: true, data: await fn((req?.payload ?? {}) as Input, req?.context, depsFactory()) };
    } catch (e) {
      if (isConsentError(e)) throw e;
      if (SAFE.some((E) => e instanceof E)) return { ok: false, error: (e as Error).message };
      console.error(`home resolver failed (${e instanceof Error ? e.name : 'UnknownError'})`);
      return { ok: false, error: HOME_GENERIC };
    }
  };
}
