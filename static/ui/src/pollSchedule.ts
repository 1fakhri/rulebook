/**
 * The editor's cheap status polls (getDraftStatus while Rovo drafts or a change is staged). Every 5 s for the first
 * 2 minutes, then every 30 s: the poll shares the `browse` limiter with page loads (security gate 2 M1(a)), and the
 * limits are sized from this schedule (test/security/limits.test.ts "browse covers an hour of heavy normal use").
 */
export const POLL_MS = 5000;
export const POLL_FAST_MS = 2 * 60_000;
/** After the fast phase, only every Nth tick polls (6 x 5 s = 30 s). */
export const POLL_SLOW_EVERY = 6;
/** How long the editor watches a staged change for its publish. */
export const STAGED_WATCH_MS = 20 * 60_000;

/** Whether tick `tick` (1-based, every POLL_MS) at `elapsedMs` since the watch began should poll. */
export function pollDue(tick: number, elapsedMs: number): boolean {
  return elapsedMs <= POLL_FAST_MS || tick % POLL_SLOW_EVERY === 0;
}

/** How many polls a watch of `ms` makes. */
export function pollsWithin(ms: number): number {
  let n = 0;
  for (let t = 1; t * POLL_MS <= ms; t++) if (pollDue(t, t * POLL_MS)) n++;
  return n;
}
