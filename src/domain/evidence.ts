import type { Evidence } from './rules';
import type { HistoryEntry, JiraIssue } from '../platform/jira';
import type { JsmApprovals } from '../platform/jsm';
import { iso } from './time';

export type EvidenceApproval = Evidence['approvals'][number] & { late?: boolean };
/** An approval that never counts, and why: 'requester', given by the person who raised the request (reporter or creator). */
export type IgnoredApproval = EvidenceApproval & { ignored: 'requester' };
/**
 * `approvals` is what the evaluator may count. `ignored` holds the approvals it never counts (task 16p): they are
 * evidence for people (the issue panel, the decision log), never input to a decision.
 */
export type BuiltEvidence = Omit<Evidence, 'approvals'> & { approvals: EvidenceApproval[]; ignored: IgnoredApproval[] };

/**
 * Deviation from the brief: the Jira changelog records status changes, not transition ids, so the governed
 * transition is identified by its destination status. transitionAt is `governed.at` when given (the validator
 * passes "now" because the transition is in progress), otherwise the time of the FIRST history entry into
 * `toStatusId`. If neither exists, transitionAt is '' and the caller must treat the issue as not yet transitioned.
 */
export class EvidenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EvidenceError';
  }
}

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
  jsm: JsmApprovals,
  groupsByUser: Record<string, string[]>,
  governed: Governed,
): BuiltEvidence {
  let transitionAt = '';
  if (governed.at !== undefined) {
    transitionAt = iso(governed.at);
    if (transitionAt === '') throw new EvidenceError('governed.at is not a valid timestamp');
  } else {
    const first = history
      .filter((h) => h.to === governed.toStatusId && h.at !== '')
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
    transitionAt = first?.at ?? '';
  }

  const reporter = issue.fields.reporter?.accountId ?? '';
  const creator = issue.fields.creator?.accountId ?? '';

  // Presence of any JSM approval object (even empty or pending) means JSM is authoritative: never fall back to history.
  const base: EvidenceApproval[] =
    jsm.present
      ? jsm.entries.flatMap((a) =>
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
  const timed = base
    .filter((a) => a.at !== '')
    .map((a) => (Number.isNaN(tAt) || Date.parse(a.at) <= tAt ? a : { ...a, late: true }));
  // The requester's own approvals never reach the evaluator; they are kept aside, with the reason, as evidence.
  const own = (a: EvidenceApproval) => a.accountId !== '' && (a.accountId === reporter || a.accountId === creator);
  const marked = timed.filter((a) => !own(a));
  const ignored: IgnoredApproval[] = timed.filter(own).map((a) => ({ ...a, ignored: 'requester' }));

  return {
    fields: issue.fields,
    approvals: marked,
    ignored,
    requesterAccountId: reporter || creator,
    transitionAt,
  };
}
