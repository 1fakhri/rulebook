/**
 * The home's summary figures as stat rows (taste-5 ruling 2): pure, so the counts are tested in Node
 * (homeStats.test.ts). The facts are the ones the summary sentences gave; only the presentation changed.
 */
import type { Stat } from './components/StatRow';
import { resultCounts, shortDate } from './format';
import type { DecisionView } from './types';

export type Range = 'any' | '1d' | '7d' | '30d' | '90d';

/**
 * The Policies summary as an inline stat row (taste-5 ruling 2), the same facts the sentence gave: policies in force (of
 * all), rules in force, and decisions across the site in the last 30 days.
 */
export function policyStats(policies: number, inForce: number, rulesInForce: number, decided: number): Stat[] {
  return [
    { key: 'policies', value: inForce, label: `of ${policies} ${policies === 1 ? 'policy' : 'policies'} in force` },
    { key: 'rules', value: rulesInForce, label: rulesInForce === 1 ? 'rule in force' : 'rules in force' },
    { key: 'decisions', value: decided, label: `${decided === 1 ? 'decision' : 'decisions'} in the last 30 days` },
  ];
}

/** The summary's period: the date filter's words when one is set, else "since <oldest loaded>" (UI gate 2 J-m3). */
const RANGE_WORDS: Record<Exclude<Range, 'any'>, string> = { '1d': 'in the last 24 hours', '7d': 'in the last 7 days', '30d': 'in the last 30 days', '90d': 'in the last 90 days' };

/**
 * The summary as an inline stat row (taste-5 ruling 2), the facts the sentence gave: "12 decisions you can view, since
 * Dec 11" (newest, when there are more), then each filter category's count (blocked and passed always, the others when
 * there are any). The category words are the filter's (UI gate 2 J-M10).
 */
export function decisionStats(rows: Pick<DecisionView, 'result' | 'at'>[], more: boolean, range: Range): Stat[] {
  const period = range !== 'any' ? RANGE_WORDS[range] : rows.length ? `since ${shortDate(rows[rows.length - 1].at)}` : '';
  const noun = `${more ? 'newest ' : ''}${rows.length === 1 ? 'decision' : 'decisions'} you can view`;
  return [
    { key: 'all', value: rows.length, label: period ? `${noun}, ${period}` : noun },
    ...resultCounts(rows.map((d) => d.result)).map((c) => ({ key: c.result, value: c.count, label: c.word })),
  ];
}
