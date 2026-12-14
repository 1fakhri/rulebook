import { describe, expect, it } from 'vitest';
import { evaluateRule } from '../../src/domain/evaluate';
import { outcomeClause } from '../../src/domain/outcome';
import { sampleRule } from '../../src/sample/data';
import type { Evidence } from '../../src/domain/rules';

// UI gate 2 C-M1: preview rows show RuleSentence + only this clause. The reasons come from the real evaluator.
describe('outcomeClause on evaluator reasons, with or without the rule at hand', () => {
  const rule = sampleRule(300);
  const group = rule.requirement.group;
  const base = { transitionAt: '2026-12-01T10:00:00Z', requesterAccountId: 'req', approvals: [] as never[] };

  it('blocked with no approval: "No <group> approval found."', () => {
    const r = evaluateRule(rule, { ...base, fields: { [rule.conditions[0].fieldId]: 400 } } as never);
    expect(r.result).toBe('block');
    expect(outcomeClause({ result: r.result, reason: r.reason })).toBe(`No ${group} approval found.`);
    expect(outcomeClause({ result: r.result, reason: r.reason }, rule)).toBe(`No ${group} approval found.`);
    // Never the second rule wording.
    expect(outcomeClause({ result: r.result, reason: r.reason })).not.toMatch(/^When /);
  });

  it("didn't apply: names the condition or the exception, not the rule", () => {
    const below = evaluateRule(rule, { ...base, fields: { [rule.conditions[0].fieldId]: 100 } } as never);
    expect(below.result).toBe('not_applicable');
    expect(outcomeClause({ result: below.result, reason: below.reason })).toMatch(/^Didn't apply: “.+” wasn't true\.$/);
  });
});

// Review fix round 1: a rule with two conditions puts "and <condition>," before the requirement; the clause must not
// take the condition's number or words for the requirement.
describe('outcomeClause on a two-condition rule', () => {
  const one = sampleRule(5000);
  const plan = { fieldId: 'plan', fieldName: 'Customer plan', op: '=' as const, value: 'Pro' };
  const rule = { ...one, conditions: [...one.conditions, plan], exceptions: [] };
  const group = rule.requirement.group;
  const base = { transitionAt: '2026-12-01T10:00:00Z', requesterAccountId: 'req', approvals: [] as never[] };
  const fields = { [rule.conditions[0].fieldId]: 6000, plan: { value: 'Pro' } };

  it('blocked: the requirement, with or without the rule', () => {
    const r = evaluateRule(rule, { ...base, fields } as never);
    expect(r.result).toBe('block');
    expect(r.reason).toMatch(/ and Customer plan is Pro, 1 /);
    expect(outcomeClause({ result: r.result, reason: r.reason })).toBe(`No ${group} approval found.`);
    expect(outcomeClause({ result: r.result, reason: r.reason }, rule)).toBe(`No ${group} approval found.`);
  });
  it('passed: the requirement, with or without the rule', () => {
    const approvals = [{ accountId: 'fin', decision: 'approved', at: '2026-12-01T09:00:00Z', groups: [group] }];
    const r = evaluateRule(rule, { ...base, approvals, fields } as never);
    expect(r.result).toBe('pass');
    expect(outcomeClause({ result: r.result, reason: r.reason })).toBe(`${group} approval found.`);
    expect(outcomeClause({ result: r.result, reason: r.reason }, rule)).toBe(`${group} approval found.`);
  });
});

describe('task 16p bug 2: a requester\'s own approval in the evidence', () => {
  const rule = sampleRule(300);
  const group = rule.requirement.group;
  const base = { transitionAt: '2026-12-01T10:00:00Z', requesterAccountId: 'req', fields: { [rule.conditions[0].fieldId]: 900 } };
  const own = { accountId: 'req', displayName: 'Rae', groups: [group], at: '2026-12-01T09:00:00Z', decision: 'approved' as const };

  it('never counts it (the evaluator), and the clause says the requester approved but no valid approval was found', () => {
    // The evaluator, given the self-approval directly, still blocks: the decision never depends on where it was dropped.
    const r = evaluateRule(rule, { ...base, approvals: [own] } as Evidence);
    expect(r).toEqual(evaluateRule(rule, { ...base, approvals: [] } as Evidence));
    const evidence = { approvals: [{ inGroup: true, requester: true }] };
    expect(outcomeClause({ result: r.result, reason: r.reason, evidence }, rule)).toBe('The requester approved, but no valid approval was found.');
    expect(outcomeClause({ result: r.result, reason: r.reason, evidence })).toBe('The requester approved, but no valid approval was found.');
    // without it: unchanged
    expect(outcomeClause({ result: r.result, reason: r.reason, evidence: { approvals: [] } }, rule)).toBe(`No ${group} approval found.`);
  });

  it('a self-approval is never a valid one in the count', () => {
    const two = { ...rule, requirement: { ...rule.requirement, minCount: 2 } };
    const evidence = { approvals: [{ inGroup: true }, { inGroup: true, requester: true }] };
    expect(outcomeClause({ result: 'block', reason: 'x, but only 1 valid approval was found.', evidence }, two))
      .toBe(`Only 1 of 2 ${group} approvals found; the requester's own doesn't count.`);
  });
});
