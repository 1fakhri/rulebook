import { route } from '@forge/api';
import type { FieldCatalog, TransitionCatalog } from '../domain/parseFallback';
import { confluence, jira, okJson, truncated, type As } from './http';

/**
 * Catalogs the Rovo agent may draft from (it must never invent a field, transition or group):
 * - fields: `GET /rest/api/3/field` (read:jira-work), as the caller.
 * - transitions: `GET /rest/api/3/workflows/search?projectId=…&expand=values.transitions` (read:workflow:jira).
 *   It needs Administer Jira (or Administer projects on that project), so it runs as the app; the caller is
 *   checked separately (assertProjectAdmin) before any catalog is read.
 * - groups: `GET /rest/api/3/groups/picker` (read:jira-user), as the app.
 */

export const MAX_FIELDS = 200;
export const MAX_GROUPS = 100;
const MAX_WORKFLOW_PAGES = 10;

type JiraField = { id?: string; name?: string; custom?: boolean; schema?: { type?: string; items?: string } };

function fieldType(f: JiraField): FieldCatalog[number]['type'] | undefined {
  const t = f.schema?.type;
  if (t === 'number') return 'number';
  if (t === 'option' || (t === 'array' && f.schema?.items === 'option')) return 'option';
  if (t === 'string') return 'text';
  return undefined;
}

/** Number, option (single or multi select) and text fields; custom fields first; at most 200. */
export async function getFieldCatalog(as: As = 'user'): Promise<FieldCatalog> {
  const body = await okJson<JiraField[]>(await jira(as, route`/rest/api/3/field`), 'getFieldCatalog');
  const seen = new Set<string>();
  const out: (FieldCatalog[number] & { custom: boolean })[] = [];
  for (const f of Array.isArray(body) ? body : []) {
    const type = fieldType(f);
    if (!type || typeof f.id !== 'string' || typeof f.name !== 'string' || seen.has(f.id)) continue;
    seen.add(f.id);
    out.push({ id: f.id, name: f.name, type, custom: f.custom === true });
  }
  out.sort((a, b) => Number(b.custom) - Number(a.custom));
  return out.slice(0, MAX_FIELDS).map(({ id, name, type }) => ({ id, name, type }));
}

type WorkflowPage = {
  isLast?: boolean;
  statuses?: { id?: string; statusReference?: string }[];
  values?: { transitions?: { id?: string; name?: string; type?: string; toStatusReference?: string }[] }[];
};

/** The project's workflow transitions with destination status ids (initial "Create" transitions excluded). */
export async function getTransitionCatalog(projectKey: string): Promise<TransitionCatalog> {
  const project = await okJson<{ id?: string }>(
    await jira('user', route`/rest/api/3/project/${projectKey}`),
    'getProject',
  );
  const projectId = String(project.id ?? '');
  const out: TransitionCatalog = [];
  const seen = new Set<string>();
  let startAt = 0;
  for (let page = 0; page < MAX_WORKFLOW_PAGES; page++) {
    const res = await jira(
      'app',
      route`/rest/api/3/workflows/search?projectId=${projectId}&expand=values.transitions&startAt=${startAt}&maxResults=50`,
    );
    const body = await okJson<WorkflowPage>(res, 'getTransitionCatalog');
    const statusId = new Map((body.statuses ?? []).map((s) => [s.statusReference ?? '', s.id ?? '']));
    const values = body.values ?? [];
    for (const wf of values) {
      for (const t of wf.transitions ?? []) {
        if (t.type === 'initial' || !t.id || !t.name || !t.toStatusReference) continue;
        const toStatusId = statusId.get(t.toStatusReference) ?? '';
        if (!toStatusId) continue;
        const k = `${t.id}|${toStatusId}|${t.name}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ id: String(t.id), name: t.name, toStatusId: String(toStatusId) });
      }
    }
    startAt += values.length;
    if (body.isLast !== false || values.length === 0) return out;
  }
  throw truncated('getTransitionCatalog');
}

/** Group names visible to the app (at most 100). */
export async function getGroupNames(): Promise<string[]> {
  const body = await okJson<{ groups?: { name?: string }[] }>(
    await jira('app', route`/rest/api/3/groups/picker?maxResults=${String(MAX_GROUPS)}`),
    'getGroupNames',
  );
  return (body.groups ?? []).map((g) => g.name).filter((n): n is string => typeof n === 'string' && n !== '').slice(0, MAX_GROUPS);
}

/** Space key of a Confluence space id (read:space:confluence), as the caller. */
export async function getSpaceKey(spaceId: string, as: As = 'user'): Promise<string> {
  const body = await okJson<{ key?: string }>(await confluence(as, route`/wiki/api/v2/spaces/${spaceId}`), 'getSpaceKey');
  return typeof body.key === 'string' ? body.key : '';
}
