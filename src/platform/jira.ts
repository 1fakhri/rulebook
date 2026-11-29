import { route } from '@forge/api';
import { iso, jira, okJson, truncated, type As } from './http';

export type JiraIssue = {
  id: string;
  key: string;
  fields: Record<string, unknown> & {
    reporter?: { accountId?: string; displayName?: string } | null;
    creator?: { accountId?: string; displayName?: string } | null;
  };
};

export type HistoryEntry = {
  to: string;
  toName: string;
  at: string;
  accountId: string;
  displayName: string;
};

const PAGE = 100;
const MAX_PAGES = 20;

/**
 * With `fields`, only those fields are returned; a field that exists on the issue but is empty comes back as
 * null, and a field that doesn't exist on the issue is omitted.
 */
export async function getIssue(key: string, as: As, fields?: string[]): Promise<JiraIssue> {
  const res = await jira(as, fields ? route`/rest/api/3/issue/${key}?fields=${fields.join(',')}` : route`/rest/api/3/issue/${key}`);
  return okJson<JiraIssue>(res, 'getIssue');
}

type ChangelogPage = {
  values?: {
    created: string;
    author?: { accountId?: string; displayName?: string };
    items?: { field?: string; fieldId?: string; to?: string | null; toString?: string | null }[];
  }[];
  total?: number;
  isLast?: boolean;
};

/** Status changes only, oldest first as returned by Jira. */
export async function getTransitionsHistory(key: string): Promise<HistoryEntry[]> {
  const out: HistoryEntry[] = [];
  let startAt = 0;
  let done = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await jira('app', route`/rest/api/3/issue/${key}/changelog?startAt=${startAt}&maxResults=${PAGE}`);
    const body = await okJson<ChangelogPage>(res, 'getTransitionsHistory');
    const values = body.values ?? [];
    for (const h of values) {
      for (const it of h.items ?? []) {
        if (it.fieldId === 'status' || it.field === 'status') {
          out.push({
            to: it.to ?? '',
            toName: it.toString ?? '',
            at: iso(h.created),
            accountId: h.author?.accountId ?? '',
            displayName: h.author?.displayName ?? '',
          });
        }
      }
    }
    startAt += values.length;
    if (values.length === 0 || body.isLast === true || (body.total !== undefined && startAt >= body.total)) {
      done = true;
      break;
    }
  }
  if (!done) throw truncated('getTransitionsHistory');
  return out;
}

/** A 404 (user deleted or not visible) gives [] for that user; other failures throw. */
export async function getUserGroups(accountId: string): Promise<string[]> {
  const res = await jira('app', route`/rest/api/3/user/groups?accountId=${accountId}`);
  if (res.status === 404) return [];
  const body = await okJson<{ name: string }[]>(res, 'getUserGroups');
  return body.map((g) => g.name);
}

/** Id of the JSM "Request Type" custom field (schema vp-origin), or undefined on a site without JSM. */
export async function getRequestTypeFieldId(): Promise<string | undefined> {
  const res = await jira('app', route`/rest/api/3/field`);
  const body = await okJson<{ id: string; schema?: { custom?: string } }[]>(res, 'getRequestTypeFieldId');
  return body.find((f) => f.schema?.custom === 'com.atlassian.servicedesk:vp-origin')?.id;
}

let requestTypeFieldId: Promise<string | undefined> | null = null;
/** getRequestTypeFieldId memoized per process (warm container); a failure clears the memo so the next call retries. */
export function getRequestTypeFieldIdCached(): Promise<string | undefined> {
  if (!requestTypeFieldId) {
    requestTypeFieldId = getRequestTypeFieldId().catch((e) => {
      requestTypeFieldId = null;
      throw e;
    });
  }
  return requestTypeFieldId;
}
/** Test hook. */
export function resetRequestTypeFieldIdCache(): void {
  requestTypeFieldId = null;
}

/** Project key of an issue as stored (`?fields=project`), or '' when missing. */
export async function getIssueProjectKey(key: string, as: As): Promise<string> {
  const res = await jira(as, route`/rest/api/3/issue/${key}?fields=project`);
  const body = await okJson<{ fields?: { project?: { key?: unknown } } }>(res, 'getIssueProjectKey');
  const k = body.fields?.project?.key;
  return typeof k === 'string' ? k : '';
}
