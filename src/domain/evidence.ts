import type { Evidence } from './rules';
import type { HistoryEntry, JiraIssue } from '../platform/jira';
import type { JsmApproval } from '../platform/jsm';

export type EvidenceApproval = Evidence['approvals'][number] & { late?: boolean };
export type BuiltEvidence = Omit<Evidence, 'approvals'> & { approvals: EvidenceApproval[] };

/**
 * Deviation from the brief: the Jira changelog records status changes, not transition ids, so the governed
 * transition is identified by its destination status. transitionAt is `governed.at` when given (the validator
 * passes "now" because the transition is in progress), otherwise the time of the FIRST history entry into
 * `toStatusId`. If neither exists, transitionAt is '' and the caller must treat the issue as not yet transitioned.
 */
export type Governed = { toStatusId: string; at?: string };

/**
 * Fallback when the issue has no JSM approval objects. Entering "Approved" records an approval by the actor.
 * Leaving Approved for any status other than the governed one withdraws every approval of that period
 * (a 'declined' entry per approver); leaving it for the governed status keeps them.
 */
function fallbackApprovals(
  history: HistoryEntry[],
  groupsByUser: Record<string, string[]>,
  governedStatusId: string,
): EvidenceApproval[] {
  const out: EvidenceApproval[] = [];
  const sorted = history.filter((h) => h.at !== '').sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  let period: HistoryEntry[] = [];
  for (const h of sorted) {
    if (h.toName.toLowerCase() === 'approved') {
      period.push(h);
      out.push({
        accountId: h.accountId,
        displayName: h.displayName,
        groups: groupsByUser[h.accountId] ?? [],
        at: h.at,
        decision: 'approved',
      });
    } else if (period.length > 0) {
      if (h.to !== governedStatusId) {
        for (const a of period) {
          out.push({
            accountId: a.accountId,
            displayName: a.displayName,
            groups: groupsByUser[a.accountId] ?? [],
            at: h.at,
            decision: 'declined',
          });
        }
      }
      period = [];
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
      .filter((h) => h.to === governed.toStatusId && h.at !== '')
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
    transitionAt = first?.at ?? '';
  }

  const reporter = issue.fields.reporter?.accountId ?? '';
  const creator = issue.fields.creator?.accountId ?? '';

  // Any JSM approval object (even pending) means JSM is authoritative: never fall back to history.
  const base: EvidenceApproval[] =
    approvals.length > 0
      ? approvals.flatMap((a) =>
          a.decision === 'pending'
            ? []
            : [
                {
                  accountId: a.accountId,
                  displayName: a.displayName,
                  groups: groupsByUser[a.accountId] ?? [],
                  at: a.at,
                  decision: a.decision,
                },
              ],
        )
      : fallbackApprovals(history, groupsByUser, governed.toStatusId);

  const tAt = Date.parse(transitionAt);
  const marked = base
    .filter((a) => a.at !== '')
    .filter((a) => !(a.accountId !== '' && (a.accountId === reporter || a.accountId === creator)))
    .map((a) => (Number.isNaN(tAt) || Date.parse(a.at) <= tAt ? a : { ...a, late: true }));

  return {
    fields: issue.fields,
    approvals: marked,
    requesterAccountId: reporter || creator,
    transitionAt,
  };
}
