import { route } from '@forge/api';
import { confluence, iso, okJson, request, truncated, type As } from './http';

export type PageStorage = {
  id: string;
  title: string;
  spaceId?: string;
  version: { number: number; createdAt?: string; authorId?: string };
  body: { storage: { value: string } };
};

export type PageVersion = { number: number; createdAt: string; authorId: string; message?: string };

export async function getPageStorage(pageId: string, opts: { draft?: boolean; as: As }): Promise<PageStorage> {
  const path = opts.draft
    ? route`/wiki/api/v2/pages/${pageId}?body-format=storage&get-draft=true`
    : route`/wiki/api/v2/pages/${pageId}?body-format=storage`;
  const res = await confluence(opts.as, path);
  return okJson<PageStorage>(res, 'getPageStorage');
}

const MAX_PAGES = 10;

export async function getPageVersions(pageId: string, as: As): Promise<PageVersion[]> {
  const out: PageVersion[] = [];
  let cursor = '';
  let done = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const path = cursor
      ? route`/wiki/api/v2/pages/${pageId}/versions?limit=50&cursor=${cursor}`
      : route`/wiki/api/v2/pages/${pageId}/versions?limit=50`;
    const res = await confluence(as, path);
    const body = await okJson<{ results?: PageVersion[]; _links?: { next?: string } }>(res, 'getPageVersions');
    out.push(...(body.results ?? []).map((v) => ({ ...v, createdAt: iso(v.createdAt) })));
    const nextLink = body._links?.next;
    cursor = nextLink ? (new URLSearchParams(nextLink.split('?')[1] ?? '').get('cursor') ?? '') : '';
    if (!cursor) {
      done = true;
      break;
    }
  }
  if (!done) throw truncated('getPageVersions');
  return out;
}

/**
 * Can the caller view this page? `GET /wiki/api/v2/pages/{id}` (no body) as the caller. Fails closed: any
 * non-2xx answer or request error is "no".
 */
export async function canViewPage(pageId: string, as: As = 'user'): Promise<boolean> {
  try {
    const res = await confluence(as, route`/wiki/api/v2/pages/${pageId}`);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Can this user read this page? Asked as the app: `POST /wiki/rest/api/content/{id}/permission/check` with
 * `{subject: {type: 'user', identifier: accountId}, operation: 'read'}` (scope read:content.permission:confluence).
 * Checks site, space and page restrictions. Fails closed: any non-2xx answer, request error or a body without
 * `hasPermission: true` is "no".
 */
export async function canUserReadPage(pageId: string, accountId: string): Promise<boolean> {
  if (!/^\d{1,20}$/.test(pageId) || !accountId) return false;
  try {
    const res = await request('app', 'confluence', 'POST', route`/wiki/rest/api/content/${pageId}/permission/check`, {
      subject: { type: 'user', identifier: accountId },
      operation: 'read',
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { hasPermission?: unknown } | null;
    return body?.hasPermission === true;
  } catch {
    return false;
  }
}
