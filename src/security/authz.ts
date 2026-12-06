import api, { route } from '@forge/api';

/**
 * Authorization checks. Every resolver and Rovo action calls these before doing anything.
 *
 * Identity: the caller's accountId is ALWAYS taken from the Forge context (`req.context.accountId` in a resolver,
 * `context.accountId` in a Rovo action) via `callerFrom`, never from the payload.
 *
 * Reads go through `api.asUser()` (no argument), which uses the caller's own token, so the caller's real
 * permissions apply. Because the token already identifies the caller, the `accountId` parameter of the assert
 * functions is not sent anywhere: it is kept for the signature, server-side logging and the limiter keys.
 *
 * Refusals are one generic AuthzError. Which check failed, and whether the object exists, is never revealed to
 * the caller; the detail (without content) is logged server-side only.
 */

export const AUTHZ_MESSAGE = "You don't have permission for this.";

export class AuthzError extends Error {
  constructor() {
    super(AUTHZ_MESSAGE);
    this.name = 'AuthzError';
  }
}

const PAGE_ID = /^\d+$/;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,9}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,9}-\d+$/;

function deny(check: string, accountId: string, detail: string): never {
  console.warn(`authz denied: check=${check} account=${accountId} ${detail}`);
  throw new AuthzError();
}

export type Caller = { accountId: string; installId: string };

/**
 * Forge's "the user hasn't granted this app access yet" error (asUser after a scope change). It must reach the
 * platform unhandled, which then shows the user the "Allow access" prompt; swallowing it would look like a refusal.
 */
export const isConsentError = (e: unknown): boolean => (e as { name?: unknown } | null)?.name === 'NEEDS_AUTHENTICATION_ERR';

/**
 * Extracts the caller from a Forge resolver / Rovo context. Throws AuthzError when accountId is missing
 * (anonymous). installId (`installContext`, then `cloudId`, then `installation.id`) is for logging only: the
 * limiter's installation bucket is a constant, because Forge SQL is per installation and the id fields differ
 * between resolver and Rovo contexts.
 */
export function callerFrom(context: Record<string, any> | undefined | null): Caller {
  const accountId = context?.accountId;
  if (typeof accountId !== 'string' || accountId === '') {
    console.warn('authz denied: check=caller no accountId in context');
    throw new AuthzError();
  }
  const raw = context?.installContext ?? context?.cloudId ?? context?.installation?.id;
  return { accountId, installId: typeof raw === 'string' && raw !== '' ? raw : 'unknown' };
}

export async function assertCanEditPage(accountId: string, pageId: string): Promise<void> {
  if (typeof pageId !== 'string' || !PAGE_ID.test(pageId)) deny('editPage', accountId, 'bad page id format');
  let res;
  try {
    res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}/operations`, {
      headers: { Accept: 'application/json' },
    });
  } catch (e) {
    if (isConsentError(e)) throw e;
    return deny('editPage', accountId, `request failed: ${(e as Error)?.name}`);
  }
  if (!res.ok) deny('editPage', accountId, `status ${res.status}`);
  let body: any;
  try {
    body = await res.json();
  } catch {
    return deny('editPage', accountId, 'unreadable response');
  }
  const ops: any[] = Array.isArray(body?.operations) ? body.operations : [];
  if (!ops.some((o) => o?.operation === 'update' && o?.targetType === 'page')) deny('editPage', accountId, 'no update operation');
}

export async function assertProjectAdmin(accountId: string, projectKey: string): Promise<void> {
  if (typeof projectKey !== 'string' || !PROJECT_KEY.test(projectKey)) deny('projectAdmin', accountId, 'bad project key format');
  let res;
  try {
    res = await api.asUser().requestJira(
      route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=ADMINISTER_PROJECTS`,
      { headers: { Accept: 'application/json' } },
    );
  } catch (e) {
    if (isConsentError(e)) throw e;
    return deny('projectAdmin', accountId, `request failed: ${(e as Error)?.name}`);
  }
  if (!res.ok) deny('projectAdmin', accountId, `status ${res.status}`);
  let body: any;
  try {
    body = await res.json();
  } catch {
    return deny('projectAdmin', accountId, 'unreadable response');
  }
  if (body?.permissions?.ADMINISTER_PROJECTS?.havePermission !== true) deny('projectAdmin', accountId, 'not a project admin');
}

export async function assertCanViewIssue(accountId: string, issueKey: string): Promise<void> {
  if (typeof issueKey !== 'string' || !ISSUE_KEY.test(issueKey)) deny('viewIssue', accountId, 'bad issue key format');
  let res;
  try {
    res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=id`, {
      headers: { Accept: 'application/json' },
    });
  } catch (e) {
    if (isConsentError(e)) throw e;
    return deny('viewIssue', accountId, `request failed: ${(e as Error)?.name}`);
  }
  if (res.status !== 200) deny('viewIssue', accountId, `status ${res.status}`);
}

/**
 * Whether the caller has Administer Jira (global ADMINISTER), as the caller. Never throws except the consent error:
 * any failure reads as "no". For routes that answer non-admins with less instead of refusing (health).
 */
export async function isSiteAdmin(accountId: string): Promise<boolean> {
  try {
    await assertSiteAdmin(accountId);
    return true;
  } catch (e) {
    if (isConsentError(e)) throw e;
    return false;
  }
}

/** Administer Jira (global ADMINISTER), as the caller: sample setup creates site-wide configuration. */
export async function assertSiteAdmin(accountId: string): Promise<void> {
  let res;
  try {
    res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, {
      headers: { Accept: 'application/json' },
    });
  } catch (e) {
    if (isConsentError(e)) throw e;
    return deny('siteAdmin', accountId, `request failed: ${(e as Error)?.name}`);
  }
  if (!res.ok) deny('siteAdmin', accountId, `status ${res.status}`);
  let body: any;
  try {
    body = await res.json();
  } catch {
    return deny('siteAdmin', accountId, 'unreadable response');
  }
  if (body?.permissions?.ADMINISTER?.havePermission !== true) deny('siteAdmin', accountId, 'not a Jira admin');
}
