import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ProductHeader,
  SECTION_GLYPH_16_PATH,
  SECTION_GLYPH_16_SCALE,
  SECTION_GLYPH_16_STROKE,
  SECTION_GLYPH_PATH,
  SECTION_GLYPH_STROKE,
  SectionGlyph,
  Wordmark,
} from './components/Brand';
import { CiteLine } from './components/PolicyQuote';

const icon = readFileSync(fileURLToPath(new URL('../../icons/rulebook.svg', import.meta.url)), 'utf8');
const manifest = readFileSync(fileURLToPath(new URL('../../../manifest.yml', import.meta.url)), 'utf8');
const styles = readFileSync(fileURLToPath(new URL('./styles.css', import.meta.url)), 'utf8');
/** ADS's own light theme, as @atlaskit/tokens ships it: the source of the icon's ink. */
const lightTheme = readFileSync(fileURLToPath(new URL('../node_modules/@atlaskit/tokens/dist/esm/artifacts/themes/atlassian-light.js', import.meta.url)), 'utf8');
const lightToken = (name: string) => lightTheme.match(new RegExp(`--ds-${name}: (#[0-9A-Fa-f]{6})`))?.[1];

describe('brand layer (design direction, Brand layer)', () => {
  it('the app icon draws the 16 px cut of the wordmark glyph, in ADS teal (color.icon.accent.teal, light)', () => {
    expect(icon).toContain(`d="${SECTION_GLYPH_16_PATH}"`);
    expect(icon).toContain(`stroke-width="${SECTION_GLYPH_16_STROKE}"`);
    const teal = lightToken('icon-accent-teal');
    expect(teal).toMatch(/^#[0-9A-F]{6}$/i);
    expect(icon).toContain(`stroke="${teal}"`);
    expect(icon).toContain('viewBox="0 0 24 24"');
  });

  it('every module that shows an icon uses the bundled § icon', () => {
    for (const key of ['rulebook-home', 'rulebook-byline', 'rulebook-editor', 'rulebook-issue-panel', 'rulebook-settings', 'rulebook-agent']) {
      const block = manifest.slice(manifest.indexOf(`key: ${key}`)).split(/\n\s*- key: /)[0];
      expect(block, key).toContain('icon: resource:icons;rulebook.svg');
    }
    expect(manifest).toMatch(/- key: icons\r?\n\s+path: static\/icons/);
  });

  it('the glyph inks with color.icon.accent.teal (brand gate minor 5), as the app icon does', () => {
    const rule = styles.slice(styles.indexOf('.rb-glyph {'));
    expect(rule.slice(0, rule.indexOf('}'))).toContain('color: var(--ds-icon-accent-teal);');
  });

  it('the 16 px cut is heavier: the same curves scaled about the centre, a thicker stroke, inside the 24-unit box', () => {
    const nums = (d: string) => (d.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
    const base = nums(SECTION_GLYPH_PATH);
    const cut = nums(SECTION_GLYPH_16_PATH);
    expect(cut).toHaveLength(base.length);
    cut.forEach((v, i) => expect(v).toBeCloseTo(12 + (base[i] - 12) * SECTION_GLYPH_16_SCALE, 2));
    expect(SECTION_GLYPH_16_STROKE).toBeGreaterThan(SECTION_GLYPH_STROKE);
    // the stroke stays inside the box: every coordinate is at least half a stroke from each edge
    for (const v of cut) {
      expect(v - SECTION_GLYPH_16_STROKE / 2).toBeGreaterThanOrEqual(0);
      expect(v + SECTION_GLYPH_16_STROKE / 2).toBeLessThanOrEqual(24);
    }
    // 16 px and smaller draw the heavy cut; larger sizes the regular one
    expect(renderToStaticMarkup(<SectionGlyph size={16} />)).toContain(`stroke-width="${SECTION_GLYPH_16_STROKE}"`);
    expect(renderToStaticMarkup(<SectionGlyph size={24} />)).toContain(`stroke-width="${SECTION_GLYPH_STROKE}"`);
  });

  it('the glyph inks with currentColor and is hidden from assistive tech', () => {
    const svg = renderToStaticMarkup(<SectionGlyph size={24} />);
    expect(svg).toContain('stroke="currentColor"');
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('width="24"');
  });

  it('the wordmark reads "Rulebook" and is not a heading', () => {
    const html = renderToStaticMarkup(<Wordmark compact />);
    expect(html).toContain('rb-wordmark--compact');
    expect(html).toContain('>Rulebook<');
    expect(html).not.toMatch(/<h[1-6]/);
  });

  it('the product header: wordmark, the page context, the actions; no heading of its own', () => {
    const html = renderToStaticMarkup(<ProductHeader context="Impact preview" actions={<button type="button">View page</button>} />);
    expect(html).toContain('>Impact preview<');
    expect(html).toContain('rb-product-actions');
    expect(html).not.toMatch(/<h[1-6]/);
    expect(renderToStaticMarkup(<ProductHeader />)).not.toContain('rb-product-actions');
  });

  it('with a trail, the context is a breadcrumb: earlier steps are buttons back, the context is the current page', () => {
    const trail = [{ label: 'Policy rules', onClick: () => undefined }];
    const html = renderToStaticMarkup(<ProductHeader context="Impact preview" trail={trail} />);
    expect(html).toContain('<nav class="rb-product-context" aria-label="Breadcrumb">');
    expect(html).toContain(`<button type="button" class="rb-crumb-link">${trail[0].label}</button>`);
    expect(html).toContain('<li aria-current="page">Impact preview</li>');
    expect(html).not.toMatch(/<h[1-6]/);
    // the header's identity block is not a paragraph, so a breadcrumb list may sit inside it
    expect(html).not.toMatch(/<p[ >]/);
  });

  it('ADS buttons keep their declared medium weight: the override names the class Atlaskit Button uses for it', () => {
    const base = readFileSync(
      fileURLToPath(new URL('../node_modules/@atlaskit/button/dist/es2019/new-button/variants/shared/button-base.compiled.css', import.meta.url)),
      'utf8',
    );
    const medium = base.match(/\.(_[a-z0-9]+)\{font-weight:var\(--ds-font-weight-medium,500\)\}/)?.[1];
    expect(medium).toBeTruthy();
    expect(styles).toMatch(new RegExp(`\\.${medium}\\.${medium} \\{\\s*font-weight: var\\(--ds-font-weight-medium\\);\\s*\\}`));
  });

  it('a citation in running text: the policy and version, then one § chip per sentence, read in full by assistive tech', () => {
    const cite = { policy: 'Sample: Refund & Payments Policy', version: 2, ns: [2, 3] };
    const html = renderToStaticMarkup(<CiteLine {...cite} />);
    const chips = html.match(/<span class="rb-pq-chip" aria-hidden="true">§\d+<\/span>/g) ?? [];
    expect(chips).toHaveLength(cite.ns.length);
    expect(html).toContain(`<span>${cite.policy.replace('&', '&amp;')} v${cite.version}</span>`);
    expect(html).toContain(`<span class="rb-visually-hidden"> ${cite.ns.map((n) => `§${n}`).join(' ')}</span>`);
  });

  it('the Jira pages use the blank layout, so Jira draws no second "Rulebook" title above the product header', () => {
    for (const key of ['rulebook-home', 'rulebook-settings']) {
      const block = manifest.slice(manifest.indexOf(`key: ${key}`)).split(/\n\s*- key: |\n {2}[a-z]+:[a-zA-Z]+:/)[0];
      expect(block, key).toMatch(/^\s+layout: blank\r?$/m);
    }
  });
});
