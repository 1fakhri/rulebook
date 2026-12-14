import { getIssue, getRequestTypeFieldId, getTransitionsHistory, getUserGroups } from '../platform/jira';
import { getApprovals } from '../platform/jsm';
import type { CheckDeps } from '../validator/governedTransition';

/**
 * The check-policy dry run's reads, every one as the CALLER (Task 16j).
 *
 * check-policy is exposed to outside AI agents through the Atlassian MCP server (manifest `rovo:mcp`). An MCP call runs
 * as the invoking user, and Forge may refuse app-identity (`asApp`) calls made for it (RFC-134). The action can't tell
 * an MCP call from a Rovo chat call (no documented invocation-source field), so the one action reads as the caller on
 * both paths: the issue, its status history, its JSM approvals, the approvers' groups and the Request Type field id.
 * The caller has already passed assertCanViewIssue (as the caller), so these reads never see more than the caller can.
 *
 * Differences from the app reads (the workflow validator and the issue panel keep those):
 * - the approvers' groups need the caller's "Browse users and groups" permission; without it Jira answers 403 and the
 *   dry run says it couldn't check with the caller's permissions (src/rovo/actions.ts), never a wrong answer;
 * - the Request Type field id is memoized per invocation only (this factory runs once per action call): the process
 *   memo is for app reads only, so one user's view never serves another.
 * Where the caller's view can differ from the app's (a JSM request whose approvals they can't see, a field or request
 * type they can't see), check-policy answers "couldn't confirm", never "yes" (security re-check Run 8 L1).
 */
export function userCheckDeps(): CheckDeps {
  let requestTypeFieldId: Promise<string | undefined> | null = null;
  return {
    getIssue: (key, fields) => getIssue(key, 'user', fields),
    getTransitionsHistory: (key) => getTransitionsHistory(key, 'user'),
    getApprovals: (key) => getApprovals(key, 'user'),
    getUserGroups: (accountId) => getUserGroups(accountId, 'user'),
    getRequestTypeFieldId: () => (requestTypeFieldId ??= getRequestTypeFieldId('user')),
  };
}
