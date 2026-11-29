import { describe, expect, it } from 'vitest';
import { evaluateRule } from '../../src/domain/evaluate';
import { AMOUNT_RULE, REQUESTER, THRESHOLD, TRANSITION_AT, evidence, financeApproval } from '../fixtures/policies';

const rule = AMOUNT_RULE;
const after = new Date(Date.parse(TRANSITION_AT) + 60_000).toISOString();

describe('evaluateRule', () => {
  it('blocks 750 without Finance approval', () => {
    const r = evaluateRule(rule, evidence());
    expect(r.result).toBe('block');
    expect(r.missing).toBe(`No ${rule.requirement.group} approval before ${rule.scope.transitionName}`);
    expect(r.reason).toContain(rule.conditions[0].fieldName);
    expect(r.reason).toContain(rule.requirement.group);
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
});
