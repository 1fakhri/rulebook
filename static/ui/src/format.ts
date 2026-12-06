import type { ConditionView, DecisionResultView, Op, RuleView } from './types';

export const OP_LABEL: Record<Op, string> = { '>': '>', '>=': '≥', '<': '<', '<=': '≤', '=': '=', '!=': '≠', in: 'is one of' };
export const OP_NAME: Record<Op, string> = {
  '>': 'more than', '>=': 'at least', '<': 'less than', '<=': 'at most', '=': 'is', '!=': 'is not', in: 'is one of',
};
export const NUMERIC_OPS: Op[] = ['>', '>=', '<', '<='];
export const ALL_OPS: Op[] = ['>', '>=', '<', '<=', '=', '!=', 'in'];

/** Numbers get thousands separators; on an amount field (name contains "amount") they read as dollars. */
export function formatValue(v: ConditionView['value'], fieldName = ''): string {
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'number') {
    const text = v.toLocaleString('en-US', { maximumFractionDigits: 2 });
    return /\bamount\b/i.test(fieldName) ? `$${text}` : text;
  }
  return v;
}

export const conditionText = (c: ConditionView) => `${c.fieldName} ${OP_LABEL[c.op]} ${formatValue(c.value, c.fieldName)}`;

export function requirementText(r: RuleView): string {
  const { group, minCount } = r.requirement;
  return `${minCount > 1 ? `${minCount} ` : ''}${group} approval${minCount > 1 ? 's' : ''} before ${r.scope.transitionName}`;
}

/** One-line rule for the byline: "Amount > 500 → Finance approval before Pay refund". */
export function ruleLine(r: RuleView): string {
  const when = r.conditions.length ? r.conditions.map(conditionText).join(' and ') : 'Every request';
  const unless = r.exceptions.length ? `, unless ${r.exceptions.map(conditionText).join(' or ')}` : '';
  return `${when}${unless} → ${requirementText(r)}`;
}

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
export const STATUS_APPEARANCE: Record<RuleView['status'], 'default' | 'inprogress' | 'success'> = {
  draft: 'default', staged: 'inprogress', active: 'success',
};

/** Outcome lozenges: always a text label (ADS appearances success / removed / moved / default). */
export const RESULT_LABEL: Record<DecisionResultView, string> = {
  pass: 'Passed',
  block: 'Blocked',
  indeterminate: "Can't check",
  not_checked: 'Not checked',
  not_applicable: "Didn't apply",
  override: 'Override',
};
export const RESULT_APPEARANCE: Record<DecisionResultView, 'success' | 'removed' | 'moved' | 'default'> = {
  pass: 'success',
  block: 'removed',
  indeterminate: 'moved',
  not_checked: 'moved',
  not_applicable: 'default',
  override: 'default',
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

/** "v1 §3" */
export const citation = (c: { version: number; n: number | null }) => `v${c.version} §${c.n ?? '?'}`;
