import { MIGRATIONS } from './migrations';
import { WARMING_WINDOW_MS, isStoreWarming } from './warming';

/**
 * Schema setup that is safe when several runners start on a brand-new database at once (Task 16d).
 *
 * Live on 2026-12-11, right after a fresh install, the Jira home's parallel first calls (listPolicies, sampleStatus,
 * feedbackPrompt...) each ran @forge/sql's migrationRunner in its own container. Every runner listed no applied
 * migrations, the first ALTER TABLE ADD COLUMN won, and the others failed with "Duplicate column name": the first load
 * showed "Your policies didn't load". This runner differs in three ways:
 * - one in-flight run per module instance (a warm container), shared by every caller until it settles;
 * - a duplicate-object error ("already exists", "Duplicate column name", "Duplicate key name") means another runner
 *   applied that migration: it counts as applied, and the list is read again before it is recorded;
 * - any other failed statement is tried once more after a short delay (after re-reading the list), then the error
 *   propagates. Nothing is ever read as "ready" without every statement having run or been found applied, so the
 *   validator's store-failure refusal (security gate 2 M1(c)) is unchanged.
 * It keeps @forge/sql's own bookkeeping (the __migrations table and the migration names), so installs that ran the
 * library's runner carry on where they were.
 */

export type SchemaClient = {
  executeDDL(query: string): Promise<{ rows: unknown }>;
  prepare(query: string): { bindParams(...params: unknown[]): { execute(): Promise<unknown> } };
};
export type SchemaOptions = {
  migrations?: { name: string; statement: string }[];
  /** The pause before a failed statement is tried again. */
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * The installation the call is for (Task 16n). A warm Forge container can serve several installations, each with its
   * own database, so the memo and the "ever ready" flag are kept per installation. Default: one shared scope.
   */
  scope?: () => string;
  /** The clock for the warming window (fix round 1). */
  now?: () => number;
};

/** `ensureSchema`, plus whether the schema has been ready at least once for the current installation in this container. */
export type SchemaSetup = (() => Promise<void>) & {
  everReady(): boolean;
  /**
   * Whether `e` means the current installation's brand-new database is still being provisioned (src/store/warming.ts):
   * a provisioning-type failure, before the schema has ever been ready, and within WARMING_WINDOW_MS of the first time
   * this said yes for the installation. After the window, or once ready, it says no for good: an ordinary failure.
   */
  warming(e: unknown): boolean;
};

export const SCHEMA_RETRY_DELAY_MS = 300;
/** @forge/sql's own bookkeeping table and queries (out/migration.js), word for word. */
const MIGRATIONS_TABLE =
  'CREATE TABLE IF NOT EXISTS __migrations (id BIGINT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(255) NOT NULL, migratedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP);';
const LIST_MIGRATIONS = 'SELECT id, name, migratedAt FROM __migrations;';
const RECORD_MIGRATION = 'INSERT INTO __migrations (name) VALUES (?);';

/** MySQL's "that object is already there" errors (1050 table, 1060 column, 1061 key). A duplicate ROW is not one. */
const ALREADY = /already exists|duplicate column name|duplicate key name|duplicate index|ER_TABLE_EXISTS_ERROR|ER_DUP_FIELDNAME|ER_DUP_KEYNAME/i;

/** Whether an error says the statement's object already exists (checked in the message, code, context and cause). */
export function isAlreadyApplied(e: unknown, depth = 0): boolean {
  if (!e || typeof e !== 'object' || depth > 3) return false;
  const err = e as { message?: unknown; code?: unknown; context?: unknown; cause?: unknown };
  const parts = [err.message, err.code].filter((x): x is string => typeof x === 'string');
  if (err.context && typeof err.context === 'object') {
    try {
      parts.push(JSON.stringify(err.context).slice(0, 4000));
    } catch {
      // unserialisable context: the message decides
    }
  }
  return parts.some((p) => ALREADY.test(p)) || isAlreadyApplied(err.cause, depth + 1);
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * `ensureSchema` for one client: memoised (per installation) while in flight and once settled; a failure clears it for
 * the next call. `everReady()` stays true once a run has succeeded for that installation (src/store/warming.ts).
 */
export function createSchemaSetup(client: SchemaClient, opts: SchemaOptions = {}): SchemaSetup {
  const migrations = opts.migrations ?? MIGRATIONS;
  const delay = opts.retryDelayMs ?? SCHEMA_RETRY_DELAY_MS;
  const sleep = opts.sleep ?? wait;

  /**
   * Runs `step`. 'ok': it ran. 'exists': it failed with a duplicate-object error (another runner did it). Otherwise it
   * waits, asks `again` (true: 'settled', someone else finished it), runs once more, and a second failure propagates.
   */
  type Outcome = 'ok' | 'exists' | 'settled';
  const tolerant = async (step: () => Promise<unknown>, again: () => Promise<boolean> = async () => false): Promise<Outcome> => {
    try {
      await step();
      return 'ok';
    } catch (e) {
      if (isAlreadyApplied(e)) return 'exists';
    }
    await sleep(delay);
    if (await again()) return 'settled';
    try {
      await step();
      return 'ok';
    } catch (e) {
      if (isAlreadyApplied(e)) return 'exists';
      throw e;
    }
  };

  const applied = async (): Promise<Set<string>> => {
    let res: { rows: unknown } | undefined;
    await tolerant(async () => {
      res = await client.executeDDL(LIST_MIGRATIONS);
    });
    const rows = Array.isArray(res?.rows) ? (res!.rows as { name?: unknown }[]) : [];
    return new Set(rows.map((r) => r?.name).filter((n): n is string => typeof n === 'string'));
  };
  const recorded = async (name: string) => (await applied()).has(name);

  const run = async () => {
    await tolerant(() => client.executeDDL(MIGRATIONS_TABLE));
    const done = await applied();
    for (const m of migrations) {
      if (done.has(m.name)) continue;
      const ran = await tolerant(() => client.executeDDL(m.statement), () => recorded(m.name));
      // Not run cleanly by this runner: read the list again, so a migration another runner recorded isn't recorded twice.
      if (ran === 'settled' || (ran === 'exists' && (await recorded(m.name)))) continue;
      await tolerant(() => client.prepare(RECORD_MIGRATION).bindParams(m.name).execute(), () => recorded(m.name));
    }
  };

  const scopeOf = () => {
    try {
      return opts.scope?.() ?? '';
    } catch {
      return '';
    }
  };
  const now = opts.now ?? Date.now;
  const states = new Map<string, { ready: Promise<void> | null; everReady: boolean; warmingSince?: number }>();
  const setup = (() => {
    const key = scopeOf();
    let st = states.get(key);
    if (!st) states.set(key, (st = { ready: null, everReady: false }));
    const s = st;
    if (!s.ready) {
      s.ready = run().then(
        () => {
          s.everReady = true;
        },
        (e) => {
          s.ready = null;
          throw e;
        },
      );
    }
    return s.ready;
  }) as SchemaSetup;
  setup.everReady = () => states.get(scopeOf())?.everReady ?? false;
  setup.warming = (e) => {
    const key = scopeOf();
    let st = states.get(key);
    if (!st) states.set(key, (st = { ready: null, everReady: false }));
    if (!isStoreWarming(e, st.everReady)) return false;
    const t = now();
    st.warmingSince ??= t;
    return t - st.warmingSince <= WARMING_WINDOW_MS;
  };
  return setup;
}
