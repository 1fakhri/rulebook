/**
 * DEV HARNESS ONLY. SAMPLE DATA for the Jira issue panel and the Rulebook home: a made-up refund policy (project RFS),
 * made-up people and requests. None of it is a real customer, page or record.
 */
import type {
  CheckView, CitationView, DecisionPage, DecisionView, GovernedRuleView, IssueGovernance, PolicyActivity, PolicyList, PolicyRules, Result, RuleWordsView,
  SampleStatusResult, TryCreated, TryDraft, TrySpaces, TryTransitions,
} from '../src/types';
import { PAGE_TITLE, SAMPLE_PAGE_ID, type Responder, type Scenario } from './fixtures';
import { SAMPLE_GROUP, SAMPLE_PROJECT_NAME, SAMPLE_SEED, SAMPLE_SPACE_NAME, generateSample } from '../../../src/sample/data';
import { POLICY_SENTENCES } from '../../../src/sample/policy';
import { TRY_EXAMPLE, policyTitle } from '../../../src/domain/trySentence';
import { NOT_CHECKED_INTERNAL, notCheckedField, ruleSentence } from '../../../src/domain/ruleWords';
import { parseSentence } from '../../../src/domain/parseFallback';
import { REQUESTER_ONLY } from '../../../src/domain/outcome';

/** The limiter's refusal copy (src/security/limits.ts LIMIT_MESSAGE). */
const LIMIT_COPY = 'Too many tries. Wait a moment and retry.';
const NOW = Date.now();
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
const ok = <T,>(data: T): Result<T> => ({ ok: true, data });
/** Task 16n: what the first-run resolvers answer while a brand-new database is provisioned (src/store/warming.ts). */
const WARMING = { ok: false as const, error: "Rulebook couldn't do that right now. Try again in a moment.", code: 'STORE_WARMING' as const };

// The sample's own names and sentences (UI gate 2 J-m6; taste-3 ruling 1): Refunds, Finance, and the page's $500 and
// $5,000 sentences at their real numbers (after the page description; the sample notice closes the page).
const G = SAMPLE_GROUP;
const PROJECT_NAME = SAMPLE_PROJECT_NAME;
const N_MAIN = POLICY_SENTENCES.findIndex((s) => s.text.includes('$500')) + 1;
const N_BIG = POLICY_SENTENCES.findIndex((s) => s.text.includes('$5,000')) + 1;
const SENTENCE_MAIN = POLICY_SENTENCES[N_MAIN - 1].text;
const SENTENCE_BIG = POLICY_SENTENCES[N_BIG - 1].text;
const AMOUNT = { fieldId: 'customfield_10050', fieldName: 'Amount', op: '>' as const };
const words = (value: number, group = G, transitionName = 'Pay refund', o: Partial<RuleWordsView> = {}): RuleWordsView => ({
  conditions: [{ ...AMOUNT, value }],
  exceptions: [],
  requirement: { group, minCount: 1 },
  scope: { transitionName },
  ...o,
});
const RULE_500 = words(500, G, 'Pay refund', { exceptions: [{ fieldId: 'customfield_10051', fieldName: 'Customer plan', op: '=', value: 'Enterprise' }] });
const POLICY_ID = 'sample-policy';

const cite = (n: number, visible = true): CitationView => {
  const ns = [n];
  const text = (k: number) => (k === N_MAIN ? SENTENCE_MAIN : SENTENCE_BIG);
  return {
    policyId: POLICY_ID,
    policy: visible ? PAGE_TITLE : 'A Rulebook policy',
    visible,
    version: 2,
    n,
    sentence: visible ? text(n) : '',
    ns,
    sentences: ns.map((k) => (visible ? text(k) : '')),
    ...(visible ? { pageId: SAMPLE_PAGE_ID } : {}),
  };
};

const WOULD_PASS = { verdict: 'pass' as const, text: `would pass: ${G} approval found` };
const WOULD_BLOCK = { verdict: 'block' as const, text: `would be blocked: no ${G} approval yet` };
const governed = (visible = true, precheck: GovernedRuleView['precheck'] = WOULD_PASS): GovernedRuleView[] => [
  visible
    ? { ruleId: 'r-refund-500-v2', cite: cite(N_MAIN, visible), transitionName: 'Pay refund', group: G, minCount: 1, rule: RULE_500, precheck }
    : { ruleId: 'r-refund-500-v2', cite: cite(N_MAIN, visible), minCount: 1 },
];

const FIELDS = [
  { id: 'customfield_10050', name: 'Amount', value: '$1,240' },
  { id: 'customfield_10051', name: 'Customer plan', value: 'Standard' },
];

function decision(over: Partial<DecisionView> & Pick<DecisionView, 'id' | 'at' | 'result'>): DecisionView {
  return {
    issueKey: 'RFS-142',
    // the sample's requests are Tasks (the business template); the harness has no site, so the ADS glyph draws it
    issueType: { name: 'Task' },
    reason: '',
    ruleId: 'r-refund-500-v2',
    cite: cite(N_MAIN),
    transitionName: 'Pay refund',
    group: G,
    rule: RULE_500,
    actor: 'Sam Okafor',
    approvals: [],
    fieldValues: FIELDS,
    ...over,
  };
}

const BLOCK_REASON = `No ${G} approval found.`;
const PASS_REASON = `${G} approval found.`;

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
      approvals: [{ displayName: 'Dana Cho', at: hoursAgo(1.5), inGroup: true, group: G }],
    }),
  ],
};

const panel = (over: Partial<IssueGovernance> = {}): IssueGovernance => ({
  issueKey: 'RFS-142',
  projectKey: 'RFS',
  governedBy: governed(),
  scopeUncertain: false,
  lastCheck: passedCheck,
  history: [blockedCheck, earlierBlock],
  canRequestApproval: false,
  ...over,
});
const BLOCKED_PANEL = panel({ governedBy: governed(true, WOULD_BLOCK), lastCheck: blockedCheck, history: [earlierBlock], canRequestApproval: true, request: { group: G, transitionName: 'Pay refund' } });
const HIDDEN_PANEL = panel({
  governedBy: governed(false),
  lastCheck: {
    ...blockedCheck,
    decisions: blockedCheck.decisions.map((d) => ({
      ...d, cite: cite(N_MAIN, false), reason: `Blocked by a Rulebook policy (v2 §${N_MAIN}).`, transitionName: undefined, group: undefined, rule: undefined,
      fieldValues: FIELDS.map((f) => ({ ...f, name: f.id })),
    })),
  },
  history: [],
  canRequestApproval: false,
});

/** Shot S16 (task 16p bug 2): the requester approved their own request; listed, marked, never counted. */
const SELF_APPROVED_PANEL = panel({
  ...BLOCKED_PANEL,
  lastCheck: {
    ...blockedCheck,
    decisions: [decision({ id: 'd6', at: hoursAgo(0.1), result: 'block', reason: REQUESTER_ONLY, approvals: [{ displayName: 'Sam Okafor', at: hoursAgo(0.2), inGroup: true, requester: true }] })],
  },
});

/** The last check couldn't run (round-2 fix 2): why, in plain words, and the one next step. */
const notCheckedPanel = (reason: string, withRule: boolean) =>
  panel({
    lastCheck: {
      at: hoursAgo(1),
      result: 'not_checked',
      decisions: [
        decision({
          id: 'd5', at: hoursAgo(1), result: 'not_checked', reason,
          ...(withRule ? { fieldValues: [] } : { cite: undefined, ruleId: undefined, rule: undefined, fieldValues: [] }),
        }),
      ],
    },
    history: [earlierBlock],
  });

const issuePanel = { type: 'jira:issuePanel', issue: { key: 'RFS-142', id: '10142', type: 'Refund request' }, project: { key: 'RFS', id: '10000' } };
const home = (hash = '') => ({ type: 'jira:globalPage', location: `https://sample.atlassian.net/jira/apps/sample/sample${hash}` });

// ---- home data
/**
 * A policy's last 30 days (taste-2 ruling 5), spread over the days by a fixed pseudo-random sequence (deterministic
 * screenshots): `blocked`, `passed` and `notChecked` decisions in all, busier on weekdays.
 */
function activity(blocked: number, passed: number, notChecked: number, seed: number): PolicyActivity {
  const days = Array.from({ length: 30 }, () => ({ blocked: 0, passed: 0, notChecked: 0 }));
  let x = seed;
  const next = () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648;
  const place = (kind: 'blocked' | 'passed' | 'notChecked', n: number) => {
    for (let i = 0; i < n; i++) {
      let d = Math.floor(next() * 30);
      if (d % 7 >= 5 && next() < 0.7) d = (d + 2) % 30; // fewer at weekends
      days[d][kind]++;
    }
  };
  place('blocked', blocked);
  place('passed', passed);
  place('notChecked', notChecked);
  return { blocked, passed, notChecked, days };
}

const POLICIES: PolicyList = {
  policies: [
    { id: POLICY_ID, title: PAGE_TITLE, pageId: SAMPLE_PAGE_ID, projectKey: 'RFS', version: 2, inForce: true, activeRules: 2, coverage: { mapped: 2, total: POLICY_SENTENCES.length }, lastChange: daysAgo(3), decisions30d: 142, activity30d: activity(12, 128, 2, 7), enforcement: [{ transitionId: '31', transitionName: 'Pay refund', state: 'runs' }] },
    { id: 'vendor-policy', title: 'Vendor payments policy', pageId: '515151', projectKey: 'FIN', version: 1, inForce: true, activeRules: 2, coverage: { mapped: 2, total: 5 }, lastChange: daysAgo(21), decisions30d: 37, activity30d: activity(4, 33, 0, 11) },
    { id: 'travel-policy', title: 'Travel and expenses policy', pageId: '626262', projectKey: 'EXP', version: 1, inForce: false, activeRules: 0, coverage: { mapped: 3, total: 9 }, lastChange: daysAgo(1), decisions30d: 0, activity30d: activity(0, 0, 0, 1) },
  ],
  notChecked30d: 0,
  truncated: false,
  anyPolicies: true,
  activitySince: daysAgo(30),
};
const NO_POLICIES: PolicyList = { policies: [], notChecked30d: 0, truncated: false, anyPolicies: false };
const RULES: PolicyRules = {
  policyId: POLICY_ID,
  rules: [
    { id: 'r-refund-500-v2', version: 2, n: N_MAIN, sentence: SENTENCE_MAIN, ns: [N_MAIN], sentences: [SENTENCE_MAIN], rule: RULE_500 },
    {
      id: 'r-refund-5000-v2', version: 2, n: N_BIG, sentence: SENTENCE_BIG, ns: [N_BIG],
      sentences: [SENTENCE_BIG], rule: words(5000, G, 'Pay refund', { requirement: { group: G, minCount: 2 } }),
    },
  ],
};

const people = ['Sam Okafor', 'Ana Silva', 'Lee Park', 'Mia Novak'];
/**
 * RFS-144 is the demo's hero request, and it is blocked (round-2 fix 2: it was a "Not checked: internal error" row on
 * the Policies home, which no live site shows for it). The two not-checked rows sit further down, one of each kind the
 * validator writes, worded as the server's decision views say them (src/domain/outcome.ts).
 */
const NOT_CHECKED_ROWS: Record<number, string> = { 7: notCheckedField('Amount'), 10: NOT_CHECKED_INTERNAL };
const ROWS: DecisionView[] = Array.from({ length: 12 }, (_, i) => {
  const result: DecisionView['result'] = i === 1 || i % 4 === 0 ? 'block' : NOT_CHECKED_ROWS[i] ? 'not_checked' : i === 6 ? 'indeterminate' : 'pass';
  const reason =
    result === 'block' ? BLOCK_REASON
      : result === 'not_checked' ? NOT_CHECKED_ROWS[i]
        : result === 'indeterminate' ? 'Not checked: Amount is empty, so Rulebook refused the transition.'
          : PASS_REASON;
  const vendor = i === 5 || i === 9;
  return decision({
    id: `row-${i}`,
    issueKey: vendor ? `FIN-${40 + i}` : `RFS-${145 - i}`,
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
    // an internal error is logged before any rule is placed: no rule, no citation
    ...(result === 'not_checked' && NOT_CHECKED_ROWS[i] === NOT_CHECKED_INTERNAL ? { cite: undefined, ruleId: undefined, rule: undefined } : {}),
  });
});
// the Policies home's Recent decisions (taste-3 ruling 4): the newest rows, as listPolicies sends them
POLICIES.recent = ROWS.slice(0, 5);
const page = (rows: DecisionView[], nextCursor: string | null = null): Result<DecisionPage> =>
  ok({ decisions: rows, nextCursor, morePages: nextCursor !== null });
const decisionsBy: Responder = (p) => {
  const rows = ROWS.filter((r) => (!p.result || r.result === p.result) && (!p.policyId || r.cite?.policyId === p.policyId));
  return page(rows, p.result ? null : 'next');
};

const ADMIN_NOT_SET_UP: SampleStatusResult = { state: 'not_set_up', canSetUp: true };
/** Step 11 of 13, 75 of 145 sample requests created: done = 10 config steps + 75, total = 10 + 2 x 145 + 1. */
export const SAMPLE_RUNNING_PROGRESS = {
  done: 85, total: 301, label: 'Creating sample requests (75 of 145)', step: 11, steps: 13, part: { done: 75, total: 145 },
};
const SAMPLE_RUNNING = {
  setupId: 's1', status: 'running', projectKey: 'RFS', group: G,
  // The live case of Task 16d, as the server's progressOf reports it (test: src/sampleProgress.test.ts).
  progress: SAMPLE_RUNNING_PROGRESS,
} as const;
const SAMPLE_READY: SampleStatusResult = {
  state: 'ready',
  view: {
    setupId: 's1', status: 'done', projectKey: 'RFS', group: G, progress: { done: 10, total: 10, label: 'Done' },
    links: { project: '/jira/software/projects/RFS', page: '/wiki/spaces/RBSAMPLE/pages/424242' },
    // from the real generator, as the setup computes them
    counts: generateSample(SAMPLE_SEED, new Date().toISOString().slice(0, 10)).counts,
  },
};
const HEALTH = { ok: true, rulesActive: 2, feedbackAnswers: 3, appVersion: '8.12.0', environment: 'PRODUCTION' } as unknown as Result<unknown>;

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

// ---- Try your own
const TRY_TRANSITIONS: TryTransitions = {
  projectKey: 'RFS',
  transitions: [{ id: '31', name: 'Pay refund' }, { id: '21', name: 'Approve refund' }, { id: '41', name: 'Close request' }],
};
const TRY_SPACES: TrySpaces = {
  spaces: [{ id: '200', key: 'RBSAMPLE', name: SAMPLE_SPACE_NAME }, { id: '300', key: 'OPS', name: 'Operations' }],
  defaultSpaceId: '200',
};
const TRANSITION_NAMES: Record<string, string> = { '31': 'Pay refund', '21': 'Approve refund', '41': 'Close request' };
/** A stand-in for the strict parser: enough to show each result state with sample data. */
const draftBy: Responder = (p) => {
  const text = String(p.text ?? '').replace(/\s+/g, ' ').trim();
  const step = TRANSITION_NAMES[String(p.transitionId)] ?? 'Pay refund';
  if (/\bpriority\b/i.test(text)) {
    // a rule on a field value (post-submit task B): Rulebook's own strict reader, on the sample project's catalog
    const parsed = parseSentence(
      { id: 'try-sentence', index: 0, text },
      [{ id: 'customfield_10050', name: 'Amount', type: 'number' }, { id: 'customfield_10051', name: 'Customer plan', type: 'option' }, { id: 'priority', name: 'Priority', type: 'option', options: ['Highest', 'High', 'Medium', 'Low', 'Lowest'] }],
      TRY_TRANSITIONS.transitions.map((t) => ({ ...t, toStatusId: `s${t.id}` })),
      { groups: [G, 'Support leads'], projectKey: 'RFS' },
    );
    if (!parsed.rule) return ok<TryDraft>({ needsHuman: parsed.needsHuman ?? 'it could not be read', sentence: text });
    const r = parsed.rule;
    const rule: RuleWordsView = { conditions: r.conditions, exceptions: r.exceptions, requirement: { group: r.requirement.group, minCount: r.requirement.minCount }, scope: { transitionName: r.scope.transitionName } };
    return ok<TryDraft>({ rule, ruleText: ruleSentence(rule), sentence: text, completed: false });
  }
  if (/\b(should|usually|may|judg)/i.test(text)) {
    return ok<TryDraft>({ needsHuman: 'is phrased as a suggestion ("may", "should", "usually" or similar), not a firm requirement', sentence: text });
  }
  const amount = Number((/\$\s*([\d,]+)/.exec(text)?.[1] ?? '500').replace(/,/g, ''));
  const group = /support leads/i.test(text) ? 'Support leads' : 'Finance';
  const completed = !/\bbefore\b/i.test(text);
  const sentence = completed ? `${text.replace(/[.!]+$/, '')} before ${step}.` : text;
  const rule = words(amount, group, step);
  return ok<TryDraft>({ rule, ruleText: `When Amount is over $${amount.toLocaleString('en-US')}, require 1 ${group} approval before ${step}.`, sentence, completed });
};
const TRY_CREATED: TryCreated = {
  pageId: '434343', title: policyTitle(PROJECT_NAME), spaceKey: 'RBSAMPLE', saved: 1, policyVersion: 1,
  message: 'Saved 1 draft rule for RFS. Drafts are not enforced until a person approves them in Rulebook.',
  enforcement: { transitionId: '31', transitionName: 'Pay refund', state: 'runs' },
};
const tryResponses = (over: Record<string, Responder> = {}) =>
  homeResponses({
    listAdminProjects: ok([{ key: 'RFS', name: PROJECT_NAME }]),
    listTryTransitions: ok(TRY_TRANSITIONS),
    draftFromSentence: draftBy,
    listCreatableSpaces: ok(TRY_SPACES),
    createPolicyFromSentence: ok(TRY_CREATED),
    ...over,
  });
/** Sets the sentence box the way typing does (React reads the native input event). */
async function typeSentence(root: HTMLElement, value: string) {
  const ta = await waitFor(() => root.querySelector<HTMLTextAreaElement>('.rb-try textarea'));
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, value);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(150);
}
/** Picks an option of the @atlaskit/select labelled `label` by keyboard (ArrowDown `down` times, then Enter). */
async function pick(root: HTMLElement, label: string, down = 1) {
  const l = await waitFor(() => [...root.querySelectorAll('label')].find((x) => x.textContent?.trim() === label) ?? null);
  const input = await waitFor(() => (l.htmlFor ? (root.ownerDocument.getElementById(l.htmlFor) as HTMLInputElement | null) : null));
  input.focus();
  for (let i = 0; i < down; i++) {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await wait(80);
  }
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await wait(150);
  input.blur();
}
const openTry = async (root: HTMLElement) => {
  await click(root, 'Try your own');
  await waitFor(() => root.querySelector('.rb-try textarea'));
  await wait(300); // projects, then the project's transitions
};
const tryDraft = (text: string) => async (root: HTMLElement) => {
  await openTry(root);
  await typeSentence(root, text);
  await wait(200);
  await click(root, 'Draft rule');
  await wait(500);
};
const LONG = `${'Refunds over $500 require Finance approval before Pay refund, and the request must cite the order number, the customer, the reason for the refund and the date it was asked for, '.repeat(3)}every time.`;

export const JIRA_SCENARIOS: Scenario[] = [
  // ---------------- issue panel
  { ...base, view: 'panel', name: 'loading', title: 'Loading', note: 'Skeleton while the governance loads.', extension: issuePanel, responses: { getIssueGovernance: 'pending' } },
  {
    ...base, view: 'panel', name: 'governed-pass', title: 'Governed, passed', note: `Governed by Refund policy v2 · §${N_MAIN}; last decision Passed with the Finance approval and field values.`,
    extension: issuePanel, responses: { getIssueGovernance: ok(panel()) },
  },
  {
    ...base, view: 'panel', name: 'governed-block', title: 'Governed, blocked', note: 'Blocked: the approver is not in Finance. Primary "Request Finance approval".',
    extension: issuePanel, responses: { getIssueGovernance: ok(BLOCKED_PANEL), requestApproval: ok({ posted: true, message: `Asked for ${G} approval in a comment on RFS-142.` }) },
  },
  {
    ...base, view: 'panel', name: 'requested', title: 'Approval requested', note: 'After "Request Finance approval": host Flag (bottom-left in Jira) and the inline confirmation.',
    extension: issuePanel, responses: { getIssueGovernance: ok(BLOCKED_PANEL), requestApproval: ok({ posted: true, message: `Asked for ${G} approval in a comment on RFS-142.` }) },
    after: (root) => click(root, `Request ${G} approval`),
  },
  {
    ...base, view: 'panel', name: 'request-refused', title: 'Request refused (repeat)', note: 'A second request within 10 minutes is refused plainly.',
    extension: issuePanel, responses: { getIssueGovernance: ok(BLOCKED_PANEL), requestApproval: { ok: false, error: 'Approval was already requested on this request in the last 10 minutes.' } },
    after: (root) => click(root, `Request ${G} approval`),
  },
  {
    ...base, view: 'panel', name: 'self-approval', title: 'Blocked: only the requester approved', note: "The requester's own approval is listed as \"requester: doesn't count\" (task 16p).",
    extension: issuePanel, responses: { getIssueGovernance: ok(SELF_APPROVED_PANEL) },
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
    ...base, view: 'panel', name: 'not-checked-internal', title: 'Last check not run (internal error)', note: 'Not checked: "Internal error." with the one next step (review the request by hand; Settings → Health).',
    extension: issuePanel, responses: { getIssueGovernance: ok(notCheckedPanel(NOT_CHECKED_INTERNAL, false)) },
  },
  {
    ...base, view: 'panel', name: 'not-checked-field', title: 'Last check not run (missing field)', note: 'Not checked: "Missing field." with the one next step (check the rule in the editor).',
    extension: issuePanel, responses: { getIssueGovernance: ok(notCheckedPanel(notCheckedField('Amount'), true)) },
  },
  {
    ...base, view: 'panel', name: 'not-governed', title: 'Not governed', note: '"Not governed by any Rulebook policy" (subtle).',
    extension: issuePanel, responses: { getIssueGovernance: ok(panel({ governedBy: [], lastCheck: null, history: [] })) },
  },
  {
    ...base, view: 'panel', name: 'no-decision', title: 'Governed, no decision yet', note: 'Governed, nothing checked yet: the pre-check says what moving it now would do.',
    extension: issuePanel, responses: { getIssueGovernance: ok(panel({ governedBy: governed(true, WOULD_BLOCK), lastCheck: null, history: [] })) },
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
    ...base, view: 'home', name: 'warming', title: 'Setting up (fresh install)',
    note: 'Task 16n: the first minute after install, the database is still being provisioned. Calm state, retried at 2 s and 4 s, then first run.',
    extension: home(),
    responses: homeResponses({
      listPolicies: (_p: unknown, n: number) => (n < 2 ? WARMING : ok(NO_POLICIES)),
      sampleStatus: (_p: unknown, n: number) => (n < 2 ? WARMING : ok(ADMIN_NOT_SET_UP)),
    }),
  },
  {
    ...base, view: 'home', name: 'first-run', title: 'First run (onboarding)', note: 'No policies, no sample: two paths in the home shell (nav present); the own-page steps collapsed.',
    extension: home(), responses: homeResponses({ listPolicies: ok(NO_POLICIES), sampleStatus: ok(ADMIN_NOT_SET_UP) }),
  },
  {
    ...base, view: 'home', name: 'sample-running', title: 'First run: sample setting up', note: 'After "Set up the sample": progress with the current step.',
    extension: home(),
    responses: homeResponses({
      listPolicies: ok(NO_POLICIES), sampleStatus: ok(ADMIN_NOT_SET_UP),
      sampleStart: ok(SAMPLE_RUNNING), sampleStep: 'pending',
    }),
    after: (root) => click(root, 'Set up the sample'),
  },
  {
    ...base, view: 'home', name: 'sample-paused', title: 'First run: sample setup paused', note: 'A step stopped with a plain reason; "Continue setup" resumes.',
    extension: home(),
    responses: homeResponses({
      listPolicies: ok(NO_POLICIES), sampleStatus: ok(ADMIN_NOT_SET_UP),
      sampleStart: ok(SAMPLE_RUNNING),
      sampleStep: ok({ ...SAMPLE_RUNNING, error: "Jira didn't answer while creating the sample requests. Continue setup to pick up where it stopped." }),
    }),
    after: (root) => click(root, 'Set up the sample'),
  },
  {
    ...base, view: 'home', name: 'sample-not-admin', title: 'First run: not a Jira admin', note: 'Only a Jira admin can set up the sample: says so, no button.',
    extension: home(), responses: homeResponses({ listPolicies: ok(NO_POLICIES), sampleStatus: ok({ state: 'not_set_up' }) }),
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
    ...base, view: 'home', name: 'policies-check-missing', title: 'Policy expanded: check not added', note: 'Pay refund does not run "Rulebook policy check": a warning lozenge on the row, the exact path in the rules (UI gate 2 J-B1).',
    extension: home(),
    responses: homeResponses({
      listPolicies: ok({ ...POLICIES, policies: POLICIES.policies.map((p, i) => (i === 0 ? { ...p, enforcement: [{ transitionId: '31', transitionName: 'Pay refund', state: 'missing' as const }] } : p)) }),
    }),
    after: async (root) => (await waitFor(() => root.querySelector<HTMLButtonElement>('button[aria-controls="rb-rules-sample-policy"]'))).click(),
  },
  {
    ...base, view: 'home', name: 'policies-rules-error', title: 'Policy expanded: rules error', note: "A policy's rules didn't load: plain error with retry inside the row.",
    extension: home(), responses: homeResponses({ getPolicyRules: { ok: false, error: "Rulebook couldn't do that right now. Try again in a moment." } }),
    after: async (root) => (await waitFor(() => root.querySelector<HTMLButtonElement>('button[aria-controls="rb-rules-sample-policy"]'))).click(),
  },
  {
    ...base, view: 'home', name: 'policies-with-warning', title: 'Policies with the not-checked warning', note: '3 transitions in 30 days couldn\'t be checked.',
    extension: home(), responses: homeResponses({ listPolicies: ok({ ...POLICIES, notChecked30d: 3 }) }),
  },
  {
    ...base, view: 'home', name: 'rule-link', title: 'Rule deep link', note: '#rule=<id> from a refusal: policy expanded, rule highlighted.',
    extension: home('#rule=r-refund-5000-v2'), responses: homeResponses({ listPolicies: ok({ ...POLICIES, focus: { policyId: POLICY_ID, ruleId: 'r-refund-5000-v2' } }) }),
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
    ...base, view: 'home', name: 'decisions-loading', title: 'Decisions: loading', note: 'Table skeleton under the filters.',
    extension: home(), responses: homeResponses({ listDecisions: 'pending' }),
    after: (root) => click(root, 'Decisions'),
  },
  {
    ...base, view: 'home', name: 'decisions-error', title: 'Decisions: error', note: "The decisions didn't load: plain error with retry; the filters stay.",
    extension: home(), responses: homeResponses({ listDecisions: { ok: false, error: "Rulebook couldn't do that right now. Try again in a moment." } }),
    after: (root) => click(root, 'Decisions'),
  },
  {
    ...base, view: 'home', name: 'decisions-more-error', title: 'Decisions: Load more failed', note: 'The rows already shown stay; the error replaces the button.',
    extension: home(),
    responses: homeResponses({ listDecisions: (p, n) => (n === 0 ? (decisionsBy as (p: Record<string, unknown>, n: number) => Result<unknown>)(p, n) : { ok: false, error: "Rulebook couldn't do that right now. Try again in a moment." }) }),
    after: async (root) => {
      await click(root, 'Decisions');
      await wait(500);
      await click(root, 'Load more');
    },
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
    ...base, view: 'home', name: 'decisions-hidden-newest', title: 'Decisions, newest all hidden', note: "The newest pages are all on requests the caller can't view: no count (security gate 2 L8) + Load older.",
    extension: home(), responses: homeResponses({ listDecisions: page([], 'next') }),
    after: (root) => click(root, 'Decisions'),
  },
  {
    ...base, view: 'home', name: 'decisions-filtered-empty', title: 'Decisions, filtered, empty', note: 'No decisions match: Clear filters.',
    extension: home(), responses: homeResponses({ listPolicies: ok({ ...POLICIES, notChecked30d: 1 }), listDecisions: page([]) }),
    after: (root) => click(root, 'See Decisions'),
  },
  {
    ...base, view: 'home', name: 'try-your-own', title: 'Try your own: empty (first-run hint)', note: 'No sentence yet: Sentences to try beside the box; the only project is preselected.',
    extension: home(), responses: tryResponses(), after: openTry,
  },
  {
    ...base, view: 'home', name: 'try-loading', title: 'Try your own: loading', note: 'Skeleton while your projects load.',
    extension: home(), responses: tryResponses({ listAdminProjects: 'pending' }), after: (root) => click(root, 'Try your own'),
  },
  {
    ...base, view: 'home', name: 'try-filled', title: 'Try your own: example filled', note: 'The example clicked in: counter, the transition it names preselected, Draft enabled.',
    extension: home(), responses: tryResponses(),
    after: async (root) => {
      await openTry(root);
      await click(root, TRY_EXAMPLE);
      await wait(200);
    },
  },
  {
    ...base, view: 'home', name: 'try-drafting', title: 'Try your own: drafting', note: 'Draft rule pressed: the result card skeleton.',
    extension: home(), responses: tryResponses({ draftFromSentence: 'pending' }), after: tryDraft('Refunds over $500 require Finance approval before Pay refund.'),
  },
  {
    ...base, view: 'home', name: 'try-rule', title: 'Try your own: the rule', note: 'The sentence, the rule (THE rule sentence), and Create policy page with the space picker.',
    extension: home(), responses: tryResponses(), after: tryDraft('Refunds over $2,000 require Finance approval before Pay refund.'),
  },
  {
    ...base, view: 'home', name: 'try-priority', title: 'Try your own: a rule on Priority', note: 'Post-submit task B: "High priority requests require Finance approval before Pay refund." drafted as a rule on a field value.',
    extension: home(), responses: tryResponses(), after: tryDraft('High priority requests require Finance approval before Pay refund.'),
  },
  {
    ...base, view: 'home', name: 'try-completed', title: 'Try your own: no step named', note: 'A sentence naming no step: the picked transition is added, and the card says so.',
    extension: home(), responses: tryResponses(),
    after: async (root) => {
      await openTry(root);
      await typeSentence(root, 'Every refund over $50 needs Support leads approval.');
      await pick(root, 'Transition it applies to', 2);
      await click(root, 'Draft rule');
      await wait(500);
    },
  },
  {
    ...base, view: 'home', name: 'try-created', title: 'Try your own: policy page created', note: 'Create policy page done: success with "Open in the editor".',
    extension: home(), responses: tryResponses(),
    after: async (root) => {
      await tryDraft('Refunds over $500 require Finance approval before Pay refund.')(root);
      await click(root, 'Create policy page');
      await wait(400);
    },
  },
  {
    ...base, view: 'home', name: 'try-created-no-check', title: 'Try your own: created, check not added', note: 'The workflow does not run "Rulebook policy check" on that transition: the warning with the exact path (UI gate 2 J-B1).',
    extension: home(), responses: tryResponses({ createPolicyFromSentence: ok({ ...TRY_CREATED, enforcement: { transitionId: '31', transitionName: 'Pay refund', state: 'missing' } }) }),
    after: async (root) => {
      await tryDraft('Refunds over $500 require Finance approval before Pay refund.')(root);
      await click(root, 'Create policy page');
      await wait(400);
    },
  },
  {
    ...base, view: 'home', name: 'try-existing', title: 'Try your own: page made earlier', note: 'After a reload, the same sentence, project and space: the earlier page, nothing created.',
    extension: home(), responses: tryResponses({ createPolicyFromSentence: ok({ ...TRY_CREATED, existing: true, message: 'Rulebook made a page for this sentence earlier.' }) }),
    after: async (root) => {
      await tryDraft('Refunds over $500 require Finance approval before Pay refund.')(root);
      await click(root, 'Create policy page');
      await wait(400);
    },
  },
  {
    ...base, view: 'home', name: 'try-needs-human', title: 'Try your own: needs a human', note: 'Soft wording: the plain reason and the phrasing tip.',
    extension: home(), responses: tryResponses(), after: tryDraft('Large refunds should usually get a second look from Finance before Pay refund.'),
  },
  {
    ...base, view: 'home', name: 'try-over-limit', title: 'Try your own: over 500 characters', note: 'Counter in red with the plain error; Draft disabled; nothing cut.',
    extension: home(), responses: tryResponses(),
    after: async (root) => {
      await openTry(root);
      await typeSentence(root, LONG);
    },
  },
  {
    ...base, view: 'home', name: 'try-error', title: 'Try your own: error', note: "The draft call failed: what happened, plainly.",
    extension: home(), responses: tryResponses({ draftFromSentence: { ok: false, error: "Rulebook couldn't do that right now. Try again in a moment." } }),
    after: tryDraft('Refunds over $500 require Finance approval before Pay refund.'),
  },
  {
    ...base, view: 'home', name: 'try-rovo-unavailable', title: 'Try your own: Rovo unavailable', note: '"Draft with Rovo" when Rovo is off: the note.',
    extension: home(), responses: tryResponses(), rovo: 'unavailable',
    after: async (root) => {
      await openTry(root);
      await click(root, TRY_EXAMPLE);
      await wait(150);
      await click(root, 'Draft with Rovo');
      await wait(300);
    },
  },
  {
    ...base, view: 'home', name: 'try-no-space', title: 'Try your own: no space to create in', note: 'The rule, but no Confluence space where the caller can add pages.',
    extension: home(), responses: tryResponses({ listCreatableSpaces: ok<TrySpaces>({ spaces: [], defaultSpaceId: null }) }),
    after: tryDraft('Refunds over $500 require Finance approval before Pay refund.'),
  },
  {
    ...base, view: 'home', name: 'try-not-admin', title: 'Try your own: not a project admin', note: 'No project you administer: why, the example and the sample link.',
    extension: home(), responses: tryResponses({ listAdminProjects: ok([]) }), after: (root) => click(root, 'Try your own'),
  },
  {
    ...base, view: 'home', name: 'try-needs-access', title: 'Try your own: needs access', note: "Forge's NEEDS_AUTHENTICATION on the project list.",
    extension: home(), responses: tryResponses({ listAdminProjects: 'consent' }), after: (root) => click(root, 'Try your own'),
  },
  {
    ...base, view: 'home', name: 'try-from-first-run', title: 'Try your own from the first run', note: 'First run: "Try one sentence from your policy first" opens the Try view with the nav.',
    extension: home(), responses: tryResponses({ listPolicies: ok(NO_POLICIES), sampleStatus: ok(ADMIN_NOT_SET_UP) }),
    after: async (root) => {
      await click(root, 'Try one sentence');
      await wait(300);
    },
  },
  {
    ...base, view: 'home', name: 'settings', title: 'Settings', note: 'Health, sample status, app version. Read-only.',
    extension: home(), responses: homeResponses(),
    after: (root) => click(root, 'Settings'),
  },
  {
    ...base, view: 'home', name: 'settings-loading', title: 'Settings: loading', note: 'Status skeleton while health loads.',
    extension: home(), responses: homeResponses({ health: 'pending' }),
    after: (root) => click(root, 'Settings'),
  },
  {
    ...base, view: 'home', name: 'settings-error', title: 'Settings: error', note: "Rulebook's status didn't load: plain error with retry.",
    extension: home(), responses: homeResponses({ health: { ok: false, error: "Rulebook couldn't do that right now. Try again in a moment." } }),
    after: (root) => click(root, 'Settings'),
  },
  {
    ...base, view: 'home', name: 'admin-settings', title: 'Jira admin page: Rulebook settings', note: 'Apps → Rulebook settings: the same read-only status, plus Open Rulebook.',
    extension: { type: 'jira:adminPage' }, responses: homeResponses(),
  },
  {
    ...base, view: 'home', name: 'admin-needs-access', title: 'Jira admin page: needs access', note: "Forge's NEEDS_AUTHENTICATION on the admin page.",
    extension: { type: 'jira:adminPage' }, responses: homeResponses({ health: 'consent', sampleStatus: 'consent' }),
  },
  {
    ...base, view: 'home', name: 'error', title: 'Error', note: 'SectionMessage with retry.',
    extension: home(), responses: homeResponses({ listPolicies: { ok: false, error: "Rulebook couldn't do that right now. Try again in a moment." } }),
  },
  {
    ...base, view: 'home', name: 'over-limit', title: 'Over the browse limit', note: 'listPolicies refused by the browse limiter (security gate 2 M1(a)): the limit copy in the shell, with retry.',
    extension: home(), responses: homeResponses({ listPolicies: { ok: false, error: LIMIT_COPY } }),
  },
  {
    ...base, view: 'home', name: 'decisions-over-limit', title: 'Decisions: over the browse limit', note: 'listDecisions refused by the browse limiter: the limit copy under the filters, with retry.',
    extension: home(), responses: homeResponses({ listDecisions: { ok: false, error: LIMIT_COPY } }),
    after: (root) => click(root, 'Decisions'),
  },
  {
    ...base, view: 'home', name: 'needs-access', title: 'Needs access (consent)', note: "Forge's NEEDS_AUTHENTICATION.",
    extension: home(), responses: homeResponses({ listPolicies: 'consent' }),
  },
];
