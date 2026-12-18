import { describe, expect, it } from 'vitest';
import { HOST_PREFIX, NEUTRAL_POLICY, conditionsWords, needsActionNotice, nowPhrase, requirementWords, ruleParts, ruleSentence, type RuleShape } from '../../src/domain/ruleWords';

const RULE: RuleShape = {
  conditions: [{ fieldId: 'customfield_1', fieldName: 'Amount', op: '>', value: 500 }],
  exceptions: [{ fieldId: 'customfield_2', fieldName: 'Customer plan', op: '=', value: 'Enterprise' }],
  requirement: { group: 'Finance', minCount: 1 },
  scope: { transitionName: 'Pay refund' },
};

describe('ruleWords: one wording for a rule', () => {
  it('reads as the agreed sentence', () => {
    expect(ruleSentence(RULE)).toBe('When Amount is over $500, unless Customer plan is Enterprise, require 1 Finance approval before Pay refund.');
  });

  it('plural approvals, issue type, no conditions, several conditions and exceptions', () => {
    expect(ruleSentence({ ...RULE, exceptions: [], requirement: { group: 'Finance', minCount: 2 }, conditions: [{ ...RULE.conditions[0], value: 5000 }] }))
      .toBe('When Amount is over $5,000, require 2 Finance approvals before Pay refund.');
    expect(ruleSentence({ ...RULE, exceptions: [], scope: { transitionName: 'Approve refund', issueTypeOrRequestType: 'Refund request' } }))
      .toBe('When Amount is over $500, require 1 Finance approval before Approve refund, for Refund request only.');
    expect(ruleSentence({ ...RULE, conditions: [], exceptions: [] })).toBe('For every request, require 1 Finance approval before Pay refund.');
    expect(conditionsWords([RULE.conditions[0], { fieldId: 'r', fieldName: 'Region', op: 'in', value: ['EU', 'UK'] }]))
      .toBe('Amount is over $500 and Region is one of EU, UK');
    expect(ruleSentence({ ...RULE, exceptions: [RULE.exceptions[0], { fieldId: 'r', fieldName: 'Region', op: '!=', value: 'US' }] }))
      .toContain('unless Customer plan is Enterprise or Region is not US,');
  });

  it('the editable card shows the issue-type token even when the rule has none', () => {
    expect(ruleSentence(RULE, { anyType: true })).toBe(
      'When Amount is over $500, unless Customer plan is Enterprise, require 1 Finance approval before Pay refund, for any issue type.',
    );
  });

  it('parts: every editable piece is a token with its slot; numbers are marked numeric', () => {
    const tokens = ruleParts(RULE).filter((p) => p.kind === 'token');
    expect(tokens.map((t) => t.text)).toEqual(['Amount', 'is over', '$500', 'Customer plan', 'is', 'Enterprise', '1', 'Finance', 'Pay refund']);
    expect(tokens[2]).toMatchObject({ slot: { area: 'conditions', index: 0, part: 'value' }, numeric: true });
    expect(tokens[6]).toMatchObject({ slot: { area: 'count' }, numeric: true });
    // Punctuation always opens the text part after a token, so the renderer can glue it to that token.
    const parts = ruleParts(RULE);
    for (let i = 1; i < parts.length; i++) {
      if (parts[i].kind === 'text' && /^[,.]/.test(parts[i].text)) expect(parts[i - 1].kind).toBe('token');
    }
  });

  it('requirement words', () => {
    expect(requirementWords(RULE)).toBe('1 Finance approval before Pay refund');
  });
});

describe('activation notice wording (Task 14)', () => {
  const amount = { fieldId: 'f1', fieldName: 'Amount', op: '>' as const, value: 300 };
  const plan = { fieldId: 'f2', fieldName: 'Customer plan', op: '=' as const, value: 'Pro' };
  const rule = (conditions: (typeof amount | typeof plan)[], minCount = 1) => ({
    conditions, requirement: { group: 'Finance', minCount }, scope: { transitionName: 'Pay refund' },
  });
  it('one number condition reads as its operator and value; others in full', () => {
    expect(nowPhrase([amount])).toBe('over $300');
    expect(nowPhrase([{ ...amount, op: '>=' }])).toBe('at least $300');
    expect(nowPhrase([plan])).toBe('Customer plan is Pro');
    expect(nowPhrase([amount, plan])).toBe('Amount is over $300 and Customer plan is Pro');
    expect(nowPhrase([])).toBe('every request');
  });
  it('L3: a string condition value is capped at 100 characters in the comment; numbers are untouched', async () => {
    const { COMMENT_VALUE_CHARS } = await import('../../src/domain/ruleWords');
    const long = 'P'.repeat(COMMENT_VALUE_CHARS + 50);
    const text = needsActionNotice(2, 3, rule([amount, { ...plan, value: long }]));
    expect(text).not.toContain(long);
    expect(text).toContain(`${'P'.repeat(COMMENT_VALUE_CHARS)}...`);
    const list = needsActionNotice(2, 3, rule([{ ...plan, op: 'in' as never, value: [long, 'Gold'] as never }]));
    expect(list).not.toContain(long);
    expect(list).toContain('Gold');
    const short = needsActionNotice(2, 3, rule([amount, plan]));
    expect(short).toBe(`${HOST_PREFIX} ${NEUTRAL_POLICY} changed to v2 (§3 now ${nowPhrase([amount, plan])}): this request needs Finance approval before Pay refund.`);
  });
  it('builds the brief\'s sentence from data', () => {
    expect(needsActionNotice(2, 3, rule([amount]))).toBe(
      '§ Rulebook: A policy changed to v2 (§3 now over $300): this request needs Finance approval before Pay refund.',
    );
    expect(needsActionNotice(4, null, rule([amount], 2))).toBe(
      '§ Rulebook: A policy changed to v4 (now over $300): this request needs 2 Finance approvals before Pay refund.',
    );
  });
});

// Post-submit task B3: a rule on a field value (Priority) reads naturally on every surface.
describe('ruleWords: a rule on Priority', () => {
  const PRIO: RuleShape = {
    conditions: [{ fieldId: 'priority', fieldName: 'Priority', op: '=', value: 'High' }],
    exceptions: [],
    requirement: { group: 'Finance', minCount: 1 },
    scope: { transitionName: 'Done' },
  };
  it('the rule sentence (editor card, byline, Try your own)', () => {
    expect(ruleSentence(PRIO)).toBe('When Priority is High, require 1 Finance approval before Done.');
    const value = ruleParts(PRIO).find((p) => p.kind === 'token' && p.slot.area === 'conditions' && p.slot.part === 'value');
    expect(value).toMatchObject({ text: 'High' });
    expect(value).not.toHaveProperty('numeric');
  });
  it("the refusal's condition and the needs-action comment's nowWhat", () => {
    expect(conditionsWords(PRIO.conditions)).toBe('Priority is High');
    expect(nowPhrase(PRIO.conditions)).toBe('Priority is High');
    expect(needsActionNotice(2, 3, PRIO)).toBe(
      `${HOST_PREFIX} ${NEUTRAL_POLICY} changed to v2 (§3 now Priority is High): this request needs Finance approval before Done.`,
    );
  });
});
