import { describe, expect, it, vi } from 'vitest';

const defined = vi.hoisted(() => new Map<string, (req: unknown) => unknown>());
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
  default: {},
  route: () => '',
  getAppContext: () => ({ appAri: { appId: 'app-1' }, environmentAri: { environmentId: 'env-1' } }),
}));
vi.mock('@forge/sql', () => ({
  migrationRunner: { enqueue: () => ({ run: async () => { throw new Error('sql unavailable'); } }) },
  sql: { prepare: () => ({ bindParams: () => ({ execute: async () => ({ rows: [{ n: 2 }] }) }) }) },
}));

describe('index wiring', () => {
  it('validate fails open when the store is unavailable', async () => {
    const { validate } = await import('./index');
    const out = await validate({ issue: { id: '1', key: 'PAY-1' }, transition: { id: 31, to: { id: '3' } } });
    expect(out).toEqual({ result: true });
  });

  it('validate with no issue key allows the transition', async () => {
    const { validate } = await import('./index');
    expect(await validate({})).toEqual({ result: true });
  });

  it('homeUrl is built from the app and environment ids', async () => {
    const { homeUrl } = await import('./index');
    expect(homeUrl()).toBe('/jira/apps/app-1/env-1');
  });

  it('health requires a caller', async () => {
    await import('./index');
    await expect(Promise.resolve(defined.get('health')!({ context: {} }))).rejects.toThrow();
  });
});
