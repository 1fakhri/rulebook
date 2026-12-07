import { describe, expect, it } from 'vitest';
import { conditionsWords, requirementWords, ruleParts, ruleSentence, type RuleShape } from '../../src/domain/ruleWords';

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
