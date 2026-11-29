import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { product: string; url: string }[] = [];
let asUserArgs: unknown[][] = [];
let respond: (product: string, url: string) => { status: number; body?: unknown } | 'throw' = () => ({ status: 200, body: {} });

vi.mock('@forge/api', () => {
  const route = (t: TemplateStringsArray, ...v: unknown[]) => ({
    value: t.reduce((a, s, i) => a + s + (i < v.length ? encodeURIComponent(String(v[i])) : ''), ''),
  });
  const make = (product: string) => async (r: { value: string }) => {
    calls.push({ product, url: r.value });
    const out = respond(product, r.value);
    if (out === 'throw') throw new Error('network');
    return { ok: out.status >= 200 && out.status < 300, status: out.status, json: async () => out.body };
  };
  return {
    route,
    default: { asUser: (...a: unknown[]) => { asUserArgs.push(a); return { requestJira: make('jira'), requestConfluence: make('confluence') }; } },
  };
});

import { AUTHZ_MESSAGE, AuthzError, assertCanEditPage, assertCanViewIssue, assertProjectAdmin, assertSiteAdmin, callerFrom } from '../../src/security/authz';
import { createLimiter } from '../../src/security/limits';
import { MemoryRepo } from '../../src/store/memoryRepo';
import { windowStartIso } from '../../src/store/repo';

beforeEach(() => {
  calls.length = 0;
  asUserArgs = [];
  respond = () => ({ status: 200, body: {} });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

const ops = (...o: [string, string][]) => ({ status: 200, body: { operations: o.map(([operation, targetType]) => ({ operation, targetType })) } });

describe('authz', () => {
  it('authz uses caller accountId from context not payload', async () => {
    const req = { payload: { accountId: 'evil', pageId: '123' }, context: { accountId: 'real', installContext: 'ari:cloud:jira::site/1' } };
    const caller = callerFrom(req.context);
    expect(caller).toEqual({ accountId: 'real', installId: 'ari:cloud:jira::site/1' });
    // limiter keys are the context identity, so the payload accountId never gets a bucket
    const repo = new MemoryRepo();
    const now = new Date('2026-03-01T10:00:00.000Z');
    const { guarded } = createLimiter(repo, () => now);
    await guarded({ user: caller.accountId }, 'draft', async () => 'x');
    const w = windowStartIso(now, 3600);
    expect(await repo.reserveLimit('draft:user:real', w)).toBe(2);
    expect(await repo.reserveLimit('draft:user:evil', w)).toBe(1);
    // platform reads use asUser() with no override, so the caller's own token and permissions apply
    respond = () => ops(['update', 'page']);
    await assertCanEditPage(caller.accountId, req.payload.pageId);
    expect(asUserArgs).toEqual([[]]);
  });

  it('resolver and Rovo contexts for one installation share the install bucket', async () => {
    const repo = new MemoryRepo();
    const now = new Date('2026-03-01T10:00:00.000Z');
    const { guarded } = createLimiter(repo, () => now);
    const resolverCtx = callerFrom({ accountId: 'a', installContext: 'ari:cloud:jira::site/1' });
    const rovoCtx = callerFrom({ accountId: 'b', cloudId: 'site-1' });
    await guarded({ user: resolverCtx.accountId }, 'sample', async () => 'x');
    await expect(guarded({ user: rovoCtx.accountId }, 'sample', async () => 'x')).rejects.toThrow('Too many tries. Wait a moment and retry.');
  });

  it('callerFrom rejects anonymous contexts and falls back for install id', () => {
    expect(() => callerFrom({})).toThrow(AuthzError);
    expect(() => callerFrom(undefined)).toThrow(AuthzError);
    expect(() => callerFrom({ accountId: '' })).toThrow(AuthzError);
    expect(callerFrom({ accountId: 'a', cloudId: 'c1' }).installId).toBe('c1');
    expect(callerFrom({ accountId: 'a' }).installId).toBe('unknown');
  });

  it('assertCanEditPage passes only with update on page', async () => {
    respond = () => ops(['read', 'page'], ['update', 'page']);
    await expect(assertCanEditPage('a', '123')).resolves.toBeUndefined();
    expect(calls).toEqual([{ product: 'confluence', url: '/wiki/api/v2/pages/123/operations' }]);
    respond = () => ops(['read', 'page'], ['update', 'comment']);
    await expect(assertCanEditPage('a', '123')).rejects.toThrow(AuthzError);
    respond = () => ({ status: 404 });
    await expect(assertCanEditPage('a', '123')).rejects.toThrow(AuthzError);
    respond = () => 'throw';
    await expect(assertCanEditPage('a', '123')).rejects.toThrow(AuthzError);
  });

  it('assertProjectAdmin passes only with havePermission true', async () => {
    respond = () => ({ status: 200, body: { permissions: { ADMINISTER_PROJECTS: { havePermission: true } } } });
    await expect(assertProjectAdmin('a', 'ENG')).resolves.toBeUndefined();
    expect(calls[0].url).toBe('/rest/api/3/mypermissions?projectKey=ENG&permissions=ADMINISTER_PROJECTS');
    respond = () => ({ status: 200, body: { permissions: { ADMINISTER_PROJECTS: { havePermission: false } } } });
    await expect(assertProjectAdmin('a', 'ENG')).rejects.toThrow(AuthzError);
    respond = () => ({ status: 200, body: {} });
    await expect(assertProjectAdmin('a', 'ENG')).rejects.toThrow(AuthzError);
    respond = () => ({ status: 403 });
    await expect(assertProjectAdmin('a', 'ENG')).rejects.toThrow(AuthzError);
  });

  it('assertCanViewIssue passes on 200 only', async () => {
    await expect(assertCanViewIssue('a', 'ENG-12')).resolves.toBeUndefined();
    expect(calls[0].url).toBe('/rest/api/3/issue/ENG-12?fields=id');
    for (const status of [201, 204, 401, 403, 404, 500]) {
      respond = () => ({ status });
      await expect(assertCanViewIssue('a', 'ENG-12')).rejects.toThrow(AuthzError);
    }
  });

  it('bad id formats are rejected without any platform call', async () => {
    for (const bad of ['', 'abc', '12 3', '1/../2', '12?x=1', '१२३']) await expect(assertCanEditPage('a', bad)).rejects.toThrow(AuthzError);
    for (const bad of ['', 'eng', 'E', 'ENG&x=1', 'ENG/../x', 'TOOLONGKEY99']) await expect(assertProjectAdmin('a', bad)).rejects.toThrow(AuthzError);
    for (const bad of ['', 'ENG', 'ENG-', 'ENG-1/../x', 'eng-1', 'ENG-1?fields=all', '-1']) await expect(assertCanViewIssue('a', bad)).rejects.toThrow(AuthzError);
    await expect(assertCanEditPage('a', undefined as unknown as string)).rejects.toThrow(AuthzError);
    expect(calls).toEqual([]);
  });

  it('AuthzError copy is exact and never leaks which check failed', async () => {
    expect(AUTHZ_MESSAGE).toBe("You don't have permission for this.");
    respond = () => ({ status: 404 });
    const e1 = await assertCanViewIssue('a', 'ENG-1').catch((e) => e);
    respond = () => ({ status: 403 });
    const e2 = await assertProjectAdmin('a', 'ENG').catch((e) => e);
    const e3 = await assertCanEditPage('a', '5').catch((e) => e);
    for (const e of [e1, e2, e3]) {
      expect(e).toBeInstanceOf(AuthzError);
      expect(e.message).toBe("You don't have permission for this.");
    }
  });

  it('assertSiteAdmin needs Administer Jira, as the caller', async () => {
    respond = () => ({ status: 200, body: { permissions: { ADMINISTER: { havePermission: true } } } });
    await expect(assertSiteAdmin('u1')).resolves.toBeUndefined();
    expect(calls[0]).toEqual({ product: 'jira', url: '/rest/api/3/mypermissions?permissions=ADMINISTER' });
    expect(asUserArgs).toHaveLength(1);
    respond = () => ({ status: 200, body: { permissions: { ADMINISTER: { havePermission: false } } } });
    await expect(assertSiteAdmin('u1')).rejects.toBeInstanceOf(AuthzError);
    respond = () => ({ status: 403 });
    await expect(assertSiteAdmin('u1')).rejects.toBeInstanceOf(AuthzError);
    respond = () => 'throw';
    await expect(assertSiteAdmin('u1')).rejects.toBeInstanceOf(AuthzError);
  });
});
