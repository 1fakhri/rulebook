import { describe, it, expect } from 'vitest';
import { buildEvidence, EvidenceError } from '../../src/domain/evidence';
import { evaluateRule } from '../../src/domain/evaluate';
import type { JiraIssue } from '../../src/platform/jira';
import type { JsmApproval } from '../../src/platform/jsm';
import { AMOUNT_RULE } from '../fixtures/policies';
import { J, NO_JSM, DANA, ERIN, GOVERNED, GOVERNED_AT, GROUPS, HISTORY_APPROVED, ISSUE, JSM, REQUESTER_ID, h } from '../fixtures/evidence';

const res = (ev: ReturnType<typeof buildEvidence>) => evaluateRule(AMOUNT_RULE, ev).result;
const withFields = (over: Partial<JiraIssue['fields']>): JiraIssue => ({ ...ISSUE, fields: { ...ISSUE.fields, ...over } });

describe('buildEvidence fail-closed rules', () => {
  it('JSM pending entries are excluded but still suppress the history fallback', () => {
    const pending: JsmApproval[] = [{ accountId: ERIN, displayName: 'Erin', decision: 'pending', at: '' }];
    const ev = buildEvidence(ISSUE, HISTORY_APPROVED, J(pending), GROUPS, GOVERNED);
    expect(ev.approvals).toEqual([]);
    expect(res(ev)).toBe('block');
  });

  it('JSM approved with no completedDate is dropped', () => {
    const ev = buildEvidence(ISSUE, HISTORY_APPROVED, J([{ ...JSM[0], at: '' }]), GROUPS, GOVERNED);
    expect(ev.approvals).toEqual([]);
    expect(res(ev)).toBe('block');
  });

  it('fallback withdraw: leaving Approved for any other status declines every approver of the period', () => {
    const history = [
      h('10002', 'Approved', '2026-07-10T09:00:00Z', DANA, 'Dana'),
      h('10002', 'Approved', '2026-07-10T09:30:00Z', ERIN, 'Erin'),
      h('10009', 'In review', '2026-07-10T10:00:00Z', 'acc-x'),
      h('10003', 'Paid', GOVERNED_AT, 'acc-payer'),
    ];
    const ev = buildEvidence(ISSUE, history, NO_JSM, GROUPS, GOVERNED);
    const declined = ev.approvals.filter((a) => a.decision === 'declined').map((a) => a.accountId);
    expect(declined.sort()).toEqual([DANA, ERIN]);
    expect(res(ev)).toBe('block');
  });

  it('fallback: Approved -> governed status keeps the approvals', () => {
    const ev = buildEvidence(ISSUE, HISTORY_APPROVED, NO_JSM, GROUPS, GOVERNED);
    expect(ev.approvals.every((a) => a.decision === 'approved')).toBe(true);
    expect(res(ev)).toBe('pass');
  });

  it('self-approval: creator approving is not counted when the reporter was changed', () => {
    const issue = withFields({ reporter: { accountId: 'acc-new-reporter' }, creator: { accountId: DANA } });
    const ev = buildEvidence(issue, HISTORY_APPROVED, J(JSM), GROUPS, GOVERNED);
    expect(ev.requesterAccountId).toBe('acc-new-reporter');
    expect(ev.approvals).toEqual([]);
    expect(res(ev)).toBe('block');
  });

  it('self-approval: reporter approving is not counted', () => {
    const issue = withFields({ reporter: { accountId: DANA } });
    expect(res(buildEvidence(issue, HISTORY_APPROVED, J(JSM), GROUPS, GOVERNED))).toBe('block');
  });

  it('requester falls back to creator when there is no reporter', () => {
    const issue = withFields({ reporter: null });
    expect(buildEvidence(issue, [], NO_JSM, GROUPS, GOVERNED).requesterAccountId).toBe('acc-creator');
  });

  it('approver not in the required group blocks', () => {
    expect(res(buildEvidence(ISSUE, HISTORY_APPROVED, J(JSM), { [DANA]: ['Support'] }, GOVERNED))).toBe('block');
    expect(res(buildEvidence(ISSUE, HISTORY_APPROVED, J(JSM), {}, GOVERNED))).toBe('block');
  });

  it('approver is the requester blocks', () => {
    const jsm: JsmApproval[] = [{ accountId: REQUESTER_ID, displayName: 'Rae', decision: 'approved', at: '2026-07-10T09:00:00Z' }];
    expect(res(buildEvidence(ISSUE, HISTORY_APPROVED, J(jsm), { [REQUESTER_ID]: ['Finance'] }, GOVERNED))).toBe('block');
  });

  it('approval after the transition is late and blocks', () => {
    const jsm: JsmApproval[] = [{ ...JSM[0], at: '2026-07-10T13:00:00.000Z' }];
    const ev = buildEvidence(ISSUE, HISTORY_APPROVED, J(jsm), GROUPS, GOVERNED);
    expect(ev.approvals[0].late).toBe(true);
    expect(res(ev)).toBe('block');
  });

  it('JSM approve then decline blocks', () => {
    const jsm: JsmApproval[] = [JSM[0], { ...JSM[0], decision: 'declined', at: '2026-07-10T10:00:00.000Z' }];
    expect(res(buildEvidence(ISSUE, HISTORY_APPROVED, J(jsm), GROUPS, GOVERNED))).toBe('block');
  });

  it('history entries with an unparseable time are ignored', () => {
    const history = [h('10002', 'Approved', '', DANA, 'Dana'), h('10003', 'Paid', GOVERNED_AT, 'acc-payer')];
    const ev = buildEvidence(ISSUE, history, NO_JSM, GROUPS, GOVERNED);
    expect(ev.approvals).toEqual([]);
    expect(buildEvidence(ISSUE, [h('10003', 'Paid', '', 'x')], NO_JSM, GROUPS, GOVERNED).transitionAt).toBe('');
  });

  it('an approval object with no approvers still disables the history fallback', () => {
    const ev = buildEvidence(ISSUE, HISTORY_APPROVED, { present: true, entries: [] }, GROUPS, GOVERNED);
    expect(ev.approvals).toEqual([]);
    expect(res(ev)).toBe('block');
  });

  it('veto output (undated decline plus an approval on the same object) blocks', () => {
    // getApprovals emits only the identified, dated declines from a vetoed object; an undated one is dropped here.
    const entries: JsmApproval[] = [{ accountId: ERIN, displayName: 'Erin', decision: 'declined', at: '' }];
    expect(res(buildEvidence(ISSUE, HISTORY_APPROVED, { present: true, entries }, GROUPS, GOVERNED))).toBe('block');
  });

  it('governed.at is normalised and an unparseable value throws', () => {
    const ev = buildEvidence(ISSUE, HISTORY_APPROVED, J(JSM), GROUPS, { toStatusId: '10003', at: '2026-07-10T12:00:00.000+0000' });
    expect(ev.transitionAt).toBe('2026-07-10T12:00:00.000Z');
    expect(() => buildEvidence(ISSUE, HISTORY_APPROVED, J(JSM), GROUPS, { toStatusId: '10003', at: 'nope' })).toThrow(EvidenceError);
    expect(() => buildEvidence(ISSUE, HISTORY_APPROVED, J(JSM), GROUPS, { toStatusId: '10003', at: '' })).toThrow(EvidenceError);
  });
});
