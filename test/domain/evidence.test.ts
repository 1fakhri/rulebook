import { describe, it, expect } from 'vitest';
import { buildEvidence } from '../../src/domain/evidence';
import { evaluateRule } from '../../src/domain/evaluate';
import { AMOUNT_RULE } from '../fixtures/policies';
import { J, NO_JSM, DANA, ERIN, GOVERNED, GOVERNED_AT, GROUPS, HISTORY_APPROVED, ISSUE, JSM, REQUESTER_ID, h } from '../fixtures/evidence';

describe('buildEvidence', () => {
  it('uses JSM approval with approver groups', () => {
    const ev = buildEvidence(ISSUE, HISTORY_APPROVED, J(JSM), GROUPS, GOVERNED);
    expect(ev.approvals).toEqual([
      { accountId: DANA, displayName: 'Dana', groups: GROUPS[DANA], at: JSM[0].at, decision: 'approved' },
    ]);
    expect(ev.fields).toBe(ISSUE.fields);
    expect(ev.requesterAccountId).toBe(REQUESTER_ID);
    expect(ev.transitionAt).toBe(GOVERNED_AT);
    expect(evaluateRule(AMOUNT_RULE, ev).result).toBe('pass');
  });

  it('falls back to transition-to-Approved actor', () => {
    const ev = buildEvidence(ISSUE, HISTORY_APPROVED, NO_JSM, GROUPS, GOVERNED);
    expect(ev.approvals).toEqual([
      { accountId: DANA, displayName: 'Dana', groups: GROUPS[DANA], at: '2026-07-10T09:00:00Z', decision: 'approved' },
    ]);
    expect(evaluateRule(AMOUNT_RULE, ev).result).toBe('pass');
  });

  it('marks approval after governed transition as late', () => {
    const history = [
      h('10001', 'Waiting', '2026-07-10T08:00:00Z', REQUESTER_ID),
      h('10003', 'Paid', GOVERNED_AT, 'acc-payer'),
      h('10002', 'Approved', '2026-07-10T13:00:00Z', ERIN, 'Erin'),
    ];
    const ev = buildEvidence(ISSUE, history, NO_JSM, GROUPS, GOVERNED);
    expect(ev.approvals).toHaveLength(1);
    expect(ev.approvals[0].late).toBe(true);
    expect(ev.transitionAt).toBe(GOVERNED_AT);
    expect(evaluateRule(AMOUNT_RULE, ev).result).toBe('block');
    // an explicit "now" overrides the history
    const live = buildEvidence(ISSUE, history, NO_JSM, GROUPS, { toStatusId: '10003', at: '2026-07-10T14:00:00Z' });
    expect(live.approvals[0].late).toBeUndefined();
    // never entered the governed status and no explicit time
    expect(buildEvidence(ISSUE, [], NO_JSM, GROUPS, GOVERNED).transitionAt).toBe('');
  });

  it('withdrawn/declined approvals excluded', () => {
    const jsm = [
      { ...JSM[0] },
      { accountId: DANA, displayName: 'Dana', decision: 'declined' as const, at: '2026-07-10T10:00:00Z' },
    ];
    const viaJsm = buildEvidence(ISSUE, HISTORY_APPROVED, J(jsm), GROUPS, GOVERNED);
    expect(evaluateRule(AMOUNT_RULE, viaJsm).result).toBe('block');

    const history = [
      h('10002', 'Approved', '2026-07-10T09:00:00Z', DANA, 'Dana'),
      h('10001', 'Waiting for approval', '2026-07-10T10:00:00Z', 'acc-someone'),
      h('10003', 'Paid', GOVERNED_AT, 'acc-payer'),
    ];
    const viaFallback = buildEvidence(ISSUE, history, NO_JSM, GROUPS, GOVERNED);
    expect(viaFallback.approvals.map((a) => [a.accountId, a.decision])).toEqual([
      [DANA, 'approved'],
      [DANA, 'declined'],
    ]);
    expect(evaluateRule(AMOUNT_RULE, viaFallback).result).toBe('block');
  });
});

describe('task 16p bug 2: self-approvals are kept aside, never counted', () => {
  const selfHistory = [
    h('10001', 'Waiting for approval', '2026-07-10T08:00:00Z', REQUESTER_ID),
    h('10002', 'Approved', '2026-07-10T09:00:00Z', REQUESTER_ID, 'Rae'),
  ];
  const groups = { ...GROUPS, [REQUESTER_ID]: ['Finance'], 'acc-creator': ['Finance'] };

  it('status history: the reporter\'s approval is in `ignored` with its reason, not in `approvals`; the decision is unchanged', () => {
    const ev = buildEvidence(ISSUE, selfHistory, NO_JSM, groups, GOVERNED);
    expect(ev.approvals).toEqual([]);
    expect(ev.ignored).toEqual([
      { accountId: REQUESTER_ID, displayName: 'Rae', groups: ['Finance'], at: '2026-07-10T09:00:00Z', decision: 'approved', ignored: 'requester' },
    ]);
    const without = buildEvidence(ISSUE, [], NO_JSM, groups, GOVERNED);
    expect(evaluateRule(AMOUNT_RULE, { ...ev, transitionAt: GOVERNED_AT })).toEqual(evaluateRule(AMOUNT_RULE, { ...without, transitionAt: GOVERNED_AT }));
  });

  it('JSM: the creator\'s approval is kept aside the same way', () => {
    const jsm = J([{ accountId: 'acc-creator', displayName: 'Cy', decision: 'approved', at: '2026-07-10T09:30:00Z' }]);
    const ev = buildEvidence(ISSUE, HISTORY_APPROVED, jsm, groups, GOVERNED);
    expect(ev.approvals).toEqual([]);
    expect(ev.ignored.map((a) => [a.accountId, a.ignored])).toEqual([['acc-creator', 'requester']]);
    expect(evaluateRule(AMOUNT_RULE, ev).result).toBe('block');
  });
});
