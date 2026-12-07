import type { Rule } from './rules';

const lc = (s: string) => s.trim().toLowerCase();

/**
 * Whether an issue is within a rule's issue/request type scope (always, when the rule has none): its issue type name
 * or its JSM request type name (the Request Type field, when the site has JSM) equals the rule's, ignoring case.
 * Shared by the validator and the replay.
 */
export function inTypeScope(rule: Rule, stored: Record<string, unknown>, requestTypeField?: string): boolean {
  const wanted = rule.scope.issueTypeOrRequestType;
  if (!wanted) return true;
  const issueType = (stored.issuetype as { name?: unknown } | undefined)?.name;
  const rt = requestTypeField ? (stored[requestTypeField] as { requestType?: { name?: unknown } } | undefined)?.requestType?.name : undefined;
  return [issueType, rt].some((n) => typeof n === 'string' && lc(n) === lc(wanted));
}
