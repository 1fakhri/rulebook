/**
 * A surface's first load right after a fresh install (Task 16d, Task 16n).
 *
 * Live on 2026-12-14, Forge SQL wasn't usable for about 35 s after install: the new database was still being
 * provisioned, and the first calls answered STORE_WARMING (src/store/warming.ts). One 1.5 s retry (16d) didn't cover
 * that, so the first load now retries with backoff (2, 4, 6, 8, 10, 10, 10 s: about a minute in all) while the answer is
 * STORE_WARMING, showing a calm "Setting up" state, or the generic "couldn't do that right now" (the 16d migration race,
 * a dropped call), showing the ordinary loading state. A permission refusal, the consent prompt or the limiter can't
 * change by retrying. When the budget is spent the last answer is returned, and the view shows its error with
 * "Try again". Later loads (Try again, any user action) are never retried automatically.
 */
export const STORE_WARMING = 'STORE_WARMING';

/** The waits between first-load attempts: 50 s of waiting, about a minute with the calls themselves. */
export const FIRST_LOAD_BACKOFF_MS: readonly number[] = [2000, 4000, 6000, 8000, 10000, 10000, 10000];

/** The calm state's copy (Jira home, sample card, Confluence byline and editor). */
export const WARMING_TITLE = 'Setting up Rulebook on this site…';
export const WARMING_BODY = 'This takes up to a minute after install.';

const GENERIC = /couldn't do that right now/i;
export const retriesFirstLoad = (error: string): boolean => GENERIC.test(error);

type Answer = { ok: true } | { ok: false; error: string; code?: string };

/** Why a first-load answer is worth another try: the store is still being set up, a generic failure, or not at all. */
export type RetryKind = 'warming' | 'generic' | null;

/** One answer's retry kind. */
export function retryKindOf(r: Answer): RetryKind {
  if (r.ok) return null;
  if (r.code === STORE_WARMING) return 'warming';
  return retriesFirstLoad(r.error) ? 'generic' : null;
}

/**
 * Several calls loaded together (the Jira home: policies and the sample status): 'warming' when any call says the store
 * is being set up, else 'generic' when any failed with the generic error (Task 16g: also when only the sample status
 * did), else null. A permission refusal beside a warming answer still waits: it may be the store talking.
 */
export function retryKindOfAll(results: Answer[]): RetryKind {
  const kinds = results.map(retryKindOf);
  if (kinds.includes('warming')) return 'warming';
  return kinds.includes('generic') ? 'generic' : null;
}

/**
 * The error a several-call load shows: the first retryable one, else the first error; null when every call succeeded.
 */
export function firstLoadError(results: Answer[]): string | null {
  const errors = results.flatMap((r) => (r.ok ? [] : [r.error]));
  return errors.find(retriesFirstLoad) ?? errors[0] ?? null;
}

/** A wait that clears its own timer when `signal` aborts (it then resolves at once). */
export function abortableWait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done);
  });
}

export type FirstLoadOptions = {
  /** Called before each wait, with why it waits (the view shows the calm state for 'warming'). */
  onWaiting?: (kind: Exclude<RetryKind, null>, attempt: number) => void;
  /** Aborted (the view unmounted): no further load and no timer left; the last answer is returned. */
  signal?: AbortSignal;
  delays?: readonly number[];
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
};

/**
 * `load`, then again after each backoff wait while `kindOf` says the answer is worth retrying, at most
 * `delays.length` more times. Returns the first answer that isn't retryable, or the last one when the budget is spent.
 */
export async function firstLoadWithBackoff<T>(load: () => Promise<T>, kindOf: (r: T) => RetryKind, opts: FirstLoadOptions = {}): Promise<T> {
  const delays = opts.delays ?? FIRST_LOAD_BACKOFF_MS;
  const sleep = opts.sleep ?? abortableWait;
  let answer = await load();
  for (let i = 0; i < delays.length; i++) {
    const kind = kindOf(answer);
    if (kind === null || opts.signal?.aborted) return answer;
    opts.onWaiting?.(kind, i + 1);
    await sleep(delays[i], opts.signal);
    if (opts.signal?.aborted) return answer;
    answer = await load();
  }
  return answer;
}

/**
 * A view's "is this its first load?" latch (fix round 1, minor 1). `take()` says yes once. An effect cleanup calls
 * `release()`: when the first load hasn't settled yet (the view unmounted mid-wait, or the effect re-ran), the latch is
 * given back at once, synchronously, so the next mount's load is the first again and gets the backoff. The load calls
 * `settle()` when it finished without being aborted.
 */
export class FirstLoadLatch {
  private used = false;
  private pending = false;

  take(): boolean {
    if (this.used) return false;
    this.used = true;
    this.pending = true;
    return true;
  }

  settle(): void {
    this.pending = false;
  }

  release(): void {
    if (!this.pending) return;
    this.pending = false;
    this.used = false;
  }
}

