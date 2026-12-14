import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { generateSample, OPEN_COUNT, PAST_COUNT, SAMPLE_SEED } from '../../../src/sample/data';

// taste-4 ruling 1: the first run (Atlaskit stubbed as plain elements; root vitest can't load its CSS imports).
vi.mock('@atlaskit/lozenge', () => ({ default: ({ children }: { children: unknown }) => <span data-lozenge="">{children as never}</span> }));
vi.mock('@atlaskit/heading', () => ({ default: ({ children, as: As = 'h2' }: { children: unknown; as?: 'h2' | 'h3' }) => <As>{children as never}</As> }));
vi.mock('@atlaskit/button/new', () => ({ default: ({ children }: { children: unknown }) => <button type="button">{children as never}</button> }));
vi.mock('@atlaskit/section-message', () => ({ default: ({ children }: { children: unknown }) => <section>{children as never}</section> }));
vi.mock('@atlaskit/spinner', () => ({ default: () => <span data-spinner="" /> }));
vi.mock('@forge/bridge', () => ({ router: {}, invoke: vi.fn(), view: {}, requestJira: vi.fn() }));

const { ImpactExample } = await import('./components/ImpactExample');
const { SampleSetup } = await import('./components/SampleSetup');
const { exampleFigures, sampleImpactExample } = await import('./sampleImpact');
const { headlineText } = await import('./previewModel');

describe("first run: what you'll see", () => {
  it("the example's figures are the sample's own counts for the $500 -> $300 edit", () => {
    const today = new Date().toISOString().slice(0, 10);
    const counts = generateSample(SAMPLE_SEED, today).counts;
    const ex = sampleImpactExample();
    const f = exampleFigures(ex.rows, ex.windowDays);
    expect(f.pastTotal).toBe(counts.past);
    expect(f.newlyBlocked).toBe(counts.newlyBlocked);
    expect(f.openAffected).toBe(counts.openAffected);
    expect(f.newlyAllowed).toBe(0);
  });

  it('renders the headline sentence and the strip, labelled Example', () => {
    const ex = sampleImpactExample();
    const text = headlineText(exampleFigures(ex.rows, ex.windowDays));
    const html = renderToStaticMarkup(<ImpactExample />);
    expect(html).toContain('What you&#x27;ll see');
    expect(html).toContain('<span data-lozenge="">Example</span>');
    expect(html).toContain(`Example: ${text.replace(/'/g, '&#x27;')}`);
    expect(html).toContain('aria-roledescription="outcome strip"');
    // a strip shown alone: its hint doesn't point at tabs that aren't there
    expect(html).not.toContain('The tabs below');
  });
});

describe('first run: set up the sample', () => {
  it('what the sample creates is a plain list: no icons, no tiles, the figure in bold', () => {
    const html = renderToStaticMarkup(<SampleSetup embedded initial={{ state: 'not_set_up', canSetUp: true }} />);
    const list = /<ul class="rb-sample-list"[^>]*>(.*?)<\/ul>/.exec(html)?.[1] ?? '';
    expect(list).not.toBe('');
    expect(list).not.toMatch(/<svg|<img|icon-tile|IconTile/i);
    expect(list).toContain(`<strong class="rb-figure">${PAST_COUNT + OPEN_COUNT}</strong> refund requests`);
    expect((list.match(/<li>/g) ?? []).length).toBe(3);
  });
});

describe('first run: one focal example (taste-5 ruling 1)', () => {
  it("the example's strip is one row of per-request marks at every width from the day-strip breakpoint up", async () => {
    const { DAY_STRIP, TICK_PITCH, layoutStrip } = await import('./previewModel');
    const ex = sampleImpactExample();
    const past = ex.rows.filter((r) => !r.open).length;
    // the example's old column (~635px) held fewer per-request marks than the window has: it wrapped
    expect(layoutStrip(ex.rows, ex.windowStart, ex.windowEnd, 635).lines.length).toBe(past > Math.floor(635 / TICK_PITCH) ? 2 : 1);
    for (const width of [DAY_STRIP, 635, 700, 900, 1144, 1376]) {
      const l = layoutStrip(ex.rows, ex.windowStart, ex.windowEnd, width, 1);
      expect(l.lines.length).toBe(1);
      expect(l.ticks.length).toBe(past);
      // every mark inside the strip, none overlapping its neighbour
      const xs = l.ticks.map((t) => t.x);
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...xs)).toBeLessThanOrEqual(width);
      for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(l.pitch - 1e-9);
    }
  });

  it('the example comes first, then the sample with the one primary button, then the own-page path, in one column', async () => {
    vi.doMock('@atlaskit/icon/core/chevron-down', () => ({ default: () => null }));
    vi.doMock('@atlaskit/icon/core/chevron-right', () => ({ default: () => null }));
    const { Onboarding } = await import('./views/home/Onboarding');
    const html = renderToStaticMarkup(<Onboarding host={{ siteUrl: 'https://example.atlassian.net' } as never} sample={{ state: 'not_set_up', canSetUp: true }} />);
    // the example and the sample setup are lazy: on the server their fallbacks hold their places
    const example = html.indexOf('Loading the example');
    const sample = html.indexOf('aria-labelledby="rb-path-sample"');
    const own = html.indexOf('aria-labelledby="rb-path-own"');
    expect(example).toBeGreaterThan(-1);
    expect(example).toBeLessThan(sample);
    expect(sample).toBeLessThan(own);
    expect(html).toContain('rb-path rb-path--secondary');
  });
});
