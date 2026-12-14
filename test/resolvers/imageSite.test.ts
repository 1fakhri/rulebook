import { describe, expect, it } from 'vitest';
import { siteHostOf } from '../../src/platform/jira';
import { editorResolver, type EditorDeps } from '../../src/resolvers/editor';
import { homeResolver, type HomeDeps } from '../../src/resolvers/home';

/**
 * Security S16k-1 (Task 16j): the image filter pins the installation's own site, which only the platform context knows.
 * The resolver wrappers hand that context to the deps factory, where src/index.ts reads siteHostOf(context).
 */
describe('resolver wrappers give the deps factory the platform context (image host pin)', () => {
  const context = { accountId: 'acc-1', siteUrl: 'https://acme.atlassian.net' };

  it('homeResolver', async () => {
    const seen: unknown[] = [];
    const wrapped = homeResolver(async () => 'ok', (ctx) => {
      seen.push(ctx);
      return {} as HomeDeps;
    });
    expect(await wrapped({ payload: {}, context })).toEqual({ ok: true, data: 'ok' });
    expect(seen).toEqual([context]);
    expect(siteHostOf(seen[0])).toBe(new URL(context.siteUrl).hostname);
  });

  it('editorResolver (the replay rows use it)', async () => {
    const seen: unknown[] = [];
    const wrapped = editorResolver(async () => 'ok', (ctx) => {
      seen.push(ctx);
      return {} as EditorDeps;
    });
    expect(await wrapped({ payload: {}, context })).toEqual({ ok: true, data: 'ok' });
    expect(seen).toEqual([context]);
  });

  it('a payload siteUrl is never the site: only the context is read', async () => {
    const seen: unknown[] = [];
    await homeResolver(async () => 'ok', (ctx) => {
      seen.push(ctx);
      return {} as HomeDeps;
    })({ payload: { siteUrl: 'https://evil.atlassian.net' }, context: { accountId: 'acc-1' } });
    expect(siteHostOf(seen[0])).toBeUndefined();
  });
});
