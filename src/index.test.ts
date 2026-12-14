import { describe, expect, it, vi } from 'vitest';

const defined = vi.hoisted(() => new Map<string, (req: unknown) => unknown>());
const env = vi.hoisted(() => ({ sqlUp: false, sqlErrorName: '', admin: false, sqlQueries: 0, ddl: 0, permissionUrls: [] as string[] }));
vi.mock('@forge/resolver', () => ({
  default: class {
    define(name: string, fn: (req: unknown) => unknown) {
      defined.set(name, fn);
    }
    getDefinitions() {
      return () => ({});
    }
  },
}));
vi.mock('@forge/api', () => ({
  default: {
    asUser: () => ({
      requestJira: async (url: string) => {
        env.permissionUrls.push(url);
        return { ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: env.admin } } }) };
      },
    }),
  },
  route: (s: TemplateStringsArray, ...v: unknown[]) => s.reduce((a, p, i) => a + p + (i < v.length ? String(v[i]) : ''), ''),
  assumeTrustedRoute: () => '',
  getAppContext: () => ({ appAri: { appId: 'app-1' }, environmentAri: { environmentId: 'env-1' }, appVersion: '7.1.0', environmentType: 'PRODUCTION' }),
}));
vi.mock('@forge/sql', () => ({
  sql: {
    // Schema setup (src/store/schema.ts) runs DDL: it fails while the store is down.
    executeDDL: async () => {
      // with sqlErrorName: what @forge/sql throws while a new database is provisioned (a 503 without a Forge error body)
      if (!env.sqlUp) {
        throw Object.assign(new Error('sql unavailable'), env.sqlErrorName ? { name: env.sqlErrorName, code: 'UNKNOWN_ERROR', responseDetails: { status: 503 } } : {});
      }
      env.ddl++;
      return { rows: [] };
    },
    prepare: () => ({ bindParams: () => ({ execute: async () => { env.sqlQueries++; return { rows: [{ n: 2 }] }; } }) }),
  },
}));

describe('index wiring', () => {
  it('validate refuses with the retry message when the store is unavailable (security gate 2 M1(c))', async () => {
    const { validate } = await import('./index');
    const { STORE_RETRY_MESSAGE } = await import('./validator/governedTransition');
    const out = await validate({ issue: { id: '1', key: 'PAY-1' }, transition: { id: 31, to: { id: '3' } } });
    expect(out).toEqual({ result: false, errorMessage: STORE_RETRY_MESSAGE });
  });

  it('appLifecycle (install and upgrade trigger) sets the schema up, and never throws when the store is down', async () => {
    vi.resetModules();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.assign(env, { sqlUp: false, ddl: 0 });
    const { appLifecycle } = await import('./index');
    await expect(appLifecycle({ eventType: 'avi:forge:installed:app' })).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledWith('lifecycle schema setup failed (Error)');
    env.sqlUp = true;
    await expect(appLifecycle({ eventType: 'avi:forge:upgraded:app' })).resolves.toBeUndefined();
    expect(env.ddl).toBeGreaterThan(0);
    errors.mockRestore();
    env.sqlUp = false;
    vi.resetModules();
  });

  it('appLifecycle logs a ForgeSQLError right after install as info (the database is still provisioning, Task 16n)', async () => {
    vi.resetModules();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infos = vi.spyOn(console, 'info').mockImplementation(() => {});
    Object.assign(env, { sqlUp: false, sqlErrorName: 'ForgeSQLError', ddl: 0 });
    const { appLifecycle } = await import('./index');
    await expect(appLifecycle({ eventType: 'avi:forge:installed:app' })).resolves.toBeUndefined();
    expect(errors).not.toHaveBeenCalled();
    expect(infos).toHaveBeenCalledWith('lifecycle: store not ready yet (ForgeSQLError UNKNOWN_ERROR 503); the first page load sets the schema up');
    errors.mockRestore();
    infos.mockRestore();
    Object.assign(env, { sqlUp: false, sqlErrorName: '' });
    vi.resetModules();
  });

  it('the home and sample resolvers answer STORE_WARMING while the new database is provisioning (Task 16n)', async () => {
    vi.resetModules();
    defined.clear();
    const infos = vi.spyOn(console, 'info').mockImplementation(() => {});
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.assign(env, { sqlUp: false, sqlErrorName: 'ForgeSQLError' });
    await import('./index');
    for (const name of ['listPolicies', 'sampleStatus', 'getPolicyState', 'feedbackPrompt']) {
      const out = await defined.get(name)!({ payload: { pageId: '123' }, context: { accountId: 'acc-1' } });
      expect(out).toMatchObject({ ok: false, code: 'STORE_WARMING' });
    }
    expect(errors).not.toHaveBeenCalled();
    expect(infos).toHaveBeenCalledTimes(4);
    errors.mockRestore();
    infos.mockRestore();
    Object.assign(env, { sqlUp: false, sqlErrorName: '' });
    vi.resetModules();
  });

  it('validate with no issue key allows the transition', async () => {
    const { validate } = await import('./index');
    expect(await validate({})).toEqual({ result: true });
  });

  it('health requires a caller', async () => {
    await import('./index');
    await expect(Promise.resolve(defined.get('health')!({ context: {} }))).rejects.toThrow();
  });

  it('health gives a non-admin only {ok:true} and never touches the store', async () => {
    await import('./index');
    Object.assign(env, { sqlUp: true, admin: false, sqlQueries: 0, permissionUrls: [] });
    expect(await defined.get('health')!({ context: { accountId: 'acc-1' } })).toEqual({ ok: true });
    expect(env.sqlQueries).toBe(0);
    expect(env.permissionUrls).toEqual(['/rest/api/3/mypermissions?permissions=ADMINISTER']);
    env.sqlUp = false;
  });

  it('health gives a Jira admin the active rule count, the feedback answer count and the app version', async () => {
    await import('./index');
    Object.assign(env, { sqlUp: true, admin: true, sqlQueries: 0, permissionUrls: [] });
    expect(await defined.get('health')!({ context: { accountId: 'acc-admin' } })).toEqual({
      ok: true, rulesActive: 2, feedbackAnswers: 2, appVersion: '7.1.0', environment: 'PRODUCTION',
    });
    Object.assign(env, { sqlUp: false, admin: false });
  });

  it('registers the editor resolvers; an anonymous caller gets the plain refusal', async () => {
    await import('./index');
    for (const name of ['getPolicyState', 'getDraftStatus', 'listAdminProjects', 'updateRule', 'removeRule', 'approveRules', 'draftWithoutRovo']) {
      expect(defined.has(name), name).toBe(true);
      expect(await defined.get(name)!({ payload: { pageId: '1', projectKey: 'PAY', ruleId: 'r1', ruleIds: ['r1'] }, context: {} }))
        .toEqual({ ok: false, error: "You don't have permission for this." });
    }
  });

  it('registers the Try your own resolvers; an anonymous caller gets the plain refusal', async () => {
    await import('./index');
    for (const name of ['listTryTransitions', 'draftFromSentence', 'listCreatableSpaces', 'createPolicyFromSentence']) {
      expect(defined.has(name), name).toBe(true);
      const payload = { text: 'Refunds over $500 require Finance approval before Pay refund.', projectKey: 'PAY', transitionId: '31', spaceId: '1' };
      expect(await defined.get(name)!({ payload, context: {} })).toEqual({ ok: false, error: "You don't have permission for this." });
    }
  });

  it('registers the replay resolvers and exports the v2 replay consumer function; bad events are ignored', async () => {
    const mod = await import('./index');
    for (const name of ['startReplay', 'getReplay']) {
      expect(defined.has(name), name).toBe(true);
      expect(await defined.get(name)!({ payload: { pageId: '1', replayId: 'r1' }, context: {} }))
        .toEqual({ ok: false, error: "You don't have permission for this." });
    }
    expect(defined.has('replay-listener')).toBe(false); // no resolver-style consumer (deprecated v1 shape)
    const before = env.sqlQueries;
    await mod.replayConsumer({ body: { replayId: '../../x' }, jobId: 'j' });
    await mod.replayConsumer({ body: {} });
    await mod.replayConsumer(undefined);
    expect(env.sqlQueries).toBe(before);
  });

  it('registers the feedback resolvers; an anonymous caller gets the plain refusal and nothing is stored', async () => {
    await import('./index');
    const before = env.sqlQueries;
    for (const name of ['feedbackPrompt', 'saveFeedback']) {
      expect(defined.has(name), name).toBe(true);
      expect(await defined.get(name)!({ payload: { answer: 'yes', accountId: 'acc-1' }, context: {} }))
        .toEqual({ ok: false, error: "You don't have permission for this." });
    }
    expect(env.sqlQueries).toBe(before);
  });

  it('registers the issue panel and home resolvers; an anonymous caller gets the plain refusal', async () => {
    await import('./index');
    for (const name of ['getIssueGovernance', 'requestApproval', 'listPolicies', 'getPolicyRules', 'listDecisions']) {
      expect(defined.has(name), name).toBe(true);
      expect(await defined.get(name)!({ payload: { issueKey: 'PAY-1', policyId: 'p1' }, context: {} }))
        .toEqual({ ok: false, error: "You don't have permission for this." });
    }
  });

  it('registers stageChange; exports the page trigger and the daily purge; bad events never touch the store', async () => {
    const mod = await import('./index');
    expect(defined.has('stageChange')).toBe(true);
    expect(await defined.get('stageChange')!({ payload: { replayId: 'r1' }, context: {} }))
      .toEqual({ ok: false, error: "You don't have permission for this." });
    const before = env.sqlQueries;
    await mod.pageUpdated({ content: { id: '../x', type: 'page' } });
    await mod.pageUpdated({ content: { id: '1', type: 'blogpost' } });
    await mod.pageUpdated({ content: { id: '1', type: 'page', status: 'draft' } });
    await mod.pageUpdated(undefined);
    expect(env.sqlQueries).toBe(before);
    // The store is down: the trigger logs and returns (never throws to the platform).
    await expect(mod.pageUpdated({ content: { id: '1', type: 'page', status: 'current' } })).resolves.toBeUndefined();
    expect(typeof mod.purgeDaily).toBe('function');
  });

  it('registers unstageChange and exports the v2 flag consumer function; bad flag events never touch the store', async () => {
    const mod = await import('./index');
    expect(await defined.get('unstageChange')!({ payload: { pageId: '1' }, context: {} }))
      .toEqual({ ok: false, error: "You don't have permission for this." });
    expect(defined.has('flag-listener')).toBe(false);
    const before = env.sqlQueries;
    await mod.flagConsumer({ body: { stagingId: '../../x', pageVersion: 2 } });
    await mod.flagConsumer({ body: { stagingId: 'st1', pageVersion: 0 } });
    await mod.flagConsumer({ body: {} });
    expect(env.sqlQueries).toBe(before);
  });
});
