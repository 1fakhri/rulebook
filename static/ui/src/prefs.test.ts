import { describe, expect, it } from 'vitest';
import { DRAFTING_TTL_MS, draftingActive } from './prefs';

describe('draftingActive (when the editor keeps polling)', () => {
  const at = 1_000_000;
  it('stays on while the marker is fresh and no newer version landed, whatever the rule count', () => {
    expect(draftingActive({ at, fromVersion: 2 }, 2, at + 1000)).toBe(true);
    expect(draftingActive({ at, fromVersion: 0 }, 0, at + DRAFTING_TTL_MS)).toBe(true);
  });
  it('stops when a newer version is saved', () => {
    expect(draftingActive({ at, fromVersion: 2 }, 3, at + 1000)).toBe(false);
  });
  it('stops when the TTL passes or there is no marker', () => {
    expect(draftingActive({ at, fromVersion: 2 }, 2, at + DRAFTING_TTL_MS + 1)).toBe(false);
    expect(draftingActive(null, 0, at)).toBe(false);
  });
});
