import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RESULT_APPEARANCE } from './format';

// taste-5 ruling 4: one status colour per meaning. "Not checked" is the warning lozenge (yellow), so the Policies strip's
// not-checked mark is yellow too, not the preview's "newly blocked" orange. Figures computed here from the CSS values.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const css = read('./styles.css');
const tokens = read('./generated/ads-tokens.css');

const palette = (dark: boolean): Record<string, string> => {
  const block = dark
    ? /html\[data-color-mode='dark'\] \.rb-activity-legend \{([^}]*)\}/.exec(css)?.[1]
    : /\n\.rb-activity-legend \{([^}]*)\}/.exec(css)?.[1];
  if (!block) throw new Error('no palette block');
  return Object.fromEntries([...block.matchAll(/--rb-o-([a-z-]+): (#[0-9a-f]{6});/gi)].map((m) => [m[1], m[2]]));
};
const surfaces = [...tokens.matchAll(/--ds-surface: (#[0-9A-F]{6});/g)].map((m) => m[1]);

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const lum = (hex: string) => {
  const [r, g, b] = rgb(hex).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const hue = (hex: string) => {
  const [r, g, b] = rgb(hex);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};

describe('one status colour per meaning (taste-5 ruling 4)', () => {
  it('the not-checked lozenge is the warning appearance', () => {
    expect(RESULT_APPEARANCE.not_checked).toBe('warning');
  });

  it("the strip's not-checked mark has its own colour, not the preview's orange", () => {
    expect(css).toMatch(/\.rb-act--not-checked \{\s*fill: var\(--rb-o-not-checked\);/);
    for (const dark of [false, true]) {
      const p = palette(dark);
      expect(p['not-checked']).toBeDefined();
      expect(p['not-checked']).not.toBe(p.newly);
    }
  });

  it('it is the warning yellow in light and dark, and reads against the surface (>= 3:1)', () => {
    // ADS's warning lozenge is yellow (background.warning family, hue ~40-50 deg); the newly-blocked orange is ~25 deg
    const light = palette(false);
    const dark = palette(true);
    for (const p of [light, dark]) {
      expect(hue(p['not-checked'])).toBeGreaterThanOrEqual(40);
      expect(hue(p['not-checked'])).toBeLessThanOrEqual(55);
      expect(hue(p.newly)).toBeLessThan(40);
    }
    expect(surfaces.length).toBe(2);
    expect(contrast(light['not-checked'], surfaces[0])).toBeGreaterThanOrEqual(3);
    expect(contrast(dark['not-checked'], surfaces[1])).toBeGreaterThanOrEqual(3);
    // light is ADS chart.yellow.bold itself
    const chartYellow = /--ds-chart-yellow-bold: (#[0-9A-F]{6});/.exec(tokens)?.[1];
    expect(light['not-checked'].toUpperCase()).toBe(chartYellow);
  });
});
