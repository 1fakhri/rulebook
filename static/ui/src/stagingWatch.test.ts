import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bylineWatches, STAGING_FAST_MS, STAGING_FAST_POLLS, STAGING_SLOW_MS, STAGING_WATCH_MAX_MS, STAGING_WATCH_MS, STAGING_WATCH_POLLS, stagingDelay, stagingKey,
  watchStaging, watchable, type WatchEnv,
} from './stagingWatch';
import { stagingText } from './stagingCopy';
import type { StagingView } from './types';

const STAGED: StagingView = { version: 2, state: 'staged', stagedAt: '2026-12-13T09:00:00.000Z', notPreviewed: 0, openAffected: 3 };
/** What getDraftStatus says once the page is published: active, without the counts (security gate 2 L3). */
const ACTIVE: StagingView = { version: 2, state: 'active', stagedAt: STAGED.stagedAt, activatedAt: '2026-12-13T09:01:00.000Z' };

let hidden = false;
const env = (): WatchEnv => ({
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  hidden: () => hidden,
  now: () => Date.now(),
});
/** The time from the start to poll number n (1-based), computed from the schedule. */
const atPoll = (n: number) => Array.from({ length: n }, (_, i) => stagingDelay(i)).reduce((a, b) => a + b, 0);

describe('the byline watches a staged change for its publish (judge fix 8, security S4)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
  });
  afterEach(() => vi.useRealTimers());

  it('backs off: every 10 s for the first minute, then every 30 s, 5 minutes of polling in all', () => {
    expect(Array.from({ length: STAGING_FAST_POLLS + 2 }, (_, i) => stagingDelay(i))).toEqual([
      ...Array(STAGING_FAST_POLLS).fill(STAGING_FAST_MS), STAGING_SLOW_MS, STAGING_SLOW_MS,
    ]);
    expect(STAGING_FAST_POLLS * STAGING_FAST_MS).toBe(60_000);
    expect(atPoll(STAGING_WATCH_POLLS)).toBe(STAGING_WATCH_MS);
  });

  it('the first answer that differs reloads once ("Staged" -> "Active") and the polling ends', async () => {
    const answers: StagingView[] = [STAGED, STAGED, ACTIVE];
    const poll = vi.fn(async () => answers[Math.min(poll.mock.calls.length - 1, answers.length - 1)]);
    const onChange = vi.fn(async () => true);
    watchStaging(STAGED, poll, onChange, env());
    await vi.advanceTimersByTimeAsync(atPoll(1) - 1);
    expect(poll).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(atPoll(answers.length) - atPoll(1) + 1);
    expect(poll).toHaveBeenCalledTimes(answers.length);
    expect(onChange).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(STAGING_WATCH_MS);
    expect(poll).toHaveBeenCalledTimes(answers.length);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(stagingText({ ...ACTIVE, flagged: 3, unchecked: 0 })).toBe('v2 active · 3 requests flagged');
  });

  it('a failed reload after the change is retried once, 10 s later (never left on "Staged")', async () => {
    const poll = vi.fn(async () => ACTIVE);
    const results = [false, true];
    const onChange = vi.fn(async () => results[onChange.mock.calls.length - 1]);
    watchStaging(STAGED, poll, onChange, env());
    await vi.advanceTimersByTimeAsync(atPoll(1));
    expect(onChange).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(STAGING_FAST_MS);
    expect(onChange).toHaveBeenCalledTimes(2);
    // a second failure isn't retried again
    const again = vi.fn(async () => { throw new Error('down'); });
    watchStaging(STAGED, async () => ACTIVE, again, env());
    await vi.advanceTimersByTimeAsync(atPoll(1) + 5 * STAGING_FAST_MS);
    expect(again).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops after 5 minutes of polling when nothing changes', async () => {
    const poll = vi.fn(async () => STAGED);
    const onChange = vi.fn();
    watchStaging(STAGED, poll, onChange, env());
    await vi.advanceTimersByTimeAsync(STAGING_WATCH_MS + 10 * STAGING_SLOW_MS);
    expect(poll).toHaveBeenCalledTimes(STAGING_WATCH_POLLS);
    expect(onChange).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pauses while the tab is hidden: no polls then, the budget waits; it ends 30 minutes after it began whatever', async () => {
    const poll = vi.fn(async () => STAGED);
    watchStaging(STAGED, poll, vi.fn(), env());
    await vi.advanceTimersByTimeAsync(atPoll(2));
    expect(poll).toHaveBeenCalledTimes(2);
    hidden = true;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(poll).toHaveBeenCalledTimes(2);
    hidden = false;
    await vi.advanceTimersByTimeAsync(atPoll(3) - atPoll(2));
    expect(poll).toHaveBeenCalledTimes(3);
    // hidden again until the 30-minute end: nothing more, and no timer left
    hidden = true;
    await vi.advanceTimersByTimeAsync(STAGING_WATCH_MAX_MS);
    hidden = false;
    await vi.advanceTimersByTimeAsync(STAGING_WATCH_MS);
    expect(poll).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a failed poll is skipped; stop cancels the poll and any retry at once', async () => {
    const poll = vi.fn(async () => (poll.mock.calls.length === 1 ? undefined : STAGED));
    const stop = watchStaging(STAGED, poll, vi.fn(), env());
    await vi.advanceTimersByTimeAsync(atPoll(2));
    expect(poll).toHaveBeenCalledTimes(2);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(STAGING_WATCH_MS);
    expect(poll).toHaveBeenCalledTimes(2);
  });

  it('watches only a staging that can still go live; the key tells published text apart', () => {
    expect(watchable(STAGED)).toBe(true);
    expect(watchable({ ...STAGED, expired: true })).toBe(false);
    expect(watchable(ACTIVE)).toBe(false);
    expect(watchable(null)).toBe(false);
    expect(stagingKey({ ...STAGED, publishedDiffers: 5 })).not.toBe(stagingKey(STAGED));
    expect(stagingKey(ACTIVE)).not.toBe(stagingKey(STAGED));
  });

  it('the byline watches only for a caller who can edit the page (security S4)', () => {
    expect(bylineWatches({ canEdit: true, staging: STAGED })).toBe(true);
    expect(bylineWatches({ canEdit: false, staging: STAGED })).toBe(false);
    expect(bylineWatches({ canEdit: true, staging: ACTIVE })).toBe(false);
    expect(bylineWatches({ canEdit: true, staging: null })).toBe(false);
    expect(bylineWatches(null)).toBe(false);
  });
});
