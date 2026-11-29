import { describe, expect, it } from 'vitest';
import { MAX_RULE_BYTES, RuleSchema } from '../../src/domain/rules';
import { AMOUNT_RULE } from '../fixtures/policies';

describe('RuleSchema', () => {
  it('accepts the fixture rule', () => {
    expect(RuleSchema.safeParse(AMOUNT_RULE).success).toBe(true);
  });

  it('rejects rule JSON > 8 KB', () => {
    const big = { ...AMOUNT_RULE, sentenceIds: Array.from({ length: 1000 }, (_, i) => `id${i}`.padEnd(10, '0')) };
    expect(Buffer.byteLength(JSON.stringify(big))).toBeGreaterThan(MAX_RULE_BYTES);
    expect(RuleSchema.safeParse(big).success).toBe(false);
  });

  it('rejects an unknown op', () => {
    const bad = { ...AMOUNT_RULE, conditions: [{ ...AMOUNT_RULE.conditions[0], op: '~=' }] };
    expect(RuleSchema.safeParse(bad).success).toBe(false);
  });

  const withCond = (over: object) => ({ ...AMOUNT_RULE, conditions: [{ ...AMOUNT_RULE.conditions[0], ...over }] });

  it('rejects numeric ops with a non-number value, coerces numeric strings', () => {
    for (const op of ['>', '>=', '<', '<=']) {
      expect(RuleSchema.safeParse(withCond({ op, value: 'abc' })).success).toBe(false);
      expect(RuleSchema.safeParse(withCond({ op, value: ['1'] })).success).toBe(false);
      expect(RuleSchema.safeParse(withCond({ op, value: '' })).success).toBe(false);
    }
    const ok = RuleSchema.safeParse(withCond({ op: '>', value: '500' }));
    expect(ok.success && ok.data.conditions[0].value).toBe(500);
  });

  it("rejects 'in' without a non-empty array", () => {
    expect(RuleSchema.safeParse(withCond({ op: 'in', value: 'EU' })).success).toBe(false);
    expect(RuleSchema.safeParse(withCond({ op: 'in', value: [] })).success).toBe(false);
    expect(RuleSchema.safeParse(withCond({ op: 'in', value: ['EU'] })).success).toBe(true);
  });

  it("rejects '=' and '!=' with an array value", () => {
    for (const op of ['=', '!=']) {
      expect(RuleSchema.safeParse(withCond({ op, value: ['a'] })).success).toBe(false);
      expect(RuleSchema.safeParse(withCond({ op, value: 'a' })).success).toBe(true);
    }
  });
});
