import { describe, expect, it } from 'vitest';
import { PUBLISHED_DIFFERS, notPreviewedText, stagingText } from './stagingCopy';

const base = { version: 2, stagedAt: '2026-12-07T10:00:00.000Z', notPreviewed: 0, openAffected: 3 };

describe('staged change copy', () => {
  it('reads staged, then active with the flagged count', () => {
    expect(stagingText({ ...base, state: 'staged' })).toBe('v2 staged · goes live on publish');
    expect(stagingText({ ...base, state: 'active', flagged: 3 })).toBe('v2 active · 3 requests flagged');
    expect(stagingText({ ...base, state: 'active', flagged: 1 })).toBe('v2 active · 1 request flagged');
    expect(stagingText({ ...base, state: 'active', flagged: 1, unchecked: 2 })).toBe('v2 active · 1 request flagged · 2 not checked');
    expect(stagingText({ ...base, state: 'staged', expired: true })).toBe('v2 staged · Staged change expired. Preview again.');
    expect(stagingText({ ...base, state: 'active', flagged: 0, unstagedLate: true })).toBe('v2 active (unstage came too late)');
    expect(notPreviewedText({ ...base, state: 'staged', notPreviewed: 1, expired: true })).toBeNull();
  });
  it('names sentences that were not previewed, only while staged', () => {
    expect(notPreviewedText({ ...base, state: 'staged', notPreviewed: 1 })).toBe("1 sentence wasn't previewed; review it in Rulebook");
    expect(notPreviewedText({ ...base, state: 'staged', notPreviewed: 2 }, true)).toBe("2 sentences weren't previewed; review them under Needs a human");
    expect(notPreviewedText({ ...base, state: 'staged' })).toBeNull();
    expect(notPreviewedText({ ...base, state: 'active', notPreviewed: 1 })).toBeNull();
    expect(PUBLISHED_DIFFERS).toBe('Published text differs from what you previewed. Preview again.');
  });
});
