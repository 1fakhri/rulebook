import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductHeader, SECTION_GLYPH_PATH, SECTION_GLYPH_STROKE, SectionGlyph, Wordmark } from './components/Brand';

const icon = readFileSync(fileURLToPath(new URL('../../icons/rulebook.svg', import.meta.url)), 'utf8');
const manifest = readFileSync(fileURLToPath(new URL('../../../manifest.yml', import.meta.url)), 'utf8');

describe('brand layer (design direction, Brand layer)', () => {
  it('the app icon draws the same § as the wordmark glyph, in ADS teal (color.icon.accent.teal, light)', () => {
    expect(icon).toContain(`d="${SECTION_GLYPH_PATH}"`);
    expect(icon).toContain(`stroke-width="${SECTION_GLYPH_STROKE}"`);
    expect(icon).toContain('stroke="#2898BD"');
    expect(icon).toContain('viewBox="0 0 24 24"');
  });

  it('every module that shows an icon uses the bundled § icon', () => {
    for (const key of ['rulebook-home', 'rulebook-byline', 'rulebook-editor', 'rulebook-issue-panel', 'rulebook-settings', 'rulebook-agent']) {
      const block = manifest.slice(manifest.indexOf(`key: ${key}`)).split(/\n\s*- key: /)[0];
      expect(block, key).toContain('icon: resource:icons;rulebook.svg');
    }
    expect(manifest).toMatch(/- key: icons\r?\n\s+path: static\/icons/);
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
});
