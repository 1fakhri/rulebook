import { describe, expect, it } from 'vitest';
import { generateSample, SAMPLE_SEED } from '../../../src/sample/data';
import { sampleRows } from '../dev/fixturesPreview';
import { groupRows, outcomeOf } from './previewModel';

// UI gate 2 C-B1b: the dev harness (the pitch screenshots) tells the live sample's story, from the real generator.
describe('dev harness preview fixtures', () => {
  it("match the sample's own counts for the $500 -> $300 edit", () => {
    const today = new Date().toISOString().slice(0, 10);
    const counts = generateSample(SAMPLE_SEED, today).counts;
    const rows = sampleRows();
    const g = groupRows(rows);
    expect(g.past).toHaveLength(counts.past);
    expect(rows.filter((r) => r.open)).toHaveLength(counts.open);
    expect(g.newlyBlocked).toHaveLength(counts.newlyBlocked);
    expect(g.openAffected).toHaveLength(counts.openAffected);
    expect(g.past.filter((r) => outcomeOf(r) === 'blocked')).toHaveLength(counts.blockedAt500);
    // keys as on the live site: the open requests are the last ones
    expect(rows.filter((r) => r.open).map((r) => r.key)).toEqual(
      Array.from({ length: counts.open }, (_, i) => `RFS-${counts.past + i + 1}`),
    );
  });
});

// Task 16d item 4: the screenshots show the server's real "needs a human" wording.
describe('dev harness needsHuman fixtures', () => {
  it('every stored item is in the server form (a page sentence and one of the nine copies), in page order, one per sentence', async () => {
    const { SCENARIOS } = await import('../dev/fixtures');
    const { NEEDS_HUMAN_REASONS, orderNeedsHuman, shownNeedsHuman } = await import('../../../src/domain/needsHuman');
    const copies = Object.values(NEEDS_HUMAN_REASONS).map((c) => `${c}.`);
    let checked = 0;
    for (const sc of SCENARIOS) {
      const r = sc.responses.getPolicyState;
      if (!r || typeof r !== 'object' || !('ok' in r) || !r.ok) continue;
      const st = r.data as { needsHuman?: string[]; sentences?: { text: string }[] };
      if (!st.needsHuman?.length || !st.sentences) continue;
      expect(shownNeedsHuman(st.needsHuman, st.sentences), sc.name).toEqual(st.needsHuman);
      expect(orderNeedsHuman(st.needsHuman, st.sentences), sc.name).toEqual(st.needsHuman);
      for (const item of st.needsHuman) expect(copies.some((c) => item.endsWith(`: ${c}`)), item).toBe(true);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
});
