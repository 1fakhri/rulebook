import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// taste-4 ruling 5: the preview table's columns have set widths at 1440, so nothing floats.
const css = readFileSync(fileURLToPath(new URL('./styles.css', import.meta.url)), 'utf8');
const width = (selector: string): number => {
  const m = new RegExp(`(?:^|\\n)${selector.replace(/[.]/g, '\\.')} \\{\\s*width: (\\d+)%;`).exec(css);
  if (!m) throw new Error(`no width for ${selector}`);
  return Number(m[1]);
};

describe('preview table column widths', () => {
  it('Request 32%, Date 14%, Amount 14%, Customer plan 16%; the reason takes the rest', () => {
    const cols = { request: width('.rb-col-request'), date: width('.rb-col-date'), amount: width('.rb-col-amount'), plan: width('.rb-col-plan') };
    expect(cols).toEqual({ request: 32, date: 14, amount: 14, plan: 16 });
    const rest = 100 - Object.values(cols).reduce((a, b) => a + b, 0);
    expect(rest).toBeGreaterThanOrEqual(20);
  });
  it('the open tab fits its extra column and still leaves the reason a share', () => {
    const open = width('.rb-preview-table--open .rb-col-request') + width('.rb-col-date') + width('.rb-col-amount')
      + width('.rb-preview-table--open .rb-col-plan') + width('.rb-col-approvals');
    expect(100 - open).toBeGreaterThanOrEqual(15);
  });
});
