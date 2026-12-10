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
