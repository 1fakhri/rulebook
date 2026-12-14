/**
 * The sample's own impact story, computed in code: the requests Rulebook's setup creates (the real generator,
 * src/sample/data.ts, at its fixed seed), each judged by the real evaluator under the sample rule at two thresholds.
 * The first run's "What you'll see" example draws the real OutcomeStrip and headline from these rows (taste-4 ruling 1),
 * and the dev harness's preview fixtures (dev/fixturesPreview.ts) use the same rows, so both tell the live sample's
 * story. Only pure domain modules are imported (no Forge, no platform code); none of it is a real customer or record.
 */
import { evaluateRule } from '../../../src/domain/evaluate';
import { buildEvidence } from '../../../src/domain/evidence';
import type { Rule } from '../../../src/domain/rules';
import { FIELD, JUDGE, SAMPLE_GROUP, SAMPLE_SEED, generateSample, historyOf, sampleRule, type SampleRequest } from '../../../src/sample/data';
import { groupRows, type HeadlineFigures } from './previewModel';
import type { ReplayRowView } from './types';

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString();
const ymd = (t: number) => iso(t).slice(0, 10);

type Verdict = ReplayRowView['before'];

/** The sample rule at a threshold, with a stable id per threshold. */
export const sampleRuleAt = (n: number): Rule => ({ ...sampleRule(n), id: `r-refund-${n}` });

/** The sample's main sentence at a threshold (the page's §2 says $500). */
export const sampleSentenceAt = (n: number, group = SAMPLE_GROUP) =>
  `Refunds over $${n.toLocaleString('en-US')} require ${group} approval before payment unless the customer is on an Enterprise plan.`;

/** One request judged as the validator would: its status history -> evidence -> the evaluator. */
function judge(r: SampleRequest, rule: Rule): { result: Verdict; reason: string } {
  const base = Date.parse('2026-01-01T00:00:00.000Z');
  const issue = {
    id: String(r.seq),
    key: r.ref,
    fields: {
      [FIELD.amount]: r.amount, [FIELD.plan]: { value: r.plan },
      reporter: { accountId: r.requesterIsJudge ? JUDGE : 'rulebook-app' }, creator: { accountId: 'rulebook-app' },
    },
  };
  const governed = r.open ? { toStatusId: 'paid', at: iso(base + (r.steps.length + 1) * 60_000) } : { toStatusId: 'paid' };
  const ev = buildEvidence(issue, historyOf(r, base), { present: false, entries: [] }, { [JUDGE]: [SAMPLE_GROUP] }, governed);
  const out = evaluateRule(rule, ev);
  return { result: out.result, reason: out.reason };
}

/** The approvals the setup records, as the preview's rows show them. */
function approversOf(r: SampleRequest, at: number, approver: string): ReplayRowView['approvers'] {
  const t = iso(at + 3_600_000);
  if (r.scenario === 'approved') return [{ name: approver, at: t, decision: 'approved' }];
  if (r.scenario === 'late') return [{ name: approver, at: iso(at + 5 * 3_600_000), decision: 'approved', late: true }];
  if (r.scenario === 'self') return [{ name: 'The requester', at: t, decision: 'approved' }];
  if (r.scenario === 'withdrawn') return [{ name: approver, at: t, decision: 'declined' }];
  return [];
}

/**
 * The replay rows for an edit from `from` to `to` dollars: the sample's 145 requests, keys RFS-1..RFS-145 (the open
 * ones last, as on a live site), only those of the last `windowDays` days.
 */
export function sampleImpactRows(o: { from?: number; to?: number; windowDays?: number; now?: number; approver?: string } = {}): ReplayRowView[] {
  const { from = 500, to = 300, windowDays = 30, now = Date.now(), approver = `A ${SAMPLE_GROUP} approver` } = o;
  const sample = generateSample(SAMPLE_SEED, ymd(now));
  const before = sampleRuleAt(from);
  const after = sampleRuleAt(to);
  const since = ymd(now - windowDays * DAY);
  return sample.requests
    .filter((r) => r.open || r.requestDate >= since)
    .map((r) => {
      const at = Date.parse(`${r.requestDate}T10:00:00.000Z`) + (r.seq % 7) * 3_600_000;
      const b = judge(r, before);
      const a = judge(r, after);
      return {
        key: `RFS-${r.seq}`,
        issueType: { name: 'Task' },
        open: r.open,
        date: r.requestDate,
        dateSource: 'request' as const,
        ...(r.open ? {} : { transitionAt: iso(at + 2 * 3_600_000) }),
        amount: r.amount,
        amountField: 'Amount',
        values: [{ field: 'Customer plan', value: r.plan }],
        approvers: approversOf(r, at, approver),
        before: b.result,
        after: a.result,
        reason: a.reason,
        ruleId: after.id,
      };
    });
}

/** THE rule words of the sample rule at a threshold (the shape the preview's result carries). */
export function sampleRuleWords(n: number) {
  const r = sampleRuleAt(n);
  return [{
    id: r.id,
    rule: {
      conditions: r.conditions, exceptions: r.exceptions,
      requirement: { group: r.requirement.group, minCount: r.requirement.minCount },
      scope: { transitionName: r.scope.transitionName },
    },
  }];
}

/** The first run's example: the $500 -> $300 edit over the last 30 days, with its window. */
export function sampleImpactExample(now = Date.now()) {
  const windowDays = 30;
  return {
    from: 500,
    to: 300,
    windowDays,
    windowStart: iso(now - windowDays * DAY),
    windowEnd: iso(now),
    rows: sampleImpactRows({ windowDays, now }),
    rules: sampleRuleWords(300),
  };
}

/** The example's headline figures, counted from its rows (never literals), as the preview's headline counts them. */
export function exampleFigures(rows: ReplayRowView[], windowDays: number, group = SAMPLE_GROUP): HeadlineFigures {
  const g = groupRows(rows);
  return {
    newlyBlocked: g.newlyBlocked.length,
    pastTotal: g.past.length,
    openAffected: g.openAffected.length,
    newlyAllowed: g.newlyAllowed.length,
    windowDays,
    group,
  };
}
