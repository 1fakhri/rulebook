import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeAdsTokensCss } from '../adsTokensPlugin';
import { THEME_ATTR, hostColorMode, resolvedMode } from './theme';

const require = createRequire(import.meta.url);

describe('bundled design tokens (Forge CSP: no inline <style>)', () => {
  it('data-theme matches what @atlaskit/tokens would set', () => {
    const mod = require('@atlaskit/tokens/get-theme-html-attrs');
    const getAttrs = mod.default ?? mod.getThemeHtmlAttrs;
    const error = console.error;
    console.error = () => {};
    try {
      expect(getAttrs({ colorMode: 'auto' })['data-theme']).toBe(THEME_ATTR);
    } finally {
      console.error = error;
    }
  });

  it('the generated stylesheet defines the body font, spacing and colour tokens for both modes', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'rb-tokens-')), 'ads-tokens.css');
    await writeAdsTokensCss(file);
    expect(existsSync(file)).toBe(true);
    const css = readFileSync(file, 'utf8');
    for (const v of ['--ds-font-family-body:', '--ds-font-body:', '--ds-space-200:', '--ds-text:', '--ds-surface:', '--ds-border-bold:']) {
      expect(css, v).toContain(v);
    }
    expect(css).toContain('data-color-mode="light"');
    expect(css).toContain('data-color-mode="dark"');
    expect(css).not.toMatch(/<style/i);
  });

  it('colour mode: explicit wins, auto follows the system, host context is read safely', () => {
    expect(resolvedMode('dark', false)).toBe('dark');
    expect(resolvedMode('auto', true)).toBe('dark');
    expect(resolvedMode('auto', false)).toBe('light');
    expect(hostColorMode({ colorMode: 'dark' })).toBe('dark');
    expect(hostColorMode({ colorMode: 'sepia' })).toBeUndefined();
    expect(hostColorMode(null)).toBeUndefined();
  });
});
