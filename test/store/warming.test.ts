import { afterEach, describe, expect, it, vi } from 'vitest';
import { ForgeSQLAPIError, ForgeSQLError } from '@forge/sql/out/errors';
import { createSchemaSetup, type SchemaClient } from '../../src/store/schema';
import {
  PROVISIONING_CODES, PROVISIONING_STATUSES, STORE_WARMING, STORE_WARMING_MESSAGE, WARMING_WINDOW_MS, isForgeSqlError, isProvisioningError,
  isStoreWarming, sqlErrorTag, storeWarmingRefusal,
} from '../../src/store/warming';
import { HOME_GENERIC, homeResolver, listPolicies, type HomeDeps } from '../../src/resolvers/home';
import { EDITOR_GENERIC, editorResolver, getPolicyState, type EditorDeps } from '../../src/resolvers/editor';
import { FEEDBACK_GENERIC, feedbackPrompt, feedbackResolver, type FeedbackDeps } from '../../src/resolvers/feedback';
import { SAMPLE_GENERIC, sampleResolver, sampleStatus, type SampleDeps } from '../../src/sample/setup';
import { STORE_RETRY_MESSAGE, validateTransition, type ValidatorDeps } from '../../src/validator/governedTransition';
import { MemoryRepo } from '../../src/store/memoryRepo';

/**
 * Task 16n: on a brand-new install Forge SQL isn't usable for about 35 s (the database is still being provisioned).
 * A provisioning-type ForgeSQLError before the schema has ever been ready for the installation, within 90 s of the
 * first one, is STORE_WARMING; anything else (a SQL error, after the window, after the first ready) is an ordinary
 * failure. The validator's store refusal is unchanged.
 */

/** What @forge/sql throws for a failed response (out/utils/error-handling.js): status, plus the body's code. */
const apiError = (status: number, code: string, message = 'store said no') =>
  new ForgeSQLAPIError({ status, statusText: 'x', traceId: 't-1' }, { code, message, context: {} });
const provisioning = () => apiError(503, 'UNKNOWN_ERROR', 'database not ready');
/** A bad migration: the statement itself failed. */
const badSql = () => apiError(400, 'SQL_EXECUTION_ERROR', "You have an error in your SQL syntax near 'ADD COLUM'");

/** A store that fails with `failure()` until `up` is set, then a working empty one (enough for the schema runner). */
function store(failure: () => Error = provisioning): SchemaClient & { up: boolean } {
  const s = {
    up: false,
    recorded: [] as string[],
    async executeDDL(q: string) {
      if (!s.up) throw failure();
      if (/^SELECT .* FROM __migrations/.test(q)) return { rows: s.recorded.map((name) => ({ name })) };
      return { rows: [] };
    },
    prepare: () => ({
      bindParams: (...p: unknown[]) => ({
        execute: async () => {
          if (!s.up) throw failure();
          s.recorded.push(String(p[0]));
          return { rows: { affectedRows: 1 } };
        },
      }),
    }),
  };
  return s;
}

const CONTEXT = { accountId: 'acc-1' };
afterEach(() => vi.restoreAllMocks());

describe('which failures can be provisioning (fix round 1 (b))', () => {
  it('isForgeSqlError: every @forge/sql error class, also as a cause; nothing else', () => {
    expect(isForgeSqlError(new ForgeSQLError('x'))).toBe(true);
    expect(isForgeSqlError(provisioning())).toBe(true);
    expect(isForgeSqlError(Object.assign(new Error('wrapped'), { cause: provisioning() }))).toBe(true);
    expect(isForgeSqlError(new Error('sql unavailable'))).toBe(false);
    expect(isForgeSqlError(Object.assign(new Error('x'), { name: 'PlatformError' }))).toBe(false);
    expect(isForgeSqlError(null)).toBe(false);
  });

  it('the allowlist is one constant: APP_NOT_ENABLED, UNKNOWN_ERROR, QUERY_TIMED_OUT; statuses 404 and 5xx', () => {
    expect([...PROVISIONING_CODES]).toEqual(['APP_NOT_ENABLED', 'UNKNOWN_ERROR', 'QUERY_TIMED_OUT']);
    expect([...PROVISIONING_STATUSES]).toEqual([404, 500, 502, 503, 504]);
  });

  it('provisioning: an unavailable or missing store (404, 5xx) with an allowlisted code; APP_NOT_ENABLED with any status', () => {
    for (const status of [404, 500, 502, 503, 504]) {
      expect(isProvisioningError(apiError(status, 'UNKNOWN_ERROR'))).toBe(true);
      expect(isProvisioningError(apiError(status, 'QUERY_TIMED_OUT'))).toBe(true);
    }
    expect(isProvisioningError(apiError(400, 'APP_NOT_ENABLED'))).toBe(true);
    expect(isProvisioningError(Object.assign(new Error('wrapped'), { cause: provisioning() }))).toBe(true);
  });

  it('never provisioning: SQL errors (a bad migration, a syntax error, a missing table) whatever the status', () => {
    for (const status of [400, 404, 500, 503]) {
      expect(isProvisioningError(apiError(status, 'SQL_EXECUTION_ERROR'))).toBe(false);
      expect(isProvisioningError(apiError(status, 'INVALID_SQL_QUERY'))).toBe(false);
    }
    expect(isProvisioningError(badSql())).toBe(false);
  });

  it('never provisioning: a throttle or another 4xx, a code @forge/sql may add later, a ForgeSQLError without a status, other errors', () => {
    expect(isProvisioningError(apiError(429, 'UNKNOWN_ERROR'))).toBe(false);
    expect(isProvisioningError(apiError(400, 'UNKNOWN_ERROR'))).toBe(false);
    expect(isProvisioningError(apiError(403, 'QUERY_TIMED_OUT'))).toBe(false);
    expect(isProvisioningError(apiError(503, 'SOME_NEW_CODE'))).toBe(false);
    expect(isProvisioningError(new ForgeSQLError('Unexpected error. Response was not valid JSON: <html>'))).toBe(false);
    expect(isProvisioningError(Object.assign(new Error('x'), { code: 'UNKNOWN_ERROR', responseDetails: { status: 503 } }))).toBe(false);
  });

  it('isStoreWarming: a provisioning failure only before the schema has ever been ready', () => {
    expect(isStoreWarming(provisioning(), false)).toBe(true);
    expect(isStoreWarming(provisioning(), true)).toBe(false);
    expect(isStoreWarming(badSql(), false)).toBe(false);
    expect(isStoreWarming(new Error('boom'), false)).toBe(false);
  });
});

describe('the schema setup classifies per installation, bounded in time (fix round 1 (a))', () => {
  it('a provisioning failure before the first ready is warming; the same failure after it is not', async () => {
    const s = store();
    const ensure = createSchemaSetup(s, { sleep: async () => {} });
    expect(ensure.everReady()).toBe(false);
    const before = await ensure().catch((e: unknown) => e);
    expect(ensure.warming(before)).toBe(true);
    expect(ensure.everReady()).toBe(false); // a failed run doesn't count

    s.up = true;
    await ensure();
    expect(ensure.everReady()).toBe(true);
    expect(ensure.warming(provisioning())).toBe(false);
  });

  it('a bad migration (SQL_EXECUTION_ERROR) before the first ready is never warming', async () => {
    const ensure = createSchemaSetup(store(badSql), { sleep: async () => {} });
    const err = await ensure().catch((e: unknown) => e);
    expect(isForgeSqlError(err)).toBe(true);
    expect(ensure.warming(err)).toBe(false);
  });

  it('warming only within 90 s of the first warming classification; after that an ordinary failure, for good', async () => {
    let t = 1_000_000;
    const ensure = createSchemaSetup(store(), { sleep: async () => {}, now: () => t });
    expect(WARMING_WINDOW_MS).toBe(90_000);
    expect(ensure.warming(provisioning())).toBe(true); // the window starts here
    t += 60_000;
    expect(ensure.warming(provisioning())).toBe(true);
    t += 30_000; // exactly 90 s
    expect(ensure.warming(provisioning())).toBe(true);
    t += 1;
    expect(ensure.warming(provisioning())).toBe(false);
    t += 600_000;
    expect(ensure.warming(provisioning())).toBe(false);
  });

  it('a non-provisioning failure does not start the window', async () => {
    let t = 0;
    const ensure = createSchemaSetup(store(), { sleep: async () => {}, now: () => t });
    expect(ensure.warming(badSql())).toBe(false);
    t += 200_000;
    expect(ensure.warming(provisioning())).toBe(true); // the first warming classification is now
    t += 90_001;
    expect(ensure.warming(provisioning())).toBe(false);
  });

  it('per installation: a second installation in a warm container is still warming, with its own window', async () => {
    const s = store();
    let installation = 'inst-a';
    let t = 0;
    const ensure = createSchemaSetup(s, { sleep: async () => {}, scope: () => installation, now: () => t });
    expect(ensure.warming(provisioning())).toBe(true); // inst-a's window starts at 0
    s.up = true;
    await ensure();
    expect(ensure.everReady()).toBe(true);

    t = 100_000;
    installation = 'inst-b';
    expect(ensure.everReady()).toBe(false);
    s.up = false;
    const err = await ensure().catch((e: unknown) => e); // not memoised from inst-a: it really runs
    expect(ensure.warming(err)).toBe(true); // inst-b's window starts at 100 s
    s.up = true;
    await ensure();
    expect(ensure.everReady()).toBe(true);
    installation = 'inst-a';
    expect(ensure.everReady()).toBe(true);
  });

  it('a scope that throws falls back to one shared scope', async () => {
    const s = store();
    s.up = true;
    const ensure = createSchemaSetup(s, { sleep: async () => {}, scope: () => { throw new Error('no context'); } });
    await ensure();
    expect(ensure.everReady()).toBe(true);
  });

  it('storeWarmingRefusal logs info, never error, and carries the code; it tags class, code and status only', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(storeWarmingRefusal(provisioning(), () => true, 'home resolver')).toEqual({ ok: false, error: STORE_WARMING_MESSAGE, code: STORE_WARMING });
    expect(info).toHaveBeenCalledWith('home resolver: store not ready yet (ForgeSQLError UNKNOWN_ERROR 503), answered STORE_WARMING');
    expect(error).not.toHaveBeenCalled();
    expect(storeWarmingRefusal(provisioning(), () => false, 'x')).toBeNull();
    expect(storeWarmingRefusal(provisioning(), undefined, 'x')).toBeNull();
    expect(storeWarmingRefusal(provisioning(), () => { throw new Error('probe'); }, 'x')).toBeNull();
    expect(sqlErrorTag(Object.assign(new ForgeSQLError('SELECT secret FROM t'), { code: 'not a code; DROP' }))).toBe('ForgeSQLError');
  });

  it("the code's message is the ordinary try-again copy (fix round 1, minor 3): an action that shows it reads normally", () => {
    expect(STORE_WARMING_MESSAGE).toBe("Rulebook couldn't do that right now. Try again in a moment.");
  });
});

describe('the first-run resolvers answer STORE_WARMING while the database is provisioning', () => {
  /** Real resolvers over a real schema setup on a provisioning store: each calls prepare before anything else. */
  function wired(failure?: () => Error) {
    const s = store(failure);
    let t = 0;
    const ensure = createSchemaSetup(s, { sleep: async () => {}, now: () => t });
    const base: { repo: MemoryRepo; prepare: () => Promise<void>; storeWarming: (e: unknown) => boolean } = {
      repo: new MemoryRepo(),
      prepare: ensure,
      storeWarming: (e) => ensure.warming(e),
    };
    return { s, ensure, base, advance: (ms: number) => (t += ms) };
  }
  const cases: [string, (base: ReturnType<typeof wired>['base']) => (req: { payload?: unknown; context?: unknown }) => Promise<unknown>, string, unknown][] = [
    ['home (listPolicies)', (b) => homeResolver(listPolicies, () => b as unknown as HomeDeps), HOME_GENERIC, {}],
    ['sample (sampleStatus)', (b) => sampleResolver(sampleStatus, () => b as unknown as SampleDeps), SAMPLE_GENERIC, {}],
    ['editor (getPolicyState)', (b) => editorResolver(getPolicyState, () => b as unknown as EditorDeps), EDITOR_GENERIC, { pageId: '123' }],
    ['feedback (feedbackPrompt)', (b) => feedbackResolver(feedbackPrompt, () => b as unknown as FeedbackDeps), FEEDBACK_GENERIC, {}],
  ];
  for (const [what, make, generic, payload] of cases) {
    it(`${what}: STORE_WARMING before the first ready (info), the generic failure after it (error)`, async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { s, ensure, base } = wired();
      const call = make(base);
      expect(await call({ payload, context: CONTEXT })).toEqual({ ok: false, error: STORE_WARMING_MESSAGE, code: STORE_WARMING });
      expect(info).toHaveBeenCalledTimes(1);
      expect(error).not.toHaveBeenCalled();

      s.up = true;
      await ensure();
      const failing = { ...base, prepare: async () => { throw provisioning(); } };
      expect(await make(failing)({ payload, context: CONTEXT })).toEqual({ ok: false, error: generic });
      expect(error).toHaveBeenCalledTimes(1);
    });

    it(`${what}: a store that stays down is STORE_WARMING for 90 s, then the generic failure at error level`, async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { base, advance } = wired();
      const call = make(base);
      expect(await call({ payload, context: CONTEXT })).toMatchObject({ code: STORE_WARMING });
      advance(90_000);
      expect(await call({ payload, context: CONTEXT })).toMatchObject({ code: STORE_WARMING });
      advance(1);
      expect(await call({ payload, context: CONTEXT })).toEqual({ ok: false, error: generic });
      expect(info).toHaveBeenCalledTimes(2);
      expect(error).toHaveBeenCalledTimes(1);
    });

    it(`${what}: a bad migration before the first ready is the generic failure at error level, never STORE_WARMING`, async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { base } = wired(badSql);
      expect(await make(base)({ payload, context: CONTEXT })).toEqual({ ok: false, error: generic });
      expect(error).toHaveBeenCalledTimes(1);
      expect(info).not.toHaveBeenCalled();
    });
  }

  it('without a classifier (tests, the memory store) a provisioning error stays the generic failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = { repo: new MemoryRepo(), prepare: async () => { throw provisioning(); } };
    expect(await homeResolver(listPolicies, () => deps as unknown as HomeDeps)({ context: CONTEXT })).toEqual({ ok: false, error: HOME_GENERIC });
  });
});

describe('the validator is not loosened (security gate 2 M1(c))', () => {
  it('a provisioning store before the first ready still refuses with the store retry message', async () => {
    const ensure = createSchemaSetup(store(), { sleep: async () => {} });
    const deps = {
      repo: new MemoryRepo(),
      prepare: ensure,
      getIssue: async () => ({ key: 'PAY-1', fields: { project: { key: 'PAY' } } }),
      getTransitionsHistory: async () => [],
      getApprovals: async () => [],
      getUserGroups: async () => [],
      getRequestTypeFieldId: async () => null,
      canUserViewPage: async () => true,
      now: () => new Date('2026-12-14T04:37:41Z'),
    } as unknown as ValidatorDeps;
    const out = await validateTransition({ issue: { id: '1', key: 'PAY-1' }, transition: { id: 31, to: { id: '3' } } }, deps);
    expect(out).toEqual({ result: false, errorMessage: STORE_RETRY_MESSAGE });
    expect(ensure.everReady()).toBe(false);
  });
});
