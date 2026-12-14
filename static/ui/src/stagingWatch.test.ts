import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bylineWatches, STAGING_FAST_MS, STAGING_FAST_POLLS, STAGING_SLOW_MS, STAGING_WATCH_MAX_MS, STAGING_WATCH_MS, STAGING_WATCH_POLLS, stagingDelay, stagingKey,
  newWatchBudget, perStaging, watchStaging, watchable, type WatchEnv,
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

describe('task 16p bug 1: after the flip, the watch goes on until the flag count is final', () => {
  const FLAGGING: StagingView = { ...ACTIVE, flagging: true };
  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
  });
  afterEach(() => vi.useRealTimers());

  it('an active staging whose flag pass still runs is watched; the key tells it apart from the final state', () => {
    expect(watchable(FLAGGING)).toBe(true);
    expect(watchable(ACTIVE)).toBe(false);
    expect(stagingKey(FLAGGING)).not.toBe(stagingKey(ACTIVE));
    expect(bylineWatches({ canEdit: true, staging: FLAGGING })).toBe(true);
    expect(bylineWatches({ canEdit: false, staging: FLAGGING })).toBe(false);
  });

  it('reads "flagging N open requests…" while the pass runs, never "not checked"', () => {
    for (const n of [1, 3]) {
      const text = stagingText({ ...FLAGGING, flagged: 0, openAffected: n });
      expect(text).toBe(`v2 active · flagging ${n} open request${n === 1 ? '' : 's'}…`);
      expect(text).not.toContain('not checked');
    }
    // without the counts (L3): only the state
    expect(stagingText(FLAGGING)).toBe('v2 active');
    // a real not-checked outcome still says so
    expect(stagingText({ ...ACTIVE, flagged: 1, unchecked: 2 })).toBe('v2 active · 1 request flagged · 2 not checked');
  });

  it('one budget across the flip: Staged -> Active (flagging) -> final, never more polls than one watch', async () => {
    const budget = newWatchBudget(env());
    // Staged for 3 polls, then the publish lands.
    const staged = [STAGED, STAGED, FLAGGING];
    const p1 = vi.fn(async () => staged[Math.min(p1.mock.calls.length - 1, staged.length - 1)]);
    const c1 = vi.fn(async () => true);
    watchStaging(STAGED, p1, c1, env(), budget);
    await vi.advanceTimersByTimeAsync(atPoll(staged.length));
    expect(c1).toHaveBeenCalledTimes(1);
    // The reload shows "flagging…": the watch restarts on the same budget, and the pass never ends here.
    const p2 = vi.fn(async () => FLAGGING);
    watchStaging(FLAGGING, p2, vi.fn(), env(), budget);
    await vi.advanceTimersByTimeAsync(STAGING_WATCH_MAX_MS);
    expect(p1.mock.calls.length + p2.mock.calls.length).toBe(STAGING_WATCH_POLLS);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the pass ends: one reload, then the watch stops', async () => {
    const answers = [FLAGGING, FLAGGING, ACTIVE];
    const poll = vi.fn(async () => answers[Math.min(poll.mock.calls.length - 1, answers.length - 1)]);
    const onChange = vi.fn(async () => true);
    watchStaging(FLAGGING, poll, onChange, env());
    await vi.advanceTimersByTimeAsync(STAGING_WATCH_MS);
    expect(poll).toHaveBeenCalledTimes(answers.length);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe('review fix 1: a reused version number is a new staging for the watch', () => {
  it('the budget is kept per staging (version and stagedAt), never per version alone', () => {
    const first = perStaging(null, STAGED, () => newWatchBudget({ now: () => 1 }));
    first.value.polls = STAGING_WATCH_POLLS; // that watch spent everything
    // the same staging after a reload keeps its budget
    expect(perStaging(first, { ...STAGED, state: 'active', flagging: true }, () => newWatchBudget()).value).toBe(first.value);
    // v2 unstaged, then v2 staged again later: a fresh budget
    const again = perStaging(first, { ...STAGED, stagedAt: '2026-12-13T09:30:00.000Z' }, () => newWatchBudget({ now: () => 2 }));
    expect(again.value).not.toBe(first.value);
    expect(again.value).toEqual({ started: 2, polls: 0 });
    expect(stagingKey({ ...STAGED, stagedAt: '2026-12-13T09:30:00.000Z' })).not.toBe(stagingKey(STAGED));
  });

  it('a re-staged v2 in the same session still flips to Active after the first watch was spent', async () => {
    vi.useFakeTimers();
    try {
      const realEnv = { ...env(), now: () => Date.now() };
      let kept = perStaging(null, STAGED, () => newWatchBudget(realEnv));
      watchStaging(STAGED, async () => STAGED, vi.fn(), realEnv, kept.value);
      await vi.advanceTimersByTimeAsync(STAGING_WATCH_MAX_MS);
      expect(kept.value.polls).toBe(STAGING_WATCH_POLLS);
      const RESTAGED: StagingView = { ...STAGED, stagedAt: new Date(Date.now()).toISOString() };
      kept = perStaging(kept, RESTAGED, () => newWatchBudget(realEnv));
      const onChange = vi.fn(async () => true);
      watchStaging(RESTAGED, async () => ({ ...ACTIVE, stagedAt: RESTAGED.stagedAt }), onChange, realEnv, kept.value);
      await vi.advanceTimersByTimeAsync(atPoll(1));
      expect(onChange).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
