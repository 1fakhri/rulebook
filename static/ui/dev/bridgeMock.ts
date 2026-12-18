/**
 * DEV HARNESS ONLY. A fixture-driven stand-in for `@forge/bridge`, aliased in dev/vite.config.ts.
 * The production build (vite.config.ts at static/ui) never resolves this file.
 */
import type { Scenario } from './fixtures';

let scenario: Scenario | null = null;
const calls = new Map<string, number>();
export const log: { name: string; payload: unknown }[] = [];

export function setScenario(s: Scenario) {
  scenario = s;
  calls.clear();
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function invoke(name: string, payload?: Record<string, unknown>): Promise<unknown> {
  log.push({ name, payload });
  const n = calls.get(name) ?? 0;
  calls.set(name, n + 1);
  const r = scenario?.responses[name];
  if (r === undefined) return { ok: false, error: `Sample harness: no fixture for ${name}.` };
  if (r === 'pending') return new Promise(() => {});
  if (r === 'consent') return Promise.reject(Object.assign(new Error('Forge needs consent'), { name: 'NEEDS_AUTHENTICATION_ERR' }));
  await delay(scenario?.latencyMs ?? 120);
  return typeof r === 'function' ? r(payload ?? {}, n) : r;
}

export const view = {
  getContext: async () => ({
    accountId: 'sample-account',
    cloudId: 'sample-cloud',
    environmentId: 'sample-env',
    environmentType: 'DEVELOPMENT',
    localId: 'ari:cloud:ecosystem::extension/00000000-0000-4000-8000-000000000000/00000000-0000-4000-8000-000000000001/static/rulebook-editor',
    locale: 'en-US',
    moduleKey: ({ byline: 'rulebook-byline', editor: 'rulebook-editor', panel: 'rulebook-issue-panel', home: 'rulebook-home' } as const)[scenario?.view ?? 'editor'],
    siteUrl: 'https://sample.atlassian.net',
    timezone: 'UTC',
    extension: scenario?.extension ?? { type: 'unknown' },
  }),
  createHistory: async () => {
    const loc = scenario?.extension?.location;
    const search = typeof loc === 'string' && loc.includes('?') ? `?${loc.split('?')[1]}` : '';
    return { location: { pathname: '/', search, hash: '', state: null, key: 'default' }, push: () => {}, replace: () => {}, listen: () => () => {} };
  },
  submit: async () => {},
  close: async () => {},
  refresh: async () => {},
  theme: { enable: async () => {} },
};

export const router = {
  navigate: async (location: unknown) => {
    log.push({ name: 'router.navigate', payload: location });
  },
  open: async (location: unknown) => {
    log.push({ name: 'router.open', payload: location });
  },
  reload: async () => {},
  getUrl: async () => null,
};

export const rovo = {
  isEnabled: async () => scenario?.rovo !== 'disabled',
  open: async (payload: unknown) => {
    log.push({ name: 'rovo.open', payload });
    if (scenario?.rovo === 'unavailable') throw new Error('Unable to open Rovo Chat due to usage in an unsupported product (sample harness)');
    if (scenario?.rovo === 'error') throw new Error('Bridge timed out (sample harness)');
  },
};

export const showFlag = (options: unknown) => {
  log.push({ name: 'showFlag', payload: options });
  return { close: async () => {} };
};
