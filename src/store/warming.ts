/**
 * "The store isn't ready yet" (Task 16n). Live on 2026-12-14, right after a brand-new install, Forge SQL itself wasn't
 * usable for about 35 s: the installation's database was still being provisioned. Every first call (the Jira home's
 * listPolicies and sampleStatus, the lifecycle trigger's schema setup) failed with a ForgeSQLError, and the home showed
 * "Your policies didn't load". That isn't a race between our migrations (Task 16d covers those), and it isn't a failure
 * the user can act on: it ends by itself within a minute.
 *
 * So a ForgeSQLError raised before the schema has ever been ready for this installation (in this container) is
 * classified as STORE_WARMING: the first-run resolvers answer with that code, the UI shows a calm "Setting up" state and
 * retries with backoff, and it is logged as info, not as an error. After the schema has been ready once, a store failure
 * is an ordinary failure again. The validator never uses this: its store-failure refusal (security gate 2 M1(c)) is
 * unchanged.
 *
 * No Forge imports here: the resolvers and their tests use it as plain code.
 */

export const STORE_WARMING = 'STORE_WARMING' as const;
export type StoreWarmingCode = typeof STORE_WARMING;

/** For people (the UI shows its own copy by code; this is what a client without that copy shows). */
export const STORE_WARMING_MESSAGE = 'Setting up Rulebook on this site… This takes up to a minute after install.';

/** Whether `e` (or its cause, a few levels down) is one of @forge/sql's errors: they all carry the name 'ForgeSQLError'. */
export function isForgeSqlError(e: unknown, depth = 0): boolean {
  if (!e || typeof e !== 'object' || depth > 3) return false;
  if ((e as { name?: unknown }).name === 'ForgeSQLError') return true;
  return isForgeSqlError((e as { cause?: unknown }).cause, depth + 1);
}

/** A ForgeSQLError before the schema has ever been ready for this installation: the database is still being set up. */
export const isStoreWarming = (e: unknown, everReady: boolean): boolean => !everReady && isForgeSqlError(e);

/**
 * The class plus @forge/sql's error code and HTTP status when it has them (never the message or the query): enough to
 * tell provisioning apart from a real SQL error in the logs, since a warming store is logged as info.
 */
export function sqlErrorTag(e: unknown): string {
  const err = (e && typeof e === 'object' ? e : {}) as { name?: unknown; code?: unknown; responseDetails?: { status?: unknown } };
  const name = typeof err.name === 'string' ? err.name : 'UnknownError';
  const code = typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? ` ${err.code}` : '';
  const status = typeof err.responseDetails?.status === 'number' ? ` ${err.responseDetails.status}` : '';
  return `${name}${code}${status}`;
}

export type StoreWarmingRefusal = { ok: false; error: string; code: StoreWarmingCode };

/**
 * The resolvers' answer for a warming store, or null when `e` is something else. `storeReady` is the deps' probe
 * (absent: the store counts as ready, so nothing is ever classified as warming). Logged as info (class, code and status only).
 */
export function storeWarmingRefusal(e: unknown, storeReady: (() => boolean) | undefined, where: string): StoreWarmingRefusal | null {
  if (!storeReady) return null;
  let ready = true;
  try {
    ready = storeReady();
  } catch {
    return null;
  }
  if (!isStoreWarming(e, ready)) return null;
  console.info(`${where}: store not ready yet (${sqlErrorTag(e)}), answered ${STORE_WARMING}`);
  return { ok: false, error: STORE_WARMING_MESSAGE, code: STORE_WARMING };
}
