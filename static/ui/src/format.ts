import { NOT_CHECKED_NEXT, notCheckedKind } from '../../../src/domain/outcome';
import type { DecisionResultView, DecisionView, RuleView, RuleWordsView } from './types';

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
 * Outcome lozenges (UI gate 2 J-M10), short (taste-4 ruling 4): a transition Rulebook couldn't check but REFUSED is
 * "Refused", in the danger appearance, never a warning; one it let through is "Not checked" (warning). The longer reason
 * lives in the row's reason text. The Decisions filter and its headline use the same categories (RESULT_CATEGORIES), so a
 * row is counted under the filter that finds it.
 */
export const RESULT_LABEL: Record<DecisionResultView, string> = {
  pass: 'Passed',
  block: 'Blocked',
  indeterminate: 'Refused',
  not_checked: 'Not checked',
  not_applicable: "Didn't apply",
  override: 'Override',
};
export const RESULT_APPEARANCE: Record<DecisionResultView, LozengeAppearance> = {
  pass: 'success',
  block: 'danger',
  indeterminate: 'danger',
  not_checked: 'warning',
  not_applicable: 'neutral',
  override: 'neutral',
};

/** The Decisions filter's categories, in order: label = the lozenge, word = how the headline counts it. */
export const RESULT_CATEGORIES: { result: Exclude<DecisionResultView, 'not_applicable'>; label: string; word: string }[] = [
  { result: 'block', label: RESULT_LABEL.block, word: 'blocked' },
  { result: 'pass', label: RESULT_LABEL.pass, word: 'passed' },
  { result: 'indeterminate', label: RESULT_LABEL.indeterminate, word: 'refused, not checked' },
  { result: 'not_checked', label: RESULT_LABEL.not_checked, word: 'let through, not checked' },
  { result: 'override', label: RESULT_LABEL.override, word: 'overridden' },
];

/** The headline's counts by filter category: blocked and passed always, the others when there are any. */
export function resultCounts(results: DecisionResultView[]): { result: DecisionResultView; word: string; count: number }[] {
  return RESULT_CATEGORIES.map((c) => ({ result: c.result, word: c.word, count: results.filter((r) => r === c.result).length })).filter(
    (c) => c.count > 0 || c.result === 'block' || c.result === 'pass',
  );
}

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

/**
 * "Refund policy v2" as a link to the page when visible; "A Rulebook policy (v2 §2 §3)" otherwise (UI gate 2 J-m12).
 * When the § chips of the cited sentences show right below, they carry the section numbers, so the link drops them
 * (brand gate minor 7); without chips the link keeps "v2 §2 §3".
 */
export function policyCiteLabel(
  cite: { visible: boolean; policy?: string | null; version: number; n: number | null; ns?: (number | null)[] },
  chips: boolean,
): string {
  if (!cite.visible) return `A Rulebook policy (${citation(cite)})`;
  return chips ? `${cite.policy} v${cite.version}` : `${cite.policy} ${citation(cite)}`;
}

/** One rule the Decisions rows share, said once above them (taste-1 ruling 1). */
export type DecisionRule = {
  key: string;
  /** The rule line's element id, the target of each row's chip. */
  domId: string;
  /** "§2", or "§2 §3" for a rule citing several sentences. */
  chip: string;
  policy: string;
  version: number;
  rule: RuleWordsView;
  /** The decisions (row ids) that checked it. */
  ids: string[];
};

/**
 * The rules of the decisions shown, in the order they first appear: one per policy version and rule. Only rules whose
 * policy page the caller can view (a hidden one has no rule words: its row says "Blocked by a Rulebook policy (v1 §3)").
 */
export function decisionRules(rows: DecisionView[]): DecisionRule[] {
  const out: DecisionRule[] = [];
  for (const d of rows) {
    if (!d.rule || !d.cite?.visible) continue;
    const key = `${d.cite.policyId}|${d.cite.version}|${d.ruleId ?? JSON.stringify(d.rule)}`;
    const known = out.find((r) => r.key === key);
    if (known) {
      known.ids.push(d.id);
      continue;
    }
    out.push({
      key,
      domId: `rb-dec-rule-${out.length + 1}`,
      chip: (d.cite.ns?.length ? d.cite.ns : [d.cite.n]).map((n) => `§${n ?? '–'}`).join(' '),
      policy: d.cite.policy,
      version: d.cite.version,
      rule: d.rule,
      ids: [d.id],
    });
  }
  return out;
}

/**
 * A row's outcome text beside its lozenge. When the lozenge already says "Not checked" (let through), the reason's
 * "Not checked: " lead is dropped ("Rulebook hit an internal error, so the transition was let through."). A "Refused"
 * row keeps it: the reason is where the longer "not checked" story lives (taste-4 ruling 4). It wraps in full.
 */
export function shortReason(reason: string, result?: DecisionResultView): string {
  if (result !== undefined && result !== 'not_checked') return reason;
  const rest = reason.replace(/^not checked:\s*/i, '');
  return rest === reason || !rest ? reason : `${rest.charAt(0).toUpperCase()}${rest.slice(1)}`;
}

/**
 * A "Not checked" decision's next step (mock-judge round 2, fix 2): its category and one action, from the decision's
 * reason (the server's outcome clause). Null for any other result, or when the reason doesn't say why (a hidden policy).
 */
export function notCheckedNext(d: Pick<DecisionView, 'result' | 'reason'>): { category: string; action: string } | null {
  if (d.result !== 'not_checked') return null;
  const kind = notCheckedKind(d.reason);
  return kind ? NOT_CHECKED_NEXT[kind] : null;
}
