import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { generateSample, OPEN_COUNT, PAST_COUNT, SAMPLE_SEED } from '../../../src/sample/data';

// taste-4 ruling 1: the first run (Atlaskit stubbed as plain elements; root vitest can't load its CSS imports).
vi.mock('@atlaskit/lozenge', () => ({ default: ({ children }: { children: unknown }) => <span data-lozenge="">{children as never}</span> }));
vi.mock('@atlaskit/heading', () => ({ default: ({ children, as: As = 'h2' }: { children: unknown; as?: 'h2' | 'h3' }) => <As>{children as never}</As> }));
vi.mock('@atlaskit/button/new', () => ({ default: ({ children }: { children: unknown }) => <button type="button">{children as never}</button> }));
vi.mock('@atlaskit/section-message', () => ({ default: ({ children }: { children: unknown }) => <section>{children as never}</section> }));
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
