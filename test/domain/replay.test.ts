import { describe, expect, it } from 'vitest';
import type { Evidence, Rule } from '../../src/domain/rules';
import {
  itemFromIssue, reconstructAsOf, replay, replayRules, type ChangeHistory, type IssueData, type ItemContext,
} from '../../src/domain/replay';
import { FIELD, JUDGE, SAMPLE_GROUP, SAMPLE_SEED, generateSample, historyOf, sampleRule, type SampleRequest } from '../../src/sample/data';
import { AMOUNT_RULE, evidence, financeApproval } from '../fixtures/policies';

const t = (m: number) => new Date(Date.UTC(2026, 10, 20, 9, m)).toISOString();
const PAID = '10003';
const APPROVED = '10002';
const REQUESTED = '10001';
const AMOUNT = 'customfield_amount';
const PLAN = 'customfield_plan';
const DATE = 'customfield_reqdate';
const FIELDS = [
  { id: AMOUNT, name: 'Amount', type: 'number' as const },
  { id: PLAN, name: 'Customer plan', type: 'option' as const },
];

const rule = (threshold: number): Rule => ({
  ...sampleRule(threshold, { amount: AMOUNT, plan: PLAN, toStatusId: PAID, transitionId: '31' }, 'Finance'),
  id: `r${threshold}`,
});

const status = (m: number, to: string, toName: string, who = 'acc-dana', name = 'Dana'): ChangeHistory => ({
  at: t(m), accountId: who, displayName: name, items: [{ fieldId: 'status', from: null, fromString: null, to, toString: toName }],
});
const edit = (m: number, fieldId: string, fromString: string | null, toString: string | null, from: string | null = null): ChangeHistory => ({
  at: t(m), accountId: 'acc-editor', displayName: 'Editor', items: [{ fieldId, from, fromString, to: null, toString }],
});

function issue(fields: Record<string, unknown>, key = 'RFS-1') {
  return { id: '1', key, fields: { reporter: { accountId: 'acc-req' }, creator: { accountId: 'acc-req' }, ...fields } };
}

const CTX = (over: Partial<ItemContext> = {}): ItemContext => ({
  rules: [rule(500), rule(300)],
  fields: FIELDS,
  groupsByUser: { 'acc-dana': ['Finance'] },
  window: { start: t(0), end: t(600) },
  now: t(700),
  requestDateFieldId: DATE,
  ...over,
});

const data = (fields: Record<string, unknown>, changelog: ChangeHistory[], done = true, key = 'RFS-1'): IssueData => ({
  issue: issue(fields, key), changelog, jsm: { present: false, entries: [] }, done,
});

describe('reconstructAsOf', () => {
  it('walks number, option and text edits made after `at` back to their earlier values', () => {
    const changelog = [
      edit(5, AMOUNT, '700', '800'), // before `at`: stays
      edit(20, AMOUNT, '800', '200'),
      edit(25, PLAN, 'Pro', 'Enterprise', '10100'),
      edit(30, 'customfield_note', null, 'added later'),
    ];
    const now = issue({ [AMOUNT]: 200, [PLAN]: { value: 'Enterprise', id: '10101' }, customfield_note: 'added later' });
    const asOf = reconstructAsOf(now, changelog, t(10), [...FIELDS, { id: 'customfield_note', type: 'text' as const }]);
    expect(asOf[AMOUNT]).toBe(800);
    expect(asOf[PLAN]).toEqual({ value: 'Pro', id: '10100' });
    expect(asOf.customfield_note).toBeNull();
  });

  it('applies several edits after `at` newest first, and ignores fields the rules do not use', () => {
    const changelog = [edit(20, AMOUNT, '1,240', '900'), edit(30, AMOUNT, '900', '50'), edit(31, 'summary', 'a', 'b')];
    const asOf = reconstructAsOf(issue({ [AMOUNT]: 50, summary: 'b' }), changelog, t(10), FIELDS);
    expect(asOf[AMOUNT]).toBe(1240);
    expect(asOf).not.toHaveProperty('summary');
  });

  it('keeps the current value when nothing changed after `at`', () => {
    const asOf = reconstructAsOf(issue({ [AMOUNT]: 650 }), [edit(5, AMOUNT, '100', '650')], t(10), FIELDS);
    expect(asOf[AMOUNT]).toBe(650);
  });
});

describe('replay', () => {
  it('uses amount as of transition, not current', () => {
    // Amount was 800 when the refund was paid (t=10) with no approval, then edited down to 200 after payment.
    const d = data(
      { [AMOUNT]: 200, [PLAN]: { value: 'Pro' }, [DATE]: '2026-11-18', status: { statusCategory: { key: 'done' } } },
      [status(10, PAID, 'Paid'), edit(20, AMOUNT, '800', '200')],
    );
    // the Request date decides the window (task 16e): a window that holds Nov 18
    const item = itemFromIssue(d, CTX({ window: { start: '2026-11-01T00:00:00.000Z', end: t(600) } }))!;
    expect(item.open).toBe(false);
    expect(item.details.amount).toBe(800);
    expect(item.details.date).toBe('2026-11-18');
    expect(item.details.dateSource).toBe('request');
    const res = replayRules([rule(500)], [rule(300)], [item]);
    expect(res.perItem[0]).toMatchObject({ key: 'RFS-1', before: 'block', after: 'block' });

    // The brief's single-rule form: evidence at the transition decides, current evidence does not.
    const atTransition = evidence({ fields: { customfield_amount: 800, customfield_tier: 'Standard' } });
    const current = evidence({ fields: { customfield_amount: 200, customfield_tier: 'Standard' } });
    const single = replay(null, AMOUNT_RULE, [{ key: 'PAY-1', evidenceAtTransition: atTransition, currentEvidence: current }]);
    expect(single.perItem[0]).toMatchObject({ before: 'not_applicable', after: 'block' });
    expect(single.newlyBlocked).toEqual(['PAY-1']);
    expect(single.perItem[0].reason).toContain('1 Finance approval before Pay refund');
  });

  it("counts newly blocked under $300 equal to generator's count", () => {
    const sample = generateSample(SAMPLE_SEED, '2026-12-05');
    const base = Date.parse('2026-01-01T00:00:00.000Z');
    const items = sample.requests.map((r: SampleRequest) => {
      const changelog: ChangeHistory[] = historyOf(r, base).map((h) => ({
        at: h.at, accountId: h.accountId, displayName: h.displayName,
        items: [{ fieldId: 'status', from: null, fromString: null, to: h.to, toString: h.toName }],
      }));
      const fields = {
        [FIELD.amount]: r.amount,
        [FIELD.plan]: { value: r.plan },
        reporter: { accountId: r.requesterIsJudge ? JUDGE : 'rulebook-app' },
        creator: { accountId: 'rulebook-app' },
      };
      return itemFromIssue(
        { issue: { id: String(r.seq), key: r.ref, fields }, changelog, jsm: { present: false, entries: [] }, done: !r.open },
        {
          rules: [sampleRule(500), sampleRule(300)],
          fields: [{ id: FIELD.amount, name: 'Amount', type: 'number' }, { id: FIELD.plan, name: 'Customer plan', type: 'option' }],
          groupsByUser: { [JUDGE]: [SAMPLE_GROUP] },
          window: { start: '2025-12-01T00:00:00.000Z', end: '2026-01-02T00:00:00.000Z' },
          now: '2026-01-02T00:00:00.000Z',
        },
      );
    });
    expect(items.every((i) => i !== null)).toBe(true);
    const res = replayRules([sampleRule(500)], [sampleRule(300)], items.filter((i) => i !== null));
    expect(res.total).toBe(sample.counts.past + sample.counts.open);
    expect(res.blockedBefore).toBe(sample.counts.blockedAt500);
    expect(res.blockedAfter).toBe(sample.counts.blockedAt300);
    expect(res.newlyBlocked).toHaveLength(sample.counts.newlyBlocked);
    expect(res.newlyAllowed).toHaveLength(0);
    expect(res.openAffected).toHaveLength(sample.counts.openAffected);
    // UI gate 2 C-M1: each row names the rule that decided it, so the UI words it with RuleSentence.
    expect(res.perItem.filter((r) => r.after === 'block').every((r) => r.ruleId === sampleRule(300).id)).toBe(true);
  });

  it('open requests evaluated on current values', () => {
    // Open (never paid): the amount was raised from 100 to 400 yesterday; the $300 rule would now need an approval.
    const d = data(
      { [AMOUNT]: 400, [PLAN]: { value: 'Free' }, status: { statusCategory: { key: 'new' } }, created: t(1) },
      [edit(50, AMOUNT, '100', '400')],
      false,
      'RFS-9',
    );
    const item = itemFromIssue(d, CTX())!;
    expect(item.open).toBe(true);
    expect(item.details.amount).toBe(400);
    const res = replayRules([rule(500)], [rule(300)], [item]);
    expect(res.perItem[0]).toMatchObject({ key: 'RFS-9', open: true, before: 'not_applicable', after: 'block' });
    expect(res.openAffected).toEqual(['RFS-9']);
    expect(res.newlyBlocked).toEqual([]); // open requests are not past decisions
    expect(res.blockedAfter).toBe(0);

    // The brief's single-rule form: a null evidenceAtTransition means "not yet transitioned": current evidence decides.
    const current = evidence({ fields: { customfield_amount: 900, customfield_tier: 'Standard' }, transitionAt: '2026-07-11T00:00:00Z' });
    const single = replay(null, AMOUNT_RULE, [{ key: 'PAY-2', evidenceAtTransition: null, currentEvidence: current }]);
    expect(single.openAffected).toEqual(['PAY-2']);
    const approved: Evidence = { ...current, approvals: [financeApproval()] };
    expect(replay(null, AMOUNT_RULE, [{ key: 'PAY-3', evidenceAtTransition: null, currentEvidence: approved }]).openAffected).toEqual([]);
  });

  it('counts an approval given after the transition as late (blocked), and shows it as late', () => {
    const d = data(
      { [AMOUNT]: 900, [PLAN]: { value: 'Pro' }, status: { statusCategory: { key: 'done' } } },
      [status(10, PAID, 'Paid'), status(11, REQUESTED, 'Requested'), status(12, APPROVED, 'Approved'), status(13, PAID, 'Paid')],
    );
    const item = itemFromIssue(d, CTX())!;
    const res = replayRules([rule(500)], [rule(300)], [item]);
    expect(res.perItem[0]).toMatchObject({ before: 'block', after: 'block' });
    expect(item.details.approvers).toEqual([{ name: 'Dana', at: t(12), decision: 'approved', late: true }]);
    expect(item.details.dateSource).toBe('transition');
    expect(item.details.date).toBe(t(10).slice(0, 10));
  });

  it('treats a withdrawn approval as no approval', () => {
    const d = data(
      { [AMOUNT]: 900, [PLAN]: { value: 'Pro' }, status: { statusCategory: { key: 'done' } } },
      [status(5, APPROVED, 'Approved'), status(6, REQUESTED, 'Requested'), status(10, PAID, 'Paid')],
    );
    const res = replayRules([rule(500)], [rule(300)], [itemFromIssue(d, CTX())!]);
    expect(res.perItem[0]).toMatchObject({ before: 'block', after: 'block' });
    expect(res.perItem[0].reason).toContain('no valid approval was found');
  });

  it('passes an approval given in time, and newly blocks a request between the two thresholds', () => {
    const ok = data(
      { [AMOUNT]: 900, [PLAN]: { value: 'Pro' }, status: { statusCategory: { key: 'done' } } },
      [status(5, APPROVED, 'Approved'), status(10, PAID, 'Paid')], true, 'RFS-2',
    );
    const between = data(
      { [AMOUNT]: 420, [PLAN]: { value: 'Pro' }, status: { statusCategory: { key: 'done' } } },
      [status(10, PAID, 'Paid')], true, 'RFS-3',
    );
    const res = replayRules([rule(500)], [rule(300)], [itemFromIssue(ok, CTX())!, itemFromIssue(between, CTX())!]);
    expect(res.perItem.map((r) => [r.key, r.before, r.after])).toEqual([
      ['RFS-2', 'pass', 'pass'],
      ['RFS-3', 'not_applicable', 'block'],
    ]);
    expect(res.newlyBlocked).toEqual(['RFS-3']);
    expect(res.perItem[1].reason).toBe(
      'When Amount is over $300, 1 Finance approval before Pay refund is required, but no valid approval was found.',
    );
  });

  it('leaves out requests first paid outside the window and done requests never paid', () => {
    const before = data({ [AMOUNT]: 900, status: { statusCategory: { key: 'done' } } }, [status(-5, PAID, 'Paid'), status(1, REQUESTED, 'Requested'), status(10, PAID, 'Paid')]);
    expect(itemFromIssue(before, CTX())).toBeNull();
    const closed = data({ [AMOUNT]: 900, status: { statusCategory: { key: 'done' } } }, [], true);
    expect(itemFromIssue(closed, CTX())).toBeNull();
  });

  it('the Request date decides the window when the issue has one (task 16e); else the first transition does', () => {
    const paid = [status(10, PAID, 'Paid')];
    const done = { [AMOUNT]: 900, status: { statusCategory: { key: 'done' } } };
    // paid inside the exact window, requested before its first day: out
    expect(itemFromIssue(data({ ...done, [DATE]: '2026-11-19' }, paid), CTX())).toBeNull();
    // requested on the window's first or last day (calendar days, whatever the hour of start and end): in
    const first = itemFromIssue(data({ ...done, [DATE]: t(0).slice(0, 10) }, paid), CTX({ window: { start: t(300), end: t(600) } }))!;
    expect(first.details).toMatchObject({ date: t(0).slice(0, 10), dateSource: 'request', transitionAt: t(10) });
    expect(itemFromIssue(data({ ...done, [DATE]: '2026-11-20' }, paid), CTX({ window: { start: '2026-10-21T23:00:00.000Z', end: '2026-11-20T00:30:00.000Z' } }))).not.toBeNull();
    // the day after the window's last day: out
    expect(itemFromIssue(data({ ...done, [DATE]: '2026-11-21' }, paid), CTX())).toBeNull();
    // no Request date (or an unreadable one): the first transition, inside the exact window
    for (const fields of [done, { ...done, [DATE]: 'not a date' }, { ...done, [DATE]: '2026-13-45' }]) {
      expect(itemFromIssue(data(fields, paid), CTX())!.details).toMatchObject({ date: t(10).slice(0, 10), dateSource: 'transition' });
      expect(itemFromIssue(data(fields, paid), CTX({ window: { start: t(11), end: t(600) } }))).toBeNull();
    }
    // never paid: still decided as an open request, whatever its Request date
    const open = itemFromIssue(data({ [AMOUNT]: 900, [DATE]: '2026-01-01', created: t(0) }, [], false), CTX())!;
    expect(open.open).toBe(true);
  });

  it('newly allows a request the old rule blocked when the new rule is narrower', () => {
    const d = data({ [AMOUNT]: 420, [PLAN]: { value: 'Pro' }, status: { statusCategory: { key: 'done' } } }, [status(10, PAID, 'Paid')]);
    const res = replayRules([rule(300)], [rule(500)], [itemFromIssue(d, CTX())!]);
    expect(res.newlyAllowed).toEqual(['RFS-1']);
    expect(res.blockedBefore).toBe(1);
    expect(res.blockedAfter).toBe(0);
  });
});

describe('replay (fix round 1)', () => {
  it('a field edit in the SAME changelog entry as the status change counts as applied at the transition', () => {
    const both: ChangeHistory = {
      at: t(10), accountId: 'acc-dana', displayName: 'Dana',
      items: [
        { fieldId: 'status', from: null, fromString: null, to: PAID, toString: 'Paid' },
        { fieldId: AMOUNT, from: null, fromString: '800', to: null, toString: '200' },
      ],
    };
    expect(reconstructAsOf(issue({ [AMOUNT]: 200 }), [both], t(10), FIELDS)[AMOUNT]).toBe(200);
    const d = data({ [AMOUNT]: 200, [PLAN]: { value: 'Pro' }, status: { statusCategory: { key: 'done' } } }, [both]);
    const item = itemFromIssue(d, CTX())!;
    expect(item.details.amount).toBe(200);
    expect(replayRules([rule(500)], [rule(300)], [item]).perItem[0]).toMatchObject({ before: 'not_applicable', after: 'not_applicable' });
  });

  it('a field first filled in after the transition was empty at the time: the rule cannot be checked', () => {
    const d = data(
      { [AMOUNT]: 900, [PLAN]: { value: 'Pro' }, status: { statusCategory: { key: 'done' } } },
      [status(10, PAID, 'Paid'), edit(20, AMOUNT, null, '900')],
    );
    const item = itemFromIssue(d, CTX())!;
    expect(item.details.amount).toBeUndefined();
    const row = replayRules([rule(500)], [rule(300)], [item]).perItem[0];
    expect(row).toMatchObject({ before: 'indeterminate', after: 'indeterminate', reason: 'Amount is empty' });
  });

  it('reads the issue type as of the transition for a type-scoped rule', () => {
    const typeEdit: ChangeHistory = {
      at: t(20), accountId: 'acc-editor', displayName: 'Editor',
      items: [{ fieldId: 'issuetype', from: '10001', fromString: 'Refund', to: '10002', toString: 'Task' }],
    };
    const now = { [AMOUNT]: 900, [PLAN]: { value: 'Pro' }, issuetype: { id: '10002', name: 'Task' }, status: { statusCategory: { key: 'done' } } };
    expect(reconstructAsOf(issue(now), [typeEdit], t(10), [{ id: 'issuetype', type: 'text' }]).issuetype).toEqual({ name: 'Refund', id: '10001' });
    const refundOnly: Rule = { ...rule(300), scope: { ...rule(300).scope, issueTypeOrRequestType: 'Refund' } };
    const item = itemFromIssue(data(now, [status(10, PAID, 'Paid'), typeEdit]), CTX({ rules: [refundOnly] }))!;
    // A Refund when it was paid (a Task only since): the Refund-only rule governs it.
    expect(replayRules([], [refundOnly], [item]).perItem[0].after).toBe('block');
  });

  it('leaves out open requests created before openSince', () => {
    const open = (created: string) => data({ [AMOUNT]: 400, status: { statusCategory: { key: 'new' } }, created }, [], false);
    expect(itemFromIssue(open(t(-60 * 24 * 100)), CTX({ openSince: t(-60 * 24 * 90) }))).toBeNull();
    expect(itemFromIssue(open(t(1)), CTX({ openSince: t(-60 * 24 * 90) }))?.open).toBe(true);
    expect(itemFromIssue(data({ [AMOUNT]: 400, status: { statusCategory: { key: 'new' } } }, [], false), CTX({ openSince: t(0) }))).toBeNull();
  });
});
