import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/api', () => {
  const route = (s: TemplateStringsArray, ...v: unknown[]) =>
    s.reduce((a, p, i) => a + p + (i < v.length ? encodeURIComponent(String(v[i])) : ''), '');
  const fail = () => {
    throw new Error('no real platform calls in this test');
  };
  return { default: { asUser: fail, asApp: fail }, route };
});

import {
  CONFLUENCE_NOT_CONNECTED, CONFLUENCE_NOT_CONNECTED_PAUSED, SampleError, sampleResolver, sampleStart, sampleStatus, sampleStep, type SampleDeps,
} from '../../src/sample/setup';
import { ctx, harness } from './harness';

// Task C2 (outside tester, fresh trial site): the app was installed with Jira only, so every Confluence call failed.
const preflight = (c: { as: string; product: string; method: string; path: string }) =>
  c.as === 'user' && c.product === 'confluence' && c.method === 'GET' && c.path === '/wiki/api/v2/spaces?limit=1';

describe('Confluence preflight before the sample starts', () => {
  it.each([401, 403, 404])('Confluence answers the app %i: nothing is created, the limiter is not charged, and the message says how to connect it', async (status) => {
    const h = harness();
    h.site.failures.push({ match: preflight, status, left: 2 });
    await expect(sampleStart({}, ctx(), h.deps)).rejects.toThrow(new SampleError(CONFLUENCE_NOT_CONNECTED));
    expect(h.guarded).not.toHaveBeenCalled();
    expect(await h.repo.getSample()).toBeNull();
    expect(h.site.calls.filter((c) => c.method !== 'GET')).toEqual([]);
    // through the resolver: the plain message, not the generic one
    expect(await sampleResolver(sampleStart, () => h.deps)({ payload: {}, context: ctx() })).toEqual({ ok: false, error: CONFLUENCE_NOT_CONNECTED });
    // once Confluence is connected, Set up the sample starts
    expect(await sampleResolver(sampleStart, () => h.deps)({ payload: {}, context: ctx() })).toMatchObject({ ok: true, data: { status: 'running' } });
  });

  it('the message is actionable', () => {
    expect(CONFLUENCE_NOT_CONNECTED).toBe(
      "Rulebook isn't connected to Confluence on this site yet. In admin.atlassian.com → Apps → Sites → your site → Connected apps → rulebook → Connections, connect Confluence, then click Set up the sample again.",
    );
  });

  it('a "not installed" refusal thrown by the platform is the same', async () => {
    const h = harness();
    const deps: SampleDeps = {
      ...h.deps,
      call: (async (as, product, method, path, body) => {
        if (product === 'confluence') throw new Error('Confluence is not installed on this site');
        return h.deps.call(as, product, method, path, body);
      }) as SampleDeps['call'],
    };
    await expect(sampleStart({}, ctx(), deps)).rejects.toThrow(CONFLUENCE_NOT_CONNECTED);
  });

  it('Confluence works, or has a passing fault: the setup starts as before', async () => {
    const h = harness();
    h.site.failures.push({ match: preflight, status: 500, left: 1 });
    const v = await sampleStart({}, ctx(), h.deps);
    expect(v.status).toBe('running');
  });
});

describe('a step that meets an unconnected Confluence pauses with the same advice, and Continue setup resumes there', () => {
  it("the tester's case: the space lookup answers 403 as the user; connecting Confluence then finishing the setup", async () => {
    const h = harness();
    const userWiki = (c: { as: string; product: string }) => c.as === 'user' && c.product === 'confluence';
    // the preflight (as the caller) passes; Confluence then refuses mid-setup, as it did on the tester's site
    let v = await sampleStart({}, ctx(), h.deps);
    h.site.failures.push({ match: userWiki, status: 403, left: 1_000 });
    for (let i = 0; i < 50 && v.status === 'running' && !v.error; i++) v = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    expect(v.status).toBe('running');
    expect(v.error).toBe(CONFLUENCE_NOT_CONNECTED_PAUSED);
    expect(v.error).not.toMatch(/HTTP 403/);
    const pausedAt = v.progress.step;
    // Continue setup again before connecting: the same advice, the same step
    v = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    expect(v).toMatchObject({ status: 'running', error: CONFLUENCE_NOT_CONNECTED_PAUSED });
    expect(v.progress.step).toBe(pausedAt);
    // the home sees a paused setup ('running' with its error): the onboarding card offers Continue setup (task C1)
    expect(await sampleStatus({}, ctx(), h.deps)).toMatchObject({ state: 'running', view: { error: CONFLUENCE_NOT_CONNECTED_PAUSED } });
    // the admin connects Confluence; Continue setup resumes at the paused step and finishes
    h.site.failures.length = 0;
    v = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    expect(v.error).toBeUndefined();
    expect(v.progress.step).toBeGreaterThanOrEqual(pausedAt!);
    for (let i = 0; i < 50 && v.status === 'running'; i++) v = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    expect(v.status).toBe('done');
    expect(h.site.pages).toHaveLength(1);
  });
});
