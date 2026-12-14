import { route } from '@forge/api';
import { iso, jira, PlatformError, truncated, type As } from './http';

export type JsmApproval = {
  accountId: string;
  displayName: string;
  decision: 'approved' | 'declined' | 'pending';
  at: string;
};

type ApprovalPage = {
  values?: {
    finalDecision?: string;
    completedDate?: { iso8601?: string };
    approvers?: {
      approver?: { accountId?: string; displayName?: string };
      approverDecision?: string;
    }[];
  }[];
  isLastPage?: boolean;
  size?: number;
};

const LIMIT = 50;
const MAX_PAGES = 10;

/** JSM approval entries, pending included. 404 on the first page (not a service desk issue) gives []; any other failure throws. */
/**
 * `notFound`: Jira answered 404 on the first page. As the app that means "not a service desk request"; as the caller
 * it can also mean "you can't view this request" (check-policy tells the two apart: src/rovo/actions.ts).
 */
export type JsmApprovals = { present: boolean; entries: JsmApproval[]; notFound?: true };

/** As the app by default; check-policy reads as the caller (Task 16j). */
export async function getApprovals(key: string, as: As = 'app'): Promise<JsmApprovals> {
  const out: JsmApproval[] = [];
  let present = false;
  let start = 0;
  let done = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await jira(as, route`/rest/servicedeskapi/request/${key}/approval?start=${start}&limit=${LIMIT}`);
    if (res.status === 404 && page === 0) return { present: false, entries: [], notFound: true };
    if (!res.ok) throw new PlatformError(res.status, 'getApprovals');
    const body = (await res.json()) as ApprovalPage;
    const values = body.values ?? [];
    for (const a of values) {
      present = true;
      const at = iso(a.completedDate?.iso8601);
      // A decline anywhere on an approval object vetoes it: no 'approved' entries are emitted from it.
      const vetoed = a.finalDecision === 'declined' || (a.approvers ?? []).some((p) => p.approverDecision === 'declined');
      for (const p of a.approvers ?? []) {
        const d = p.approverDecision;
        if (p.approver?.accountId) {
          if (vetoed && d === 'approved') continue;
          const decision = d === 'approved' || d === 'declined' ? d : 'pending';
          out.push({ accountId: p.approver.accountId, displayName: p.approver.displayName ?? '', decision, at });
        }
      }
    }
    start += values.length;
    if (body.isLastPage !== false || values.length === 0) {
      done = true;
      break;
    }
  }
  if (!done) throw truncated('getApprovals');
  return { present, entries: out };
}
