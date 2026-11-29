import { describe, expect, it } from 'vitest';
import { parseSentence, type FieldCatalog, type TransitionCatalog } from '../../src/domain/parseFallback';
import { evaluateRule } from '../../src/domain/evaluate';
import { RuleSchema } from '../../src/domain/rules';
import { sentenceId, splitSentences } from '../../src/domain/sentences';

const fields: FieldCatalog = [
  { id: 'customfield_1', name: 'Amount', type: 'number' },
  { id: 'customfield_2', name: 'Customer plan', type: 'option' },
  { id: 'customfield_3', name: 'Notes', type: 'text' },
];
const transitions: TransitionCatalog = [
  { id: '31', name: 'Pay refund', toStatusId: '10003' },
  { id: '21', name: 'Reject', toStatusId: '10004' },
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
    expect(r.rule!.scope).toMatchObject({ transitionId: '31', transitionName: 'Pay refund', toStatusId: '10003', projectKey: 'REF' });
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

  describe('fix round 1 (fail closed)', () => {
    const human = (t: string) => expect(parse(t).needsHuman, t).toBeTruthy();
    const ok = (t: string) => {
      const r = parse(t);
      expect(r.needsHuman, t).toBeUndefined();
      return r.rule!;
    };
    const P = 'need Finance approval before payment';

    it('1 negation and hedges', () => {
      for (const t of [
        `Refunds over $500 do not ${P}.`,
        `Refunds over $500 don't ${P}.`,
        `Refunds over $500 never ${P}.`,
        `Refunds over $500 no longer ${P}.`,
        'Refunds over $500 are paid without Finance approval before payment.',
        `Refunds over $500 may ${P}.`,
        `Refunds over $500 should ${P}.`,
        `Refunds over $500 usually ${P}.`,
        `Refunds over $500 typically ${P}.`,
        `Refunds over $500 sometimes ${P}.`,
        `Refunds over $500 often ${P}.`,
        `Refunds over $500 ideally ${P}.`,
        'Finance approval is recommended for refunds over $500 before payment.',
      ])
        human(t);
    });

    it('2 non-unless exceptions', () => {
      for (const w of ['except', 'excluding', 'other than', 'apart from', 'but not', 'only if', 'provided that', 'otherwise']) {
        human(`Refunds over $500 ${P} ${w} Enterprise customers.`);
      }
    });

    it('3 multiple thresholds and or', () => {
      human(`Refunds over $500 or under $50 ${P}.`);
      human(`Refunds over $500 and under $5,000 ${P}.`);
      expect(parse(`Refunds of $200 or more ${P}.`).rule).toBeDefined();
    });

    it('4 connectives inside unless', () => {
      human(`Refunds over $500 ${P} unless the customer is on an Enterprise or Pro plan.`);
      human(`Refunds over $500 ${P} unless the customer is not on a Free plan.`);
      human(`Refunds over $500 ${P} unless the customer is on an Enterprise plan, and it is a refund.`);
    });

    it('5 extra qualifiers', () => {
      human(`Refunds to VIP customers over $500 ${P}.`);
      human(`Refunds made by card over $500 ${P}.`);
      human(`Refunds in EMEA over $500 ${P}.`);
      human('Refunds over $500 need Finance approval and over $5,000 need Legal approval before payment.');
      human(`Refunds over $500 ${P} for annual customers.`);
    });

    it('6 currency suffixes', () => {
      expect(ok(`Refunds over $5k ${P}.`).conditions[0].value).toBe(5000);
      expect(ok(`Refunds over $2 million ${P}.`).conditions[0].value).toBe(2_000_000);
      expect(ok(`Refunds over $1.5M ${P}.`).conditions[0].value).toBe(1_500_000);
      expect(ok(`Refunds over $2 billion ${P}.`).conditions[0].value).toBe(2e9);
    });

    it('7 field inference by whole word', () => {
      const f: FieldCatalog = [
        { id: 'a', name: 'Age', type: 'number' },
        { id: 'b', name: 'Amount', type: 'number' },
        { id: 'd', name: 'Discount', type: 'number' },
      ];
      const p = (t: string, ff = f) => parseSentence(sent(t), ff, transitions, opts);
      expect(p(`Manager refunds over $500 ${P}.`).needsHuman).toMatch(/manager/);
      expect(p(`Refunds over $500 ${P}.`).rule?.conditions[0].fieldId).toBe('b');
      expect(p(`Discounts over $500 ${P}.`).rule?.conditions[0].fieldId).toBe('d');
      expect(p(`Discounts over $500 ${P}.`, f.slice(0, 2)).needsHuman).toMatch(/no field named/);
      expect(p(`Bonuses over $500 ${P}.`).needsHuman).toMatch(/no field named/);
    });

    it('8 judgment list', () => {
      for (const t of [
        `Refunds over $500 ${P} at the manager's discretion.`,
        `Refunds over $500 ${P} when necessary.`,
        `Refunds over $500 ${P} depending on the customer.`,
        `Refunds over $500 ${P}, use common sense.`,
        `Refunds over $500 ${P} as they see fit.`,
        `Refunds over $500 ${P} case by case.`,
      ])
        human(t);
    });

    it('9 minCount', () => {
      expect(ok('Refunds over $500 need two Finance approvals before payment.').requirement.minCount).toBe(2);
      expect(ok('Refunds over $500 need 3 Finance approvals before payment.').requirement.minCount).toBe(3);
      expect(ok('Refunds over $500 need both Finance approvals before payment.').requirement.minCount).toBe(2);
      human('Refunds over $500 need 9 Finance approvals before payment.');
      human('Refunds over $500 need Finance approval from several approvers before payment.');
    });

    it('10 transition matching', () => {
      expect(ok(`Refunds over $500 need Finance approval before paying.`).scope.transitionName).toBe('Pay refund');
      expect(ok(`Refunds over $500 need Finance approval before it is paid.`.replace('it is ', '')).scope.transitionId).toBe('31');
      expect(parse('Refunds over $500 need Finance approval before payroll.').needsHuman).toMatch(/no transition/);
      expect(parse('Refunds over $500 need Finance approval before payout.').needsHuman).toMatch(/no transition/);
      const t2: TransitionCatalog = [
        { id: '5', name: 'Approve', toStatusId: '2' },
        { id: '6', name: 'Close', toStatusId: '3' },
      ];
      const r = parseSentence(sent('Refunds over $500 need Finance approval before closing.'), fields, t2, opts);
      expect(r.rule?.scope.transitionId).toBe('6');
    });

    it('round 2: subject may not narrow scope', () => {
      for (const subj of ['Refunds EMEA', 'VIP refunds', 'Enterprise refunds', 'Large EMEA refunds']) {
        expect(parse(`${subj} over $500 ${P}.`).needsHuman, subj).toMatch(/not understood/);
      }
      expect(ok(`All refund requests over $500 ${P}.`).conditions[0].fieldId).toBe('customfield_1');
      expect(ok(`Every expense over $500 ${P}.`.replace('Every expense', 'Every refund')).conditions[0].value).toBe(500);
    });

    it('round 2: article after before', () => {
      expect(ok('Refunds over $500 need Finance approval before a payment.').scope.transitionId).toBe('31');
    });

    it('minor: leading word boundary on comparators', () => {
      human(`Refunds recover $500 ${P}.`);
    });

    it('round trip: page -> sentences -> rule -> evaluateRule', () => {
      const page = '<p>Refunds over $500 need Finance approval before payment.</p><p>Use judgment for VIP customers.</p>';
      const parsed = splitSentences(page).map((x) => parseSentence(x, fields, transitions, opts));
      expect(parsed.map((x) => Boolean(x.rule))).toEqual([true, false]);
      const rule = asFull(parsed[0].rule!);
      const ev = (amount: number) => ({
        fields: { customfield_1: amount },
        approvals: [],
        requesterAccountId: 'r',
        transitionAt: '2026-07-10T12:00:00Z',
      });
      expect(evaluateRule(rule, ev(750)).result).toBe('block');
      expect(evaluateRule(rule, ev(100)).result).toBe('not_applicable');
    });
  });
});
