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
