import { NOT_CHECKED_INTERNAL, NOT_CHECKED_INVALID, NOT_CHECKED_PLATFORM, notCheckedField } from './ruleWords';

/**
 * What a check found, read AFTER the rule sentence (R2: the rule itself is only ever worded by RuleSentence): "No
 * Finance approval found.", "Didn't apply: …", or a plain explanation when Rulebook couldn't check. Pure and shared by
 * the server (decisions, panel) and the Custom UI (preview rows, strip tooltip: UI gate 2 C-M1).
 */

export type OutcomeInput = {
  result: 'pass' | 'block' | 'not_applicable' | 'indeterminate' | 'not_checked' | 'override';
  reason?: string | null;
  evidence?: { approvals?: { inGroup?: boolean; requester?: boolean }[]; [k: string]: unknown } | null;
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

/** A blocked check whose only approval was the requester's own (task 16p): it is listed, and this says why it didn't count. */
export const REQUESTER_ONLY = 'The requester approved, but no valid approval was found.';

export function outcomeClause(d: OutcomeInput, rule?: OutcomeRule): string {
  const reason = (d.reason ?? '').trim();
  if (/^Not checked:/.test(reason)) return reason;
  if (d.result === 'not_checked') {
    if (/rule data is invalid/i.test(reason)) return NOT_CHECKED_INVALID;
    // the validator's field-only pass: "Field Amount was not found on this issue." The field is named only with the
    // rule at hand (a caller who can view its policy); without it the row reads as the internal-error clause.
    const field = /^Field (.+) was not found on this issue\.?$/.exec(reason);
    if (field && rule) return notCheckedField(field[1]);
    return NOT_CHECKED_INTERNAL;
  }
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
  // The requester's own approval is listed in the evidence (task 16p) but never valid.
  const valid = recorded ? recorded.filter((a) => a.inGroup && !a.requester).length : parsed ? Number(parsed[1]) : d.result === 'pass' ? minCount : 0;
  const ownApproval = !!recorded?.some((a) => a.requester);
  if (d.result === 'pass') return minCount === 1 ? `${group} approval found.` : `${Math.max(valid, minCount)} ${group} approvals found.`;
  if (valid === 0) return ownApproval ? REQUESTER_ONLY : `No ${group} approval found.`;
  return `Only ${valid} of ${minCount} ${group} approvals found${ownApproval ? "; the requester's own doesn't count" : ''}.`;
}

/** Why Rulebook couldn't check a transition it let through, by the decision's outcome clause (null: not said, e.g. a hidden policy). */
export type NotCheckedKind = 'internal' | 'field' | 'invalid';
export function notCheckedKind(clause: string): NotCheckedKind | null {
  const c = clause.trim();
  if (c === NOT_CHECKED_INTERNAL) return 'internal';
  if (c === NOT_CHECKED_INVALID) return 'invalid';
  if (/^Not checked: the rule's field .+ isn't on this request\b/.test(c)) return 'field';
  return null;
}

/**
 * The next step for a "Not checked" decision (mock-judge round 2, fix 2): the reason's category in plain words and one
 * action. Shown on the Decisions rows, the Policies home's Recent decisions and the issue panel's last decision.
 */
export const NOT_CHECKED_NEXT: Record<NotCheckedKind, { category: string; action: string }> = {
  // a not-checked transition was let through: the move already happened, so the action is never "try again"
  internal: {
    category: 'Internal error',
    action: "Rulebook couldn't run this check, so the move went through unchecked. Review this request by hand; if it keeps happening, a Jira admin can see Settings → Health.",
  },
  field: {
    category: 'Missing field',
    action: "The rule's field isn't on this request, so the move went through unchecked. Check the rule in the editor, or ask the policy owner.",
  },
  invalid: {
    category: 'Invalid rule',
    action: "The rule's saved data is invalid, so the move went through unchecked. Check the rule in the editor, or ask the policy owner.",
  },
};
