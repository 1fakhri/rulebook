import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// taste-4 ruling 6: the editor's rule rows keep the Policy text column's rhythm.
const css = readFileSync(fileURLToPath(new URL('./styles.css', import.meta.url)), 'utf8');
/** The declarations of the first top-level rule for exactly this selector. */
const rule = (selector: string): Record<string, string> => {
  const m = new RegExp(`(?:^|\\n)${selector.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`no rule for ${selector}`);
  return Object.fromEntries(m[1].split(';').map((d) => d.split(':').map((x) => x.trim())).filter((d) => d.length === 2 && d[0]));
};

describe('editor rhythm', () => {
  it('a rule line has the policy sentence line height, and editable words take the line, not their own', () => {
    expect(rule('.rb-rs--edit')['line-height']).toBe(rule('.rb-pq-item')['line-height']);
    expect(rule('.rb-tok-pill')['line-height']).toBe('inherit');
  });
  it("a rule row's block padding is on the sentence's spacing scale (no space.200 wells)", () => {
    const pad = Object.entries(rule('.rb-card')).find(([k]) => k === 'padding')?.[1] ?? '';
    expect(pad.split(' ')[0]).toBe('var(--ds-space-100)');
  });
});
