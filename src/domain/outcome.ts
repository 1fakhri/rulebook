import { NOT_CHECKED_INTERNAL, NOT_CHECKED_INVALID, NOT_CHECKED_PLATFORM } from './ruleWords';

/**
 * What a check found, read AFTER the rule sentence (R2: the rule itself is only ever worded by RuleSentence): "No
 * Finance approval found.", "Didn't apply: …", or a plain explanation when Rulebook couldn't check. Pure and shared by
 * the server (decisions, panel) and the Custom UI (preview rows, strip tooltip: UI gate 2 C-M1).
 */

export type OutcomeInput = {
  result: 'pass' | 'block' | 'not_applicable' | 'indeterminate' | 'not_checked' | 'override';
  reason?: string | null;
  evidence?: { approvals?: { inGroup?: boolean }[]; [k: string]: unknown } | null;
};
export type OutcomeRule = { requirement: { group: string; minCount: number } };

/**
 * "1 Finance approval before Pay refund" in an evaluator reason: the requirement, when no rule is at hand. Anchored on
 * the start or the ", " after the conditions ("When Amount is over $5,000 and Customer plan is Pro, 1 Finance …"), so a
 * number inside a condition is never taken for the count.
 */
function requirementIn(reason: string): OutcomeRule | undefined {
  const m = /(?:^|, )(\d+) (.+?) approvals? before /.exec(reason);
  return m ? { requirement: { minCount: Number(m[1]), group: m[2] } } : undefined;
}

export function outcomeClause(d: OutcomeInput, rule?: OutcomeRule): string {
  const reason = (d.reason ?? '').trim();
  if (/^Not checked:/.test(reason)) return reason;
  if (d.result === 'not_checked') return /rule data is invalid/i.test(reason) ? NOT_CHECKED_INVALID : NOT_CHECKED_INTERNAL;
  if (d.result === 'indeterminate') {
    if (/^Couldn't check right now/i.test(reason) || !reason) return NOT_CHECKED_PLATFORM;
    return `Not checked: ${reason.replace(/[.\s]+$/, '')}, so Rulebook refused the transition.`;
  }
  if (d.result === 'not_applicable') {
    const cond = /condition "(.+)" is not met/.exec(reason);
    if (cond) return `Didn't apply: “${cond[1]}” wasn't true.`;
    const exc = /exception "(.+)"/.exec(reason);
    if (exc) return `Didn't apply: the exception “${exc[1]}” matched.`;
    return "Didn't apply to this request.";
  }
  const req = rule ?? requirementIn(reason);
  if (!req || (d.result !== 'block' && d.result !== 'pass')) return reason;
  const { group, minCount } = req.requirement;
  const recorded = d.evidence?.approvals;
  const parsed = /only (\d+) valid approval/.exec(reason);
  const valid = recorded ? recorded.filter((a) => a.inGroup).length : parsed ? Number(parsed[1]) : d.result === 'pass' ? minCount : 0;
  if (d.result === 'pass') return minCount === 1 ? `${group} approval found.` : `${Math.max(valid, minCount)} ${group} approvals found.`;
  if (valid === 0) return `No ${group} approval found.`;
  return `Only ${valid} of ${minCount} ${group} approvals found.`;
}
