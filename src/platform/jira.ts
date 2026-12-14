import { assumeTrustedRoute, route } from '@forge/api';
import { PlatformError, iso, jira, jiraPost, okJson, request, truncated, type As } from './http';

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

/** Status changes only, oldest first as returned by Jira. As the app by default; check-policy reads as the caller (Task 16j). */
export async function getTransitionsHistory(key: string, as: As = 'app'): Promise<HistoryEntry[]> {
  const out: HistoryEntry[] = [];
  let startAt = 0;
  let done = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await jira(as, route`/rest/api/3/issue/${key}/changelog?startAt=${startAt}&maxResults=${PAGE}`);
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

/**
 * A 404 (user deleted or not visible) gives [] for that user; other failures throw. As the caller (check-policy, Task
 * 16j) Jira also needs the caller's "Browse users and groups" permission: without it the 403 throws.
 */
export async function getUserGroups(accountId: string, as: As = 'app'): Promise<string[]> {
  const res = await jira(as, route`/rest/api/3/user/groups?accountId=${accountId}`);
  if (res.status === 404) return [];
  const body = await okJson<{ name: string }[]>(res, 'getUserGroups');
  return body.map((g) => g.name);
}

/**
 * Id of the JSM "Request Type" custom field (schema vp-origin), or undefined on a site without JSM. The memo below is
 * for the app reads only: a read as the caller (check-policy) is never memoized, so one user's view never serves another.
 */
export async function getRequestTypeFieldId(as: As = 'app'): Promise<string | undefined> {
  const res = await jira(as, route`/rest/api/3/field`);
  const body = await okJson<{ id: string; schema?: { custom?: string } }[]>(res, 'getRequestTypeFieldId');
  return body.find((f) => f.schema?.custom === 'com.atlassian.servicedesk:vp-origin')?.id;
}

let requestTypeFieldId: Promise<string | undefined> | null = null;
/** getRequestTypeFieldId memoized per process (warm container); a failure clears the memo so the next call retries. */
export function getRequestTypeFieldIdCached(): Promise<string | undefined> {
  if (!requestTypeFieldId) {
    requestTypeFieldId = getRequestTypeFieldId('app').catch((e) => {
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

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,9}-\d{1,12}$/;
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
export const MAX_VISIBILITY_KEYS = 100;

/** An issue's type as the caller reads it: the name, and Jira's icon when its URL is on an Atlassian host. */
export type IssueTypeInfo = { name: string; iconUrl?: string };

/**
 * Hosts an image URL from Jira may point at (taste-3 ruling 2; pinned in Task 16j, security S16k-1): this
 * installation's own site (its exact host, from the Forge context's siteUrl) and the avatar hosts: Gravatar and the
 * Atlassian avatar store Gravatar falls back to (where Jira's own uploaded avatars live). Never any other
 * `*.atlassian.net` or `*.jira.com` site. These are hosts Forge's Custom UI CSP already allows in img-src (no new egress,
 * no new permission). Anything else is dropped and the UI draws its own glyph or initials.
 */
const AVATAR_HOSTS = [/^secure\.gravatar\.com$/, /^avatar-management--avatars\.[a-z0-9-]+\.prod\.public\.atl-paas\.net$/];
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/**
 * The installation's site host from a Forge resolver context (`siteUrl`, set by the platform, never the payload), or
 * undefined when there is none or it isn't a plain https origin.
 */
export function siteHostOf(context: unknown): string | undefined {
  const raw = (context as { siteUrl?: unknown } | null | undefined)?.siteUrl;
  if (typeof raw !== 'string' || raw.length > 200) return undefined;
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    if (u.protocol !== 'https:' || u.username || u.password || u.port || !HOST.test(host)) return undefined;
    return host;
  } catch {
    return undefined;
  }
}

/** `v` when it is an https image URL on `siteHost` (this installation's site) or an avatar host; otherwise undefined. */
export function safeImageUrl(v: unknown, siteHost?: string): string | undefined {
  if (typeof v !== 'string' || v.length > 1000) return undefined;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return undefined;
  const host = u.hostname.toLowerCase();
  const onSite = siteHost !== undefined && siteHost !== '' && host === siteHost.toLowerCase();
  return onSite || AVATAR_HOSTS.some((h) => h.test(host)) ? u.toString() : undefined;
}

/**
 * Which of these issue keys the CALLER can view: ONE JQL search as the user (`key in (...)`). Jira answers 200 with the
 * visible issues (and a warning for the others) when at least one is visible, and 400 ("does not exist or you do not
 * have permission") when none is: 400 is "none visible". Any other failure throws (the caller fails closed).
 * Keys that don't look like issue keys are never sent and never visible.
 */
export async function visibleIssueKeys(keys: string[]): Promise<Set<string>> {
  return new Set((await searchVisible(keys, ['key'])).keys());
}

/**
 * The same one search as the caller, asking also for each visible issue's type (taste-3 ruling 2: the issue-type icon
 * next to its key). The visibility answer is visibleIssueKeys' own; a type Jira didn't send is null. An icon is kept only
 * on `siteHost` (this installation's site) or an avatar host (safeImageUrl).
 */
export async function visibleIssues(keys: string[], siteHost?: string): Promise<Map<string, IssueTypeInfo | null>> {
  return searchVisible(keys, ['issuetype'], siteHost);
}

async function searchVisible(keys: string[], fields: string[], siteHost?: string): Promise<Map<string, IssueTypeInfo | null>> {
  const wanted = [...new Set(keys.filter((k) => ISSUE_KEY.test(k)))];
  if (wanted.length === 0) return new Map();
  if (wanted.length > MAX_VISIBILITY_KEYS) throw new PlatformError(0, 'visibleIssueKeys', 'TRUNCATED');
  const asked = new Set(wanted);
  const search = (list: string[]) =>
    jiraPost('user', route`/rest/api/3/search/jql`, {
      // Quoted keys: an unquoted key whose project was deleted or renamed is a JQL syntax-level error on some sites.
      jql: `key in (${list.map((k) => `"${k}"`).join(', ')})`,
      fields,
      maxResults: MAX_VISIBILITY_KEYS,
    });
  let res = await search(wanted);
  if (res.status === 400 && wanted.length > 1) {
    // Jira answers 200 with the visible issues when at least one key resolves, and 400 when none does. Some sites
    // still answer 400 naming a key that no longer exists (deleted project): retry ONCE without the keys it names,
    // so one deleted project doesn't empty the whole page. Fail closed: anything else is "none visible".
    const named = unknownKeysIn(await res.json().catch(() => ({})), asked);
    const rest = wanted.filter((k) => !named.has(k));
    if (named.size === 0 || rest.length === 0) return new Map();
    res = await search(rest);
  }
  if (res.status === 400) return new Map();
  const body = await okJson<{ issues?: { key?: unknown; fields?: { issuetype?: { name?: unknown; iconUrl?: unknown } | null } }[] }>(res, 'visibleIssueKeys');
  const out = new Map<string, IssueTypeInfo | null>();
  for (const i of body.issues ?? []) {
    if (typeof i.key !== 'string' || !asked.has(i.key)) continue;
    const t = i.fields?.issuetype;
    const name = typeof t?.name === 'string' ? t.name.trim().slice(0, 60) : '';
    const iconUrl = safeImageUrl(t?.iconUrl, siteHost);
    out.set(i.key, name ? { name, ...(iconUrl ? { iconUrl } : {}) } : null);
  }
  return out;
}

/** Asked keys that a JQL 400 names in its error messages ("An issue with key 'X-1' does not exist ..."). */
function unknownKeysIn(body: unknown, asked: Set<string>): Set<string> {
  const msgs = (body as { errorMessages?: unknown })?.errorMessages;
  const out = new Set<string>();
  if (!Array.isArray(msgs)) return out;
  for (const m of msgs.slice(0, 50)) {
    if (typeof m !== 'string') continue;
    for (const hit of m.matchAll(/['"]([A-Z][A-Z0-9_]*-\d+)['"]/g)) if (asked.has(hit[1])) out.add(hit[1]);
  }
  return out;
}

/** The caller's display name (`/myself`, as the user). */
export async function getMyDisplayName(): Promise<string> {
  const res = await jira('user', route`/rest/api/3/myself`);
  const body = await okJson<{ displayName?: unknown }>(res, 'getMyDisplayName');
  return typeof body.displayName === 'string' && body.displayName.trim() ? body.displayName.trim() : 'a Jira user';
}

/** Display names of up to 50 accounts, as the caller (`/user/bulk`). Unknown or hidden accounts are simply absent. */
export async function getUserDisplayNames(accountIds: string[]): Promise<Record<string, string>> {
  const users = await getUsers(accountIds);
  return Object.fromEntries(Object.entries(users).map(([id, u]) => [id, u.displayName]));
}

export type UserInfo = { displayName: string; avatarUrl?: string };

/**
 * Display names and avatars of up to 50 accounts, as the caller (the same one `/user/bulk` read; taste-3 ruling 2): the
 * 24 px avatar (48 px when that is all Jira sends), only on `siteHost` (this installation's site) or an avatar host
 * (safeImageUrl).
 */
export async function getUsers(accountIds: string[], siteHost?: string): Promise<Record<string, UserInfo>> {
  const ids = [...new Set(accountIds.filter((a) => ACCOUNT_ID.test(a)))].slice(0, 50);
  if (ids.length === 0) return {};
  const query = ids.map((id) => `accountId=${encodeURIComponent(id)}`).join('&');
  const res = await jira('user', assumeTrustedRoute(`/rest/api/3/user/bulk?maxResults=50&${query}`));
  const body = await okJson<{ values?: { accountId?: unknown; displayName?: unknown; avatarUrls?: Record<string, unknown> }[] }>(res, 'getUserDisplayNames');
  const out: Record<string, UserInfo> = {};
  for (const u of body.values ?? []) {
    if (typeof u.accountId !== 'string' || typeof u.displayName !== 'string') continue;
    const avatarUrl = safeImageUrl(u.avatarUrls?.['24x24'] ?? u.avatarUrls?.['48x48'], siteHost);
    out[u.accountId] = { displayName: u.displayName, ...(avatarUrl ? { avatarUrl } : {}) };
  }
  return out;
}

/** Entity property that marks a comment Rulebook posted for "Request approval". */
export const APPROVAL_REQUEST_PROPERTY = 'rulebook-approval-request';
export type ApprovalRequestMark = { ruleId: string; created: string };

/**
 * The approval requests Rulebook posted on an issue (its newest 50 comments that carry the Rulebook property), read
 * as the app so a comment restricted to a role still counts as a repeat.
 */
export async function recentApprovalRequests(key: string): Promise<ApprovalRequestMark[]> {
  const res = await jira('app', route`/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=50&expand=properties`);
  const body = await okJson<{ comments?: { created?: unknown; properties?: { key?: unknown; value?: unknown }[] }[] }>(res, 'recentApprovalRequests');
  const out: ApprovalRequestMark[] = [];
  for (const c of body.comments ?? []) {
    const p = (c.properties ?? []).find((x) => x.key === APPROVAL_REQUEST_PROPERTY);
    const ruleId = p && p.value && typeof p.value === 'object' ? (p.value as { ruleId?: unknown }).ruleId : undefined;
    if (typeof ruleId === 'string' && typeof c.created === 'string') out.push({ ruleId, created: iso(c.created) });
  }
  return out;
}

/** Posts a plain-text comment AS THE CALLER (no mentions), marked with the Rulebook property for the repeat guard. */
export async function postApprovalRequest(key: string, text: string, ruleId: string): Promise<void> {
  const res = await jiraPost('user', route`/rest/api/3/issue/${key}/comment`, {
    body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
    properties: [{ key: APPROVAL_REQUEST_PROPERTY, value: { ruleId } }],
  });
  if (!res.ok) throw new PlatformError(res.status, 'postApprovalRequest');
}

// ---------------------------------------------------------------------------------------------------------------
// Activation notices (src/triggers/pageUpdated.ts): as the app, because a page event carries no user.

/** Entity property that marks a comment Rulebook posted when a new policy version made a request need action. */
export const NEEDS_ACTION_PROPERTY = 'rulebook-needs-action';
export const NEEDS_ACTION_LABEL = 'rulebook-needs-action';

/** JSM: an internal comment (agents only), never shown to the customer. Ignored on other project types. */
export const INTERNAL_COMMENT_PROPERTY = { key: 'sd.public.comment', value: { internal: true } };

/** The comment body: plain text, internal on service projects, marked with the policy and version it is about. */
export function needsActionCommentBody(text: string, mark: { policyId: string; version: number }) {
  return {
    body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
    properties: [INTERNAL_COMMENT_PROPERTY, { key: NEEDS_ACTION_PROPERTY, value: mark }],
  };
}

/** Posts the needs-action comment AS THE APP (see needsActionCommentBody). */
export async function postNeedsActionComment(key: string, text: string, mark: { policyId: string; version: number }): Promise<void> {
  const res = await jiraPost('app', route`/rest/api/3/issue/${key}/comment`, needsActionCommentBody(text, mark));
  if (!res.ok) throw new PlatformError(res.status, 'postNeedsActionComment');
}

/**
 * Adds one label AS THE APP (an existing label is left as it is), without a second notification on top of the
 * comment's (`notifyUsers=false`). Jira allows that flag only to callers with Administer Jira; when it is refused
 * (403/400), the same edit is sent once more with notifications on.
 */
export async function addIssueLabel(key: string, label: string): Promise<void> {
  const body = { update: { labels: [{ add: label }] } };
  const quiet = await request('app', 'jira', 'PUT', route`/rest/api/3/issue/${key}?notifyUsers=false`, body);
  if (quiet.ok) return;
  if (quiet.status !== 403 && quiet.status !== 400) throw new PlatformError(quiet.status, 'addIssueLabel');
  const res = await request('app', 'jira', 'PUT', route`/rest/api/3/issue/${key}`, body);
  if (!res.ok) throw new PlatformError(res.status, 'addIssueLabel');
}

// ---------------------------------------------------------------------------------------------------------------
// Replay reads (src/queue/replayConsumer.ts): JQL search, approximate count and bulk changelogs, as the app.

export type SearchPage = { issues: JiraIssue[]; nextPageToken?: string };

/** One page (at most 100) of `POST /rest/api/3/search/jql` with exactly these fields. */
export async function searchIssuesPage(jql: string, fields: string[], nextPageToken?: string, as: As = 'app'): Promise<SearchPage> {
  const res = await jiraPost(as, route`/rest/api/3/search/jql`, {
    jql, fields, maxResults: PAGE, ...(nextPageToken ? { nextPageToken } : {}),
  });
  const body = await okJson<{ issues?: JiraIssue[]; nextPageToken?: unknown; isLast?: unknown }>(res, 'searchIssues');
  const token = typeof body.nextPageToken === 'string' && body.nextPageToken && body.isLast !== true ? body.nextPageToken : undefined;
  return { issues: Array.isArray(body.issues) ? body.issues : [], ...(token ? { nextPageToken: token } : {}) };
}

/** `POST /rest/api/3/search/approximate-count`: how many issues the JQL matches (approximate, recent changes may lag). */
export async function countIssues(jql: string, as: As = 'app'): Promise<number> {
  const res = await jiraPost(as, route`/rest/api/3/search/approximate-count`, { jql });
  const body = await okJson<{ count?: unknown }>(res, 'countIssues');
  const n = Number(body.count);
  if (!Number.isFinite(n) || n < 0) throw new PlatformError(0, 'countIssues');
  return n;
}

export type ChangeHistoryEntry = {
  at: string;
  accountId: string;
  displayName: string;
  items: { fieldId: string; from: string | null; fromString: string | null; to: string | null; toString: string | null }[];
};

type BulkChangelogBody = {
  issueChangeLogs?: {
    issueId?: unknown;
    changeHistories?: {
      created?: unknown;
      author?: { accountId?: string; displayName?: string };
      items?: { field?: string; fieldId?: string; from?: string | null; fromString?: string | null; to?: string | null; toString?: string | null }[];
    }[];
  }[];
  nextPageToken?: unknown;
};

/** Jira gives `created` as epoch milliseconds (or seconds) here, and as an ISO string elsewhere. */
function changeTime(v: unknown): string {
  if (typeof v === 'number') return iso(v < 1e11 ? v * 1000 : v);
  if (typeof v === 'string' && /^\d+$/.test(v)) return changeTime(Number(v));
  return iso(v);
}

export const MAX_BULK_CHANGELOG_ISSUES = 1000;
const MAX_CHANGELOG_PAGES = 50;

/**
 * `POST /rest/api/3/changelog/bulkfetch` for up to 1000 issue ids: their change histories by issue id (oldest first),
 * limited to `fieldIds` when there are at most 10 of them. Truncation at the page cap throws.
 */
export async function bulkChangelogs(issueIds: string[], fieldIds: string[]): Promise<Map<string, ChangeHistoryEntry[]>> {
  if (issueIds.length > MAX_BULK_CHANGELOG_ISSUES) throw new PlatformError(0, 'bulkChangelogs', 'TRUNCATED');
  const out = new Map<string, ChangeHistoryEntry[]>(issueIds.map((id) => [id, []]));
  if (issueIds.length === 0) return out;
  const filter = fieldIds.length > 0 && fieldIds.length <= 10 ? { fieldIds } : {};
  let token: string | undefined;
  for (let page = 0; page < MAX_CHANGELOG_PAGES; page++) {
    const res = await jiraPost('app', route`/rest/api/3/changelog/bulkfetch`, {
      issueIdsOrKeys: issueIds, maxResults: 1000, ...filter, ...(token ? { nextPageToken: token } : {}),
    });
    const body = await okJson<BulkChangelogBody>(res, 'bulkChangelogs');
    for (const log of body.issueChangeLogs ?? []) {
      const id = String(log.issueId ?? '');
      const list = out.get(id);
      if (!list) continue;
      for (const h of log.changeHistories ?? []) {
        list.push({
          at: changeTime(h.created),
          accountId: h.author?.accountId ?? '',
          displayName: h.author?.displayName ?? '',
          items: (h.items ?? []).map((it) => ({
            fieldId: it.fieldId ?? it.field ?? '',
            from: it.from ?? null,
            fromString: it.fromString ?? null,
            to: it.to ?? null,
            toString: it.toString ?? null,
          })),
        });
      }
    }
    token = typeof body.nextPageToken === 'string' && body.nextPageToken ? body.nextPageToken : undefined;
    if (!token) {
      for (const list of out.values()) list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      return out;
    }
  }
  throw truncated('bulkChangelogs');
}
