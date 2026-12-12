import { approverIdsOf, itemFromIssue, replayRules, summarize, type BuiltItem, type ChangeHistory, type FieldSpec } from '../domain/replay';
import type { Rule } from '../domain/rules';
import type { Sentence } from '../domain/sentences';
import type { SearchPage } from '../platform/jira';
import type { JsmApprovals } from '../platform/jsm';
import type { ReplayFailure, ReplayRowView } from '../resolvers/replayTypes';
import type { NotPreviewed, PlanSentence } from '../rules/replayPlan';
import type { Repo } from '../store/repo';

/**
 * The replay's async consumer (manifest `consumer` on queue `rulebook-replay`, function timeout 900 s).
 *
 * startReplay (src/resolvers/replay.ts) stores what to compare in the replay row (`input`) and pushes one event
 * `{replayId}`. This reads the window's issues AS THE APP (no user token in an async event; ruling R3) in chunks of 100:
 * one JQL search page, one bulk changelog read for the page, JSM approvals only on service desk projects, approvers'
 * groups once per run (R4). After each chunk it writes progress. A chunk that fails is recorded (its keys and a plain
 * reason) and the replay carries on; the result is marked partial. Jira's 429 is retried with backoff.
 *
 * Time: the run checks its budget (780 s of the 900 s timeout) before each chunk and each request, and when it is spent
 * finishes done and partial with "Stopped after <n> of <total> requests (time limit)."
 *
 * Never throws: an unexpected error fails the replay (status failed, plain reason), so the platform never redelivers a
 * half-done run. A run first claims the replay (claimReplay: queued, or running but silent for 16 minutes), so a
 * redelivered event never restarts a live run; a finished replay is left alone.
 */

export const REPLAY_QUEUE = 'rulebook-replay';
export const REPLAY_CHUNK = 100;
export const MAX_REPLAY_ISSUES = 1000;
/** Open requests count when created in the last 90 days (ruling R1 as amended in fix round 1). */
export const OPEN_DAYS = 90;
/** The consumer stops reading at this point (the function timeout is 900 s) and finishes with a partial result. */
export const TIME_BUDGET_MS = 780_000;
/** A queued or running replay not updated for this long is stale: reported failed, and a redelivery may claim it. */
export const STALE_MS = 16 * 60_000;
export const TIME_LIMIT_REASON = (n: number, total: number) => `Stopped after ${n} of ${total} requests (time limit).`;
export const REQUEST_TYPE_UNREADABLE = "Couldn't read the request type field; type-scoped rules weren't previewed.";
export const OLDER_OPEN_NOTE = "Open requests created more than 90 days ago aren't previewed.";

export type ReplayInput = {
  v: 1;
  projectKey: string;
  jql: string;
  /** What the window count said when the replay started (for progress). */
  expected: number;
  windowDays: number;
  windowStart: string;
  windowEnd: string;
  /** Open requests created before this aren't previewed. */
  openSince: string;
  /** Plain notes for the result (older open requests skipped). */
  notes: string[];
  oldRules: Rule[];
  newRules: Rule[];
  fields: FieldSpec[];
  requestDateFieldId?: string;
  sentences: PlanSentence[];
  notPreviewed: NotPreviewed[];
  /**
   * The previewed text itself, in page order (Task 14: "Stage change" stages exactly this text; the page must be
   * published with the same sentences). Absent on replays started before Task 14, which can't be staged.
   */
  draftSentences?: Sentence[];
};

export type StoredReplayResult = {
  rows: ReplayRowView[];
  failed: ReplayFailure[];
  partial: boolean;
  processed: number;
  elapsedMs: number;
  error?: string;
  /**
   * Open requests the edit would newly stop, over ALL rows (hidden or not), computed once when the run finishes. It is
   * THE figure of "open requests affected": getReplay, stageChange (so the staging, the Flag, the byline and the active
   * line) all read it (UI gate 2 C-B1a). Absent on replays stored before it: storedOpenAffected derives it the same way.
   */
  openAffected?: string[];
};

/** The stored "open requests affected" of a run (see StoredReplayResult.openAffected). */
export function storedOpenAffected(result: Partial<StoredReplayResult> | undefined): string[] {
  if (Array.isArray(result?.openAffected)) return result.openAffected.filter((k): k is string => typeof k === 'string');
  return summarize(Array.isArray(result?.rows) ? result.rows : []).openAffected;
}

export type ConsumerDeps = {
  repo: Repo;
  prepare?: () => Promise<void>;
  searchPage(jql: string, fields: string[], nextPageToken?: string): Promise<SearchPage>;
  bulkChangelogs(issueIds: string[], fieldIds: string[]): Promise<Map<string, ChangeHistory[]>>;
  getApprovals(key: string): Promise<JsmApprovals>;
  getUserGroups(accountId: string): Promise<string[]>;
  getRequestTypeFieldId(): Promise<string | undefined>;
  now(): Date;
  sleep(ms: number): Promise<void>;
  /** Test hook: the time budget (default TIME_BUDGET_MS). */
  budgetMs?: number;
};

const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,9}$/;
const STATUS_ID = /^\d{1,18}$/;
const jqlDate = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, '/');

function checked(projectKey: string, statusIds: string[]): void {
  if (!PROJECT_KEY.test(projectKey)) throw new Error('bad project key');
  if (statusIds.length === 0 || !statusIds.every((s) => STATUS_ID.test(s))) throw new Error('bad status id');
}
const dayBefore = (iso: string) => jqlDate(new Date(Date.parse(iso) - 86_400_000));
const pastClause = (statusIds: string[], windowStart: string) =>
  statusIds.map((s) => `status CHANGED TO ${s} AFTER "${dayBefore(windowStart)}"`).join(' OR ');
const openClause = (statusIds: string[], openSince: string) =>
  `statusCategory != Done AND status NOT IN (${statusIds.join(', ')}) AND created >= "${dayBefore(openSince)}"`;

/**
 * Past requests (ruling R1): issues of the project that entered a governed status since the window start. The JQL date
 * is a day early (JQL dates are in the reader's time zone); the consumer keeps only requests whose row date is in the
 * window (itemFromIssue: the Request date when the issue has one, else the FIRST governed transition, in the exact
 * window). A request is paid on or after its Request date, so this search holds every request requested in the window.
 */
export function pastJql(projectKey: string, statusIds: string[], windowStart: string): string {
  checked(projectKey, statusIds);
  return `project = "${projectKey}" AND (${pastClause(statusIds, windowStart)})`;
}

/** Open requests (R1 as amended): not Done, not in a governed status, created since `openSince` (a day early). */
export function openJql(projectKey: string, statusIds: string[], openSince: string): string {
  checked(projectKey, statusIds);
  return `project = "${projectKey}" AND ${openClause(statusIds, openSince)}`;
}

/** Open requests created before `openSince`: counted only to say they were skipped. */
export function olderOpenJql(projectKey: string, statusIds: string[], openSince: string): string {
  checked(projectKey, statusIds);
  return `project = "${projectKey}" AND statusCategory != Done AND status NOT IN (${statusIds.join(', ')}) AND created < "${jqlDate(new Date(openSince))}"`;
}

/** What the consumer reads: past and open requests in one search. */
export function windowJql(projectKey: string, statusIds: string[], windowStart: string, openSince: string): string {
  checked(projectKey, statusIds);
  return `project = "${projectKey}" AND (${pastClause(statusIds, windowStart)} OR (${openClause(statusIds, openSince)})) ORDER BY created ASC`;
}

const statusOf = (e: unknown): number | undefined => {
  const s = (e as { status?: unknown } | null)?.status;
  return typeof s === 'number' ? s : undefined;
};
const isRateLimited = (e: unknown) =>
  statusOf(e) === 429 || ['TooManyRequestsError', 'RateLimitError'].includes((e as { name?: string } | null)?.name ?? '');

/** fn, retried on Jira's 429 (rate limit) after 1 s, 2 s, 4 s; any other error throws at once. */
export async function withBackoff<T>(fn: () => Promise<T>, sleep: (ms: number) => Promise<void>, tries = 4): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!isRateLimited(e) || i >= tries - 1) throw e;
      await sleep(1000 * 2 ** i);
    }
  }
}

/** A plain reason for a chunk (or the whole replay) Rulebook couldn't read. */
export function plainReason(e: unknown): string {
  const status = statusOf(e);
  if ((e as { code?: unknown } | null)?.code === 'TRUNCATED') return 'These requests have more history than Rulebook reads.';
  if (isRateLimited(e)) return 'Jira asked Rulebook to slow down, so these requests were not read.';
  if (status === 401 || status === 403) return `Rulebook isn't allowed to read these requests (HTTP ${status}).`;
  if (status !== undefined && status > 0) return `Jira didn't answer for these requests (HTTP ${status}).`;
  return "Rulebook couldn't read these requests from Jira.";
}

function parseInput(raw: unknown): ReplayInput | null {
  const i = raw as Partial<ReplayInput> | null;
  if (!i || i.v !== 1 || typeof i.jql !== 'string' || !Array.isArray(i.oldRules) || !Array.isArray(i.newRules) || !Array.isArray(i.fields)) return null;
  return i as ReplayInput;
}

const pct = (done: number, expected: number) => Math.min(99, Math.round((done / Math.max(expected, done, 1)) * 100));

/** Thrown inside a chunk when the time budget is spent: the chunk is not counted, the run finishes partial. */
class OutOfTime extends Error {
  constructor() {
    super('replay time budget spent');
    this.name = 'OutOfTime';
  }
}

export async function runReplay(replayId: string, deps: ConsumerDeps): Promise<void> {
  const started = deps.now().getTime();
  const elapsed = () => deps.now().getTime() - started;
  const budget = deps.budgetMs ?? TIME_BUDGET_MS;
  const outOfTime = () => elapsed() >= budget;
  try {
    await deps.prepare?.();
    const replay = await deps.repo.getReplay(replayId);
    if (!replay || replay.status === 'done' || replay.status === 'failed') return;
    const input = parseInput(replay.input);
    if (!input) {
      const result: StoredReplayResult = { rows: [], failed: [], partial: false, processed: 0, elapsedMs: 0, error: "Rulebook couldn't read what to preview. Start the preview again." };
      await deps.repo.updateReplay(replayId, { status: 'failed', result });
      return;
    }
    // One run per replay: a redelivered event only takes over a run that has gone stale.
    if (!(await deps.repo.claimReplay(replayId, new Date(started - STALE_MS).toISOString()))) return;

    const rows: ReplayRowView[] = [];
    const failed: ReplayFailure[] = [];
    let partial = false;
    let oldRules = input.oldRules;
    let newRules = input.newRules;
    let requestTypeFieldId: string | undefined;
    if ([...newRules, ...oldRules].some((r) => r.scope.issueTypeOrRequestType)) {
      try {
        requestTypeFieldId = await withBackoff(() => deps.getRequestTypeFieldId(), deps.sleep);
      } catch {
        // Without it a request-type scope can't be matched: leave those rules out of both sides rather than guess.
        oldRules = oldRules.filter((r) => !r.scope.issueTypeOrRequestType);
        newRules = newRules.filter((r) => !r.scope.issueTypeOrRequestType);
        failed.push({ keys: [], reason: REQUEST_TYPE_UNREADABLE });
        partial = true;
      }
    }
    const rules = [...newRules, ...oldRules];
    const typed = rules.some((r) => r.scope.issueTypeOrRequestType);
    const fieldIds = input.fields.map((f) => f.id);
    const searchFields = [
      ...new Set(['status', 'project', 'issuetype', 'reporter', 'creator', 'created', ...fieldIds,
        ...(input.requestDateFieldId ? [input.requestDateFieldId] : []), ...(requestTypeFieldId ? [requestTypeFieldId] : [])]),
    ];
    // The issue type is read as of the transition too when a rule is limited to one.
    const changelogFields = [...new Set(['status', ...fieldIds, ...(typed ? ['issuetype'] : [])])];
    const groups = new Map<string, string[]>();
    const now = deps.now().toISOString();
    const window = { start: input.windowStart, end: input.windowEnd };

    const chunk = async (issues: SearchPage['issues']): Promise<ReplayRowView[]> => {
      const logs = await withBackoff(() => deps.bulkChangelogs(issues.map((i) => i.id), changelogFields), deps.sleep);
      const datas = [];
      for (const issue of issues) {
        if (outOfTime()) throw new OutOfTime();
        const project = issue.fields.project as { projectTypeKey?: unknown } | undefined;
        const jsm = project?.projectTypeKey === 'service_desk'
          ? await withBackoff(() => deps.getApprovals(issue.key), deps.sleep)
          : { present: false, entries: [] };
        const status = issue.fields.status as { statusCategory?: { key?: unknown } } | undefined;
        datas.push({ issue, changelog: logs.get(issue.id) ?? [], jsm, done: status?.statusCategory?.key === 'done' });
      }
      for (const d of datas) {
        for (const id of approverIdsOf(d)) {
          if (!groups.has(id)) groups.set(id, await withBackoff(() => deps.getUserGroups(id), deps.sleep));
        }
      }
      const groupsByUser = Object.fromEntries(groups);
      const items = datas
        .map((d) => itemFromIssue(d, {
          rules, fields: input.fields, groupsByUser, window, now, openSince: input.openSince, requestTypeFieldId, requestDateFieldId: input.requestDateFieldId,
        }))
        .filter((i): i is BuiltItem => i !== null);
      const details = new Map(items.map((i) => [i.key, i.details]));
      return replayRules(oldRules, newRules, items).perItem.map((row) => ({ ...details.get(row.key)!, ...row }));
    };

    let processed = 0;
    let token: string | undefined;
    const stopForTime = () => {
      failed.push({ keys: [], reason: TIME_LIMIT_REASON(processed, input.expected) });
      partial = true;
    };
    for (;;) {
      if (outOfTime()) {
        stopForTime();
        break;
      }
      let page: SearchPage;
      try {
        page = await withBackoff(() => deps.searchPage(input.jql, searchFields, token), deps.sleep);
      } catch (e) {
        if (processed === 0) throw e;
        failed.push({ keys: [], reason: `Rulebook stopped after ${processed} requests: ${plainReason(e)}` });
        partial = true;
        break;
      }
      if (page.issues.length === 0) break;
      try {
        rows.push(...(await chunk(page.issues)));
      } catch (e) {
        if (e instanceof OutOfTime) {
          stopForTime();
          break;
        }
        failed.push({ keys: page.issues.map((i) => i.key), reason: plainReason(e) });
        partial = true;
      }
      processed += page.issues.length;
      await deps.repo.updateReplay(replayId, { progress: pct(processed, input.expected) }).catch(() => {}); // progress is best-effort
      token = page.nextPageToken;
      if (!token) break;
      if (processed >= 2 * MAX_REPLAY_ISSUES) {
        failed.push({ keys: [], reason: 'More than 2,000 requests matched; only the first 2,000 were previewed.' });
        partial = true;
        break;
      }
    }
    const result: StoredReplayResult = { rows, failed, partial, processed, elapsedMs: elapsed(), openAffected: summarize(rows).openAffected };
    await deps.repo.updateReplay(replayId, { status: 'done', progress: 100, result });
  } catch (e) {
    console.error(`replay ${replayId} failed (${e instanceof Error ? e.name : 'UnknownError'})`);
    const result: StoredReplayResult = { rows: [], failed: [], partial: false, processed: 0, elapsedMs: elapsed(), error: plainReason(e) };
    await deps.repo.updateReplay(replayId, { status: 'failed', result }).catch(() => {});
  }
}
