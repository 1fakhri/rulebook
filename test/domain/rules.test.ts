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
});
