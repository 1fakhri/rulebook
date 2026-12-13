import { queueErrorText } from '../queue/queueError';
import { ruleWordsOf, seeIssues } from './home';
import type { IssueTypeInfo } from '../platform/jira';
import { createHash } from 'node:crypto';
import { fieldsUsed, summarize } from '../domain/replay';
import type { Rule } from '../domain/rules';
import { MAX_BODY_BYTES, PolicyTooLargeError, splitSentences, textKey, type Sentence } from '../domain/sentences';
import type { PageStorage } from '../platform/confluence';
import { PlatformError } from '../platform/http';
import {
  MAX_REPLAY_ISSUES, OLDER_OPEN_NOTE, OPEN_DAYS, STALE_MS, olderOpenJql, openJql, pastJql, storedOpenAffected, windowJql, type ReplayInput,
  type StoredReplayResult,
} from '../queue/replayConsumer';
import { readPage, type Input } from '../rovo/actions';
import { planReplayRules } from '../rules/replayPlan';
import { AuthzError, callerFrom, isConsentError } from '../security/authz';
import { REFUSED, charged } from '../security/limits';
import { DEFAULT_REPLAY_RETENTION_DAYS, newId, type Replay } from '../store/repo';
import { EditorInputError, asSentences, nextVersionOf, ownedPolicy, stripMeta, type EditorDeps } from './editor';
import type { ReplayFailure, ReplayRowView, ReplayRuleWords, ReplayView, StartReplayResult } from './replayTypes';

/**
 * Replay resolvers (Task 12): "before publishing this edit, which of last month's real requests would it have
 * blocked, judged as they were at the time, and which open ones would now need action?"
 *
 * startReplay: caller from the context; page editor + admin of the policy's linked project (ownedPolicy); the text
 * (the page draft, the published page, or proposedText) and the rule diff (ruling R2, src/rules/replayPlan.ts); the
 * reuse of the caller's identical recent preview (free); then one 'read' point, never refunded, reserved BEFORE the
 * catalog and count reads as the app (a window refused over 1,000, NARROW_WINDOW or TOO_MANY_OPEN, is decided there and
 * costs that point); then guarded('replay') around storing the replay and pushing one queue event, refunded only when
 * the queue refuses the push (security gate 2 L7, corrected ruling).
 *
 * getReplay: only the replay's creator (R3), while they can still view the policy page, for 14 days; a run silent for
 * 16 minutes reads as failed; rows filtered at read time to the issues the caller can view, one JQL
 * check (as the caller) per 50 keys; the counts are recomputed over the rows shown.
 */

export type ReplayDeps = EditorDeps & {
  /** The page's current draft (`get-draft=true`), as the caller. */
  getDraftPage(pageId: string): Promise<PageStorage>;
  /** Approximate number of issues the JQL matches, as the app. */
  countIssues(jql: string): Promise<number>;
  /** Id of the date field named like this, if any (ruling R1: "Request date"). */
  getDateFieldId(name: string): Promise<string | undefined>;
  /** Pushes `{replayId}` to the replay queue. */
  pushReplay(replayId: string): Promise<void>;
  /** Which of these keys (at most 100) the caller can view. */
  visibleIssueKeys(keys: string[]): Promise<Set<string>>;
  /** The same search with each visible issue's type (taste-3 ruling 2), when wired: used instead, never as well. */
  visibleIssues?(keys: string[]): Promise<Map<string, IssueTypeInfo | null>>;
};

export const NARROW_WINDOW = 'Narrow the window (limit 1,000 requests).';
export const TOO_MANY_OPEN = 'Too many open requests to preview (limit 1,000).';
export const PREVIEW_STALE = 'The preview took too long and stopped. Try a shorter window.';
export const PREVIEW_EXPIRED = 'This preview has expired. Run it again.';
export const PROPOSED_TOO_LONG = 'This text is too long to preview (limit 60 KB and 200 sentences).';
export const START_FAILED = "Rulebook couldn't start the preview just now. Try again in a moment.";
export const NOTHING_TO_PREVIEW = 'There are no rules to preview yet: draft and approve rules for this policy first.';
export const BAD_WINDOW = 'Choose a window between 1 and 90 days.';
export const DEFAULT_WINDOW_DAYS = 30;
export const MAX_WINDOW_DAYS = 90;
export const REQUEST_DATE_FIELD = 'Request date';
export const VISIBILITY_BATCH = 50;
const VISIBILITY_CONCURRENCY = 4;
const REPLAY_ID = /^[A-Za-z0-9-]{1,64}$/;

function windowDaysOf(input: Input): number {
  const raw = input?.windowDays;
  if (raw === undefined || raw === null) return DEFAULT_WINDOW_DAYS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_WINDOW_DAYS) throw new EditorInputError(BAD_WINDOW);
  return n;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** proposedText as sentences, or a refusal: it is never truncated. */
function proposedSentences(raw: unknown): Sentence[] {
  if (typeof raw !== 'string') throw new EditorInputError('Give the proposed policy text.');
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) throw new EditorInputError(PROPOSED_TOO_LONG);
  try {
    return splitSentences(esc(raw));
  } catch (e) {
    if (e instanceof PolicyTooLargeError) throw new EditorInputError(PROPOSED_TOO_LONG);
    throw e;
  }
}

/** The page's draft as the caller; a page without a readable draft falls back to the published page. */
async function draftSentences(deps: ReplayDeps, pageId: string): Promise<Sentence[]> {
  try {
    const page = await deps.getDraftPage(pageId);
    return splitSentences(page.body?.storage?.value ?? '');
  } catch (e) {
    if (e instanceof PolicyTooLargeError) throw new EditorInputError(PROPOSED_TOO_LONG);
    if (!(e instanceof PlatformError && [400, 403, 404].includes(e.status))) throw e;
  }
  return (await readPage(deps, pageId)).sentences;
}

/** Hash of rule contents (ids, policy, version and status left out): "the same rules". */
export const ruleHash = (rules: Rule[]) =>
  createHash('sha256')
    .update(JSON.stringify(rules.map(({ id: _id, policyId: _p, version: _v, status: _s, ...r }) => r)))
    .digest('hex');

/** Done replays are reused this long after their last write; a queued or running one while it isn't stale. */
export const REUSE_DONE_MS = 15 * 60_000;

/**
 * What was previewed: the page, its text (textKey: the same definition staging and activation use, so a reused preview
 * always stages a text that can activate; security gate 2 §7), the rules in force and the window.
 */
export function replayInputHash(pageId: string, windowDays: number, sentences: Sentence[], active: Rule[]): string {
  const text = textKey(sentences);
  return createHash('sha256').update(JSON.stringify({ pageId, windowDays, text, rules: ruleHash(active) })).digest('hex');
}

function reusedResult(prior: Replay, now: number): StartReplayResult | null {
  const last = Date.parse(prior.updatedAt ?? prior.createdAt);
  const live = (prior.status === 'queued' || prior.status === 'running') && last >= now - STALE_MS;
  const fresh = prior.status === 'done' && last >= now - REUSE_DONE_MS;
  const i = prior.input as Partial<ReplayInput> | undefined;
  if (!(live || fresh) || !i || typeof i.windowDays !== 'number') return null;
  // A replay from before Task 14 can't be staged (no previewed text): start a new one instead of reusing it.
  if (!Array.isArray(i.draftSentences)) return null;
  return {
    replayId: prior.id, windowDays: i.windowDays, windowStart: prior.windowStart, windowEnd: prior.windowEnd,
    sentences: i.sentences ?? [], notPreviewed: i.notPreviewed ?? [], notes: i.notes ?? [], reused: true,
  };
}

export async function startReplay(input: Input, context: unknown, deps: ReplayDeps): Promise<StartReplayResult> {
  callerFrom(context as Record<string, any>);
  const windowDays = windowDaysOf(input);
  const proposed = input?.proposedText !== undefined ? proposedSentences(input.proposedText) : undefined;
  const o = await ownedPolicy(input, context, deps); // page editor, then admin of the linked project

  const sentences = proposed ?? (input?.draft === true ? await draftSentences(deps, o.pageId) : (await readPage(deps, o.pageId)).sentences);
  const active = (await deps.repo.listRules(o.policy.id, 'active')).map(stripMeta);
  const activeVersion = active.length ? Math.max(...active.map((r) => r.version)) : null;

  // Reuse: the caller's identical recent replay (same page, same text, same rules in force, same window) is returned
  // as it is, before any count, limiter point or push. Running and fresh, or done within REUSE_DONE_MS.
  const inputHash = replayInputHash(o.pageId, windowDays, sentences, active);
  const prior = await deps.repo.latestReplayFor(o.caller.accountId, inputHash);
  const reused = prior ? reusedResult(prior, deps.now().getTime()) : null;
  if (reused) return reused;
  const base = activeVersion ? asSentences((await deps.repo.getVersion(o.policy.id, activeVersion))?.sentences ?? []) : [];
  const projectKey = o.policy.projectKey;
  const replayId = newId();
  // Security gate 2 L7 (corrected ruling): the catalog and count reads (as the app) are paid for by a 'read' point
  // reserved before them and never refunded, so a refused window can't be retried for free. NARROW_WINDOW and
  // TOO_MANY_OPEN are decided there, before any 'replay' point is taken.
  const prepared = await charged(deps.guarded, { user: o.caller.accountId }, 'read', async () => {
    const [fields, transitions, issueTypes, groups] = await Promise.all([
      deps.getFields(), deps.getTransitions(projectKey), deps.getIssueTypes(projectKey), deps.getGroups(),
    ]);
    const plan = planReplayRules(active, base, sentences, { fields, transitions, issueTypes, groups }, {
      policyId: o.policy.id, version: nextVersionOf(o.latest, activeVersion), projectKey,
    });
    if (plan.oldRules.length === 0 && plan.newRules.length === 0) throw new EditorInputError(NOTHING_TO_PREVIEW);

    // Past and open requests, each counted before anything is stored or pushed.
    const end = deps.now();
    const windowEnd = end.toISOString();
    const windowStart = new Date(end.getTime() - windowDays * 86_400_000).toISOString();
    const openSince = new Date(end.getTime() - OPEN_DAYS * 86_400_000).toISOString();
    const statuses = [...new Set([...plan.oldRules, ...plan.newRules].map((r) => r.scope.toStatusId))];
    const past = await deps.countIssues(pastJql(projectKey, statuses, windowStart));
    if (past > MAX_REPLAY_ISSUES) throw new EditorInputError(NARROW_WINDOW, 'NARROW_WINDOW');
    const open = await deps.countIssues(openJql(projectKey, statuses, openSince));
    if (open > MAX_REPLAY_ISSUES) throw new EditorInputError(TOO_MANY_OPEN, 'TOO_MANY_OPEN');
    // Only say older open requests were skipped when there are some (one cheap count; best-effort).
    const older = await deps.countIssues(olderOpenJql(projectKey, statuses, openSince)).catch(() => 0);
    const notes = older > 0 ? [OLDER_OPEN_NOTE] : [];
    const expected = past + open;
    const jql = windowJql(projectKey, statuses, windowStart, openSince);
    const requestDateFieldId = await deps.getDateFieldId(REQUEST_DATE_FIELD).catch(() => undefined);
    const replayInput: ReplayInput = {
      v: 1, projectKey, jql, expected, windowDays, windowStart, windowEnd, openSince, notes,
      oldRules: plan.oldRules, newRules: plan.newRules,
      fields: fieldsUsed([...plan.newRules, ...plan.oldRules], fields),
      ...(requestDateFieldId ? { requestDateFieldId } : {}),
      sentences: plan.sentences, notPreviewed: plan.notPreviewed,
      draftSentences: sentences.map((x) => ({ id: x.id, index: x.index, text: x.text })),
    };
    return { plan, replayInput, windowStart, windowEnd, notes };
  });
  const { plan, replayInput, windowStart, windowEnd, notes } = prepared;

  // The 'replay' point (the costly step is the consumer run) is reserved before storing and pushing; a push the queue
  // refuses is refunded (the run never started).
  const started = await deps.guarded<string>({ user: o.caller.accountId }, 'replay', async () => {
    await deps.repo.purgeReplays().catch(() => 0);
    await deps.repo.createReplay({
      id: replayId, policyId: o.policy.id, fromVersion: activeVersion ?? 0, draftHash: ruleHash(plan.newRules),
      windowStart, windowEnd, createdBy: o.caller.accountId, input: replayInput, inputHash,
    });
    try {
      await deps.pushReplay(replayId);
    } catch (e) {
      console.error(`replay push refused (${queueErrorText(e)})`);
      await deps.repo.updateReplay(replayId, { status: 'failed', result: { rows: [], failed: [], partial: false, processed: 0, elapsedMs: 0, error: START_FAILED } }).catch(() => {});
      return REFUSED;
    }
    return replayId;
  });
  if (started === REFUSED) throw new EditorInputError(START_FAILED);
  return { replayId, windowDays, windowStart, windowEnd, sentences: plan.sentences, notPreviewed: plan.notPreviewed, notes };
}

/** The keys the caller can view: one check per 50 keys, a few at a time. A failing check hides its keys (fail closed). */
async function visibleOf(deps: ReplayDeps, keys: string[]): Promise<Map<string, IssueTypeInfo | null>> {
  const unique = [...new Set(keys)];
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += VISIBILITY_BATCH) batches.push(unique.slice(i, i + VISIBILITY_BATCH));
  const out = new Map<string, IssueTypeInfo | null>();
  for (let i = 0; i < batches.length; i += VISIBILITY_CONCURRENCY) {
    const answers = await Promise.all(batches.slice(i, i + VISIBILITY_CONCURRENCY).map((b) => seeIssues(deps, b)));
    for (const seen of answers) for (const [k, t] of seen) out.set(k, t);
  }
  return out;
}

export async function getReplay(input: Input, context: unknown, deps: ReplayDeps): Promise<ReplayView> {
  const caller = callerFrom(context as Record<string, any>);
  const replayId = input?.replayId;
  if (typeof replayId !== 'string' || !REPLAY_ID.test(replayId)) throw new AuthzError();
  await deps.prepare?.();
  const replay = await deps.repo.getReplay(replayId);
  if (!replay || !replay.createdBy || replay.createdBy !== caller.accountId) throw new AuthzError();
  // The stored sentences quote the page: the creator must still be able to view it.
  const policy = await deps.repo.getPolicy(replay.policyId);
  if (!policy || !(await deps.canViewPage(policy.pageId).catch(() => false))) throw new AuthzError();
  const now = deps.now().getTime();
  if (Date.parse(replay.createdAt) < now - DEFAULT_REPLAY_RETENTION_DAYS * 86_400_000) throw new EditorInputError(PREVIEW_EXPIRED, 'PREVIEW_EXPIRED');
  const stored = (replay.input ?? {}) as Partial<ReplayInput>;
  const view: ReplayView = {
    replayId,
    status: replay.status,
    progress: replay.progress,
    windowStart: replay.windowStart,
    windowEnd: replay.windowEnd,
    sentences: stored.sentences ?? [],
    notPreviewed: stored.notPreviewed ?? [],
    notes: stored.notes ?? [],
  };
  // A run that stopped writing (killed at the function timeout, or never picked up) is reported failed; not mutated.
  if ((replay.status === 'queued' || replay.status === 'running') && Date.parse(replay.updatedAt ?? replay.createdAt) < now - STALE_MS) {
    return { ...view, status: 'failed', error: PREVIEW_STALE };
  }
  const result = replay.result as StoredReplayResult | undefined;
  if (!result || (replay.status !== 'done' && replay.status !== 'failed')) return view;
  if (result.error) view.error = result.error;
  const rows: ReplayRowView[] = Array.isArray(result.rows) ? result.rows : [];
  const failedIn: ReplayFailure[] = Array.isArray(result.failed) ? result.failed : [];
  if (replay.status === 'failed' && rows.length === 0 && failedIn.length === 0) return view;
  const visible = await visibleOf(deps, [...rows.map((r) => r.key), ...failedIn.flatMap((f) => f.keys)]);
  // the issue-type icon comes from the caller's own visibility search, never from the stored rows (taste-3 ruling 2)
  const shown = rows.filter((r) => visible.has(r.key)).map((r) => {
    const issueType = visible.get(r.key);
    return issueType ? { ...r, issueType } : r;
  });
  // Each chunk keeps its own "some keys hidden" mark before empty chunks are dropped (no index shift).
  const chunks = failedIn.map((f) => {
    const keys = f.keys.filter((k) => visible.has(k));
    return { reason: f.reason, keys, hid: keys.length < f.keys.length, wasEmpty: f.keys.length === 0 };
  });
  const failed = chunks.filter((f) => f.keys.length > 0 || f.wasEmpty).map(({ reason, keys }) => ({ reason, keys }));
  // The stored figure counts requests the caller may not view: only for a page editor who administers the project
  // now; anyone else gets the open affected requests they can view (security gate 2 re-check 1, N1).
  const openAffected = storedOpenAffected(result);
  const owner = await ownedPolicy({ pageId: policy.pageId }, context, deps).then(() => true, (e) => {
    if (isConsentError(e)) throw e;
    return false;
  });
  view.result = {
    ...summarize(shown),
    rows: shown,
    someHidden: shown.length < rows.length || chunks.some((f) => f.hid),
    openAffectedCount: owner ? openAffected.length : openAffected.filter((k) => visible.has(k)).length,
    rules: (Array.isArray(stored.newRules) ? stored.newRules : []).map((r) => ({ id: r.id, rule: ruleWordsOf(r) as ReplayRuleWords })),
    notRead: result.partial === true ? failed.reduce((n, f) => n + f.keys.length, 0) : 0,
    failed,
    partial: result.partial === true,
    ...(typeof result.elapsedMs === 'number' ? { elapsedMs: result.elapsedMs } : {}),
  };
  return view;
}
