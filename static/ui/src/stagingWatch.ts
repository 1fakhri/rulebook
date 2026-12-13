import type { StagingView } from './types';

/**
 * The byline's watch on a staged change (judge fix 8): after the page is published, "Staged" moves to "Active" without
 * a reload. It runs only for a caller who can edit the page (security S4). getDraftStatus (the cheap status poll, one
 * `browse` point each) every 10 s for the first minute, then every 30 s, for at most 5 minutes of polling: 14 polls, inside
 * the browse budget (test/security/limits.test.ts). While the tab is hidden it doesn't poll (paused), and it ends for good
 * 30 minutes after it began. The editor has its own, longer watch (pollSchedule.ts), which the preview shares.
 */
export const STAGING_FAST_MS = 10_000;
export const STAGING_SLOW_MS = 30_000;
/** Polls at the fast pace: the first minute. */
export const STAGING_FAST_POLLS = 6;
/** How long the watch polls, hidden time not counted. */
export const STAGING_WATCH_MS = 5 * 60_000;
/** How many polls one watch makes at most. */
export const STAGING_WATCH_POLLS = STAGING_FAST_POLLS + Math.floor((STAGING_WATCH_MS - STAGING_FAST_POLLS * STAGING_FAST_MS) / STAGING_SLOW_MS);
/** The watch ends this long after it began, however long the tab was hidden. */
export const STAGING_WATCH_MAX_MS = 30 * 60_000;

/** The wait before poll number `polls + 1`. */
export const stagingDelay = (polls: number): number => (polls < STAGING_FAST_POLLS ? STAGING_FAST_MS : STAGING_SLOW_MS);

/** What makes a staging different for the screen: its version, its state and why it can't go live. */
export const stagingKey = (s: StagingView | null | undefined): string =>
  s ? `${s.version}|${s.state}|${s.publishedDiffers ?? ''}|${s.expired ? 'expired' : ''}` : '';

/** Whether a staging is worth watching: staged and not expired (an expired one can never go live). */
export const watchable = (s: StagingView | null | undefined): s is StagingView => !!s && s.state === 'staged' && !s.expired;

/** Whether the byline watches this state (security S4): only for a caller who can edit the page, and a watchable staging. */
export const bylineWatches = (s: { canEdit: boolean; staging?: StagingView | null } | null | undefined): boolean =>
  !!s?.canEdit && watchable(s.staging);

export type WatchEnv = {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  /** The tab is hidden (document.hidden): no poll. */
  hidden: () => boolean;
  now: () => number;
};
const browserEnv: WatchEnv = {
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (id) => window.clearTimeout(id as number),
  hidden: () => typeof document !== 'undefined' && document.hidden,
  now: () => Date.now(),
};

/**
 * Polls `poll` on the schedule above. The first answer whose staging differs from `from` (stagingKey) ends the polling
 * and calls `onChange` (the quiet reload). If that reload fails (resolves false or throws), it is retried once, 10 s
 * later, so a passing failure doesn't leave "Staged" on screen. A failed poll (undefined) is skipped; polls are chained
 * timeouts, so they never overlap. Returns the stop function (call it on unmount): it cancels the poll and the retry.
 */
export function watchStaging(
  from: StagingView,
  poll: () => Promise<StagingView | null | undefined>,
  onChange: () => Promise<boolean | void> | boolean | void,
  env: WatchEnv = browserEnv,
): () => void {
  const key = stagingKey(from);
  const started = env.now();
  let polls = 0;
  let stopped = false;
  let timer: unknown;
  const later = (fn: () => void, ms: number) => {
    if (!stopped) timer = env.setTimeout(fn, ms);
  };
  const reload = async (retry: boolean) => {
    let ok: boolean | void = false;
    try {
      ok = await onChange();
    } catch {
      ok = false;
    }
    if (ok === false && retry) later(() => void reload(false), STAGING_FAST_MS);
  };
  const tick = async () => {
    if (stopped) return;
    if (env.now() - started >= STAGING_WATCH_MAX_MS) return;
    // paused while the tab is hidden: no poll, and the pace and the budget wait for it to come back
    if (env.hidden()) return later(() => void tick(), stagingDelay(polls));
    polls++;
    let next: StagingView | null | undefined;
    try {
      next = await poll();
    } catch {
      next = undefined;
    }
    if (stopped) return;
    if (next !== undefined && stagingKey(next) !== key) return void reload(true);
    if (polls < STAGING_WATCH_POLLS) later(() => void tick(), stagingDelay(polls));
  };
  later(() => void tick(), stagingDelay(0));
  return () => {
    stopped = true;
    env.clearTimeout(timer);
  };
}
