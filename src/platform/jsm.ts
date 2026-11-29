import { route } from '@forge/api';
import { jira, PlatformError } from './http';

export type JsmApproval = {
  accountId: string;
  displayName: string;
  decision: 'approved' | 'declined';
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

/** JSM approval decisions for a request, pending excluded. Non-service-desk issues (403/404) yield []. */
export async function getApprovals(key: string): Promise<JsmApproval[]> {
  const out: JsmApproval[] = [];
  let start = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await jira('app', route`/rest/servicedeskapi/request/${key}/approval?start=${start}&limit=${LIMIT}`);
    if (res.status === 404 || res.status === 403) return page === 0 ? [] : out;
    if (!res.ok) throw new PlatformError(res.status, 'getApprovals');
    const body = (await res.json()) as ApprovalPage;
    const values = body.values ?? [];
    for (const a of values) {
      const at = a.completedDate?.iso8601 ?? '';
      for (const p of a.approvers ?? []) {
        const d = p.approverDecision;
        if ((d === 'approved' || d === 'declined') && p.approver?.accountId) {
          out.push({ accountId: p.approver.accountId, displayName: p.approver.displayName ?? '', decision: d, at });
        }
      }
    }
    start += values.length;
    if (body.isLastPage !== false || values.length === 0) break;
  }
  return out;
}
