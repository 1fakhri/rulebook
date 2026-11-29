import type { HistoryEntry, JiraIssue } from '../../src/platform/jira';
import type { JsmApproval } from '../../src/platform/jsm';

export const GOVERNED = { toStatusId: '10003' };
export const REQUESTER_ID = 'acc-requester';
export const DANA = 'acc-dana';
export const ERIN = 'acc-erin';
export const GROUPS: Record<string, string[]> = { [DANA]: ['Finance'], [ERIN]: ['Finance'] };

export const ISSUE: JiraIssue = {
  id: '1',
  key: 'PAY-1',
  fields: {
    customfield_amount: 750,
    customfield_tier: { value: 'Standard' },
    reporter: { accountId: REQUESTER_ID, displayName: 'Rae' },
    creator: { accountId: 'acc-creator' },
  },
};

export function h(to: string, toName: string, at: string, accountId: string, displayName = accountId): HistoryEntry {
  return { to, toName, at, accountId, displayName };
}

export const GOVERNED_AT = '2026-07-10T12:00:00Z';

/** Approved by Dana at 09:00, then the governed transition (into status 10003) at 12:00. */
export const HISTORY_APPROVED: HistoryEntry[] = [
  h('10001', 'Waiting for approval', '2026-07-10T08:00:00Z', REQUESTER_ID),
  h('10002', 'Approved', '2026-07-10T09:00:00Z', DANA, 'Dana'),
  h('10003', 'Paid', GOVERNED_AT, 'acc-payer'),
];

export const JSM: JsmApproval[] = [
  { accountId: DANA, displayName: 'Dana', decision: 'approved', at: '2026-07-10T09:30:00Z' },
];

import type { JsmApprovals } from '../../src/platform/jsm';
export const J = (entries: JsmApproval[]): JsmApprovals => ({ present: entries.length > 0, entries });
export const NO_JSM: JsmApprovals = { present: false, entries: [] };
