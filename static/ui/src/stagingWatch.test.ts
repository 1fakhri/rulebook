import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STAGING_POLL_MS, STAGING_WATCH_MS, STAGING_WATCH_POLLS, stagingKey, watchStaging, watchable } from './stagingWatch';
import { stagingText } from './stagingCopy';
import type { StagingView } from './types';

const timers = {
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
  clearInterval: (id: unknown) => clearInterval(id as ReturnType<typeof setInterval>),
};
const STAGED: StagingView = { version: 2, state: 'staged', stagedAt: '2026-12-13T09:00:00.000Z', notPreviewed: 0, openAffected: 3 };
/** What getDraftStatus says once the page is published: active, without the counts (security gate 2 L3). */
const ACTIVE: StagingView = { version: 2, state: 'active', stagedAt: STAGED.stagedAt, activatedAt: '2026-12-13T09:01:00.000Z' };

/** Lets the poll's promise chain settle after a timer fires. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('the byline watches a staged change for its publish (judge fix 8)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('polls every 10 s; the first answer that differs reloads once ("Staged" -> "Active") and the watch ends', async () => {
    const answers: StagingView[] = [STAGED, STAGED, ACTIVE];
    const poll = vi.fn(async () => answers[Math.min(poll.mock.calls.length - 1, answers.length - 1)]);
    const onChange = vi.fn();
    watchStaging(STAGED, poll, onChange, timers);

    await vi.advanceTimersByTimeAsync(STAGING_POLL_MS - 1);
    expect(poll).toHaveBeenCalledTimes(0);
    for (let i = 1; i <= answers.length; i++) {
      await vi.advanceTimersByTimeAsync(i === 1 ? 1 : STAGING_POLL_MS);
      await settle();
      expect(poll).toHaveBeenCalledTimes(i);
    }
    expect(onChange).toHaveBeenCalledTimes(1);
    // no more polls once it changed
    await vi.advanceTimersByTimeAsync(10 * STAGING_POLL_MS);
    expect(poll).toHaveBeenCalledTimes(answers.length);
    // and the line it reloads to reads as active
    expect(stagingText({ ...ACTIVE, flagged: 3, unchecked: 0 })).toBe('v2 active · 3 requests flagged');
  });

  it('stops after 5 minutes when nothing changes: 30 polls at most', async () => {
    const poll = vi.fn(async () => STAGED);
    const onChange = vi.fn();
    watchStaging(STAGED, poll, onChange, timers);
    await vi.advanceTimersByTimeAsync(STAGING_WATCH_MS + 5 * STAGING_POLL_MS);
    await settle();
    expect(STAGING_WATCH_POLLS).toBe(STAGING_WATCH_MS / STAGING_POLL_MS);
    expect(poll).toHaveBeenCalledTimes(STAGING_WATCH_POLLS);
    expect(onChange).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a failed poll keeps watching; a slow poll is never overlapped; stop ends it at once', async () => {
    let release: (v: StagingView) => void = () => {};
    const results: (() => Promise<StagingView | undefined>)[] = [
      async () => undefined, // refused or failed: skipped
      () => new Promise<StagingView>((r) => (release = r)), // still running over the next ticks
    ];
    const poll = vi.fn(() => (results[poll.mock.calls.length - 1] ?? (async () => STAGED))());
    const onChange = vi.fn();
    const stop = watchStaging(STAGED, poll, onChange, timers);
    await vi.advanceTimersByTimeAsync(STAGING_POLL_MS);
    await settle();
    await vi.advanceTimersByTimeAsync(STAGING_POLL_MS); // the slow one starts
    await vi.advanceTimersByTimeAsync(3 * STAGING_POLL_MS); // its ticks are skipped
    expect(poll).toHaveBeenCalledTimes(2);
    release(ACTIVE);
    await settle();
    expect(onChange).toHaveBeenCalledTimes(1);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('watches only a staging that can still go live; the key tells published text apart', () => {
    expect(watchable(STAGED)).toBe(true);
    expect(watchable({ ...STAGED, expired: true })).toBe(false);
    expect(watchable(ACTIVE)).toBe(false);
    expect(watchable(null)).toBe(false);
    expect(stagingKey({ ...STAGED, publishedDiffers: 5 })).not.toBe(stagingKey(STAGED));
    expect(stagingKey(ACTIVE)).not.toBe(stagingKey(STAGED));
  });
});
