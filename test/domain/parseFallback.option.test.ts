import { describe, expect, it } from 'vitest';
import { NO_CONDITION_REASON, parseSentence, type FieldCatalog, type TransitionCatalog } from '../../src/domain/parseFallback';
import { evaluateRule } from '../../src/domain/evaluate';
import { RuleSchema } from '../../src/domain/rules';
import { codeForParserReason } from '../../src/domain/needsHuman';
import { sentenceId } from '../../src/domain/sentences';

// Post-submit task B2: a rule on one option-field value, in place of an amount threshold ("with High priority").
const fields: FieldCatalog = [
  { id: 'customfield_1', name: 'Amount', type: 'number' },
  { id: 'customfield_2', name: 'Customer plan', type: 'option' },
  { id: 'customfield_3', name: 'Notes', type: 'text' },
  { id: 'priority', name: 'Priority', type: 'option' },
];
const transitions: TransitionCatalog = [
  { id: '31', name: 'Pay refund', toStatusId: '10003' },
  { id: '51', name: 'Done', toStatusId: '10005' },
];
const opts = { groups: ['Finance', 'Legal'], projectKey: 'REF' };
const sent = (text: string) => ({ id: sentenceId(text), index: 0, text });
const parse = (t: string, f = fields) => parseSentence(sent(t), f, transitions, opts);
const ok = (t: string, f = fields) => {
  const r = parse(t, f);
  expect(r.needsHuman, t).toBeUndefined();
  return r.rule!;
};
const human = (t: string, f = fields) => {
  const r = parse(t, f);
  expect(r.rule, t).toBeUndefined();
  return r.needsHuman!;
};
const HIGH = { fieldId: 'priority', fieldName: 'Priority', op: '=', value: 'High' };

describe('option-field condition (no amount threshold)', () => {
  it('"<subject> with <Value> <Field> require(s) …"', () => {
    const r = ok('Work items with High priority require one Finance approval before Done.');
    expect(r.conditions).toEqual([HIGH]);
    expect(r.exceptions).toEqual([]);
    expect(r.requirement).toMatchObject({ group: 'Finance', minCount: 1 });
    expect(r.scope).toMatchObject({ transitionId: '51', transitionName: 'Done', toStatusId: '10005', projectKey: 'REF' });
    expect(ok('Tickets with High priority require Finance approval before Done.').conditions).toEqual([HIGH]);
    expect(ok('Issues with a High priority need Legal approval before Done.').conditions).toEqual([HIGH]);
  });

  it('"<Value> <Field> <subject> require(s) …"', () => {
    const r = ok('High priority requests require Finance approval before Pay refund.');
    expect(r.conditions).toEqual([HIGH]);
    expect(r.scope.transitionName).toBe('Pay refund');
    expect(ok('High priority refunds need two Finance approvals before payment.').requirement.minCount).toBe(2);
  });

  it('"<subject> where <Field> is <Value> require(s) …"', () => {
    expect(ok('Work items where Priority is High require Finance approval before Done.').conditions).toEqual([HIGH]);
    expect(ok('Refunds where the priority is High need Finance approval before payment.').conditions).toEqual([HIGH]);
  });

  it('"When <Field> is <Value>, <subject> require(s) …"', () => {
    expect(ok('When Priority is High, work items require Finance approval before Done.').conditions).toEqual([HIGH]);
    expect(ok('When Customer plan is Enterprise, refunds require Legal approval before Pay refund.').conditions).toEqual([
      { fieldId: 'customfield_2', fieldName: 'Customer plan', op: '=', value: 'Enterprise' },
    ]);
  });

  it('a value of up to three words, taken as written when the catalog has no options', () => {
    expect(ok('Requests with Very High Urgent priority require Finance approval before Done.').conditions[0].value).toBe('Very High Urgent');
    expect(ok('Work items where Priority is Highest require Finance approval before Done.').conditions[0].value).toBe('Highest');
  });

  it('matched case-insensitively against the catalog options, stored in their spelling', () => {
    const withOptions: FieldCatalog = fields.map((f) => (f.id === 'priority' ? { ...f, options: ['Highest', 'High', 'Medium', 'Low'] } : f));
    expect(ok('Work items with high priority require Finance approval before Done.', withOptions).conditions).toEqual([HIGH]);
    expect(human('Work items with Urgent priority require Finance approval before Done.', withOptions)).toMatch(/"Urgent" isn't a value of Priority/);
  });

  it('keeps an "unless <field> is <value>" exception', () => {
    const r = ok('High priority refunds need Finance approval before payment unless the customer is on an Enterprise plan.');
    expect(r.conditions).toEqual([HIGH]);
    expect(r.exceptions).toEqual([{ fieldId: 'customfield_2', fieldName: 'Customer plan', op: '=', value: 'Enterprise' }]);
  });

  it('every produced rule validates, and the evaluator passes or blocks on the priority', () => {
    const r = ok('Work items with High priority require one Finance approval before Done.');
    const rule = { ...r, id: 'r1', policyId: 'p1', version: 1, status: 'draft' as const };
    expect(RuleSchema.safeParse(rule).success).toBe(true);
    const ev = (priority: unknown, approvals: { groups: string[] }[] = []) => ({
      fields: { priority },
      approvals: approvals.map((a, i) => ({ accountId: `a${i}`, displayName: 'A', groups: a.groups, at: '2026-07-10T11:00:00Z', decision: 'approved' as const })),
      requesterAccountId: 'r',
      transitionAt: '2026-07-10T12:00:00Z',
    });
    expect(evaluateRule(rule, ev({ name: 'High', id: '2' })).result).toBe('block');
    expect(evaluateRule(rule, ev({ name: 'high' })).result).toBe('block');
    expect(evaluateRule(rule, ev({ name: 'High' }, [{ groups: ['Finance'] }])).result).toBe('pass');
    expect(evaluateRule(rule, ev({ name: 'Medium', id: '3' })).result).toBe('not_applicable');
    expect(evaluateRule(rule, ev(null)).result).toBe('indeterminate');
  });
});

describe('near misses fail closed, with a clear reason', () => {
  it('no amount and no field value: the new reason, still "not a requirement"', () => {
    const reason = human('Refunds require Finance approval before payment.');
    expect(reason).toBe(NO_CONDITION_REASON);
    expect(NO_CONDITION_REASON).toBe('no amount threshold (e.g. "over $500") or field value (e.g. "with High priority") found');
    expect(codeForParserReason(reason)).toBe('not_requirement');
  });

  it('an unknown field', () => {
    expect(human('Work items with High severity require Finance approval before Done.')).toBe(NO_CONDITION_REASON);
    expect(human('Work items where Severity is High require Finance approval before Done.')).toBe(NO_CONDITION_REASON);
  });

  it('a value longer than three words', () => {
    expect(human('Work items with very very very High priority require Finance approval before Done.')).toMatch(/more than three words/);
    expect(human('Work items where Priority is very very very High require Finance approval before Done.')).toMatch(/more than three words/);
  });

  it('negation, hedges, judgment and "or"', () => {
    human('Work items with High priority do not require Finance approval before Done.');
    human('Work items with High priority should require Finance approval before Done.');
    human('Work items with High priority require Finance approval before Done where appropriate.');
    expect(human('Work items with High or Highest priority require Finance approval before Done.')).toMatch(/'or'/);
  });

  it('two conditions', () => {
    expect(human('Work items with High priority and Enterprise customer plan require Finance approval before Done.')).toMatch(/more than one field condition|not understood|unrecognized/);
    expect(human('When Priority is High, work items with Enterprise customer plan require Finance approval before Done.')).toMatch(/more than one field condition/);
  });

  it('an amount threshold and a field value: one condition only', () => {
    human('High priority refunds over $500 require Finance approval before payment.');
    human('Refunds over $500 with High priority require Finance approval before payment.');
  });

  it('stray words and narrowing subjects', () => {
    expect(human('VIP work items with High priority require Finance approval before Done.')).toMatch(/not understood: "vip"/);
    expect(human('Work items with High priority require Finance approval before Done quickly.')).toMatch(/unrecognized words.*"quickly"/);
    expect(human('With High priority require Finance approval before Done.')).toMatch(/subject/);
  });

  it('determiners and work nouns are never the value', () => {
    expect(ok('All High priority requests require Finance approval before Pay refund.').conditions).toEqual([HIGH]);
    expect(human('Every customer plan request requires Finance approval before Pay refund.')).toBe(NO_CONDITION_REASON);
    expect(human('Refund priority requests require Finance approval before Pay refund.')).toMatch(/could not read a single value of Priority/);
    expect(human('Work items with the priority require Finance approval before Done.')).toMatch(/could not read a value of Priority/);
  });

  it('a text or number field is not an option condition', () => {
    expect(human('Work items with Urgent notes require Finance approval before Done.')).toBe(NO_CONDITION_REASON);
  });

  it('existing amount sentences are unchanged', () => {
    expect(ok('Refunds over $500 need Finance approval before payment.').conditions[0]).toMatchObject({ fieldId: 'customfield_1', op: '>', value: 500 });
  });
});
