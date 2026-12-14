import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// taste-5 ruling 3: one focal element per screen at a larger size; § numbers in body.small; meta lines in subtlest;
// the body stays 14 px.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const css = read('./styles.css');
const tokens = read('./generated/ads-tokens.css');
const rule = (selector: string): string => {
  const m = new RegExp(`(?:^|\\n)${selector.replace(/[.()[\]]/g, '\\$&')} \\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`no rule for ${selector}`);
  return m[1];
};
const fontSizePx = (token: string): number => {
  const m = new RegExp(`--ds-font-${token}: normal \\d+ ([\\d.]+)rem/`).exec(tokens);
  if (!m) throw new Error(`no token ${token}`);
  return Number(m[1]) * 16;
};

describe('type hierarchy', () => {
  it('the body stays 14 px; § numbers and meta lines are smaller than it', () => {
    expect(rule('body')).toContain('font: var(--ds-font-body)');
    expect(fontSizePx('body')).toBe(14);
    expect(rule('.rb-pq-chip')).toContain('font: var(--ds-font-body-small)');
    expect(fontSizePx('body-small')).toBeLessThan(fontSizePx('body'));
  });

  it('the § number sits on its sentence baseline', () => {
    expect(rule('.rb-pq-chip')).toContain('line-height: inherit');
    expect(rule('.rb-pq-item')).toContain('align-items: baseline');
    expect(rule('.rb-dec-rule-line')).toContain('align-items: baseline');
  });

  it('meta lines are body.small in color.text.subtlest', () => {
    for (const sel of ['.rb-meta', '.rb-meta-inline']) {
      expect(rule(sel)).toContain('font: var(--ds-font-body-small)');
      expect(rule(sel)).toContain('color: var(--ds-text-subtlest)');
    }
  });

  it('each screen has one focal element larger than the rest', () => {
    // the rules page: its title, one step up from the other pages' titles
    const editor = read('./views/Editor.tsx');
    expect(editor.match(/<Heading size="large" as="h1">/g)?.length).toBe(2);
    expect(editor).not.toContain('<Heading size="medium" as="h1">');
    // the impact preview keeps a medium title: its headline is the focal element (heading.large figures)
    expect(read('./views/Preview.tsx')).toContain('<Heading size="medium" as="h1">');
    expect(fontSizePx('heading-large')).toBeGreaterThan(fontSizePx('heading-medium'));
    // Try your own: the drafted rule, one step up from the body
    expect(rule('.rb-try-card .rb-q2r > .rb-rs')).toContain('font: var(--ds-font-body-large)');
    expect(fontSizePx('body-large')).toBeGreaterThan(fontSizePx('body'));
  });
});
