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
  // the site's priority names, as getFieldCatalog loads them (review I1)
  { id: 'priority', name: 'Priority', type: 'option', options: ['Highest', 'High', 'Medium', 'Low', 'Lowest'] },
];
/** The same catalog when the priority list couldn't be read: Priority has no options. */
const noOptions: FieldCatalog = fields.map((f) => (f.id === 'priority' ? { id: f.id, name: f.name, type: f.type } : f));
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

  it('a real priority name, matched case-insensitively and stored in its own spelling', () => {
    expect(ok('Work items with high priority require Finance approval before Done.').conditions).toEqual([HIGH]);
    expect(ok('Work items where Priority is highest require Finance approval before Done.').conditions[0].value).toBe('Highest');
    expect(ok('Work items where Priority is High require Finance approval before Done.').conditions).toEqual([HIGH]);
    expect(human('Work items with Urgent priority require Finance approval before Done.')).toMatch(/"Urgent" isn't a value of Priority/);
  });

  it("without the priority list: one plain word, taken as written; anything longer needs a human", () => {
    expect(ok('Work items with High priority require Finance approval before Done.', noOptions).conditions).toEqual([HIGH]);
    expect(ok('Work items where Priority is Highest require Finance approval before Done.', noOptions).conditions[0].value).toBe('Highest');
    expect(human('Requests with Very High priority require Finance approval before Done.', noOptions)).toMatch(/reads only a one-word value/);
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

// Review I1: each of the reviewer's probes would have drafted a rule that never blocks. Now each needs a human, with or
// without the priority list (a typo needs the list).
describe('values that are not a plain priority', () => {
  const probes: [string, RegExp][] = [
    ['Only High priority requests require Finance approval before Pay refund.', /"Only High" is not a plain value of Priority/],
    ['Urgent High priority tickets require Finance approval before Done.', /Urgent High/],
    ['Work items where Priority is at least High require Finance approval before Done.', /"at least High" is not a plain value/],
    ['Work items where Priority is higher than Medium require Finance approval before Done.', /"higher than Medium" is not a plain value/],
    ['Work items with no priority require Finance approval before Done.', /"no" is not a plain value/],
    ['Work items with non-High priority require Finance approval before Done.', /"non-High" is not a plain value/],
    ['Any High priority requests require Finance approval before Pay refund.', /"Any High" is not a plain value/],
  ];
  it.each(probes)('%s', (text, reason) => {
    expect(human(text)).toMatch(reason);
    expect(human(text, noOptions)).toBeTruthy();
  });
  it('a typo is not a priority', () => {
    expect(human('Work items with Hgih priority require Finance approval before Done.')).toBe(`"Hgih" isn't a value of Priority`);
  });
  it('the stop list applies to "unless" exception values too, and the options when the catalog has them', () => {
    const P = 'Refunds over $500 need Finance approval before payment';
    expect(human(`${P} unless the customer is on no plan.`)).toMatch(/not a plain value of Customer plan/);
    expect(human(`${P} unless the customer is on a non-Enterprise plan.`)).toMatch(/not a plain value of Customer plan/);
    expect(human(`${P} unless Priority is Hgih.`)).toBe(`"Hgih" isn't a value of Priority`);
    expect(ok(`${P} unless Priority is low.`).exceptions).toEqual([{ fieldId: 'priority', fieldName: 'Priority', op: '=', value: 'Low' }]);
    expect(ok(`${P} unless the customer is on an Enterprise plan.`).exceptions[0].value).toBe('Enterprise');
  });
});

// Review M2: the condition comes before the approval clause, with no stray comma between them.
describe('the condition before "require"', () => {
  it('a field value after the approval clause needs a human', () => {
    expect(human('Tickets require Finance approval before Done with High priority.')).toMatch(/must come before "require"/);
  });
  it('a comma between the condition and "require(s)" needs a human', () => {
    expect(human('Work items with High priority, require Finance approval before Done.')).toMatch(/a comma between the field value/);
    expect(human('High priority requests, require Finance approval before Pay refund.')).toMatch(/a comma between the field value/);
    expect(human('Work items where Priority is High, require Finance approval before Done.')).toBeTruthy();
    expect(human('When Priority is High, work items, require Finance approval before Done.')).toMatch(/a comma between the field value/);
  });
  it('the "When <Field> is <Value>," shape keeps its own comma', () => {
    expect(ok('When Priority is High, work items require Finance approval before Done.').conditions).toEqual([HIGH]);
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
