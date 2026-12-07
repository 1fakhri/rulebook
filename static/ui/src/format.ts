import type { DecisionResultView, RuleView } from './types';

/** "§2" or "§2, §4"; a sentence no longer on the page reads "§–". */
export const citeLabel = (r: RuleView) => r.cites.map((c) => `§${c.n ?? '–'}`).join(' ');

export function shortDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const STATUS_LABEL: Record<RuleView['status'], string> = { draft: 'Draft', staged: 'Staged', active: 'Active' };
/** ADS Lozenge semantic appearances (@atlaskit/lozenge only; always a text label). */
export type LozengeAppearance = 'neutral' | 'information' | 'success' | 'warning' | 'danger' | 'discovery';
export const STATUS_APPEARANCE: Record<RuleView['status'], LozengeAppearance> = {
  draft: 'neutral', staged: 'information', active: 'success',
};

/**
 * Outcome lozenges. One label for anything Rulebook couldn't check ("Not checked"); whether it then refused or let the
 * transition through is said by the outcome clause next to it.
 */
export const RESULT_LABEL: Record<DecisionResultView, string> = {
  pass: 'Passed',
  block: 'Blocked',
  indeterminate: 'Not checked',
  not_checked: 'Not checked',
  not_applicable: "Didn't apply",
  override: 'Override',
};
export const RESULT_APPEARANCE: Record<DecisionResultView, LozengeAppearance> = {
  pass: 'success',
  block: 'danger',
  indeterminate: 'warning',
  not_checked: 'warning',
  not_applicable: 'neutral',
  override: 'neutral',
};

/** "Nov 12, 2:04 PM" (the year when it isn't this year). */
export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(sameYear ? {} : { year: 'numeric' }),
  });
}

/** "v1 §2 §3": every cited sentence. */
export const citation = (c: { version: number; n: number | null; ns?: (number | null)[] }) =>
  `v${c.version} ${(c.ns?.length ? c.ns : [c.n]).map((n) => `§${n ?? '?'}`).join(' ')}`;
