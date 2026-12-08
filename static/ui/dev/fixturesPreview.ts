/**
 * DEV HARNESS ONLY. SAMPLE DATA for the impact preview states: a made-up refund project (RFS), 140 past refunds over
 * 30 days and 9 open ones, replayed against a "$500 -> $300" edit. None of it is a real customer or record.
 * Outcomes and reasons are computed from each request's amount, plan and approvals with the same wording the evaluator
 * uses (src/domain/ruleWords.ts), so the headline and the strip agree with the rows.
 */
import { conditionWords, requirementWords } from '../../../src/domain/ruleWords';
import type { ReplayRowView, ReplaySentenceView, ReplayView, Result, StartReplayResult } from '../src/types';

const DAY = 86_400_000;
const NOW = Date.now();
const iso = (t: number) => new Date(t).toISOString();
const ymd = (t: number) => iso(t).slice(0, 10);
const ok = <T,>(data: T): Result<T> => ({ ok: true, data });

const NAMES = ['Dana Lee', 'Omar Haddad', 'Priya Natarajan', 'Jonas Berg'];
const PLANS = ['Pro', 'Pro', 'Standard', 'Enterprise', 'Pro', 'Standard', 'Free'];
const scope = { transitionName: 'Pay refund' };
const cond = (limit: number) => ({ fieldId: 'customfield_10050', fieldName: 'Amount', op: '>' as const, value: limit });

type Verdict = ReplayRowView['before'];
function judge(amount: number, plan: string, approved: boolean, limit: number): { v: Verdict; reason: string } {
  const big = amount > 5000;
  const lim = big ? 5000 : limit;
  const need = big ? 2 : 1;
  if (amount <= limit) return { v: 'not_applicable', reason: `The rule does not apply because the condition "${conditionWords(cond(limit))}" is not met.` };
  if (!big && plan === 'Enterprise') return { v: 'not_applicable', reason: 'The rule does not apply because of the exception "Customer plan is Enterprise".' };
  const words = requirementWords({ requirement: { group: 'Finance', minCount: need }, scope } as never);
  const lead = `When ${conditionWords(cond(lim))}, ${words} is required`;
  if (approved && need === 1) return { v: 'pass', reason: `${lead}, and it was given.` };
  return { v: 'block', reason: `${lead}, but only ${approved ? 1 : 0} valid approval${approved ? ' was' : 's were'} found.` };
}

/** The replay rows for an edit from `from` to `to` dollars (the first rule's threshold). */
export function sampleRows(from = 500, to = 300, pastCount = 140, openCount = 9, windowDays = 30): ReplayRowView[] {
  const rows: ReplayRowView[] = [];
  for (let i = 0; i < pastCount + openCount; i++) {
    const open = i >= pastCount;
    const seed = (Math.imul(i + 17, 2654435761) >>> 8) % 1000;
    const amount = open ? 180 + ((i * 131) % 520) : [45, 80, 120, 160, 210, 260, 320, 340, 380, 420, 450, 480, 560, 640, 720, 890, 1240, 1900, 3200, 6400][seed % 20];
    const plan = PLANS[(i * 3) % PLANS.length];
    const approved = open ? i % 5 === 0 : amount > from ? seed % 10 < 8 : seed % 10 < 2;
    const at = open ? NOW - ((i * 5) % 20) * DAY : NOW - windowDays * DAY + Math.floor(((i + 0.5) / pastCount) * windowDays * DAY) - (seed % 3) * 3_600_000;
    const before = judge(amount, plan, approved, from);
    const after = judge(amount, plan, approved, to);
    rows.push({
      key: `RFS-${open ? 300 + i : 120 + i}`,
      open,
      date: ymd(at),
      dateSource: 'request',
      ...(open ? {} : { transitionAt: iso(at + 2 * 3_600_000) }),
      amount,
      amountField: 'Amount',
      values: [{ field: 'Customer plan', value: plan }],
      approvers: approved ? [{ name: NAMES[i % NAMES.length], at: iso(at + 3_600_000), decision: 'approved' }] : [],
      before: before.v,
      after: after.v,
      reason: after.reason,
    });
  }
  // one late approval, shown as such
  const late = rows.find((r) => !r.open && r.before === 'pass' && r.after === 'block');
  if (late) late.approvers = [{ name: 'Omar Haddad', at: iso(Date.parse(late.transitionAt ?? iso(NOW)) + 5 * 3_600_000), decision: 'approved', late: true }];
  return rows;
}

const stops = (v: Verdict) => v === 'block' || v === 'indeterminate';
function summary(rows: ReplayRowView[]) {
  const past = rows.filter((r) => !r.open);
  return {
    total: rows.length,
    blockedBefore: past.filter((r) => stops(r.before)).length,
    blockedAfter: past.filter((r) => stops(r.after)).length,
    newlyBlocked: past.filter((r) => stops(r.after) && !stops(r.before)).map((r) => r.key),
    newlyAllowed: past.filter((r) => stops(r.before) && !stops(r.after)).map((r) => r.key),
    openAffected: rows.filter((r) => r.open && stops(r.after) && !stops(r.before)).map((r) => r.key),
  };
}

export const DIFF_300: ReplaySentenceView[] = [
  {
    kind: 'changed',
    before: 'Refunds over $500 require Finance approval before Pay refund.',
    after: 'Refunds over $300 require Finance approval before Pay refund.',
    preview: 'previewed',
  },
];
export const DIFF_800: ReplaySentenceView[] = [
  {
    kind: 'changed',
    before: 'Refunds over $500 require Finance approval before Pay refund.',
    after: 'Refunds over $800 require Finance approval before Pay refund.',
    preview: 'previewed',
  },
];
export const DIFF_NOTES: ReplaySentenceView[] = [
  ...DIFF_300,
  {
    kind: 'added',
    after: 'Refunds to a new card should be checked by Finance where appropriate.',
    preview: 'not_previewed',
    reason: 'needs a human (relies on judgment: "where appropriate"); not previewed',
  },
];

export function started(o: Partial<StartReplayResult> = {}): StartReplayResult {
  const windowDays = o.windowDays ?? 30;
  return {
    replayId: `sample-replay-${windowDays}`, expected: 149, windowDays, windowStart: iso(NOW - windowDays * DAY), windowEnd: iso(NOW),
    sentences: DIFF_300, notPreviewed: [], notes: [], ...o,
  };
}

export function replayView(o: { status?: ReplayView['status']; progress?: number; rows?: ReplayRowView[]; extra?: Partial<NonNullable<ReplayView['result']>>; view?: Partial<ReplayView>; start?: StartReplayResult } = {}): ReplayView {
  const st = o.start ?? started();
  const status = o.status ?? 'done';
  const rows = o.rows ?? sampleRows();
  return {
    replayId: st.replayId, status, progress: status === 'done' ? 100 : o.progress ?? 0, windowStart: st.windowStart, windowEnd: st.windowEnd,
    expected: st.expected, sentences: st.sentences, notPreviewed: st.notPreviewed, notes: st.notes,
    ...(status === 'done' ? { result: { ...summary(rows), rows, hidden: 0, failed: [], partial: false, elapsedMs: 41_000, ...o.extra } } : {}),
    ...o.view,
  };
}

/** startReplay answers per window (the payload's windowDays), so the window control re-runs with matching dates. */
export const startFor = (o: Partial<StartReplayResult> = {}) => (p: Record<string, unknown>) =>
  ok(started({ ...o, windowDays: Number(p.windowDays ?? 30) }));

/** getReplay: running at `steps` percents, then done. */
export const progressing = (steps: number[], done: () => ReplayView) => (_p: Record<string, unknown>, n: number) =>
  ok(n < steps.length ? replayView({ status: n === 0 ? 'queued' : 'running', progress: steps[n] }) : done());

export const okResult = ok;
