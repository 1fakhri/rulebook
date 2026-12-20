import { route } from '@forge/api';
import type { WorkflowTransition, WorkflowValidator } from '../domain/enforcement';
import type { FieldCatalog, TransitionCatalog } from '../domain/parseFallback';
import { confluence, jira, jiraPost, okJson, truncated, type As } from './http';

/**
 * Catalogs the Rovo agent may draft from (it must never invent a field, transition or group):
 * - fields: `GET /rest/api/3/field` (read:jira-work), as the caller.
 * - transitions: bulk `POST /rest/api/3/workflows` by (project, issue type) pairs, filtered to this project's
 *   workflows (see getTransitionCatalog). It needs Administer Jira (or Administer projects on that project), so
 *   it runs as the app; the caller is checked separately (assertProjectAdmin) before any catalog is read.
 * - issue types: the project's issue types plus its JSM request types, as the caller.
 * - groups: `GET /rest/api/3/groups/picker` (read:jira-user), as the app.
 */

export const MAX_FIELDS = 200;
export const MAX_GROUPS = 100;

type JiraField = { id?: string; name?: string; custom?: boolean; schema?: { type?: string; items?: string } };

function fieldType(f: JiraField): FieldCatalog[number]['type'] | undefined {
  const t = f.schema?.type;
  if (t === 'number') return 'number';
  if (t === 'option' || (t === 'array' && f.schema?.items === 'option')) return 'option';
  if (t === 'string') return 'text';
  // Jira's system Priority (`{ name: "High" }`, read as "High" by evaluate.ts): an option field (post-submit task B1)
  if (t === 'priority' && f.id === 'priority') return 'option';
  return undefined;
}

export const MAX_PRIORITY_PAGES = 5;
const PRIORITY_PAGE_SIZE = 50;

/**
 * The site's priority names (`GET /rest/api/3/priority/search`, read:jira-work, paginated), at most 250. The reader
 * accepts only these as a Priority value (review I1: a value that isn't a real priority would never block).
 */
export async function getPriorityNames(as: As = 'user'): Promise<string[]> {
  const names: string[] = [];
  for (let page = 0; page < MAX_PRIORITY_PAGES; page++) {
    const startAt = String(page * PRIORITY_PAGE_SIZE);
    const body = await okJson<{ values?: { name?: unknown }[]; isLast?: boolean; total?: number }>(
      await jira(as, route`/rest/api/3/priority/search?startAt=${startAt}&maxResults=${String(PRIORITY_PAGE_SIZE)}`),
      'getPriorityNames',
    );
    const values = Array.isArray(body.values) ? body.values : [];
    for (const v of values) if (typeof v.name === 'string' && v.name.trim() !== '' && !names.includes(v.name)) names.push(v.name);
    const done = body.isLast === true || values.length < PRIORITY_PAGE_SIZE || (typeof body.total === 'number' && (page + 1) * PRIORITY_PAGE_SIZE >= body.total);
    if (done) return names;
  }
  throw truncated('getPriorityNames');
}

/**
 * Number, option (single or multi select, and the system Priority with the site's priority names as its options) and
 * text fields; custom fields first; at most 200. When the priority list can't be read, Priority has no options and the
 * reader then accepts only a single plain word for it (fail closed, parseFallback.ts).
 */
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
  const kept = out.slice(0, MAX_FIELDS).map(({ id, name, type }): FieldCatalog[number] => ({ id, name, type }));
  const priority = kept.find((f) => f.id === 'priority');
  if (priority) {
    const options = await getPriorityNames(as).catch(() => [] as string[]);
    if (options.length) priority.options = options;
  }
  return kept;
}

/** The project lookup returned no usable project id: nothing project-scoped can be read safely. */
export class ProjectLookupError extends Error {
  constructor() {
    super('project lookup returned no project id');
    this.name = 'ProjectLookupError';
  }
}

export type ProjectInfo = { id: string; issueTypes: { id: string; name: string }[] };

/** `GET /rest/api/3/project/{key}` as the caller: the project id (non-empty, numeric) and its issue types. */
export async function getProjectInfo(projectKey: string): Promise<ProjectInfo> {
  const body = await okJson<{ id?: unknown; issueTypes?: { id?: unknown; name?: unknown }[] }>(
    await jira('user', route`/rest/api/3/project/${projectKey}`),
    'getProject',
  );
  const id = typeof body.id === 'string' ? body.id : typeof body.id === 'number' ? String(body.id) : '';
  if (!/^\d+$/.test(id)) throw new ProjectLookupError();
  const issueTypes = (Array.isArray(body.issueTypes) ? body.issueTypes : [])
    .filter((t) => (typeof t.id === 'string' || typeof t.id === 'number') && typeof t.name === 'string' && t.name !== '')
    .map((t) => ({ id: String(t.id), name: t.name as string }));
  return { id, issueTypes };
}

type BulkWorkflows = {
  statuses?: { id?: string; statusReference?: string }[];
  workflows?: {
    id?: string;
    scope?: { type?: string; project?: { id?: string } };
    transitions?: { id?: string; name?: string; type?: string; toStatusReference?: string; validators?: WorkflowValidator[] }[];
  }[];
};

const MAX_ISSUE_TYPE_PAIRS = 100;
const MAX_PAGES = 10;

/**
 * Does the workflow's project usage list include `projectId`? (`GET /rest/api/3/workflow/{id}/projectUsages`,
 * token-paginated.) A list too long to read to the end without a match counts as "no" (fail closed).
 */
async function workflowUsedBy(workflowId: string, projectId: string): Promise<boolean> {
  let token = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const path = token
      ? route`/rest/api/3/workflow/${workflowId}/projectUsages?maxResults=200&nextPageToken=${token}`
      : route`/rest/api/3/workflow/${workflowId}/projectUsages?maxResults=200`;
    const body = await okJson<{ projects?: { values?: { id?: unknown }[]; nextPageToken?: string } }>(
      await jira('app', path),
      'getWorkflowProjectUsages',
    );
    if ((body.projects?.values ?? []).some((v) => String(v.id) === projectId)) return true;
    token = body.projects?.nextPageToken ?? '';
    if (!token) return false;
  }
  return false;
}

type OurWorkflows = { workflows: NonNullable<BulkWorkflows['workflows']>; statusId: Map<string, string> };

/**
 * The project's own workflows (read:workflow:jira, as the app; the caller is checked as a project admin first).
 *
 * Project-scoped by construction: bulk `POST /rest/api/3/workflows` with `projectAndIssueTypes` = this project
 * x each of its issue types returns the workflows those pairs use (needs admin, so as the app). Defence in depth, every
 * returned workflow must also be this project's: a PROJECT-scoped workflow must name this project id, and a GLOBAL one
 * must list it in its project usages (read:project:jira + read:workflow:jira). Anything else is dropped.
 */
async function projectWorkflows(projectKey: string, project?: ProjectInfo): Promise<OurWorkflows> {
  const info = project ?? (await getProjectInfo(projectKey));
  const pairs = info.issueTypes.slice(0, MAX_ISSUE_TYPE_PAIRS).map((t) => ({ projectId: info.id, issueTypeId: t.id }));
  if (pairs.length === 0) return { workflows: [], statusId: new Map() };
  const body = await okJson<BulkWorkflows>(
    await jiraPost('app', route`/rest/api/3/workflows`, { projectAndIssueTypes: pairs }),
    'getTransitionCatalog',
  );
  const statusId = new Map((body.statuses ?? []).map((s) => [s.statusReference ?? '', s.id ?? '']));
  const workflows: OurWorkflows['workflows'] = [];
  for (const wf of body.workflows ?? []) {
    const scopeType = String(wf.scope?.type ?? '').toUpperCase();
    let ours = false;
    if (scopeType === 'PROJECT') ours = String(wf.scope?.project?.id ?? '') === info.id;
    else if (scopeType === 'GLOBAL' && typeof wf.id === 'string' && wf.id !== '') ours = await workflowUsedBy(wf.id, info.id);
    if (ours) workflows.push(wf);
  }
  return { workflows, statusId };
}

/** The project's workflow transitions with destination status ids (initial "Create" transitions excluded). */
export async function getTransitionCatalog(projectKey: string, project?: ProjectInfo): Promise<TransitionCatalog> {
  const { workflows, statusId } = await projectWorkflows(projectKey, project);
  const out: TransitionCatalog = [];
  const seen = new Set<string>();
  for (const wf of workflows) {
    for (const t of wf.transitions ?? []) {
      if (String(t.type ?? '').toLowerCase() === 'initial' || !t.id || !t.name || !t.toStatusReference) continue;
      const toStatusId = statusId.get(t.toStatusReference) ?? '';
      if (!toStatusId) continue;
      const k = `${t.id}|${toStatusId}|${t.name}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ id: String(t.id), name: t.name, toStatusId: String(toStatusId) });
    }
  }
  return out;
}

/**
 * Every transition of the project's workflows with its validators (one entry per workflow copy), for "does this
 * transition run Rulebook policy check?" (src/domain/enforcement.ts). Same read and scoping as getTransitionCatalog.
 */
export async function getWorkflowTransitions(projectKey: string): Promise<WorkflowTransition[]> {
  const { workflows, statusId } = await projectWorkflows(projectKey);
  const out: WorkflowTransition[] = [];
  for (const wf of workflows) {
    for (const t of wf.transitions ?? []) {
      if (!t.id) continue;
      // the destination status id, resolved as the transition catalog does (the copy's identity with the id)
      const toStatusId = t.toStatusReference ? statusId.get(t.toStatusReference) || undefined : undefined;
      out.push({ id: String(t.id), name: t.name ?? '', ...(toStatusId ? { toStatusId: String(toStatusId) } : {}), validators: Array.isArray(t.validators) ? t.validators : [] });
    }
  }
  return out;
}

/**
 * The service-desk API's answers on its first page that mean "no request types here": not a service desk (404), no
 * Jira Service Management on the site or no service-desk access (400, 401, 403). Request types only add names to the
 * issue-type list (a rule can't name one that isn't there), so their absence never loosens anything (task C3: a likely
 * cause of the outside tester's Try your own failure on a Jira Software site).
 */
const NO_REQUEST_TYPES = new Set([400, 401, 403, 404]);

/** JSM request type names of the project's service desk; [] when there is none (NO_REQUEST_TYPES on the first page). */
export async function getRequestTypeNames(projectKey: string): Promise<string[]> {
  const out: string[] = [];
  let start = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await jira('user', route`/rest/servicedeskapi/servicedesk/projectKey:${projectKey}/requesttype?start=${start}&limit=50`);
    if (page === 0 && NO_REQUEST_TYPES.has(res.status)) {
      if (res.status !== 404) console.warn(`getRequestTypeNames: service desk answered ${res.status}, no request types`);
      return [];
    }
    const body = await okJson<{ values?: { name?: unknown }[]; isLastPage?: boolean }>(res, 'getRequestTypeNames');
    const values = body.values ?? [];
    for (const v of values) if (typeof v.name === 'string' && v.name !== '') out.push(v.name);
    start += values.length;
    if (body.isLastPage !== false || values.length === 0) return out;
  }
  throw truncated('getRequestTypeNames');
}

/** Names a rule may use as `issueTypeOrRequestType`: the project's issue types, then its JSM request types. */
export async function getIssueTypeCatalog(projectKey: string, project?: ProjectInfo): Promise<string[]> {
  const info = project ?? (await getProjectInfo(projectKey));
  const names = [...info.issueTypes.map((t) => t.name), ...(await getRequestTypeNames(projectKey))];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const n of names) {
    if (seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    out.push(n);
  }
  return out;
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

export const MAX_ADMIN_PROJECTS = 50;

/**
 * Projects the caller can administer: `GET /rest/api/3/project/search?action=edit` as the caller ("edit" returns
 * projects where the caller has Administer projects or Administer Jira). One page, at most 50.
 */
export async function getAdminProjects(): Promise<{ key: string; name: string }[]> {
  const body = await okJson<{ values?: { key?: unknown; name?: unknown }[] }>(
    await jira('user', route`/rest/api/3/project/search?action=edit&maxResults=${String(MAX_ADMIN_PROJECTS)}&orderBy=name`),
    'getAdminProjects',
  );
  return (body.values ?? [])
    .filter((p): p is { key: string; name: string } => typeof p.key === 'string' && /^[A-Z][A-Z0-9_]{1,9}$/.test(p.key) && typeof p.name === 'string')
    .map((p) => ({ key: p.key, name: p.name }))
    .slice(0, MAX_ADMIN_PROJECTS);
}

/** Id of a date field with this name (`GET /rest/api/3/field`, as the app), or undefined when there is none or several. */
export async function getDateFieldId(name: string): Promise<string | undefined> {
  const body = await okJson<JiraField[]>(await jira('app', route`/rest/api/3/field`), 'getDateFieldId');
  const hits = (Array.isArray(body) ? body : []).filter(
    (f) => typeof f.id === 'string' && typeof f.name === 'string' && f.name.trim().toLowerCase() === name.trim().toLowerCase() && f.schema?.type === 'date',
  );
  return hits.length === 1 ? hits[0].id : undefined;
}

/** The project's display name, as the caller (`GET /rest/api/3/project/{key}`); the key when it has none. */
export async function getProjectName(projectKey: string): Promise<string> {
  const body = await okJson<{ name?: unknown }>(await jira('user', route`/rest/api/3/project/${projectKey}`), 'getProjectName');
  return typeof body.name === 'string' && body.name.trim() !== '' ? body.name.trim() : projectKey;
}
