/**
 * DEV HARNESS ONLY. SAMPLE DATA for the Jira issue panel and the Rulebook home: a made-up refund policy (project RFS),
 * made-up people and requests. None of it is a real customer, page or record.
 */
import type {
  CheckView, CitationView, DecisionPage, DecisionView, GovernedRuleView, IssueGovernance, PolicyList, PolicyRules, Result, RuleWordsView,
  SampleStatusResult,
} from '../src/types';
import { SAMPLE_PAGE_ID, type Responder, type Scenario } from './fixtures';

const NOW = Date.now();
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
const ok = <T,>(data: T): Result<T> => ({ ok: true, data });

const SENTENCE_2 = 'Refunds over $500 require Finance approval before Pay refund.';
const SENTENCE_3 = 'Enterprise customers are exempt from the Finance approval step.';
const AMOUNT = { fieldId: 'customfield_10050', fieldName: 'Amount', op: '>' as const };
const words = (value: number, group = 'Finance', transitionName = 'Pay refund', o: Partial<RuleWordsView> = {}): RuleWordsView => ({
  conditions: [{ ...AMOUNT, value }],
  exceptions: [],
  requirement: { group, minCount: 1 },
  scope: { transitionName },
  ...o,
});
const RULE_500 = words(500, 'Finance', 'Pay refund', { exceptions: [{ fieldId: 'customfield_10051', fieldName: 'Customer plan', op: '=', value: 'Enterprise' }] });
const SENTENCE_6 = 'Every refund over $50 needs Support leads approval before Approve refund.';
const POLICY_ID = 'sample-policy';

const cite = (n: number, visible = true): CitationView => {
  const ns = n === 2 ? [2, 3] : [n];
  const text = (k: number) => (k === 2 ? SENTENCE_2 : k === 3 ? SENTENCE_3 : SENTENCE_6);
  return {
    policyId: POLICY_ID,
    policy: visible ? 'Refund policy' : 'A Rulebook policy',
    visible,
    version: 2,
    n,
    sentence: visible ? text(n) : '',
    ns,
    sentences: ns.map((k) => (visible ? text(k) : '')),
    ...(visible ? { pageId: SAMPLE_PAGE_ID } : {}),
  };
};

const governed = (visible = true): GovernedRuleView[] => [
  visible
    ? { ruleId: 'r-refund-500-v2', cite: cite(2, visible), transitionName: 'Pay refund', group: 'Finance', minCount: 1, rule: RULE_500 }
    : { ruleId: 'r-refund-500-v2', cite: cite(2, visible), minCount: 1 },
];

const FIELDS = [
  { id: 'customfield_10050', name: 'Amount', value: '$1,240' },
  { id: 'customfield_10051', name: 'Customer plan', value: 'Standard' },
];

function decision(over: Partial<DecisionView> & Pick<DecisionView, 'id' | 'at' | 'result'>): DecisionView {
  return {
    issueKey: 'RFS-118',
    reason: '',
    ruleId: 'r-refund-500-v2',
    cite: cite(2),
    transitionName: 'Pay refund',
    group: 'Finance',
    rule: RULE_500,
    actor: 'Sam Okafor',
    approvals: [],
    fieldValues: FIELDS,
    ...over,
  };
}

const BLOCK_REASON = 'No Finance approval found.';
const PASS_REASON = 'Finance approval found.';

const blockedCheck: CheckView = {
  at: hoursAgo(2),
  result: 'block',
  decisions: [
    decision({
      id: 'd3', at: hoursAgo(2), result: 'block', reason: BLOCK_REASON,
      approvals: [{ displayName: 'Priya Raman', at: hoursAgo(3), inGroup: false }],
    }),
  ],
};
const earlierBlock: CheckView = {
  at: daysAgo(2),
  result: 'block',
  decisions: [decision({ id: 'd1', at: daysAgo(2), result: 'block', reason: BLOCK_REASON })],
};
const passedCheck: CheckView = {
  at: hoursAgo(1),
  result: 'pass',
  decisions: [
    decision({
      id: 'd4', at: hoursAgo(1), result: 'pass', reason: PASS_REASON,
      approvals: [{ displayName: 'Dana Cho', at: hoursAgo(1.5), inGroup: true, group: 'Finance' }],
    }),
  ],
};

const panel = (over: Partial<IssueGovernance> = {}): IssueGovernance => ({
  issueKey: 'RFS-118',
  projectKey: 'RFS',
  governedBy: governed(),
  scopeUncertain: false,
  lastCheck: passedCheck,
  history: [blockedCheck, earlierBlock],
  canRequestApproval: false,
  ...over,
});
const BLOCKED_PANEL = panel({ lastCheck: blockedCheck, history: [earlierBlock], canRequestApproval: true, request: { group: 'Finance', transitionName: 'Pay refund' } });
const HIDDEN_PANEL = panel({
  governedBy: governed(false),
  lastCheck: {
    ...blockedCheck,
    decisions: blockedCheck.decisions.map((d) => ({
      ...d, cite: cite(2, false), reason: 'Checked against A Rulebook policy v2 §2 §3: blocked.', transitionName: undefined, group: undefined, rule: undefined,
      fieldValues: FIELDS.map((f) => ({ ...f, name: f.id })),
    })),
  },
  history: [],
  canRequestApproval: false,
});

const issuePanel = { type: 'jira:issuePanel', issue: { key: 'RFS-118', id: '10118', type: 'Refund request' }, project: { key: 'RFS', id: '10000' } };
const home = (hash = '') => ({ type: 'jira:globalPage', location: `https://sample.atlassian.net/jira/apps/sample/sample${hash}` });

// ---- home data
const POLICIES: PolicyList = {
  policies: [
    { id: POLICY_ID, title: 'Refund policy', pageId: SAMPLE_PAGE_ID, projectKey: 'RFS', version: 2, inForce: true, activeRules: 3, coverage: { mapped: 4, total: 7 }, lastChange: daysAgo(3), decisions30d: 142 },
    { id: 'vendor-policy', title: 'Vendor payments policy', pageId: '515151', projectKey: 'FIN', version: 1, inForce: true, activeRules: 2, coverage: { mapped: 2, total: 5 }, lastChange: daysAgo(21), decisions30d: 37 },
    { id: 'travel-policy', title: 'Travel and expenses policy', pageId: '626262', projectKey: 'EXP', version: 1, inForce: false, activeRules: 0, coverage: { mapped: 3, total: 9 }, lastChange: daysAgo(1), decisions30d: 0 },
  ],
  notChecked30d: 0,
  truncated: false,
  anyPolicies: true,
};
const NO_POLICIES: PolicyList = { policies: [], notChecked30d: 0, truncated: false, anyPolicies: false };
const RULES: PolicyRules = {
  policyId: POLICY_ID,
  rules: [
    { id: 'r-refund-500-v2', version: 2, n: 2, sentence: SENTENCE_2, ns: [2, 3], sentences: [SENTENCE_2, SENTENCE_3], rule: RULE_500 },
    {
      id: 'r-refund-5000-v2', version: 2, n: 4, sentence: 'Refunds over $5,000 require two Finance approvals before Pay refund.', ns: [4],
      sentences: ['Refunds over $5,000 require two Finance approvals before Pay refund.'], rule: words(5000, 'Finance', 'Pay refund', { requirement: { group: 'Finance', minCount: 2 } }),
    },
    {
      id: 'r-refund-50-v2', version: 2, n: 6, sentence: SENTENCE_6, ns: [6], sentences: [SENTENCE_6],
      rule: words(50, 'Support leads', 'Approve refund', { scope: { transitionName: 'Approve refund', issueTypeOrRequestType: 'Refund request' } }),
    },
  ],
};

const people = ['Sam Okafor', 'Ana Silva', 'Lee Park', 'Mia Novak'];
const ROWS: DecisionView[] = Array.from({ length: 12 }, (_, i) => {
  const result: DecisionView['result'] = i === 1 ? 'not_checked' : i % 4 === 0 ? 'block' : i === 6 ? 'indeterminate' : 'pass';
  const reason =
    result === 'block' ? BLOCK_REASON
      : result === 'not_checked' ? 'Not checked: Rulebook hit an internal error, so the transition was let through.'
        : result === 'indeterminate' ? 'Not checked: Amount is empty, so Rulebook refused the transition.'
          : PASS_REASON;
  const vendor = i === 5 || i === 9;
  return decision({
    id: `row-${i}`,
    issueKey: vendor ? `FIN-${40 + i}` : `RFS-${118 - i}`,
    at: hoursAgo(2 + i * 5),
    result,
    reason: vendor ? 'Treasury approval found.' : reason,
    actor: people[i % people.length],
    ...(vendor
      ? {
        cite: { ...cite(3), policyId: 'vendor-policy', policy: 'Vendor payments policy', version: 1, sentence: '', ns: [3], sentences: [''] },
        transitionName: 'Release payment', group: 'Treasury',
        rule: { ...words(10000, 'Treasury', 'Release payment'), conditions: [{ fieldId: 'customfield_10060', fieldName: 'Payment amount', op: '>' as const, value: 10000 }] },
      }
      : {}),
    ...(result === 'not_checked' ? { cite: undefined, ruleId: undefined, rule: undefined } : {}),
  });
});
const page = (rows: DecisionView[], nextCursor: string | null = null, scanned = 50): Result<DecisionPage> =>
  ok({ decisions: rows, nextCursor, scanned: nextCursor ? scanned : rows.length });
const decisionsBy: Responder = (p) => {
  const rows = ROWS.filter((r) => (!p.result || r.result === p.result) && (!p.policyId || r.cite?.policyId === p.policyId));
  return page(rows, p.result ? null : 'next');
};

const ADMIN_NOT_SET_UP: SampleStatusResult = { state: 'not_set_up', canSetUp: true };
const SAMPLE_READY: SampleStatusResult = {
  state: 'ready',
  view: {
    setupId: 's1', status: 'done', projectKey: 'RFS', group: 'Finance (sample)', progress: { done: 10, total: 10, label: 'Done' },
    links: { project: '/jira/software/projects/RFS', page: '/wiki/spaces/RBSAMPLE/pages/424242' },
    counts: { past: 140, open: 5, blockedAt500: 9, blockedAt300: 21, newlyBlocked: 12, openAffected: 3 },
  },
};
const HEALTH = { ok: true, rulesActive: 5, feedbackAnswers: 3, appVersion: '7.1.0', environment: 'PRODUCTION' } as unknown as Result<unknown>;

// ---- interaction helpers
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => T | null | undefined, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('harness: element not found');
    await wait(40);
  }
}
const byText = (root: HTMLElement, text: string) =>
  waitFor(() => [...root.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text)) ?? null);
const click = async (root: HTMLElement, text: string) => (await byText(root, text)).click();

const base = { latencyMs: 120 } as const;
const homeResponses = (over: Record<string, Responder> = {}): Record<string, Responder> => ({
  listPolicies: ok(POLICIES),
  sampleStatus: ok(SAMPLE_READY),
  getPolicyRules: ok(RULES),
  listDecisions: decisionsBy,
  health: HEALTH,
  ...over,
});

export const JIRA_SCENARIOS: Scenario[] = [
  // ---------------- issue panel
  { ...base, view: 'panel', name: 'loading', title: 'Loading', note: 'Skeleton while the governance loads.', extension: issuePanel, responses: { getIssueGovernance: 'pending' } },
  {
    ...base, view: 'panel', name: 'governed-pass', title: 'Governed, passed', note: 'Governed by Refund policy v2 · §2; last decision Passed with the Finance approval and field values.',
    extension: issuePanel, responses: { getIssueGovernance: ok(panel()) },
  },
  {
    ...base, view: 'panel', name: 'governed-block', title: 'Governed, blocked', note: 'Blocked: the approver is not in Finance. Primary "Request Finance approval".',
    extension: issuePanel, responses: { getIssueGovernance: ok(BLOCKED_PANEL), requestApproval: ok({ posted: true, message: 'Asked for Finance approval in a comment on RFS-118.' }) },
  },
  {
    ...base, view: 'panel', name: 'requested', title: 'Approval requested', note: 'After "Request Finance approval": host Flag (bottom-left in Jira) and the inline confirmation.',
    extension: issuePanel, responses: { getIssueGovernance: ok(BLOCKED_PANEL), requestApproval: ok({ posted: true, message: 'Asked for Finance approval in a comment on RFS-118.' }) },
    after: (root) => click(root, 'Request Finance approval'),
  },
  {
    ...base, view: 'panel', name: 'request-refused', title: 'Request refused (repeat)', note: 'A second request within 10 minutes is refused plainly.',
    extension: issuePanel, responses: { getIssueGovernance: ok(BLOCKED_PANEL), requestApproval: { ok: false, error: 'Approval was already requested on this request in the last 10 minutes.' } },
    after: (root) => click(root, 'Request Finance approval'),
  },
  {
    ...base, view: 'panel', name: 'hidden-policy', title: 'Policy page not visible', note: "The caller can't view the policy page: no title, no sentence, neutral reason.",
    extension: issuePanel, responses: { getIssueGovernance: ok(HIDDEN_PANEL) },
  },
  {
    ...base, view: 'panel', name: 'history-open', title: 'History open', note: 'The History disclosure expanded: earlier checks, newest first.',
    extension: issuePanel, responses: { getIssueGovernance: ok(panel()) },
    after: (root) => click(root, 'History'),
  },
  {
    ...base, view: 'panel', name: 'not-governed', title: 'Not governed', note: '"Not governed by any Rulebook policy" (subtle).',
    extension: issuePanel, responses: { getIssueGovernance: ok(panel({ governedBy: [], lastCheck: null, history: [] })) },
  },
  {
    ...base, view: 'panel', name: 'no-decision', title: 'Governed, no decision yet', note: 'Governed, nothing checked yet.',
    extension: issuePanel, responses: { getIssueGovernance: ok(panel({ lastCheck: null, history: [] })) },
  },
  {
    ...base, view: 'panel', name: 'error', title: 'Error', note: 'Inline error with retry.',
    extension: issuePanel, responses: { getIssueGovernance: { ok: false, error: "Rulebook couldn't do that right now. Try again in a moment." } },
  },
  {
    ...base, view: 'panel', name: 'needs-access', title: 'Needs access (consent)', note: "Forge's NEEDS_AUTHENTICATION: allow access, then try again.",
    extension: issuePanel, responses: { getIssueGovernance: 'consent' },
  },

  // ---------------- home
  { ...base, view: 'home', name: 'loading', title: 'Loading', note: 'Nav and table skeletons.', extension: home(), responses: homeResponses({ listPolicies: 'pending' }) },
  {
    ...base, view: 'home', name: 'first-run', title: 'First run (onboarding)', note: 'No policies, no sample: two paths, full width.',
    extension: home(), responses: homeResponses({ listPolicies: ok(NO_POLICIES), sampleStatus: ok(ADMIN_NOT_SET_UP) }),
  },
  {
    ...base, view: 'home', name: 'no-policies-sample-ready', title: 'No policies, sample ready', note: 'The sample exists but no page is turned into rules yet: "No policies yet" with both paths.',
    extension: home(), responses: homeResponses({ listPolicies: ok(NO_POLICIES), sampleStatus: ok(SAMPLE_READY) }),
  },
  {
    ...base, view: 'home', name: 'policies-none-visible', title: 'Policies exist, none viewable', note: 'Not first run: the nav stays so Decisions is reachable.',
    extension: home(), responses: homeResponses({ listPolicies: ok({ ...NO_POLICIES, anyPolicies: true }), sampleStatus: ok({ state: 'not_set_up' }) }),
  },
  { ...base, view: 'home', name: 'policies', title: 'Policies', note: 'Policies table.', extension: home(), responses: homeResponses() },
  {
    ...base, view: 'home', name: 'add-policy', title: 'Add a policy page (how-to)', note: 'The primary action: a plain how-to in a modal, no new backend.',
    extension: home(), responses: homeResponses(),
    after: (root) => click(root, 'Add a policy page'),
  },
  {
    ...base, view: 'home', name: 'policies-expanded', title: 'Policy expanded', note: 'A policy row expanded: its rules in force beside their sentences.',
    extension: home(), responses: homeResponses(),
    after: async (root) => (await waitFor(() => root.querySelector<HTMLButtonElement>('button[aria-controls="rb-rules-sample-policy"]'))).click(),
  },
  {
    ...base, view: 'home', name: 'policies-with-warning', title: 'Policies with the not-checked warning', note: '3 transitions in 30 days couldn\'t be checked.',
    extension: home(), responses: homeResponses({ listPolicies: ok({ ...POLICIES, notChecked30d: 3 }) }),
  },
  {
    ...base, view: 'home', name: 'rule-link', title: 'Rule deep link', note: '#rule=<id> from a refusal: policy expanded, rule highlighted.',
    extension: home('#rule=r-refund-50-v2'), responses: homeResponses({ listPolicies: ok({ ...POLICIES, focus: { policyId: POLICY_ID, ruleId: 'r-refund-50-v2' } }) }),
  },
  {
    ...base, view: 'home', name: 'rule-hidden', title: 'Rule deep link, not visible', note: '"This rule isn\'t visible to you".',
    extension: home('#rule=r-other'), responses: homeResponses({ listPolicies: ok({ ...POLICIES, focus: { hidden: true } }) }),
  },
  {
    ...base, view: 'home', name: 'decisions', title: 'Decisions (audit)', note: 'The audit table with filters in one row.',
    extension: home(), responses: homeResponses(),
    after: (root) => click(root, 'Decisions'),
  },
  {
    ...base, view: 'home', name: 'decisions-filtered', title: 'Decisions, filtered', note: 'From the warning: Not checked, last 30 days.',
    extension: home(), responses: homeResponses({ listPolicies: ok({ ...POLICIES, notChecked30d: 1 }) }),
    after: (root) => click(root, 'See Decisions'),
  },
  {
    ...base, view: 'home', name: 'decisions-empty', title: 'Decisions, empty', note: 'No decisions yet.',
    extension: home(), responses: homeResponses({ listDecisions: page([]) }),
    after: (root) => click(root, 'Decisions'),
  },
  {
    ...base, view: 'home', name: 'decisions-hidden-newest', title: 'Decisions, newest all hidden', note: "The newest 200 are all on requests the caller can't view: honest state + Load older.",
    extension: home(), responses: homeResponses({ listDecisions: page([], 'next') }),
    after: (root) => click(root, 'Decisions'),
  },
  {
    ...base, view: 'home', name: 'decisions-filtered-empty', title: 'Decisions, filtered, empty', note: 'No decisions match: Clear filters.',
    extension: home(), responses: homeResponses({ listPolicies: ok({ ...POLICIES, notChecked30d: 1 }), listDecisions: page([]) }),
    after: (root) => click(root, 'See Decisions'),
  },
  {
    ...base, view: 'home', name: 'try-your-own', title: 'Try your own (placeholder)', note: 'Honest "Coming in the next step" state.',
    extension: home(), responses: homeResponses(),
    after: (root) => click(root, 'Try your own'),
  },
  {
    ...base, view: 'home', name: 'settings', title: 'Settings', note: 'Health, sample status, app version. Read-only.',
    extension: home(), responses: homeResponses(),
    after: (root) => click(root, 'Settings'),
  },
  {
    ...base, view: 'home', name: 'error', title: 'Error', note: 'SectionMessage with retry.',
    extension: home(), responses: homeResponses({ listPolicies: { ok: false, error: "Rulebook couldn't do that right now. Try again in a moment." } }),
  },
  {
    ...base, view: 'home', name: 'needs-access', title: 'Needs access (consent)', note: "Forge's NEEDS_AUTHENTICATION.",
    extension: home(), responses: homeResponses({ listPolicies: 'consent' }),
  },
];
