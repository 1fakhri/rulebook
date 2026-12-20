import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';

// Task C1: a paused, stopped or stale sample setup is always resumable (Atlaskit stubbed as plain elements).
vi.mock('@atlaskit/lozenge', () => ({ default: ({ children }: { children: unknown }) => <span data-lozenge="">{children as never}</span> }));
vi.mock('@atlaskit/heading', () => ({ default: ({ children, as: As = 'h2' }: { children: unknown; as?: 'h2' | 'h3' }) => <As>{children as never}</As> }));
vi.mock('@atlaskit/button/new', () => ({ default: ({ children }: { children: unknown }) => <button type="button">{children as never}</button> }));
vi.mock('@atlaskit/section-message', () => ({ default: ({ children, title }: { children: unknown; title?: string }) => <section data-title={title}>{children as never}</section> }));
vi.mock('@atlaskit/spinner', () => ({ default: () => <span data-spinner="" /> }));
vi.mock('@forge/bridge', () => ({ router: {}, invoke: vi.fn(), view: {}, requestJira: vi.fn() }));

const { showsFirstRun, sampleNeedsAction } = await import('./sampleResume');
const { SampleSetup } = await import('./components/SampleSetup');
import type { SampleStatusResult, SampleView } from './types';

const PAUSED_ERROR = "Rulebook isn't connected to Confluence on this site yet. In admin.atlassian.com → Apps → Sites → your site → Connected apps → rulebook → Connections, connect Confluence, then click Continue setup.";
const view = (o: Partial<SampleView> = {}): SampleView => ({
  setupId: '00000000-0000-4000-8000-000000000001', status: 'running', projectKey: 'RFS', group: 'Finance',
  progress: { done: 9, total: 160, label: 'Writing the policy page in Confluence', step: 10, steps: 13 }, error: PAUSED_ERROR, ...o,
});
const st = (state: SampleStatusResult['state'], v?: SampleView): SampleStatusResult => ({ state, ...(v ? { view: v } : {}) });
const empty = { anyPolicies: false, truncated: false };

describe('the onboarding card shows on an empty site until the sample is ready', () => {
  it.each(['not_set_up', 'running', 'failed', 'stale'] as const)('%s: shown', (state) => {
    expect(showsFirstRun(empty, st(state))).toBe(true);
  });
  it('ready, or any policy on the site: not shown; no list yet: not shown', () => {
    expect(showsFirstRun(empty, st('ready'))).toBe(false);
    expect(showsFirstRun({ anyPolicies: true, truncated: false }, st('running'))).toBe(false);
    expect(showsFirstRun(null, st('running'))).toBe(false);
    expect(showsFirstRun(empty, null)).toBe(true);
  });
});

describe('Settings offers the setup action for a paused, stopped or stale setup (admins only)', () => {
  it('which states', () => {
    expect(sampleNeedsAction(st('running', view()))).toBe(true);
    expect(sampleNeedsAction(st('failed', view({ status: 'failed' })))).toBe(true);
    expect(sampleNeedsAction(st('stale', view({ status: 'stale' })))).toBe(true);
    expect(sampleNeedsAction(st('ready', view({ status: 'done' })))).toBe(false);
    expect(sampleNeedsAction(st('running'))).toBe(false); // not an admin: no view, no action
    expect(sampleNeedsAction(null)).toBe(false);
  });
  it("Settings renders the setup's own card there", () => {
    const src = readFileSync(fileURLToPath(new URL('./views/home/Settings.tsx', import.meta.url)), 'utf8');
    const at = src.indexOf('{sampleNeedsAction(sample) && (');
    expect(at).toBeGreaterThan(-1);
    expect(src.indexOf('<SampleSetup siteUrl={host.siteUrl} embedded initial={sample} />', at)).toBeGreaterThan(at);
    const home = readFileSync(fileURLToPath(new URL('./views/Home.tsx', import.meta.url)), 'utf8');
    expect(home).toContain('const firstRun = showsFirstRun(list, sample);');
  });
});

describe('the card itself', () => {
  it('paused: the step, the advice, and Continue setup', () => {
    const html = renderToStaticMarkup(<SampleSetup embedded initial={st('running', view())} />);
    expect(html).toContain('Continue setup');
    expect(html).toContain('Step 10 of 13');
    expect(html).toContain('connect Confluence, then click Continue setup.');
    expect(html).toContain('data-title="Setup paused"');
  });
  it('stopped or stale: Set up the sample again is offered', () => {
    for (const s of [st('failed', view({ status: 'failed', error: 'The setup stopped.' })), st('stale', view({ status: 'stale', error: 'The sample project RFS no longer exists.' }))]) {
      const html = renderToStaticMarkup(<SampleSetup embedded initial={s} />);
      expect(html).toContain('Set up the sample');
      expect(html).not.toContain('Continue setup');
    }
  });
});
