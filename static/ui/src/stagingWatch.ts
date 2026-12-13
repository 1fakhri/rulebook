import type { StagingView } from './types';

/**
 * The byline's watch on a staged change (judge fix 8): after the page is published, "Staged" moves to "Active" without
 * a reload. getDraftStatus (the cheap status poll, one `browse` point each) every 10 s while the change waits, for at
 * most 5 minutes: 30 polls, inside the browse budget (test/security/limits.test.ts). The editor has its own, longer
 * watch (pollSchedule.ts), which the preview shares.
 */
export const STAGING_POLL_MS = 10_000;
export const STAGING_WATCH_MS = 5 * 60_000;
/** How many polls one watch makes at most. */
export const STAGING_WATCH_POLLS = Math.floor(STAGING_WATCH_MS / STAGING_POLL_MS);

/** What makes a staging different for the screen: its version, its state and why it can't go live. */
export const stagingKey = (s: StagingView | null | undefined): string =>
  s ? `${s.version}|${s.state}|${s.publishedDiffers ?? ''}|${s.expired ? 'expired' : ''}` : '';

/** Whether a staging is worth watching: staged and not expired (an expired one can never go live). */
export const watchable = (s: StagingView | null | undefined): s is StagingView => !!s && s.state === 'staged' && !s.expired;

export type WatchTimers = { setInterval: (fn: () => void, ms: number) => unknown; clearInterval: (id: unknown) => void };
const browserTimers: WatchTimers = {
  setInterval: (fn, ms) => window.setInterval(fn, ms),
  clearInterval: (id) => window.clearInterval(id as number),
};

/**
 * Polls `poll` every 10 s for at most 5 minutes. The first answer whose staging differs from `from` (stagingKey) calls
 * `onChange` once and ends the watch. A failed poll (undefined) is skipped; a poll still running skips its tick, so
 * polls never overlap. Returns the stop function (call it on unmount).
 */
export function watchStaging(
  from: StagingView,
  poll: () => Promise<StagingView | null | undefined>,
  onChange: () => void,
  timers: WatchTimers = browserTimers,
): () => void {
  const key = stagingKey(from);
  let polls = 0;
  let busy = false;
  let done = false;
  const stop = () => {
    if (done) return;
    done = true;
    timers.clearInterval(id);
  };
  const id = timers.setInterval(() => {
    if (done || busy) return;
    if (polls >= STAGING_WATCH_POLLS) return stop();
    polls++;
    busy = true;
    void poll()
      .then((next) => {
        if (done || next === undefined || stagingKey(next) === key) return;
        stop();
        onChange();
      })
      .catch(() => undefined)
      .finally(() => {
        busy = false;
        if (polls >= STAGING_WATCH_POLLS) stop();
      });
  }, STAGING_POLL_MS);
  return stop;
}
