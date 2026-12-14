import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { StatRow } from './components/StatRow';
import { decisionStats, policyStats } from './homeStats';
import { RESULT_CATEGORIES, shortDate } from './format';
import type { DecisionResultView } from './types';

// taste-5 ruling 2: summary figures on Policies and Decisions as an inline stat row, not a long sentence.
const css = readFileSync(fileURLToPath(new URL('./styles.css', import.meta.url)), 'utf8');
const rule = (selector: string): string => {
  const m = new RegExp(`(?:^|\\n)${selector.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`no rule for ${selector}`);
  return m[1];
};

describe('policy stats', () => {
  it('the facts the sentence gave: in force of all, rules in force, decisions in 30 days', () => {
    const policies = [
      { inForce: true, activeRules: 2, decisions30d: 142 },
      { inForce: true, activeRules: 2, decisions30d: 37 },
      { inForce: false, activeRules: 0, decisions30d: 0 },
    ];
    const inForce = policies.filter((p) => p.inForce).length;
    const rules = policies.reduce((n, p) => n + p.activeRules, 0);
    const decided = policies.reduce((n, p) => n + p.decisions30d, 0);
    const stats = policyStats(policies.length, inForce, rules, decided);
    expect(stats.map((s) => s.value)).toEqual([inForce, rules, decided]);
    expect(stats[0].label).toBe(`of ${policies.length} policies in force`);
    expect(stats[1].label).toBe('rules in force');
    expect(stats[2].label).toBe('decisions in the last 30 days');
  });

  it('singular words for one', () => {
    expect(policyStats(1, 1, 1, 1).map((s) => s.label)).toEqual(['of 1 policy in force', 'rule in force', 'decision in the last 30 days']);
  });
});

describe('decision stats', () => {
  const results: DecisionResultView[] = ['block', 'pass', 'pass', 'indeterminate', 'not_checked', 'block', 'pass'];
  const rows = results.map((result, i) => ({ result, at: new Date(Date.UTC(2026, 11, 14 - i, 9)).toISOString() }));

  it('the total first, with its period, then every category with rows (blocked and passed always)', () => {
    const stats = decisionStats(rows, true, 'any');
    expect(stats[0]).toMatchObject({ value: rows.length, label: `newest decisions you can view, since ${shortDate(rows[rows.length - 1].at)}` });
    const expected = RESULT_CATEGORIES.map((c) => ({ c, n: results.filter((r) => r === c.result).length })).filter(
      ({ c, n }) => n > 0 || c.result === 'block' || c.result === 'pass',
    );
    expect(stats.slice(1).map((s) => [s.label, s.value])).toEqual(expected.map(({ c, n }) => [c.word, n]));
    // the category counts add up to the total
    expect(stats.slice(1).reduce((n, s) => n + s.value, 0)).toBe(rows.length);
  });

  it('a date filter names its range; all loaded drops "newest"', () => {
    expect(decisionStats(rows, false, '7d')[0].label).toBe('decisions you can view, in the last 7 days');
    expect(decisionStats(rows.slice(0, 1), false, '30d')[0].label).toBe('decision you can view, in the last 30 days');
  });

  it('nothing loaded: zero blocked and passed, no period', () => {
    expect(decisionStats([], false, 'any').map((s) => [s.label, s.value])).toEqual([
      ['decisions you can view', 0],
      ['blocked', 0],
      ['passed', 0],
    ]);
  });
});

describe('the stat row', () => {
  it('reads number first in a list, one item per figure', () => {
    const stats = policyStats(3, 2, 4, 1790);
    const html = renderToStaticMarkup(<StatRow stats={stats} label="Policies summary" />);
    expect(html).toMatch(/^<ul class="rb-stats" aria-label="Policies summary">/);
    expect((html.match(/<li class="rb-stat">/g) ?? []).length).toBe(stats.length);
    for (const s of stats) {
      expect(html).toContain(`<span class="rb-stat-value">${s.value.toLocaleString('en-US')}</span> <span class="rb-stat-label">${s.label}</span>`);
    }
  });

  it('a number in heading.medium over a body.small label, spaced, with no card, border or background', () => {
    expect(rule('.rb-stat-value')).toContain('font: var(--ds-font-heading-medium)');
    expect(rule('.rb-stat-label')).toContain('font: var(--ds-font-body-small)');
    for (const sel of ['.rb-stats', '.rb-stat', '.rb-stat-value', '.rb-stat-label']) {
      expect(rule(sel)).not.toMatch(/border|background|box-shadow|radius/);
    }
    expect(rule('.rb-stats')).toMatch(/gap: var\(--ds-space-/);
  });

  it('the preview headline stays a sentence; its numbers are heading.large', () => {
    expect(rule('.rb-preview-headline .rb-figure')).toContain('font: var(--ds-font-heading-large)');
    expect(rule('.rb-example-headline .rb-figure')).toContain('font: var(--ds-font-heading-large)');
  });
});
