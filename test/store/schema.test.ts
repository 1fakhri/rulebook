import { describe, expect, it } from 'vitest';
import { MigrationRunner } from '@forge/sql/out/migration';
import { MIGRATIONS } from '../../src/store/migrations';
import { createSchemaSetup, isAlreadyApplied, type SchemaClient } from '../../src/store/schema';

/**
 * A brand-new Forge SQL database, as far as the migrations go: CREATE TABLE IF NOT EXISTS is idempotent, ALTER TABLE
 * ADD COLUMN fails with MySQL's "Duplicate column name" when the column is there, and __migrations has no unique name.
 * Every call yields once, so runners started together interleave in lockstep (the live first-load race).
 */
class FakeDb implements SchemaClient {
  tables = new Map<string, Set<string>>();
  recorded: string[] = [];
  ddl: string[] = [];
  /** statement substring -> errors to throw, in order, before the statement runs normally */
  failures = new Map<string, Error[]>();

  private fail(q: string) {
    for (const [k, list] of this.failures) {
      if (q.includes(k) && list.length) throw list.shift()!;
    }
  }

  async executeDDL(q: string) {
    await Promise.resolve();
    this.ddl.push(q);
    this.fail(q);
    const create = /^CREATE TABLE IF NOT EXISTS `?(\w+)`?/.exec(q);
    if (create) {
      if (!this.tables.has(create[1])) this.tables.set(create[1], new Set());
      return { rows: [] };
    }
    const alter = /^ALTER TABLE (\w+) ADD COLUMN (\w+)/.exec(q);
    if (alter) {
      const cols = this.tables.get(alter[1]);
      if (!cols) throw sqlError(`Table '${alter[1]}' doesn't exist`);
      if (cols.has(alter[2])) throw sqlError(`Duplicate column name '${alter[2]}'`);
      cols.add(alter[2]);
      return { rows: [] };
    }
    if (/^SELECT .* FROM __migrations/.test(q)) {
      if (!this.tables.has('__migrations')) throw sqlError("Table '__migrations' doesn't exist");
      return { rows: this.recorded.map((name, i) => ({ id: i + 1, name, migratedAt: '2026-12-11T00:00:00Z' })) };
    }
    throw new Error(`unexpected DDL ${q.slice(0, 40)}`);
  }

  prepare(q: string) {
    return {
      bindParams: (...params: unknown[]) => ({
        execute: async () => {
          await Promise.resolve();
          this.fail(q);
          if (/^INSERT INTO __migrations/.test(q)) this.recorded.push(String(params[0]));
          return { rows: { affectedRows: 1 } };
        },
      }),
    };
  }
}

/** The shape @forge/sql's ForgeSQLAPIError has for a failed statement. */
const sqlError = (message: string) => Object.assign(new Error(message), { name: 'ForgeSQLAPIError', code: 'SQL_EXECUTION_ERROR' });
const noSleep = async () => {};
const columnsAdded = MIGRATIONS.filter((m) => m.statement.startsWith('ALTER TABLE')).length;
const tablesCreated = MIGRATIONS.filter((m) => m.statement.startsWith('CREATE TABLE')).length + 1; // plus __migrations

describe('schema setup under concurrency (fresh-install first load, 2026-12-11)', () => {
  it("reproduces the live failure: @forge/sql's runner, started by parallel first calls on an empty store, fails", async () => {
    const db = new FakeDb();
    const runners = Array.from({ length: 3 }, () => {
      let r = new MigrationRunner(db as any);
      for (const m of MIGRATIONS) r = r.enqueue(m.name, m.statement);
      return r.run();
    });
    const settled = await Promise.allSettled(runners);
    expect(settled.filter((s) => s.status === 'rejected').length).toBeGreaterThan(0);
  });

  it('concurrent first calls on an empty store all succeed (separate containers, one database)', async () => {
    const db = new FakeDb();
    const calls = Array.from({ length: 5 }, () => createSchemaSetup(db, { sleep: noSleep })());
    await expect(Promise.all(calls)).resolves.toBeDefined();
    expect(db.tables.size).toBe(tablesCreated);
    const cols = [...db.tables.values()].reduce((n, s) => n + s.size, 0);
    expect(cols).toBe(columnsAdded);
    expect(new Set(db.recorded)).toEqual(new Set(MIGRATIONS.map((m) => m.name)));
  });

  it('concurrent calls in one invocation share one in-flight run', async () => {
    const db = new FakeDb();
    const ensure = createSchemaSetup(db, { sleep: noSleep });
    await Promise.all([ensure(), ensure(), ensure()]);
    const once = db.ddl.length;
    expect(once).toBe(2 + MIGRATIONS.length); // the table, the list, each migration once
    await ensure();
    expect(db.ddl.length).toBe(once); // settled: not run again
  });

  it('a migration statement that fails once with a duplicate-object error is treated as applied', async () => {
    const db = new FakeDb();
    const v008 = MIGRATIONS.find((m) => m.name === 'v008_policy_project')!;
    // another runner added the column between our list and our ALTER
    db.failures.set(v008.statement, [sqlError("Duplicate column name 'project_key'")]);
    const slept: number[] = [];
    await createSchemaSetup(db, { sleep: async (ms) => { slept.push(ms); } })();
    expect(db.recorded).toContain(v008.name);
    expect(db.ddl.filter((q) => q === v008.statement)).toHaveLength(1); // not retried: already applied
    expect(slept).toEqual([]);
  });

  it('a statement that fails once with any other error is retried once after a short delay', async () => {
    const db = new FakeDb();
    const v010 = MIGRATIONS.find((m) => m.name === 'v010_version_source')!;
    db.failures.set(v010.statement, [sqlError('Information schema is changed during the execution of the statement')]);
    const slept: number[] = [];
    await createSchemaSetup(db, { sleep: async (ms) => { slept.push(ms); }, retryDelayMs: 250 })();
    expect(slept).toEqual([250]);
    expect(db.ddl.filter((q) => q === v010.statement)).toHaveLength(2);
    expect(db.recorded.filter((n) => n === v010.name)).toHaveLength(1);
  });

  it('a migration another runner recorded while we waited is not run again', async () => {
    const db = new FakeDb();
    const v009 = MIGRATIONS.find((m) => m.name === 'v009_version_needs_human')!;
    const err = sqlError('Lock wait timeout exceeded');
    db.failures.set(v009.statement, [err]);
    await createSchemaSetup(db, {
      sleep: async () => {
        db.tables.get('policy_versions')!.add('needs_human_json');
        db.recorded.push(v009.name);
      },
    })();
    expect(db.ddl.filter((q) => q === v009.statement)).toHaveLength(1);
    expect(db.recorded.filter((n) => n === v009.name)).toHaveLength(1);
  });

  it('a store that keeps failing rejects (never read as ready), and the next call tries again', async () => {
    const db = new FakeDb();
    db.failures.set('__migrations', [sqlError('sql unavailable'), sqlError('sql unavailable')]);
    const ensure = createSchemaSetup(db, { sleep: noSleep });
    await expect(ensure()).rejects.toThrow('sql unavailable');
    await expect(ensure()).resolves.toBeUndefined();
    expect(new Set(db.recorded)).toEqual(new Set(MIGRATIONS.map((m) => m.name)));
  });

  it('a failed checkpoint insert is retried once', async () => {
    const db = new FakeDb();
    db.failures.set('INSERT INTO __migrations', [sqlError('Too many requests')]);
    await createSchemaSetup(db, { sleep: noSleep })();
    expect(new Set(db.recorded)).toEqual(new Set(MIGRATIONS.map((m) => m.name)));
  });
});

describe('isAlreadyApplied', () => {
  it('reads MySQL duplicate-object errors as applied, at any depth of the error', () => {
    for (const m of ["Duplicate column name 'project_key'", "Table 'policies' already exists", "Duplicate key name 'ix_x'", 'Error 1060 (42S21): Duplicate column name']) {
      expect(isAlreadyApplied(sqlError(m)), m).toBe(true);
    }
    const wrapped = Object.assign(new Error('Failed to execute migration with name v008'), { cause: sqlError("Duplicate column name 'project_key'") });
    expect(isAlreadyApplied(wrapped)).toBe(true);
    const inContext = Object.assign(new Error('SQL error'), { context: { debug: { message: "Duplicate column name 'x'" } } });
    expect(isAlreadyApplied(inContext)).toBe(true);
  });

  it('never reads an outage, a throttle or a duplicate row as applied', () => {
    for (const m of ['sql unavailable', 'Too many requests', "Duplicate entry 'a' for key 'PRIMARY'", 'Query timed out']) {
      expect(isAlreadyApplied(sqlError(m)), m).toBe(false);
    }
    expect(isAlreadyApplied('already exists')).toBe(false); // a thrown string is not a SQL error
    expect(isAlreadyApplied(null)).toBe(false);
  });
});
