import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { DAY_MODE_TITLE, OutcomeStrip } from './components/OutcomeStrip';
import { DAY_STRIP } from './previewModel';
import { sampleImpactExample } from './sampleImpact';

// taste-5 ruling 7: below 600px the impact chart is per day (it reads better on a phone), titled so the change from the
// desktop's per-request strip is intentional.
const src = readFileSync(fileURLToPath(new URL('./components/OutcomeStrip.tsx', import.meta.url)), 'utf8');
const css = readFileSync(fileURLToPath(new URL('./styles.css', import.meta.url)), 'utf8');

describe('the per-day strip is titled', () => {
  it('says "per day"', () => {
    expect(DAY_MODE_TITLE.toLowerCase()).toContain('per day');
    expect(DAY_STRIP).toBe(600);
  });

  it('the title belongs to day mode only', () => {
    const dayBlock = src.slice(src.indexOf('if (dayMode) {'));
    const dayReturn = dayBlock.slice(0, dayBlock.indexOf('\n  }\n'));
    expect(dayReturn).toContain('<p className="rb-strip-mode">{DAY_MODE_TITLE}</p>');
    // the per-request strip (measured width unknown on the server, so not day mode) has no such title
    const ex = sampleImpactExample();
    const html = renderToStaticMarkup(<OutcomeStrip rows={ex.rows} windowStart={ex.windowStart} windowEnd={ex.windowEnd} label="x" tabs={false} />);
    expect(html).not.toContain(DAY_MODE_TITLE);
    expect(html).not.toContain('rb-strip-mode');
  });

  it('is a small label in ADS type', () => {
    const rule = /\n\.rb-strip-mode \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toContain('font: var(--ds-font-heading-xxsmall)');
    expect(rule).toContain('color: var(--ds-text-subtle)');
  });
});
