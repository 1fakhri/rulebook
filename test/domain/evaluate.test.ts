import { describe, expect, it } from 'vitest';
import { describeConditions, evaluateRule } from '../../src/domain/evaluate';
import type { Rule } from '../../src/domain/rules';
import { AMOUNT_RULE, REQUESTER, THRESHOLD, TRANSITION_AT, evidence, financeApproval } from '../fixtures/policies';

const rule = AMOUNT_RULE;
const after = new Date(Date.parse(TRANSITION_AT) + 60_000).toISOString();

describe('evaluateRule', () => {
  it('blocks 750 without Finance approval', () => {
    const r = evaluateRule(rule, evidence());
    expect(r.result).toBe('block');
    expect(r.missing).toBe(`No ${rule.requirement.group} approval before ${rule.scope.transitionName}`);
    expect(r.reason).toBe('When Refund amount is over $500, 1 Finance approval before Pay refund is required, but no valid approval was found.');
    expect(r.reason).toContain(rule.requirement.group);
  });

  it('describes conditions in THE wording (ruleWords): word operators, dollars for amounts, "and" between conditions', () => {
    const c = (fieldName: string, op: Rule['conditions'][number]['op'], value: number | string | string[]) => ({ fieldId: 'f', fieldName, op, value });
    expect(describeConditions({ conditions: [c('Amount', '>', 500)] })).toBe('Amount is over $500');
    expect(describeConditions({ conditions: [c('Refund amount', '>=', 5000)] })).toBe('Refund amount is at least $5,000');
    expect(describeConditions({ conditions: [c('Amount', '<', 1500.5)] })).toBe('Amount is under $1,500.5');
    expect(describeConditions({ conditions: [c('Days open', '<=', 3)] })).toBe('Days open is at most 3');
    expect(describeConditions({ conditions: [c('Amount', '>', 500), c('Customer plan', '=', 'Enterprise')] })).toBe(
      'Amount is over $500 and Customer plan is Enterprise',
    );
    expect(describeConditions({ conditions: [c('Customer plan', '!=', 'Enterprise')] })).toBe('Customer plan is not Enterprise');
    expect(describeConditions({ conditions: [c('Region', 'in', ['EU', 'UK'])] })).toBe('Region is one of EU, UK');
    expect(describeConditions({ conditions: [] })).toBe('');
  });

  it('passes 750 with Finance approval before transition', () => {
    const r = evaluateRule(rule, evidence({ approvals: [financeApproval()] }));
    expect(r.result).toBe('pass');
    expect(r.missing).toBeUndefined();
  });

  it('blocks when the only approval is after transition', () => {
    const r = evaluateRule(rule, evidence({ approvals: [financeApproval({ at: after })] }));
    expect(r.result).toBe('block');
  });

  it('blocks when approver is the requester', () => {
    const r = evaluateRule(rule, evidence({ approvals: [financeApproval({ accountId: REQUESTER })] }));
    expect(r.result).toBe('block');
  });

  it('not_applicable when amount ≤ threshold', () => {
    for (const amount of [THRESHOLD, THRESHOLD - 1]) {
      const r = evaluateRule(rule, evidence({ fields: { customfield_amount: amount, customfield_tier: 'Standard' } }));
      expect(r.result).toBe('not_applicable');
    }
  });

  it('exception Enterprise exempts', () => {
    const r = evaluateRule(rule, evidence({ fields: { customfield_amount: THRESHOLD + 250, customfield_tier: 'enterprise' } }));
    expect(r.result).toBe('not_applicable');
    expect(r.reason).toContain('Enterprise');
  });

  it("declined approval doesn't count", () => {
    const r = evaluateRule(rule, evidence({ approvals: [financeApproval({ decision: 'declined' })] }));
    expect(r.result).toBe('block');
  });

  it('requires minCount distinct approvers and a matching group', () => {
    const two = { ...rule, requirement: { ...rule.requirement, minCount: 2 } };
    const one = evaluateRule(two, evidence({ approvals: [financeApproval(), financeApproval({ groups: ['sales'], accountId: 'acc-x' })] }));
    expect(one.result).toBe('block');
    const both = evaluateRule(two, evidence({ approvals: [financeApproval(), financeApproval({ accountId: 'acc-eve' })] }));
    expect(both.result).toBe('pass');
  });

  describe('latest decision per approver', () => {
    const before = (min: number) => new Date(Date.parse(TRANSITION_AT) - min * 60_000).toISOString();
    it('approve then decline before transition is not counted', () => {
      const r = evaluateRule(rule, evidence({ approvals: [financeApproval({ at: before(30) }), financeApproval({ at: before(10), decision: 'declined' })] }));
      expect(r.result).toBe('block');
    });
    it('decline then approve before transition is counted', () => {
      const r = evaluateRule(rule, evidence({ approvals: [financeApproval({ at: before(30), decision: 'declined' }), financeApproval({ at: before(10) })] }));
      expect(r.result).toBe('pass');
    });
    it('approve before + decline after transition is counted', () => {
      const r = evaluateRule(rule, evidence({ approvals: [financeApproval({ at: before(10) }), financeApproval({ at: after, decision: 'declined' })] }));
      expect(r.result).toBe('pass');
    });
  });

  describe('indeterminate fields', () => {
    it('empty amount is indeterminate', () => {
      for (const amount of [undefined, null, '', '  ']) {
        const r = evaluateRule(rule, evidence({ fields: { customfield_amount: amount, customfield_tier: 'Standard' } }));
        expect(r).toMatchObject({ result: 'indeterminate', reason: 'Refund amount is empty', missing: 'Refund amount' });
      }
    });
    it('non-numeric amount with > is indeterminate', () => {
      const r = evaluateRule(rule, evidence({ fields: { customfield_amount: 'abc', customfield_tier: 'Standard' } }));
      expect(r).toMatchObject({ result: 'indeterminate', reason: 'Refund amount is not a number', missing: 'Refund amount' });
    });
    it('a definitely-false condition wins over a missing field (not_applicable)', () => {
      const r2: Rule = { ...rule, exceptions: [], conditions: [...rule.conditions, { fieldId: 'region', fieldName: 'Region', op: '=', value: 'EU' }] };
      const r = evaluateRule(r2, evidence({ fields: { customfield_amount: THRESHOLD - 1 } }));
      expect(r.result).toBe('not_applicable');
    });
    it('a definitely-true condition with a missing field is indeterminate', () => {
      const r2: Rule = { ...rule, exceptions: [], conditions: [...rule.conditions, { fieldId: 'region', fieldName: 'Region', op: '=', value: 'EU' }] };
      const r = evaluateRule(r2, evidence({ fields: { customfield_amount: THRESHOLD + 1 } }));
      expect(r).toMatchObject({ result: 'indeterminate', missing: 'Region' });
    });
    it('numeric string amount is parsed', () => {
      const r = evaluateRule(rule, evidence({ fields: { customfield_amount: '750', customfield_tier: 'Standard' } }));
      expect(r.result).toBe('block');
    });
    it('a missing exception field does not exempt', () => {
      const r = evaluateRule(rule, evidence({ fields: { customfield_amount: 750 } }));
      expect(r.result).toBe('block');
    });
    it('Jira option object {value} matches the Enterprise exception', () => {
      const r = evaluateRule(rule, evidence({ fields: { customfield_amount: 750, customfield_tier: { value: 'Enterprise', id: '1' } } }));
      expect(r.result).toBe('not_applicable');
    });
  });

  describe('operators', () => {
    const cond = (over: object) => ({ fieldId: 'f', fieldName: 'Region', op: '=' as const, value: 'EU', ...over });
    const withConds = (conditions: Rule['conditions']): Rule => ({ ...rule, conditions, exceptions: [] });
    const ev = (fields: Record<string, unknown>) => evidence({ fields });

    it('conditions are AND-ed', () => {
      const r2 = withConds([cond({}), { fieldId: 'amt', fieldName: 'Amount', op: '>', value: 100 }]);
      expect(evaluateRule(r2, ev({ f: 'EU', amt: 150 })).result).toBe('block');
      expect(evaluateRule(r2, ev({ f: 'EU', amt: 50 })).result).toBe('not_applicable');
      expect(evaluateRule(r2, ev({ f: 'US', amt: 150 })).result).toBe('not_applicable');
    });
    it('in op matches scalars (case-insensitive), option objects and arrays', () => {
      const r2 = withConds([cond({ op: 'in', value: ['EU', 'UK'] })]);
      expect(evaluateRule(r2, ev({ f: 'uk' })).result).toBe('block');
      expect(evaluateRule(r2, ev({ f: { value: 'EU' } })).result).toBe('block');
      expect(evaluateRule(r2, ev({ f: [{ value: 'US' }, { value: 'UK' }] })).result).toBe('block');
      expect(evaluateRule(r2, ev({ f: 'US' })).result).toBe('not_applicable');
    });
    it('!=, >=, <, <= behave', () => {
      expect(evaluateRule(withConds([cond({ op: '!=' })]), ev({ f: 'US' })).result).toBe('block');
      expect(evaluateRule(withConds([cond({ op: '!=' })]), ev({ f: 'EU' })).result).toBe('not_applicable');
      const n = (op: '>=' | '<' | '<=') => withConds([{ fieldId: 'a', fieldName: 'Amount', op, value: 10 }]);
      expect(evaluateRule(n('>='), ev({ a: 10 })).result).toBe('block');
      expect(evaluateRule(n('<'), ev({ a: 10 })).result).toBe('not_applicable');
      expect(evaluateRule(n('<='), ev({ a: 10 })).result).toBe('block');
    });
    it('group match is case-insensitive', () => {
      const upper = { ...rule, requirement: { ...rule.requirement, group: 'FINANCE' } };
      expect(evaluateRule(upper, evidence({ approvals: [financeApproval({ groups: ['Finance'] })] })).result).toBe('pass');
      expect(evaluateRule(rule, evidence({ approvals: [financeApproval({ groups: ['FiNaNcE'] })] })).result).toBe('pass');
    });
  });
});

describe('foundWords', () => {
  it('says no approval for 0 and keeps the plural right', async () => {
    const { foundWords } = await import('../../src/domain/evaluate');
    expect(foundWords(0)).toBe('no valid approval was');
    expect(foundWords(1)).toBe('only 1 valid approval was');
    expect(foundWords(2)).toBe('only 2 valid approvals were');
  });
});
