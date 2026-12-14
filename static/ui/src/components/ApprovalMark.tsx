import type { ApprovalView } from '../types';

/** The mark on the requester's own approval (task 16p bug 2): listed so people see it, never counted. */
export const REQUESTER_MARK = "requester: doesn't count";

/**
 * What follows an approver's name in the issue panel's evidence: " · Finance" (in the rule's group), " · not in
 * Finance", or " · requester: doesn't count". The last two are why the approval didn't count: body size, danger text
 * (UI gate 2 J-M9).
 */
export function ApprovalMark({ a, group }: { a: ApprovalView; group?: string }) {
  if (a.requester) return <span className="rb-not-in">{` · ${REQUESTER_MARK}`}</span>;
  if (a.group) return <span className="rb-meta-inline">{` · ${a.group}`}</span>;
  if (a.inGroup === false && group) return <span className="rb-not-in">{` · not in ${group}`}</span>;
  return null;
}
