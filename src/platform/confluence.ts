import { route } from '@forge/api';
import { PlatformError, confluence, iso, okJson, request, truncated, type As } from './http';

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

// ---------------------------------------------------------------------------------------------------------------
// Try your own: the space picker and the new policy page (all as the caller)

export type SpaceSummary = { id: string; key: string; name: string };
export const MAX_SPACES = 50;

/** Current spaces the caller can see (`GET /wiki/api/v2/spaces`, read:space:confluence), by name, at most 50. */
export async function listSpaces(as: As = 'user'): Promise<SpaceSummary[]> {
  // Team (global) spaces first: on a big site, 50 personal spaces sorted by name could hide every team space. A site
  // with no team space the caller can see (a fresh developer site) falls back to every current space, personal included.
  const global = await spacesPage(as, route`/wiki/api/v2/spaces?type=global&status=current&sort=name&limit=${String(MAX_SPACES)}`);
  if (global.length) return global;
  return spacesPage(as, route`/wiki/api/v2/spaces?status=current&sort=name&limit=${String(MAX_SPACES)}`);
}

async function spacesPage(as: As, path: ReturnType<typeof route>): Promise<SpaceSummary[]> {
  const body = await okJson<{ results?: { id?: unknown; key?: unknown; name?: unknown }[] }>(await confluence(as, path), 'listSpaces');
  return (body.results ?? [])
    .filter((s) => (typeof s.id === 'string' || typeof s.id === 'number') && typeof s.key === 'string' && typeof s.name === 'string')
    .map((s) => ({ id: String(s.id), key: s.key as string, name: s.name as string }))
    .slice(0, MAX_SPACES);
}

/**
 * Can the caller create pages in this space? `GET /wiki/api/v2/spaces/{id}/operations` as the caller
 * (read:space:confluence) lists the permitted operations; creating a page is `{operation: 'create', targetType: 'page'}`.
 * Fails closed: any error is "no".
 */
export async function canCreatePageIn(spaceId: string, as: As = 'user'): Promise<boolean> {
  if (!/^\d{1,20}$/.test(spaceId)) return false;
  try {
    const res = await confluence(as, route`/wiki/api/v2/spaces/${spaceId}/operations`);
    if (!res.ok) return false;
    const body = (await res.json()) as { operations?: { operation?: unknown; targetType?: unknown }[] } | null;
    return (body?.operations ?? []).some((o) => o?.operation === 'create' && o?.targetType === 'page');
  } catch (e) {
    if ((e as { name?: unknown } | null)?.name === 'NEEDS_AUTHENTICATION_ERR') throw e;
    return false;
  }
}

/** Is a page with exactly this title in the space, as far as the caller can see? (`GET /wiki/api/v2/pages?space-id&title`) */
export async function pageTitleTaken(spaceId: string, title: string, as: As = 'user'): Promise<boolean> {
  const body = await okJson<{ results?: unknown[] }>(
    await confluence(as, route`/wiki/api/v2/pages?space-id=${spaceId}&title=${title}&limit=1`),
    'findPageByTitle',
  );
  return (body.results ?? []).length > 0;
}

/** Confluence refused the title: a page with it already exists in the space (one the caller may not see). */
export class TitleTakenError extends Error {
  constructor() {
    super('page title taken');
    this.name = 'TitleTakenError';
  }
}

/**
 * Creates a published page at the space's top (under its homepage), as the caller: `POST /wiki/api/v2/pages`
 * (write:page:confluence). Confluence itself enforces the space's create permission. A 400 whose message says the title
 * already exists is a TitleTakenError; any other failure is a PlatformError (status only).
 */
export async function createPage(spaceId: string, title: string, storage: string, as: As = 'user'): Promise<{ id: string }> {
  const res = await request(as, 'confluence', 'POST', route`/wiki/api/v2/pages`, {
    spaceId,
    status: 'current',
    title,
    body: { representation: 'storage', value: storage },
  });
  if (!res.ok) {
    if (res.status === 400 || res.status === 409) {
      const text = await res.text().catch(() => '');
      if (/already exists/i.test(text) && /title/i.test(text)) throw new TitleTakenError();
    }
    throw new PlatformError(res.status, 'createPage');
  }
  const body = (await res.json()) as { id?: unknown } | null;
  const id = typeof body?.id === 'string' || typeof body?.id === 'number' ? String(body.id) : '';
  if (!/^\d{1,20}$/.test(id)) throw new PlatformError(0, 'createPage');
  return { id };
}
