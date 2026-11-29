import type { Evidence } from './rules';
import type { HistoryEntry, JiraIssue } from '../platform/jira';
import type { JsmApproval } from '../platform/jsm';

export type EvidenceApproval = Evidence['approvals'][number] & { late?: boolean };
export type BuiltEvidence = Omit<Evidence, 'approvals'> & { approvals: EvidenceApproval[] };

/**
 * Deviation from the brief: Jira's changelog records status changes, not transition ids, so the governed
 * transition is identified by its destination status. transitionAt is `governed.at` when given (the validator
 * passes "now" because the transition is in progress), otherwise the time of the FIRST history entry into
 * `toStatusId`. If neither exists, transitionAt is '' and the caller must treat the issue as not yet transitioned.
 */
export type Governed = { toStatusId: string; at?: string };

const WITHDRAW_TO = /reject|declin|to do|open|waiting/i;

function fallbackApprovals(history: HistoryEntry[], groupsByUser: Record<string, string[]>): EvidenceApproval[] {
  const out: EvidenceApproval[] = [];
  const sorted = [...history].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const approvers: string[] = [];
  let inApproved = false;
  for (const h of sorted) {
    if (h.toName.toLowerCase() === 'approved') {
      inApproved = true;
      approvers.push(h.accountId);
      out.push({
        accountId: h.accountId,
        displayName: h.displayName,
        groups: groupsByUser[h.accountId] ?? [],
        at: h.at,
        decision: 'approved',
      });
    } else if (inApproved && WITHDRAW_TO.test(h.toName)) {
      inApproved = false;
      for (const accountId of approvers.splice(0)) {
        out.push({
          accountId,
          displayName: out.find((o) => o.accountId === accountId)?.displayName ?? '',
          groups: groupsByUser[accountId] ?? [],
          at: h.at,
          decision: 'declined',
        });
      }
    } else if (inApproved) {
      inApproved = false;
      approvers.length = 0;
    }
  }
  return out;
}

export function buildEvidence(
  issue: JiraIssue,
  history: HistoryEntry[],
  approvals: JsmApproval[],
  groupsByUser: Record<string, string[]>,
  governed: Governed,
): BuiltEvidence {
  let transitionAt = governed.at ?? '';
  if (!governed.at) {
    const first = history
      .filter((h) => h.to === governed.toStatusId)
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
    transitionAt = first?.at ?? '';
  }

  const base: EvidenceApproval[] =
    approvals.length > 0
      ? approvals.map((a) => ({
          accountId: a.accountId,
          displayName: a.displayName,
          groups: groupsByUser[a.accountId] ?? [],
          at: a.at,
          decision: a.decision,
        }))
      : fallbackApprovals(history, groupsByUser);

  const tAt = Date.parse(transitionAt);
  const marked = base.map((a) =>
    Number.isNaN(tAt) || Date.parse(a.at) <= tAt ? a : { ...a, late: true },
  );

  return {
    fields: issue.fields,
    approvals: marked,
    requesterAccountId: issue.fields.reporter?.accountId ?? issue.fields.creator?.accountId ?? '',
    transitionAt,
  };
}
