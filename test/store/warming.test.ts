import { afterEach, describe, expect, it, vi } from 'vitest';
import { ForgeSQLAPIError, ForgeSQLError } from '@forge/sql/out/errors';
import { createSchemaSetup, type SchemaClient } from '../../src/store/schema';
import { STORE_WARMING, STORE_WARMING_MESSAGE, isForgeSqlError, isStoreWarming, sqlErrorTag, storeWarmingRefusal } from '../../src/store/warming';
import { HOME_GENERIC, homeResolver, listPolicies, type HomeDeps } from '../../src/resolvers/home';
import { EDITOR_GENERIC, editorResolver, getPolicyState, type EditorDeps } from '../../src/resolvers/editor';
import { FEEDBACK_GENERIC, feedbackPrompt, feedbackResolver, type FeedbackDeps } from '../../src/resolvers/feedback';
import { SAMPLE_GENERIC, sampleResolver, sampleStatus, type SampleDeps } from '../../src/sample/setup';
import { STORE_RETRY_MESSAGE, validateTransition, type ValidatorDeps } from '../../src/validator/governedTransition';
import { MemoryRepo } from '../../src/store/memoryRepo';

/**
 * Task 16n: on a brand-new install Forge SQL isn't usable for about 35 s (the database is still being provisioned).
 * A ForgeSQLError before the schema has ever been ready for the installation is STORE_WARMING; after that it's an
 * ordinary failure. The validator's store refusal is unchanged.
 */

/** What @forge/sql throws when the store answers with an error (the live class name was ForgeSQLError). */
const provisioning = () =>
  new ForgeSQLAPIError({ status: 503, statusText: 'Service Unavailable', traceId: 't-1' }, { code: 'UNKNOWN_ERROR', message: 'database not ready', context: {} });

/** A store that is down until `up` is set, then a working empty one (enough for the schema runner). */
function provisioningStore(): SchemaClient & { up: boolean } {
  const store = {
    up: false,
    recorded: [] as string[],
    async executeDDL(q: string) {
      if (!store.up) throw provisioning();
      if (/^SELECT .* FROM __migrations/.test(q)) return { rows: store.recorded.map((name) => ({ name })) };
      return { rows: [] };
    },
    prepare: () => ({
      bindParams: (...p: unknown[]) => ({
        execute: async () => {
          if (!store.up) throw provisioning();
          store.recorded.push(String(p[0]));
          return { rows: { affectedRows: 1 } };
        },
      }),
    }),
  };
  return store;
}

const CONTEXT = { accountId: 'acc-1' };
afterEach(() => vi.restoreAllMocks());

describe('classifying a store failure (Task 16n)', () => {
  it('isForgeSqlError: every @forge/sql error class, also as a cause; nothing else', () => {
    expect(isForgeSqlError(new ForgeSQLError('x'))).toBe(true);
    expect(isForgeSqlError(provisioning())).toBe(true);
    expect(isForgeSqlError(Object.assign(new Error('wrapped'), { cause: provisioning() }))).toBe(true);
    expect(isForgeSqlError(new Error('sql unavailable'))).toBe(false);
    expect(isForgeSqlError(Object.assign(new Error('x'), { name: 'PlatformError' }))).toBe(false);
    expect(isForgeSqlError(null)).toBe(false);
    expect(isForgeSqlError('ForgeSQLError')).toBe(false);
  });

  it('isStoreWarming: a ForgeSQLError only before the schema has ever been ready', () => {
    expect(isStoreWarming(provisioning(), false)).toBe(true);
    expect(isStoreWarming(provisioning(), true)).toBe(false);
    expect(isStoreWarming(new Error('boom'), false)).toBe(false);
  });

  it('the schema setup: a ForgeSQLError before the first ready is warming, the same error after it is not', async () => {
    const store = provisioningStore();
    const ensure = createSchemaSetup(store, { sleep: async () => {} });
    expect(ensure.everReady()).toBe(false);
    const before = await ensure().catch((e: unknown) => e);
    expect(isStoreWarming(before, ensure.everReady())).toBe(true);
    expect(ensure.everReady()).toBe(false); // a failed run doesn't count

    store.up = true;
    await ensure();
    expect(ensure.everReady()).toBe(true);

    // a later store failure (a read after the schema was ready) is an ordinary failure
    expect(isStoreWarming(provisioning(), ensure.everReady())).toBe(false);
  });

  it('the schema setup keeps "ready" per installation: a second installation in a warm container is still warming', async () => {
    const store = provisioningStore();
    let installation = 'inst-a';
    const ensure = createSchemaSetup(store, { sleep: async () => {}, scope: () => installation });
    store.up = true;
    await ensure();
    expect(ensure.everReady()).toBe(true);

    installation = 'inst-b';
    expect(ensure.everReady()).toBe(false);
    store.up = false;
    const err = await ensure().catch((e: unknown) => e); // not memoised from inst-a: it really runs
    expect(isStoreWarming(err, ensure.everReady())).toBe(true);
    store.up = true;
    await ensure();
    expect(ensure.everReady()).toBe(true);
    installation = 'inst-a';
    expect(ensure.everReady()).toBe(true);
  });

  it('a scope that throws falls back to one shared scope', async () => {
    const store = provisioningStore();
    store.up = true;
    const ensure = createSchemaSetup(store, { sleep: async () => {}, scope: () => { throw new Error('no context'); } });
    await ensure();
    expect(ensure.everReady()).toBe(true);
  });

  it('storeWarmingRefusal logs info, never error, and carries the code; it tags class, code and status only', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(storeWarmingRefusal(provisioning(), () => false, 'home resolver')).toEqual({ ok: false, error: STORE_WARMING_MESSAGE, code: STORE_WARMING });
    expect(info).toHaveBeenCalledWith('home resolver: store not ready yet (ForgeSQLError UNKNOWN_ERROR 503), answered STORE_WARMING');
    expect(error).not.toHaveBeenCalled();
    expect(storeWarmingRefusal(provisioning(), () => true, 'x')).toBeNull();
    expect(storeWarmingRefusal(provisioning(), undefined, 'x')).toBeNull();
    expect(storeWarmingRefusal(provisioning(), () => { throw new Error('probe'); }, 'x')).toBeNull();
    expect(sqlErrorTag(Object.assign(new ForgeSQLError('SELECT secret FROM t'), { code: 'not a code; DROP' }))).toBe('ForgeSQLError');
  });
});

describe('the first-run resolvers answer STORE_WARMING while the database is provisioning', () => {
  /** Real resolvers over a real schema setup on a provisioning store: each calls prepare before anything else. */
  function wired() {
    const store = provisioningStore();
    const ensure = createSchemaSetup(store, { sleep: async () => {} });
    const base: { repo: MemoryRepo; prepare: () => Promise<void>; storeReady: () => boolean } = {
      repo: new MemoryRepo(),
      prepare: ensure,
      storeReady: () => ensure.everReady(),
    };
    return { store, ensure, base };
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
      const { store, ensure, base } = wired();
      const call = make(base);
      expect(await call({ payload, context: CONTEXT })).toEqual({ ok: false, error: STORE_WARMING_MESSAGE, code: STORE_WARMING });
      expect(info).toHaveBeenCalledTimes(1);
      expect(error).not.toHaveBeenCalled();

      // the store comes up and the schema is set once; later the store fails again: an ordinary failure now
      store.up = true;
      await ensure();
      const failing = { ...base, prepare: async () => { throw provisioning(); } };
      expect(await make(failing)({ payload, context: CONTEXT })).toEqual({ ok: false, error: generic });
      expect(error).toHaveBeenCalledTimes(1);
    });
  }

  it('without a readiness probe (tests, the memory store) a ForgeSQLError stays the generic failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = { repo: new MemoryRepo(), prepare: async () => { throw provisioning(); } };
    expect(await homeResolver(listPolicies, () => deps as unknown as HomeDeps)({ context: CONTEXT })).toEqual({ ok: false, error: HOME_GENERIC });
  });

  it('a non-SQL failure before the first ready is still the generic failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = { repo: new MemoryRepo(), prepare: async () => { throw new Error('socket hang up'); }, storeReady: () => false };
    expect(await homeResolver(listPolicies, () => deps as unknown as HomeDeps)({ context: CONTEXT })).toEqual({ ok: false, error: HOME_GENERIC });
  });
});

describe('the validator is not loosened (security gate 2 M1(c))', () => {
  it('a provisioning store before the first ready still refuses with the store retry message', async () => {
    const store = provisioningStore();
    const ensure = createSchemaSetup(store, { sleep: async () => {} });
    const repo = new MemoryRepo();
    const deps = {
      repo,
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
