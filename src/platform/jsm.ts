import { route } from '@forge/api';
import { iso, jira, PlatformError, truncated } from './http';

export type JsmApproval = {
  accountId: string;
  displayName: string;
  decision: 'approved' | 'declined' | 'pending';
  at: string;
};

type ApprovalPage = {
  values?: {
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
export async function getApprovals(key: string): Promise<JsmApproval[]> {
  const out: JsmApproval[] = [];
  let start = 0;
  let done = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await jira('app', route`/rest/servicedeskapi/request/${key}/approval?start=${start}&limit=${LIMIT}`);
    if (res.status === 404 && page === 0) return [];
    if (!res.ok) throw new PlatformError(res.status, 'getApprovals');
    const body = (await res.json()) as ApprovalPage;
    const values = body.values ?? [];
    for (const a of values) {
      const at = iso(a.completedDate?.iso8601);
      for (const p of a.approvers ?? []) {
        const d = p.approverDecision;
        if (p.approver?.accountId) {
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
  return out;
}
