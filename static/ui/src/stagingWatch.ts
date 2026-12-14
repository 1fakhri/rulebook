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

/**
 * One staging, whatever its state: its version AND when it was staged. A discarded staging gives its number back
 * (task 16p bug 3), so the version alone can name two stagings in one session.
 */
export const watchIdOf = (s: StagingView): string => `${s.version}|${s.stagedAt}`;

/** What makes a staging different for the screen: which staging, its state, why it can't go live, a running flag pass. */
export const stagingKey = (s: StagingView | null | undefined): string =>
  s ? `${watchIdOf(s)}|${s.state}|${s.publishedDiffers ?? ''}|${s.expired ? 'expired' : ''}|${s.flagging ? 'flagging' : ''}` : '';

/**
 * Whether a staging is worth watching: staged and not expired (an expired one can never go live), or active while its
 * flag pass still runs (task 16p: the count becomes final without a reload).
 */
export const watchable = (s: StagingView | null | undefined): s is StagingView =>
  !!s && ((s.state === 'staged' && !s.expired) || (s.state === 'active' && !!s.flagging));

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
 * The polls and the start one watch may use. The watch restarts after each change it reloads for (Staged -> Active
 * with the flag pass running -> the final count); passing the same budget keeps the whole run of one version within
 * one watch's polls (task 16p).
 */
export type WatchBudget = { started: number; polls: number };
export const newWatchBudget = (env: Pick<WatchEnv, 'now'> = browserEnv): WatchBudget => ({ started: env.now(), polls: 0 });

/**
 * The value kept for one staging across the watch's restarts (its budget, or when its watch began): the same staging
 * (watchIdOf) keeps `cur`; any other staging, a reused version number included, gets a fresh one (review fix 1).
 */
export function perStaging<T>(cur: { id: string; value: T } | null, s: StagingView, make: () => T): { id: string; value: T } {
  const id = watchIdOf(s);
  return cur?.id === id ? cur : { id, value: make() };
}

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
  budget: WatchBudget = newWatchBudget(env),
): () => void {
  const key = stagingKey(from);
  const b = budget;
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
    if (env.now() - b.started >= STAGING_WATCH_MAX_MS || b.polls >= STAGING_WATCH_POLLS) return;
    // paused while the tab is hidden: no poll, and the pace and the budget wait for it to come back
    if (env.hidden()) return later(() => void tick(), stagingDelay(b.polls));
    b.polls++;
    let next: StagingView | null | undefined;
    try {
      next = await poll();
    } catch {
      next = undefined;
    }
    if (stopped) return;
    if (next !== undefined && stagingKey(next) !== key) return void reload(true);
    if (b.polls < STAGING_WATCH_POLLS) later(() => void tick(), stagingDelay(b.polls));
  };
  if (b.polls < STAGING_WATCH_POLLS) later(() => void tick(), stagingDelay(b.polls));
  return () => {
    stopped = true;
    env.clearTimeout(timer);
  };
}
