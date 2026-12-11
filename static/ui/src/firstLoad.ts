/**
 * The Jira home's first load (Task 16d). Right after a fresh install the first calls can fail while the new database
 * is set up, so the first load is tried once more, after about 1.5 s, before the error shows. Only for the generic
 * "couldn't do that right now": a permission refusal, the consent prompt or the limiter can't change by retrying.
 * Later loads (Try again) are never retried automatically.
 */
export const FIRST_LOAD_RETRY_MS = 1500;

const GENERIC = /couldn't do that right now/i;
export const retriesFirstLoad = (error: string): boolean => GENERIC.test(error);

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** `load`, and once more after FIRST_LOAD_RETRY_MS when `errorOf` gives a retryable error; the last answer is returned. */
export async function firstLoadWithRetry<T>(
  load: () => Promise<T>,
  errorOf: (r: T) => string | null,
  sleep: (ms: number) => Promise<void> = wait,
): Promise<T> {
  const first = await load();
  const error = errorOf(first);
  if (error === null || !retriesFirstLoad(error)) return first;
  await sleep(FIRST_LOAD_RETRY_MS);
  return load();
}
