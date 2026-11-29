import { describe, expect, it } from 'vitest';
import { parseSentence, type FieldCatalog, type TransitionCatalog } from '../../src/domain/parseFallback';
import { RuleSchema } from '../../src/domain/rules';
import { sentenceId } from '../../src/domain/sentences';

const fields: FieldCatalog = [
  { id: 'customfield_1', name: 'Amount', type: 'number' },
  { id: 'customfield_2', name: 'Customer plan', type: 'option' },
  { id: 'customfield_3', name: 'Notes', type: 'text' },
];
const transitions: TransitionCatalog = [
  { id: '31', name: 'Pay refund' },
  { id: '21', name: 'Reject' },
];
const opts = { groups: ['Finance', 'Legal'], projectKey: 'REF' };
const sent = (text: string) => ({ id: sentenceId(text), index: 0, text });
const parse = (t: string) => parseSentence(sent(t), fields, transitions, opts);
const asFull = (r: NonNullable<ReturnType<typeof parse>['rule']>) => ({
  ...r,
  id: 'r1',
  policyId: 'p1',
  version: 1,
  status: 'draft' as const,
});

describe('parseSentence', () => {
  it('parses amount threshold, group and transition', () => {
    const r = parse('Refunds over $500 need Finance approval before payment.');
    expect(r.needsHuman).toBeUndefined();
    expect(r.rule!.conditions[0]).toMatchObject({ fieldId: 'customfield_1', op: '>', value: 500 });
    expect(r.rule!.requirement).toMatchObject({ group: 'Finance', minCount: 1, timing: 'before_transition' });
    expect(r.rule!.scope).toMatchObject({ transitionId: '31', transitionName: 'Pay refund', projectKey: 'REF' });
    expect(r.rule!.sentenceIds).toHaveLength(1);
  });

  it('parses an unless exception on an option field', () => {
    const r = parse('Refunds over $500 need Finance approval before payment unless the customer is on an Enterprise plan.');
    expect(r.rule!.exceptions).toEqual([
      { fieldId: 'customfield_2', fieldName: 'Customer plan', op: '=', value: 'Enterprise' },
    ]);
  });

  it('handles commas, decimals, at least and under', () => {
    expect(parse('Refunds of at least $1,500.50 require legal approval before paying.').rule!.conditions[0]).toMatchObject({ op: '>=', value: 1500.5 });
    expect(parse('Refunds of $200 or more need Finance approval before payment.').rule!.conditions[0]).toMatchObject({ op: '>=', value: 200 });
    expect(parse('Refunds under $50 need Finance approval before payment.').rule!.conditions[0]).toMatchObject({ op: '<', value: 50 });
  });

  it('uses minCount 2 when two approvers are named', () => {
    expect(parse('Refunds over $500 need Finance approval from two approvers before payment.').rule!.requirement.minCount).toBe(2);
  });

  it('sends "or" joined conditions to a human', () => {
    expect(parse('Refunds over $500 or for any annual plan need Finance approval before payment.').needsHuman).toMatch(
      /multiple conditions joined by 'or'/,
    );
  });

  it('sends judgment language to a human', () => {
    expect(parse('Use judgment for VIP customers.').needsHuman).toBeTruthy();
    expect(parse('Finance approval is needed where appropriate.').needsHuman).toBeTruthy();
  });

  it('flags an unknown field', () => {
    expect(parse('Refunds where the discount is over $500 need Finance approval before payment.').needsHuman).toMatch(/no field named "discount"/i);
    expect(parseSentence(sent('Refunds over $500 need Finance approval before payment.'), [], transitions, opts).needsHuman).toMatch(/no field named/);
  });

  it('flags unknown group and unknown transition', () => {
    expect(parse('Refunds over $500 need Marketing approval before payment.').needsHuman).toMatch(/no group named "Marketing"/);
    expect(parse('Refunds over $500 need Finance approval before shipping.').needsHuman).toMatch(/no transition/);
  });

  it('every produced rule validates against RuleSchema', () => {
    for (const t of [
      'Refunds over $500 need Finance approval before payment.',
      'Refunds over $500 need Finance approval before payment unless the customer is on an Enterprise plan.',
      'Refunds of at least $1,500.00 require Legal approval before paying.',
    ]) {
      const r = parse(t);
      expect(r.rule, t).toBeDefined();
      expect(RuleSchema.safeParse(asFull(r.rule!)).success, t).toBe(true);
    }
  });
});
