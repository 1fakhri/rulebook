/**
 * THE wording of a rule: one source of truth for the condition phrase and the rule sentence, used by the validator's
 * refusal, the evaluator's reasons, the resolvers and every Custom UI surface (static/ui imports this file at runtime,
 * so it must stay pure: no imports, no Node APIs).
 *
 *   "When Amount is over $500, unless Customer plan is Enterprise, require 1 Finance approval before Pay refund."
 *
 * The UI renders `ruleParts` (text runs and tokens it can turn into inline editors); everything else joins the same
 * parts into a string, so a wording change here changes every surface at once.
 */

export type WordOp = '>' | '>=' | '<' | '<=' | '=' | '!=' | 'in';
export type CondWords = { fieldId: string; fieldName: string; op: WordOp; value: number | string | string[] };
export type RuleShape = {
  conditions: CondWords[];
  exceptions: CondWords[];
  requirement: { group: string; minCount: number };
  scope: { transitionName: string; issueTypeOrRequestType?: string };
};

/** Operators as words, in a clause: "Amount is over $500". */
export const OP_WORDS: Record<WordOp, string> = {
  '>': 'is over',
  '>=': 'is at least',
  '<': 'is under',
  '<=': 'is at most',
  '=': 'is',
  '!=': 'is not',
  in: 'is one of',
};
export const NUMERIC_WORD_OPS: WordOp[] = ['>', '>=', '<', '<='];

// One formatter for every call: toLocaleString builds a new Intl formatter each time, which is slow in hot loops.
const NUMBER_FORMAT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/** An amount field (its name contains "amount") reads as dollars. */
export const isMoneyField = (fieldName: string) => /\bamount\b/i.test(fieldName);

/** "$1,240" on an amount field, "1,240" otherwise; lists read "EU, UK". */
export function valueWords(value: CondWords['value'], fieldName = ''): string {
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'number') {
    const text = NUMBER_FORMAT.format(value);
    return isMoneyField(fieldName) ? `$${text}` : text;
  }
  return String(value);
}

/** "Amount is over $500" */
export const conditionWords = (c: CondWords) => `${c.fieldName} ${OP_WORDS[c.op]} ${valueWords(c.value, c.fieldName)}`;

/** Conditions joined with "and" ('' when none): "Amount is over $500 and Customer plan is Enterprise". */
export const conditionsWords = (list: CondWords[]) => list.map(conditionWords).join(' and ');

/** Exceptions joined with "or": "Customer plan is Enterprise or Region is EU". */
export const exceptionsWords = (list: CondWords[]) => list.map(conditionWords).join(' or ');

/** "1 Finance approval before Pay refund", "2 Finance approvals before Pay refund" */
export const requirementWords = (r: Pick<RuleShape, 'requirement' | 'scope'>) =>
  `${r.requirement.minCount} ${r.requirement.group} approval${r.requirement.minCount === 1 ? '' : 's'} before ${r.scope.transitionName}`;

/** Where a token sits in the rule, so the UI can put an inline editor on it. */
export type Slot =
  | { area: 'conditions' | 'exceptions'; index: number; part: 'field' | 'op' | 'value' }
  | { area: 'count' | 'group' | 'transition' | 'type' };

export type Part = { kind: 'text'; text: string } | { kind: 'token'; text: string; slot: Slot; numeric?: boolean };

export type PartsOptions = {
  /** Show the issue-type token even when the rule has none ("for any issue type"): the editable card. */
  anyType?: boolean;
};

/**
 * The rule sentence as parts. Punctuation is attached to the token before it by the renderer (a text part that starts
 * with "," or "." follows its token without a space), so a wrapped line never starts with a comma.
 */
export function ruleParts(r: RuleShape, opts: PartsOptions = {}): Part[] {
  const out: Part[] = [];
  const text = (t: string) => out.push({ kind: 'text', text: t });
  const token = (t: string, slot: Slot, numeric = false) => out.push({ kind: 'token', text: t, slot, ...(numeric ? { numeric } : {}) });
  const cond = (area: 'conditions' | 'exceptions', c: CondWords, index: number) => {
    token(c.fieldName, { area, index, part: 'field' });
    text(' ');
    token(OP_WORDS[c.op], { area, index, part: 'op' });
    text(' ');
    token(valueWords(c.value, c.fieldName), { area, index, part: 'value' }, typeof c.value === 'number');
  };

  if (r.conditions.length) {
    text('When ');
    r.conditions.forEach((c, i) => {
      if (i > 0) text(' and ');
      cond('conditions', c, i);
    });
  } else text('For every request');
  if (r.exceptions.length) {
    text(', unless ');
    r.exceptions.forEach((c, i) => {
      if (i > 0) text(' or ');
      cond('exceptions', c, i);
    });
  }
  text(', require ');
  token(String(r.requirement.minCount), { area: 'count' }, true);
  text(' ');
  token(r.requirement.group, { area: 'group' });
  text(` approval${r.requirement.minCount === 1 ? '' : 's'} before `);
  token(r.scope.transitionName, { area: 'transition' });
  const type = r.scope.issueTypeOrRequestType;
  if (type) {
    text(', for ');
    token(type, { area: 'type' });
    text(' only');
  } else if (opts.anyType) {
    text(', for ');
    token('any issue type', { area: 'type' });
  }
  text('.');
  return out;
}

/** The rule as one sentence of plain text (refusals, comments, tests, screen-reader labels). */
export const ruleSentence = (r: RuleShape, opts?: PartsOptions) => ruleParts(r, opts).map((p) => p.text).join('');

/** Stored reasons of decisions Rulebook couldn't check (the validator writes them; old rows are mapped to them). */
export const NOT_CHECKED_INTERNAL = 'Not checked: Rulebook hit an internal error, so the transition was let through.';
export const NOT_CHECKED_INVALID = "Not checked: the rule's saved data is invalid, so the transition was let through.";
export const NOT_CHECKED_PLATFORM = "Not checked: Rulebook couldn't read this request from Jira just then, so it refused the transition. Try again.";
export const NOT_CHECKED_STORE = "Not checked: Rulebook couldn't read its rules just then, so it refused the transition. Try again.";
/**
 * A rule's condition field isn't on the request (the validator stores "Field Amount was not found on this issue.";
 * decision views say it this way). Only for a caller who can view the policy: the field name is policy content.
 */
export const notCheckedField = (fieldName: string) =>
  `Not checked: the rule's field ${fieldName} isn't on this request, so the transition was let through.`;

/**
 * What a changed rule now asks for, after "now" in the activation notice: one number condition reads as its operator
 * and value ("over $300"); anything else is the conditions in full ("Customer plan is Pro"); none is "every request".
 */
export function nowPhrase(conditions: CondWords[]): string {
  if (conditions.length === 1 && NUMERIC_WORD_OPS.includes(conditions[0].op)) {
    const c = conditions[0];
    return `${OP_WORDS[c.op].replace(/^is /, '')} ${valueWords(c.value, c.fieldName)}`;
  }
  return conditions.length ? conditionsWords(conditions) : 'every request';
}

/**
 * How every plain-text message Rulebook leaves in a host starts (Jira comments, the validator's refusal): Jira shows
 * them as plain text, so the brand is the § and the name, in words (brand gate suggestion 2).
 */
export const HOST_PREFIX = '§ Rulebook:';

/**
 * The comment Rulebook leaves on an open request a newly active version now stops (Task 14). The policy is never named
 * (the comment is read by everyone who can see the request, who may not be able to read the page); the condition
 * phrase is kept, since it is what the owner must act on and the validator's refusal shows it anyway:
 * "§ Rulebook: A policy changed to v2 (§3 now over $300): this request needs Finance approval before Pay refund."
 */
export const NEUTRAL_POLICY = 'A policy';
/** How much of a string condition value an issue comment shows (security gate 2 L3: free text, read by every issue viewer). */
export const COMMENT_VALUE_CHARS = 100;
const capValue = (v: string) => ([...v].length > COMMENT_VALUE_CHARS ? `${[...v].slice(0, COMMENT_VALUE_CHARS).join('')}...` : v);

export function needsActionNotice(version: number, sentenceNumber: number | null, rule: Pick<RuleShape, 'conditions' | 'requirement' | 'scope'>): string {
  const n = rule.requirement.minCount;
  const what = `${n === 1 ? '' : `${n} `}${rule.requirement.group} approval${n === 1 ? '' : 's'}`;
  const conditions = rule.conditions.map((c) => ({
    ...c,
    value: typeof c.value === 'string' ? capValue(c.value) : Array.isArray(c.value) ? c.value.map((x) => (typeof x === 'string' ? capValue(x) : x)) : c.value,
  })) as typeof rule.conditions;
  const where = sentenceNumber ? `§${sentenceNumber} now ${nowPhrase(conditions)}` : `now ${nowPhrase(conditions)}`;
  return `${HOST_PREFIX} ${NEUTRAL_POLICY} changed to v${version} (${where}): this request needs ${what} before ${rule.scope.transitionName}.`;
}
