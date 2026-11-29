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

export async function getIssue(key: string, as: As): Promise<JiraIssue> {
  const res = await jira(as, route`/rest/api/3/issue/${key}`);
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

export async function getUserGroups(accountId: string): Promise<string[]> {
  const res = await jira('app', route`/rest/api/3/user/groups?accountId=${accountId}`);
  const body = await okJson<{ name: string }[]>(res, 'getUserGroups');
  return body.map((g) => g.name);
}

/**
 * Ids of the transitions currently available on the issue (as the app) that lead into `toStatusId`.
 * Used by the validator when its payload carries only from/to status ids and no transition id.
 */
export async function getTransitionIdsTo(key: string, toStatusId: string): Promise<string[]> {
  const res = await jira('app', route`/rest/api/3/issue/${key}/transitions`);
  const body = await okJson<{ transitions?: { id?: string | number; to?: { id?: string | number } }[] }>(res, 'getTransitionIdsTo');
  return (body.transitions ?? [])
    .filter((t) => t.id !== undefined && t.to?.id !== undefined && String(t.to.id) === toStatusId)
    .map((t) => String(t.id));
}
