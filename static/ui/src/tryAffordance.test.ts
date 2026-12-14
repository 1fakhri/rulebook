import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// taste-5 ruling 5: "Sentences to try" look clickable (ADS subtle buttons); the disabled Draft rule has its hint beside it.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const css = read('./styles.css');
const view = read('./views/TryYourOwn.tsx');
const rule = (selector: string): string => {
  const m = new RegExp(`(?:^|\\n)${selector.replace(/[.()[\]'=]/g, '\\$&')} \\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`no rule for ${selector}`);
  return m[1];
};

describe('Sentences to try', () => {
  it("are styled as ADS subtle buttons: medium weight, subtle text, the subtle fills on hover and press", () => {
    const base = rule('.rb-try-example-btn');
    expect(base).toContain('font-weight: var(--ds-font-weight-medium)');
    expect(base).toContain('color: var(--ds-text-subtle)');
    expect(base).toContain('background: var(--ds-background-neutral-subtle)');
    expect(base).toContain('cursor: pointer');
    expect(rule('.rb-try-example-btn:hover')).toContain('var(--ds-background-neutral-subtle-hovered)');
    expect(rule('.rb-try-example-btn:active')).toContain('var(--ds-background-neutral-subtle-pressed)');
    expect(rule('.rb-try-example-btn:focus-visible')).toContain('var(--ds-border-focused)');
  });

  it('carry the ADS add glyph before the label, as an ADS button carries its icon (decorative to a screen reader)', () => {
    const button = /<button type="button" className="rb-try-example-btn"[\s\S]*?<\/button>/.exec(view)?.[0] ?? '';
    expect(button).toContain('<span className="rb-try-example-icon" aria-hidden="true">');
    expect(button).toContain('<AddIcon label=""');
    expect(button.indexOf('AddIcon')).toBeLessThan(button.indexOf('{ex.text}'));
    expect(view).toContain("import AddIcon from '@atlaskit/icon/core/add';");
  });
});

describe('the disabled Draft rule', () => {
  it('has its hint right beside it, before the other action', () => {
    const row = /<div className="rb-row rb-try-actions">([\s\S]*?)<\/div>/.exec(view)?.[1] ?? '';
    const draft = row.indexOf("'Draft rule'");
    const hint = row.indexOf('<span className="rb-try-hint">{hint}</span>');
    const rovo = row.indexOf('Draft with Rovo');
    expect(draft).toBeGreaterThan(-1);
    expect(hint).toBeGreaterThan(draft);
    expect(rovo).toBeGreaterThan(hint);
    // ADS disabled styling stays: the button is disabled through ADS, not restyled
    expect(row).toContain('isDisabled={!ready || drafting}');
    expect(rule('.rb-try-hint')).toContain('color: var(--ds-text-subtle)');
  });
});
