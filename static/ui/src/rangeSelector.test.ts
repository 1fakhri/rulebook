import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// taste-4 ruling 8: the range selector is ADS-consistent: a subtle track, the selected item filled, no outline-only state.
const css = readFileSync(fileURLToPath(new URL('./styles.css', import.meta.url)), 'utf8');
const rule = (selector: string): string => {
  const at = css.indexOf(`\n${selector} {`);
  if (at < 0) throw new Error(`no rule for ${selector}`);
  return css.slice(at, css.indexOf('}', at));
};

describe('range selector', () => {
  it('the track is a subtle neutral background', () => {
    expect(rule('.rb-seg')).toContain('background: var(--ds-background-neutral);');
  });
  it('the selected item is filled with color.background.selected and has no outline or ring', () => {
    const selected = rule(".rb-seg-item[aria-pressed='true']");
    expect(selected).toContain('background: var(--ds-background-selected);');
    expect(selected).toContain('color: var(--ds-text-selected);');
    expect(selected).not.toMatch(/box-shadow|outline|border:/);
  });
});
