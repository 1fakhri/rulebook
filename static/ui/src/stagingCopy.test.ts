import { describe, expect, it } from 'vitest';
import { PUBLISHED_DIFFERS, notPreviewedText, stagingDisplay, stagingText, waitingText } from './stagingCopy';

const base = { version: 2, stagedAt: '2026-12-07T10:00:00.000Z', notPreviewed: 0, openAffected: 3 };

describe('staged change copy', () => {
  it('reads staged, then active with the flagged count', () => {
    expect(stagingText({ ...base, state: 'staged' })).toBe('v2 staged · goes live on publish');
    expect(stagingText({ ...base, state: 'active', flagged: 3 })).toBe('v2 active · 3 requests flagged');
    expect(stagingText({ ...base, state: 'active', flagged: 1 })).toBe('v2 active · 1 request flagged');
    expect(stagingText({ ...base, state: 'active', flagged: 1, unchecked: 2 })).toBe('v2 active · 1 request flagged · 2 not checked');
    // UI gate 2 C-M5 / C-m: a change that can't go live never reads "staged"; the late unstage in plain words
    expect(stagingText({ ...base, state: 'staged', expired: true })).toBe("v2 won't go live · staged more than 14 days ago");
    expect(stagingText({ ...base, state: 'staged', publishedDiffers: 5 })).toBe("v2 won't go live · page edit 5 has other text");
    expect(stagingDisplay({ ...base, state: 'staged', expired: true })).toBe('expired');
    expect(stagingDisplay({ ...base, state: 'staged', publishedDiffers: 5 })).toBe('needs_preview');
    expect(stagingDisplay({ ...base, state: 'staged' })).toBe('staged');
    expect(stagingText({ ...base, state: 'active', flagged: 0, unstagedLate: true })).toBe('Unstage arrived after publish; v2 is in force.');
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

describe('the waiting state after Stage change (round-2 fix 7)', () => {
  it('names the staged version and what it waits for', () => {
    for (const v of [2, 7]) expect(waitingText(v)).toBe(`Staged as v${v} · waiting for the page to be published with this text`);
  });
});
