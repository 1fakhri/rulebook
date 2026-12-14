/**
 * "The store isn't ready yet" (Task 16n). Live on 2026-12-14, right after a brand-new install, Forge SQL itself wasn't
 * usable for about 35 s: the installation's database was still being provisioned. Every first call (the Jira home's
 * listPolicies and sampleStatus, the lifecycle trigger's schema setup) failed with a ForgeSQLError, and the home showed
 * "Your policies didn't load". That isn't a race between our migrations (Task 16d covers those), and it isn't a failure
 * the user can act on: it ends by itself within a minute.
 *
 * So a store failure is classified as STORE_WARMING when all of these hold (fix round 1 made it narrow and bounded):
 * - the schema has never been ready for this installation (in this container);
 * - it is a provisioning-type failure (isProvisioningError: the database isn't there or isn't answering), never a SQL
 *   error such as a bad migration (SQL_EXECUTION_ERROR, INVALID_SQL_QUERY);
 * - it is within WARMING_WINDOW_MS of the first such classification for the installation (in this container), so a
 *   persistent failure on an established site turns into an ordinary, error-level failure after 90 s.
 * The first-run resolvers then answer with the code, the UI shows a calm "Setting up" state and retries with backoff, and
 * it is logged as info. The validator never uses this: its store-failure refusal (security gate 2 M1(c)) is unchanged.
 *
 * No Forge imports here: the resolvers and their tests use it as plain code.
 */

export const STORE_WARMING = 'STORE_WARMING' as const;
export type StoreWarmingCode = typeof STORE_WARMING;

/**
 * The message beside the code: the ordinary "try again in a moment" copy (fix round 1, minor 3). A first load keys on the
 * code and shows its calm "Setting up" state; anything else that shows the message (an action's error, the error after
 * the first load's minute) reads like any other passing failure.
 */
export const STORE_WARMING_MESSAGE = "Rulebook couldn't do that right now. Try again in a moment.";

/** How long after the first warming classification (per installation, per container) a failure may still be warming. */
export const WARMING_WINDOW_MS = 90_000;

/**
 * @forge/sql error codes (out/errorCodes.js) that can mean "the installation's database isn't there or isn't answering
 * yet", each only together with a PROVISIONING_STATUSES status (APP_NOT_ENABLED: with any status, it says exactly that).
 * Not here, so never warming: SQL_EXECUTION_ERROR and INVALID_SQL_QUERY (the statement itself failed: a bad migration, a
 * missing table, a syntax error), and any code @forge/sql adds later.
 * - APP_NOT_ENABLED: Forge SQL isn't enabled (provisioned) for the installation yet.
 * - UNKNOWN_ERROR: what @forge/sql reports for a failed response without a Forge error body (a gateway or proxy answer).
 * - QUERY_TIMED_OUT: the database didn't answer in time.
 */
export const PROVISIONING_CODES: ReadonlySet<string> = new Set(['APP_NOT_ENABLED', 'UNKNOWN_ERROR', 'QUERY_TIMED_OUT']);
/** HTTP statuses of a store that isn't there (404) or isn't available (5xx). A 4xx other than 404 (429 included) is not. */
export const PROVISIONING_STATUSES: ReadonlySet<number> = new Set([404, 500, 502, 503, 504]);

type SqlErr = { name?: unknown; code?: unknown; responseDetails?: { status?: unknown }; cause?: unknown };

/** The first @forge/sql error in `e` or its cause chain (they all carry the name 'ForgeSQLError'), or null. */
function forgeSqlErrorOf(e: unknown, depth = 0): SqlErr | null {
  if (!e || typeof e !== 'object' || depth > 3) return null;
  if ((e as SqlErr).name === 'ForgeSQLError') return e as SqlErr;
  return forgeSqlErrorOf((e as SqlErr).cause, depth + 1);
}

/** Whether `e` (or its cause, a few levels down) is one of @forge/sql's errors. */
export const isForgeSqlError = (e: unknown): boolean => forgeSqlErrorOf(e) !== null;

/** A @forge/sql error that says the database isn't there or isn't answering (PROVISIONING_CODES and _STATUSES). */
export function isProvisioningError(e: unknown): boolean {
  const err = forgeSqlErrorOf(e);
  if (!err || typeof err.code !== 'string' || !PROVISIONING_CODES.has(err.code)) return false;
  if (err.code === 'APP_NOT_ENABLED') return true;
  const status = err.responseDetails?.status;
  return typeof status === 'number' && PROVISIONING_STATUSES.has(status);
}

/**
 * The classification without the time bound: a provisioning-type failure before the schema has ever been ready. The
 * schema setup (SchemaSetup.warming) adds the window.
 */
export const isStoreWarming = (e: unknown, everReady: boolean): boolean => !everReady && isProvisioningError(e);

/**
 * The class plus @forge/sql's error code and HTTP status when it has them (never the message or the query): enough to
 * tell provisioning apart from a real SQL error in the logs.
 */
export function sqlErrorTag(e: unknown): string {
  const err = forgeSqlErrorOf(e) ?? ((e && typeof e === 'object' ? e : {}) as SqlErr);
  const name = typeof err.name === 'string' ? err.name : 'UnknownError';
  const code = typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? ` ${err.code}` : '';
  const status = typeof err.responseDetails?.status === 'number' ? ` ${err.responseDetails.status}` : '';
  return `${name}${code}${status}`;
}

export type StoreWarmingRefusal = { ok: false; error: string; code: StoreWarmingCode };

/**
 * The resolvers' answer for a warming store, or null when `e` is something else (then the wrapper's ordinary,
 * error-level path runs). `storeWarming` is the deps' classifier (SchemaSetup.warming in production; absent: nothing is
 * ever warming). Logged as info (class, code and status only).
 */
export function storeWarmingRefusal(e: unknown, storeWarming: ((e: unknown) => boolean) | undefined, where: string): StoreWarmingRefusal | null {
  if (!storeWarming) return null;
  let warming = false;
  try {
    warming = storeWarming(e);
  } catch {
    return null;
  }
  if (!warming) return null;
  console.info(`${where}: store not ready yet (${sqlErrorTag(e)}), answered ${STORE_WARMING}`);
  return { ok: false, error: STORE_WARMING_MESSAGE, code: STORE_WARMING };
}
