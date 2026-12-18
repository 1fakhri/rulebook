import { describe, expect, it } from 'vitest';
import type { Rule } from '../../src/domain/rules';
import { fieldsUsed, itemFromIssue, reconstructAsOf, replayRules, type ChangeHistory, type IssueData, type ItemContext } from '../../src/domain/replay';

// Post-submit task B1: a rule on Jira's system Priority is replayed on the priority each request had at its transition.
const t = (m: number) => new Date(Date.UTC(2026, 10, 20, 9, m)).toISOString();
const DONE = '10005';
const PRIORITY = { id: 'priority', name: 'Priority', type: 'option' as const };

const rule: Rule = {
  id: 'r-prio', policyId: 'p', version: 2, status: 'draft', sentenceIds: ['s1'],
  scope: { projectKey: 'RFS', transitionId: '51', transitionName: 'Done', toStatusId: DONE },
  conditions: [{ fieldId: 'priority', fieldName: 'Priority', op: '=', value: 'High' }],
  exceptions: [],
  requirement: { type: 'approval', group: 'Finance', minCount: 1, timing: 'before_transition' },
};

const status = (m: number, to: string, toName: string): ChangeHistory => ({
  at: t(m), accountId: 'acc-dev', displayName: 'Dev', items: [{ fieldId: 'status', from: null, fromString: null, to, toString: toName }],
});
/** Jira's changelog item for a priority change: ids in from/to, names in fromString/toString. */
const priorityEdit = (m: number, from: [string, string], to: [string, string]): ChangeHistory => ({
  at: t(m), accountId: 'acc-pm', displayName: 'PM', items: [{ fieldId: 'priority', from: from[0], fromString: from[1], to: to[0], toString: to[1] }],
});
const data = (priority: { name: string; id: string }, changelog: ChangeHistory[], done = true, key = 'RFS-1'): IssueData => ({
  issue: { id: '1', key, fields: { reporter: { accountId: 'acc-req' }, creator: { accountId: 'acc-req' }, created: t(0), priority } },
  changelog, jsm: { present: false, entries: [] }, done,
});
const CTX = (over: Partial<ItemContext> = {}): ItemContext => ({
  rules: [rule], fields: [PRIORITY], groupsByUser: {}, window: { start: t(0), end: t(600) }, now: t(700), ...over,
});

describe('replaying a Priority rule', () => {
  it('reconstructAsOf rebuilds the priority as it was at the transition from the changelog', () => {
    const now = { id: '1', key: 'RFS-1', fields: { priority: { name: 'Low', id: '4', iconUrl: 'x' } } };
    const changelog = [priorityEdit(5, ['3', 'Medium'], ['2', 'High']), priorityEdit(20, ['2', 'High'], ['4', 'Low'])];
    expect(reconstructAsOf(now, changelog, t(10), [PRIORITY]).priority).toEqual({ value: 'High', id: '2' });
    expect(reconstructAsOf(now, changelog, t(3), [PRIORITY]).priority).toEqual({ value: 'Medium', id: '3' });
    expect(reconstructAsOf(now, changelog, t(30), [PRIORITY]).priority).toEqual(now.fields.priority);
  });

  it('a request High at its transition but Low now is judged High (blocked without Finance), and the reverse passes', () => {
    const wasHigh = data({ name: 'Low', id: '4' }, [priorityEdit(5, ['3', 'Medium'], ['2', 'High']), status(10, DONE, 'Done'), priorityEdit(20, ['2', 'High'], ['4', 'Low'])], true, 'RFS-1');
    const nowHigh = data({ name: 'High', id: '2' }, [status(10, DONE, 'Done'), priorityEdit(20, ['3', 'Medium'], ['2', 'High'])], true, 'RFS-2');
    const res = replayRules([], [rule], [itemFromIssue(wasHigh, CTX())!, itemFromIssue(nowHigh, CTX())!]);
    expect(res.perItem.map((r) => [r.key, r.after])).toEqual([['RFS-1', 'block'], ['RFS-2', 'not_applicable']]);
    expect(res.newlyBlocked).toEqual(['RFS-1']);
    expect(itemFromIssue(wasHigh, CTX())!.details.values).toEqual([{ field: 'Priority', value: 'High' }]);
  });

  it('an open request is judged on its current priority ({ name: "High" })', () => {
    const open = data({ name: 'High', id: '2' }, [], false);
    const res = replayRules([], [rule], [itemFromIssue(open, CTX())!]);
    expect(res.perItem[0]).toMatchObject({ open: true, after: 'block' });
    expect(res.openAffected).toEqual(['RFS-1']);
  });

  it('typed as an option from the catalog, and from the op when the catalog lacks it', () => {
    expect(fieldsUsed([rule], [PRIORITY])).toEqual([PRIORITY]);
    expect(fieldsUsed([rule], [])).toEqual([{ id: 'priority', name: 'Priority', type: 'option' }]);
  });
});
