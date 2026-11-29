import { describe, expect, it } from 'vitest';
import { evaluateRule } from '../../src/domain/evaluate';
import type { Evidence } from '../../src/domain/rules';
import {
  FIELD, JUDGE, OPEN_COUNT, PAST_COUNT, SAMPLE_GROUP, SAMPLE_SEED, STEPS, WINDOW_DAYS, generateSample, sampleRule, type SampleRequest,
} from '../../src/sample/data';

const TODAY = '2026-12-05';

/**
 * Evidence built straight from the scenario (independently of the generator's history -> buildEvidence path):
 * approvals with explicit times relative to the payment at t=10.
 */
function evidenceOf(r: SampleRequest): Evidence {
  const t = (m: number) => new Date(Date.UTC(2026, 0, 1, 0, m)).toISOString();
  const judge = (m: number, decision: 'approved' | 'declined' = 'approved') => ({ accountId: JUDGE, displayName: 'Judge', groups: [SAMPLE_GROUP], at: t(m), decision });
  const approvals: Evidence['approvals'] =
    r.scenario === 'approved' ? [judge(5)]
    : r.scenario === 'late' ? [judge(20)]
    : r.scenario === 'self' ? [judge(5)]
    : r.scenario === 'withdrawn' ? [judge(5), judge(7, 'declined')]
    : [];
  return {
    fields: { [FIELD.amount]: r.amount, [FIELD.plan]: { value: r.plan } },
    approvals,
    requesterAccountId: r.requesterIsJudge ? JUDGE : 'someone-else',
    transitionAt: t(10),
  };
}

const blocked = (r: SampleRequest, threshold: number) => evaluateRule(sampleRule(threshold), evidenceOf(r)).result === 'block';

describe('sample data generator', () => {
  it('generator is deterministic for seed', () => {
    const a = generateSample(SAMPLE_SEED, TODAY);
    const b = generateSample(SAMPLE_SEED, TODAY);
    expect(b).toEqual(a);
    const other = generateSample(SAMPLE_SEED + 1, TODAY);
    expect(other.requests.map((r) => r.amount)).not.toEqual(a.requests.map((r) => r.amount));
    // the date only moves the Request dates, never the amounts, plans or scenarios
    const later = generateSample(SAMPLE_SEED, '2027-01-20');
    expect(later.requests.map(({ amount, plan, scenario }) => ({ amount, plan, scenario }))).toEqual(
      a.requests.map(({ amount, plan, scenario }) => ({ amount, plan, scenario })),
    );
    expect(later.counts).toEqual(a.counts);
  });

  it('reports counts consistent with evaluateRule under both thresholds', () => {
    const { requests, counts } = generateSample(SAMPLE_SEED, TODAY);
    const past = requests.filter((r) => !r.open);
    const open = requests.filter((r) => r.open);
    expect(counts.past).toBe(past.length);
    expect(counts.open).toBe(open.length);
    expect(counts.blockedAt500).toBe(past.filter((r) => blocked(r, 500)).length);
    expect(counts.blockedAt300).toBe(past.filter((r) => blocked(r, 300)).length);
    expect(counts.newlyBlocked).toBe(past.filter((r) => blocked(r, 300) && !blocked(r, 500)).length);
    expect(counts.newlyBlocked).toBe(counts.blockedAt300 - counts.blockedAt500); // $300 is strictly wider than $500
    // open requests: as if paid now, after their history
    const openNow = (r: SampleRequest, th: number) =>
      evaluateRule(sampleRule(th), { ...evidenceOf(r), transitionAt: new Date(Date.UTC(2026, 0, 2)).toISOString() }).result === 'block';
    expect(counts.openAffected).toBe(open.filter((r) => openNow(r, 300) && !openNow(r, 500)).length);
    for (const s of Object.keys(counts.scenarios) as (keyof typeof counts.scenarios)[]) {
      expect(counts.scenarios[s]).toBe(past.filter((r) => r.scenario === s).length);
    }
  });

  it('tells the story the seed was picked for (ranges, not literals)', () => {
    const { counts } = generateSample(SAMPLE_SEED, TODAY);
    expect(counts.newlyBlocked).toBeGreaterThanOrEqual(10);
    expect(counts.newlyBlocked).toBeLessThanOrEqual(15);
    expect(counts.openAffected).toBeGreaterThanOrEqual(2);
    expect(counts.openAffected).toBeLessThanOrEqual(4);
    for (const s of ['late', 'self', 'withdrawn'] as const) expect(counts.scenarios[s]).toBeGreaterThan(0);
  });

  it('140 past requests within the 30-day window, oldest first, then 5 open ones', () => {
    const { requests } = generateSample(SAMPLE_SEED, TODAY);
    expect(requests).toHaveLength(PAST_COUNT + OPEN_COUNT);
    const past = requests.slice(0, PAST_COUNT);
    expect(past.every((r) => !r.open)).toBe(true);
    expect(requests.slice(PAST_COUNT).every((r) => r.open)).toBe(true);
    const lo = new Date(Date.parse(`${TODAY}T00:00:00Z`) - WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
    for (const r of requests) {
      expect(r.requestDate >= lo && r.requestDate <= TODAY).toBe(true);
      expect(r.steps).toEqual(STEPS[r.scenario][r.open ? 'open' : 'past']);
      expect(r.summary.endsWith(`(${r.ref})`)).toBe(true);
    }
    expect([...past].map((r) => r.requestDate)).toEqual([...past].map((r) => r.requestDate).sort());
    expect(new Set(requests.map((r) => r.ref)).size).toBe(requests.length);
    // open ones are still open: never paid
    expect(requests.slice(PAST_COUNT).every((r) => !r.steps.includes('pay'))).toBe(true);
    expect(past.every((r) => r.steps.includes('pay'))).toBe(true);
  });
});
