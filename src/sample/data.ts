import { evaluateRule } from '../domain/evaluate';
import { buildEvidence } from '../domain/evidence';
import type { Rule } from '../domain/rules';
import type { HistoryEntry, JiraIssue } from '../platform/jira';

/**
 * The sample's data, generated deterministically (no platform calls): 140 past refund requests spread over the last
 * 30 days by Request date, plus 5 open ones. Each request carries an approval scenario, which setup turns into real
 * Jira transitions (the judge is the actor of "Approve", so approvals happen in real time, in order):
 *
 * - approved: Approve, then Pay refund (approved in time by Finance).
 * - none: Pay refund with no approval.
 * - late: Pay refund, Reopen, Approve, Pay refund (the approval comes after the first payment).
 * - self: the judge is the requester (reporter) and approves their own request, then Pay refund.
 * - withdrawn: Approve, Withdraw approval, Pay refund.
 *
 * The counts are computed, never written down: each request's evidence is built the way the validator builds it
 * (buildEvidence over a status history), then evaluateRule runs under the $500 and the $300 rule.
 */

export const SAMPLE_SEED = 20261288;
export const PAST_COUNT = 140;
export const OPEN_COUNT = 5;
export const WINDOW_DAYS = 30;
/**
 * Realistic names (taste-3 ruling 1, reversing taste-2 ruling 7): the sample is labelled once per surface owner instead
 * (the page's last paragraph, the project description, the `rulebook-sample` issue label and Rulebook's own setup copy).
 * A name someone else holds is never adopted: setup makes "Finance 2"... instead (src/sample/setup.ts).
 */
export const SAMPLE_GROUP = 'Finance';
export const SAMPLE_PROJECT_NAME = 'Refunds';
export const SAMPLE_SPACE_NAME = 'Finance policies';
export const SAMPLE_LABEL = 'rulebook-sample';
export const PLANS = ['Free', 'Pro', 'Enterprise'] as const;
export type Plan = (typeof PLANS)[number];
export type Scenario = 'approved' | 'none' | 'late' | 'self' | 'withdrawn';
export type Step = 'approve' | 'withdraw' | 'pay' | 'reopen';

export type SampleRequest = {
  /** 1-based position in creation order (past requests oldest first, then the open ones). */
  seq: number;
  /** Unique reference, also in the summary: lets setup find an issue it created again. */
  ref: string;
  summary: string;
  customer: string;
  reason: string;
  amount: number;
  plan: Plan;
  /** YYYY-MM-DD */
  requestDate: string;
  open: boolean;
  scenario: Scenario;
  /** The judge is the requester (the issue's reporter). */
  requesterIsJudge: boolean;
  steps: Step[];
};

export type SampleCounts = {
  past: number;
  open: number;
  /** Past requests the $500 rule blocks. */
  blockedAt500: number;
  /** Past requests the $300 rule blocks. */
  blockedAt300: number;
  /** Past requests blocked at $300 but not at $500. */
  newlyBlocked: number;
  /** Open requests that would need (and lack) approval under $300 but not under $500, if paid now. */
  openAffected: number;
  scenarios: Record<Scenario, number>;
};

export type Sample = { seed: number; today: string; requests: SampleRequest[]; counts: SampleCounts };

/** mulberry32: small, fast, seedable PRNG; returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CUSTOMERS = [
  'Bluefin Studio', 'Harbor & Pine', 'Kettle Analytics', 'Northgate Dental', 'Orchid Logistics', 'Pebble Robotics',
  'Quarry Lane Books', 'Redwood Clinics', 'Saltmarsh Media', 'Tidewater Labs', 'Umber Coffee Co', 'Vantage Rowing',
  'Willow Health', 'Yellowtail Foods', 'Aster Legal', 'Brightwork Tools', 'Cobalt Kitchens', 'Driftwood Hotels',
  'Ember Fitness', 'Fernhill Schools', 'Granite Payroll', 'Hollow Oak Games', 'Ironbridge Freight', 'Juniper Florists',
];
const REASONS = [
  'Duplicate charge', 'Charged after cancellation', 'Service outage credit', 'Overbilled seats', 'Annual plan downgrade',
  'Billing error', 'Unused add-on', 'Cancelled within trial',
];

export const STEPS: Record<Scenario, { past: Step[]; open: Step[] }> = {
  approved: { past: ['approve', 'pay'], open: ['approve'] },
  none: { past: ['pay'], open: [] },
  late: { past: ['pay', 'reopen', 'approve', 'pay'], open: [] },
  self: { past: ['approve', 'pay'], open: [] },
  withdrawn: { past: ['approve', 'withdraw', 'pay'], open: [] },
};

const round2 = (n: number): number => Math.round(n * 100) / 100;
const pick = <T>(rand: () => number, list: readonly T[]): T => list[Math.floor(rand() * list.length)];
const between = (rand: () => number, lo: number, hi: number): number => round2(lo + rand() * (hi - lo));

function isoDay(today: string, daysAgo: number): string {
  const t = Date.parse(`${today}T12:00:00.000Z`);
  return new Date(t - daysAgo * 86_400_000).toISOString().slice(0, 10);
}

function pastAmount(rand: () => number): number {
  const r = rand();
  if (r < 0.55) return between(rand, 15, 299);
  if (r < 0.66) return between(rand, 305, 495);
  if (r < 0.95) return between(rand, 520, 2400);
  return between(rand, 2600, 4800);
}

function pastPlan(rand: () => number): Plan {
  const r = rand();
  return r < 0.35 ? 'Free' : r < 0.8 ? 'Pro' : 'Enterprise';
}

function pastScenario(rand: () => number, amount: number, plan: Plan): Scenario {
  const r = rand();
  if (amount > 500 && plan !== 'Enterprise') {
    if (r < 0.72) return 'approved';
    if (r < 0.8) return 'none';
    if (r < 0.88) return 'late';
    if (r < 0.94) return 'self';
    return 'withdrawn';
  }
  return r < 0.12 ? 'approved' : 'none';
}

/** Open requests: three just over $300, one well over $500 (the refusal demo), one approved and ready to pay. */
const OPEN_TEMPLATE: { lo: number; hi: number; scenario: Scenario }[] = [
  { lo: 310, hi: 490, scenario: 'none' },
  { lo: 310, hi: 490, scenario: 'none' },
  { lo: 310, hi: 490, scenario: 'none' },
  { lo: 1100, hi: 2400, scenario: 'none' },
  { lo: 600, hi: 1500, scenario: 'approved' },
];

export function generateSample(
  seed: number = SAMPLE_SEED,
  today: string = new Date().toISOString().slice(0, 10),
  group: string = SAMPLE_GROUP,
): Sample {
  const rand = mulberry32(seed);
  const past: Omit<SampleRequest, 'seq' | 'ref' | 'summary'>[] = [];
  for (let i = 0; i < PAST_COUNT; i++) {
    const daysAgo = 1 + Math.floor(rand() * (WINDOW_DAYS - 1));
    const amount = pastAmount(rand);
    const plan = pastPlan(rand);
    const scenario = pastScenario(rand, amount, plan);
    past.push({
      customer: pick(rand, CUSTOMERS),
      reason: pick(rand, REASONS),
      amount,
      plan,
      requestDate: isoDay(today, daysAgo),
      open: false,
      scenario,
      requesterIsJudge: scenario === 'self',
      steps: STEPS[scenario].past,
    });
  }
  // Oldest first, so issue keys rise with the request date (stable for equal dates).
  past.sort((a, b) => (a.requestDate < b.requestDate ? -1 : a.requestDate > b.requestDate ? 1 : 0));
  const open = OPEN_TEMPLATE.map((t) => ({
    customer: pick(rand, CUSTOMERS),
    reason: pick(rand, REASONS),
    amount: between(rand, t.lo, t.hi),
    plan: (rand() < 0.5 ? 'Free' : 'Pro') as Plan,
    requestDate: isoDay(today, Math.floor(rand() * 3)),
    open: true,
    scenario: t.scenario,
    requesterIsJudge: false,
    steps: STEPS[t.scenario].open,
  }));
  const requests: SampleRequest[] = [...past, ...open].map((r, i) => {
    const ref = `R-${1001 + i}`;
    return { ...r, seq: i + 1, ref, summary: `${r.reason}: ${r.customer} (${ref})` };
  });
  return { seed, today, requests, counts: countSample(requests, group) };
}

// ---------------------------------------------------------------------------------------------------------------
// Counts: the same evidence path as the validator (status history -> buildEvidence -> evaluateRule).

/** Logical field ids of the generated data; setup maps them to the real custom field ids. */
export const FIELD = { amount: 'amount', plan: 'plan' } as const;
const STATUS = { requested: 'requested', approved: 'approved', paid: 'paid' } as const;
const STATUS_NAME: Record<string, string> = { requested: 'Requested', approved: 'Approved', paid: 'Paid' };
const TO: Record<Step, string> = { approve: STATUS.approved, withdraw: STATUS.requested, pay: STATUS.paid, reopen: STATUS.requested };
export const JUDGE = 'judge';
const APP_USER = 'rulebook-app';

/** The sample policy's main rule at a threshold: Amount over N needs one Finance approval before Pay refund, unless Enterprise. */
export function sampleRule(
  threshold: number,
  ids: { amount: string; plan: string; toStatusId: string; transitionId: string } = {
    amount: FIELD.amount, plan: FIELD.plan, toStatusId: STATUS.paid, transitionId: 'pay',
  },
  group: string = SAMPLE_GROUP,
): Rule {
  return {
    id: `sample-${threshold}`,
    policyId: 'sample',
    version: 1,
    status: 'active',
    sentenceIds: [],
    scope: { projectKey: 'RFS', transitionId: ids.transitionId, transitionName: 'Pay refund', toStatusId: ids.toStatusId },
    conditions: [{ fieldId: ids.amount, fieldName: 'Amount', op: '>', value: threshold }],
    exceptions: [{ fieldId: ids.plan, fieldName: 'Customer plan', op: '=', value: 'Enterprise' }],
    requirement: { type: 'approval', group, minCount: 1, timing: 'before_transition' },
  };
}

/** Status history the setup will produce for a request (one minute apart, from a fixed base). */
export function historyOf(r: SampleRequest, base = Date.parse('2026-01-01T00:00:00.000Z')): HistoryEntry[] {
  return r.steps.map((s, i) => ({
    to: TO[s],
    toName: STATUS_NAME[TO[s]],
    at: new Date(base + (i + 1) * 60_000).toISOString(),
    accountId: JUDGE,
    displayName: 'Judge',
  }));
}

/** Outcome of the rule for a request: past ones at their first payment, open ones as if paid right after their history. */
export function outcomeOf(r: SampleRequest, rule: Rule, group: string = rule.requirement.group): ReturnType<typeof evaluateRule>['result'] {
  const base = Date.parse('2026-01-01T00:00:00.000Z');
  const issue: JiraIssue = {
    id: String(r.seq),
    key: r.ref,
    fields: {
      [FIELD.amount]: r.amount,
      [FIELD.plan]: { value: r.plan },
      reporter: { accountId: r.requesterIsJudge ? JUDGE : APP_USER },
      creator: { accountId: APP_USER },
    },
  };
  const governed = r.open
    ? { toStatusId: STATUS.paid, at: new Date(base + (r.steps.length + 1) * 60_000).toISOString() }
    : { toStatusId: STATUS.paid };
  const ev = buildEvidence(issue, historyOf(r, base), { present: false, entries: [] }, { [JUDGE]: [group] }, governed);
  return evaluateRule(rule, ev).result;
}

/** `group`: the approvers' group the setup really uses (the judge is in it). */
export function countSample(requests: SampleRequest[], group: string = SAMPLE_GROUP): SampleCounts {
  const at500 = sampleRule(500, undefined, group);
  const at300 = sampleRule(300, undefined, group);
  const past = requests.filter((r) => !r.open);
  const open = requests.filter((r) => r.open);
  const blocked = (r: SampleRequest, rule: Rule) => outcomeOf(r, rule) === 'block';
  const scenarios: Record<Scenario, number> = { approved: 0, none: 0, late: 0, self: 0, withdrawn: 0 };
  for (const r of past) scenarios[r.scenario]++;
  return {
    past: past.length,
    open: open.length,
    blockedAt500: past.filter((r) => blocked(r, at500)).length,
    blockedAt300: past.filter((r) => blocked(r, at300)).length,
    newlyBlocked: past.filter((r) => blocked(r, at300) && !blocked(r, at500)).length,
    openAffected: open.filter((r) => blocked(r, at300) && !blocked(r, at500)).length,
    scenarios,
  };
}
