import { describe, expect, it } from 'vitest';
import type { FieldCatalog, TransitionCatalog } from '../../src/domain/parseFallback';
import type { Rule } from '../../src/domain/rules';
import { splitSentences } from '../../src/domain/sentences';
import type { JiraIssue } from '../../src/platform/jira';
import type { PageStorage } from '../../src/platform/confluence';
import type { StoredReplayResult } from '../../src/queue/replayConsumer';
import { approveRules, editorResolver, fallbackCandidates, getDraftStatus, getPolicyState, nextVersionOf } from '../../src/resolvers/editor';
import { PREVIEW_EXPIRED, getReplay, startReplay, type ReplayDeps } from '../../src/resolvers/replay';
import type { ReplayRowView } from '../../src/resolvers/replayTypes';
import { STAGE_ALREADY, STAGE_NOT_DONE, STAGE_RACED, STAGE_RULES_CHANGED, UNSTAGE_NOTHING, stageChange, unstageChange, type StageDeps } from '../../src/resolvers/stage';
import { buildRule } from '../../src/rules/builder';
import { policyStorage } from '../../src/sample/policy';
import { AuthzError } from '../../src/security/authz';
import { LimitError, createLimiter } from '../../src/security/limits';
import { MemoryRepo } from '../../src/store/memoryRepo';
import { FLAGGING_STALE_MS } from '../../src/store/repo';
import { onPageUpdated, runFlags, type PageUpdatedDeps } from '../../src/triggers/pageUpdated';
import { dailyPurge } from '../../src/triggers/purge';
import { summarize } from '../../src/domain/replay';
import { openAffectedOf } from '../../static/ui/src/previewModel';
import { stageCard, stagedFlag, stagedMessage } from '../../static/ui/src/stageCopy';
import { stagingText } from '../../static/ui/src/stagingCopy';
import { policyTextTitle, sentencesWithEdit } from '../../static/ui/src/draftDiff';
import { wordDiff } from '../../static/ui/src/textDiff';

/**
 * Task 14: Stage -> publish. The lead previews $500 -> $300 (a real startReplay over the page draft), stages it, and the
 * page publish activates it; the preview's open requests that the new rules still stop get one comment and a label.
 */

const T0 = '2026-12-07T10:00:00.000Z';
const LEAD = 'acc-lead';
const PAGE_ID = '3407896';
const CONTEXT = { accountId: LEAD };
const GROUP = 'Finance';
const AMOUNT = 'customfield_20001';
const PLAN = 'customfield_20002';
const FIELDS: FieldCatalog = [
  { id: AMOUNT, name: 'Amount', type: 'number' },
  { id: PLAN, name: 'Customer plan', type: 'option' },
];
const TRANSITIONS: TransitionCatalog = [
  { id: '11', name: 'Approve', toStatusId: '10022' },
  { id: '31', name: 'Pay refund', toStatusId: '10400' },
];
const PUBLISHED = policyStorage(GROUP);
const EDITED = PUBLISHED.replace('$500', '$300');
const OTHER_EDIT = PUBLISHED.replace('$500', '$350');
const SENTENCES = splitSentences(PUBLISHED);
const CAT = { fields: FIELDS, transitions: TRANSITIONS, issueTypes: ['Task'], groups: [GROUP] };
const OPEN_STATUS = { id: '10010', statusCategory: { key: 'indeterminate' } };

function activeRules(): Rule[] {
  const cat = { ...CAT, sentences: new Map(SENTENCES.map((s) => [s.id, s])) };
  return fallbackCandidates(SENTENCES, cat, 'RFS').candidates.map((c, i) => {
    const built = buildRule(c, i + 1, cat, { policyId: 'pol1', version: 1, projectKey: 'RFS', id: `active-${i + 1}` });
    return { ...built.rule!, status: 'active' as const };
  });
}

const row = (key: string, open: boolean, before: ReplayRowView['before'], after: ReplayRowView['after']): ReplayRowView => ({
  key, open, date: '2026-12-01', dateSource: 'created', values: [], approvers: [], before, after, reason: 'r',
});

type Site = {
  now: Date;
  published: { version: number; body: string; title: string };
  draft: string;
  canEdit: boolean;
  admin: boolean;
  issues: Map<string, Record<string, unknown>>;
  comments: { key: string; text: string; mark: unknown }[];
  labels: { key: string; label: string }[];
  commentFails: Set<string>;
};

function issueFields(amount: number, status: Record<string, unknown> = OPEN_STATUS) {
  return {
    project: { key: 'RFS' }, issuetype: { name: 'Task' }, reporter: { accountId: 'acc-req' }, creator: { accountId: 'acc-req' },
    status, [AMOUNT]: amount, [PLAN]: { value: 'Pro' },
  };
}

async function setup() {
  const site: Site = {
    now: new Date(T0),
    published: { version: 3, body: PUBLISHED, title: 'Refund Policy' },
    draft: EDITED,
    canEdit: true,
    admin: true,
    // RFS-1, RFS-2: open, stopped under $300 only (openAffected). RFS-3: open, would be blocked now but the preview
    // didn't list it. RFS-4: a past request (newly blocked, never flagged).
    issues: new Map([
      ['RFS-1', issueFields(400)],
      ['RFS-2', issueFields(450)],
      ['RFS-3', issueFields(420)],
      ['RFS-4', issueFields(420)],
    ]),
    comments: [],
    labels: [],
    commentFails: new Set(),
  };
  const repo = new MemoryRepo(() => site.now);
  const limiter = createLimiter(repo, () => site.now);
  await repo.upsertPolicy({ id: 'pol1', pageId: PAGE_ID, spaceKey: 'RB', title: 'Refund Policy', currentVersion: 1, ownerAccountId: LEAD, createdAt: T0, projectKey: 'RFS' });
  await repo.saveVersion({ id: 'v1', policyId: 'pol1', version: 1, pageVersion: 2, sentences: SENTENCES, publishedAt: T0 });
  await repo.saveRules(activeRules());
  const page = (body: string, version = site.published.version): PageStorage => ({
    id: PAGE_ID, title: site.published.title, spaceId: '1', version: { number: version }, body: { storage: { value: body } },
  });
  const check = {
    getIssue: async (key: string): Promise<JiraIssue> => {
      const f = site.issues.get(key);
      if (!f) throw new Error('no such issue');
      return { id: key, key, fields: { ...f } };
    },
    getTransitionsHistory: async () => [],
    getApprovals: async () => ({ present: false, entries: [] }),
    getUserGroups: async () => [] as string[],
    getRequestTypeFieldId: async () => undefined,
  };
  const actions = {
    postComment: async (key: string, text: string, mark: unknown) => {
      if (site.commentFails.has(key)) throw new Error('comment refused');
      site.comments.push({ key, text, mark });
    },
    addLabel: async (key: string, label: string) => {
      site.labels.push({ key, label });
    },
  };
  /** The flag queue: events pushed by stageChange, delivered by `deliverFlags`. */
  const flagQueue: { stagingId: string; pageVersion: number }[] = [];
  const deps: ReplayDeps & StageDeps = {
    repo,
    prepare: async () => {},
    guarded: (key, kind, run) => limiter.guarded(key, kind, run),
    assertCanEditPage: async () => {
      if (!site.canEdit) throw new AuthzError();
    },
    assertProjectAdmin: async () => {
      if (!site.admin) throw new AuthzError();
    },
    assertCanViewIssue: async () => {},
    getPage: async () => page(site.published.body),
    getDraftPage: async () => page(site.draft),
    getSpaceKey: async () => 'RB',
    getFields: async () => FIELDS,
    getTransitions: async () => TRANSITIONS,
    getIssueTypes: async () => ['Task'],
    getGroups: async () => [GROUP],
    canViewPage: async () => true,
    getIssueProject: async () => 'RFS',
    check,
    now: () => site.now,
    listAdminProjects: async () => [],
    countIssues: async () => 10,
    getDateFieldId: async () => undefined,
    pushReplay: async () => {},
    visibleIssueKeys: async (keys) => new Set(keys),
    pushFlags: async (stagingId, pageVersion) => {
      flagQueue.push({ stagingId, pageVersion });
    },
    ...actions,
  };
  const trigger: PageUpdatedDeps = {
    repo, prepare: async () => {}, check, ...actions, now: () => site.now,
    getPublishedPage: async () => page(site.published.body),
  };
  /** A finished preview of the page draft by `by`, with the given rows. */
  const preview = async (rows: ReplayRowView[] = [row('RFS-1', true, 'pass', 'block'), row('RFS-2', true, 'pass', 'block'), row('RFS-3', true, 'pass', 'pass'), row('RFS-4', false, 'pass', 'block')], status: 'done' | 'running' = 'done') => {
    const started = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, deps);
    const result: StoredReplayResult = { rows, failed: [], partial: false, processed: rows.length, elapsedMs: 10 };
    await repo.updateReplay(started.replayId, { status, ...(status === 'done' ? { result } : {}) });
    return started.replayId;
  };
  /** The lead publishes the page with this body (a new published version). */
  const publish = async (body: string) => {
    site.published = { ...site.published, version: site.published.version + 1, body };
    return onPageUpdated(event(), trigger);
  };
  const event = (status = 'current') => ({ eventType: 'avi:confluence:updated:page', content: { id: PAGE_ID, type: 'page', status, version: { number: site.published.version } } });
  const versions = async () => {
    const all = await repo.listRules('pol1');
    const by = (s: string) => [...new Set(all.filter((r) => r.status === s).map((r) => r.version))];
    return { active: by('active'), staged: by('staged') };
  };
  /** Delivers the queued flag events to the flag consumer. */
  const deliverFlags = async () => {
    const out = [];
    for (const e of flagQueue.splice(0)) out.push(await runFlags(e.stagingId, e.pageVersion, trigger));
    return out;
  };
  return { site, repo, deps, trigger, preview, publish, event, versions, flagQueue, deliverFlags };
}

describe('stage and activate on publish', () => {
  it('activates only when published text matches staged', async () => {
    const t = await setup();
    const replayId = await t.preview();
    const staged = await stageChange({ replayId }, CONTEXT, t.deps);
    expect(staged).toMatchObject({ version: 2, notPreviewed: 0, openAffected: 2 });
    expect(staged.activated).toBeUndefined();
    expect(await t.versions()).toEqual({ active: [1], staged: [2] });

    // The event for the page as it was when staged (no newer publish): nothing happens.
    expect(await onPageUpdated(t.event(), t.trigger)).toMatchObject({ kind: 'not-newer', pageVersion: 3 });
    // Published with different text ($350): v2 stays staged, v1 stays in force, the difference is recorded.
    expect(await t.publish(OTHER_EDIT)).toMatchObject({ kind: 'differs', pageVersion: 4, version: 2 });
    expect(await t.versions()).toEqual({ active: [1], staged: [2] });
    expect(await t.repo.latestStaging('pol1')).toMatchObject({ status: 'staged', publishedDiffers: 4 });
    const differs = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps);
    expect(differs.staging).toMatchObject({ version: 2, state: 'staged', publishedDiffers: 4 });
    // The editor's cheap poll sees the same state (it reloads when it turns active).
    expect((await getDraftStatus({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging).toMatchObject({ state: 'staged', publishedDiffers: 4 });
    expect(t.site.comments).toEqual([]);

    // Published with exactly the previewed text: v2 goes live, v1 retires, the stager stays the approver.
    const out = await t.publish(EDITED);
    expect(out).toMatchObject({ kind: 'activated', pageVersion: 5, version: 2, retired: activeRules().length });
    expect(await t.versions()).toEqual({ active: [2], staged: [] });
    const live = await t.repo.listRules('pol1', 'active');
    expect(live.every((r) => r.approvedBy === LEAD && r.approvedAt === T0)).toBe(true);
    expect(live.map((r) => r.conditions.find((c) => c.fieldId === AMOUNT)?.value).sort()).toEqual([300, 5000]);
    expect((await t.repo.getVersion('pol1', 2))?.pageVersion).toBe(5);
    const state = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps);
    expect(state.staging).toMatchObject({ version: 2, state: 'active', flagged: 2 });
    expect(state.staging).not.toHaveProperty('publishedDiffers');
    const polled = (await getDraftStatus({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging;
    expect(polled).toMatchObject({ state: 'active' });
    expect(polled).not.toHaveProperty('flagged');
    expect(state.policy?.activeVersion).toBe(2);
    expect(state.pageChanged).toBe(false);
  });

  it('§7: reorder two sentences after a preview, then preview, stage and publish: the reordered text activates', async () => {
    const t = await setup();
    const first = await t.preview(); // the edit as first drafted
    const ps = EDITED.match(/<p>.*?<\/p>/g)!;
    const REORDERED = [ps[ps.length - 1], ...ps.slice(1, -1), ps[0]].join('');
    const ids = (body: string) => splitSentences(body).map((x) => x.id);
    expect(ids(REORDERED)).not.toEqual(ids(EDITED));
    expect([...ids(REORDERED)].sort()).toEqual([...ids(EDITED)].sort()); // the same sentences, another order
    t.site.draft = REORDERED;
    const replayId = await t.preview();
    expect(replayId).not.toBe(first); // a different text: never the earlier preview reused
    await stageChange({ replayId }, CONTEXT, t.deps);
    expect(await t.publish(REORDERED)).toMatchObject({ kind: 'activated', version: 2 });
    expect(await t.versions()).toEqual({ active: [2], staged: [] });
  });

  it('§7: the same text previewed twice (whitespace and case aside) reuses the preview and still activates', async () => {
    const t = await setup();
    const first = await t.preview();
    t.site.draft = EDITED.replace('<p>', '<p>  ');
    expect(await t.preview()).toBe(first);
    await stageChange({ replayId: first }, CONTEXT, t.deps);
    expect(await t.publish(t.site.draft)).toMatchObject({ kind: 'activated', version: 2 });
  });

  it('L7: stageChange reserves its draft point before the catalog and page reads; over the limit nothing is read or staged', async () => {
    const t = await setup();
    const replayId = await t.preview();
    const reads: string[] = [];
    t.deps.getTransitions = async () => (reads.push('transitions'), TRANSITIONS);
    t.deps.getPage = async () => { reads.push('page'); throw new Error('not reached'); };
    t.deps.guarded = async () => { throw new LimitError(); };
    await expect(stageChange({ replayId }, CONTEXT, t.deps)).rejects.toThrow(LimitError);
    expect(reads).toEqual([]);
    expect(await t.versions()).toEqual({ active: [1], staged: [] });
    expect(await t.repo.latestStaging('pol1')).toBeNull();
  });

  it('L3: staging counts reach only a page editor who administers the project', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    await t.publish(EDITED);
    const full = (await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging!;
    expect(full).toMatchObject({ state: 'active', flagged: 2, openAffected: 2, notPreviewed: 0 });
    for (const who of [{ canEdit: false, admin: true }, { canEdit: true, admin: false }, { canEdit: false, admin: false }]) {
      Object.assign(t.site, who);
      const st = (await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging!;
      expect(st).toMatchObject({ version: 2, state: 'active' });
      for (const k of ['flagged', 'unchecked', 'openAffected', 'notPreviewed']) expect(st).not.toHaveProperty(k);
      expect(stagingText(st)).toBe('v2 active');
    }
  });

  it('flags exactly openAffected', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const out = await t.publish(EDITED);
    // RFS-3 would be blocked now too, but the preview didn't list it; RFS-4 is a past request.
    expect(out.kind === 'activated' && out.flags?.flagged).toEqual(['RFS-1', 'RFS-2']);
    expect(t.site.comments.map((c) => c.key)).toEqual(['RFS-1', 'RFS-2']);
    expect(t.site.labels).toEqual([{ key: 'RFS-1', label: 'rulebook-needs-action' }, { key: 'RFS-2', label: 'rulebook-needs-action' }]);
    // The copy is built from data (version, the cited sentence's number, the rule's own wording); the policy is never
    // named, since everyone who can see the request reads the comment.
    const n = splitSentences(EDITED).findIndex((s) => s.text.includes('$300')) + 1;
    expect(t.site.comments[0].text).toBe(`§ Rulebook: A policy changed to v2 (§${n} now over $300): this request needs Finance approval before Pay refund.`);
    expect(t.site.comments.some((c) => c.text.includes('Refund Policy'))).toBe(false);
    expect(t.site.comments[0].mark).toEqual({ policyId: 'pol1', version: 2 });
  });

  it('flags only openAffected requests that are still open and still blocked', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    t.site.issues.set('RFS-2', issueFields(250)); // amount lowered since the preview: passes now
    t.site.issues.set('RFS-1', issueFields(400, { id: '10400', statusCategory: { key: 'indeterminate' } })); // already paid
    const out = await t.publish(EDITED);
    expect(out).toMatchObject({ kind: 'activated', flags: { flagged: [], skipped: ['RFS-1', 'RFS-2'] } });
    expect(t.site.comments).toEqual([]);

    const t2 = await setup();
    await stageChange({ replayId: await t2.preview() }, CONTEXT, t2.deps);
    t2.site.issues.set('RFS-1', issueFields(400, { id: '10099', statusCategory: { key: 'done' } })); // closed
    const out2 = await t2.publish(EDITED);
    expect(out2).toMatchObject({ kind: 'activated', flags: { flagged: ['RFS-2'], skipped: ['RFS-1'] } });
  });

  it('a redelivered event never comments twice', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    t.site.commentFails.add('RFS-2'); // the first delivery can't comment on RFS-2
    const first = await t.publish(EDITED);
    expect(first).toMatchObject({ kind: 'activated', flags: { flagged: ['RFS-1'], failed: ['RFS-2'] } });
    t.site.commentFails.clear();
    // The same event again: the activation is already done; RFS-1 is not commented again, RFS-2 is retried.
    const again = await onPageUpdated(t.event(), t.trigger);
    expect(again).toMatchObject({ kind: 'activated', activated: 0, flags: { flagged: ['RFS-2'], already: ['RFS-1'] } });
    const third = await onPageUpdated(t.event(), t.trigger);
    expect(third).toMatchObject({ kind: 'activated', flags: { flagged: [], already: ['RFS-1', 'RFS-2'] } });
    expect(t.site.comments.map((c) => c.key)).toEqual(['RFS-1', 'RFS-2']);
    expect(await t.versions()).toEqual({ active: [2], staged: [] });
    expect((await t.repo.latestStaging('pol1'))?.flagged).toBe(2);
    // A later edit of the page (nothing staged) doesn't even read the page.
    let reads = 0;
    const counting = { ...t.trigger, getPublishedPage: async (id: string) => { reads++; return t.trigger.getPublishedPage(id); } };
    t.site.published = { ...t.site.published, version: 6 };
    expect(await onPageUpdated(t.event(), counting)).toEqual({ kind: 'nothing-staged' });
    expect(reads).toBe(0);
  });

  it('a draft save does not activate', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    // The event of a draft, and an event whose published body is unchanged (still the version it was staged against).
    expect(await onPageUpdated(t.event('draft'), t.trigger)).toEqual({ kind: 'ignored' });
    t.site.draft = OTHER_EDIT;
    expect(await onPageUpdated(t.event(), t.trigger)).toMatchObject({ kind: 'not-newer' });
    expect(await t.versions()).toEqual({ active: [1], staged: [2] });
    expect((await t.repo.latestStaging('pol1'))?.publishedDiffers).toBeUndefined();
    // Other pages and bad ids are ignored without reading anything.
    expect(await onPageUpdated({ content: { id: '999', type: 'page', status: 'current' } }, t.trigger)).toEqual({ kind: 'ignored' });
    expect(await onPageUpdated({ content: { id: '../x' } }, t.trigger)).toEqual({ kind: 'ignored' });
    expect(await onPageUpdated(null, t.trigger)).toEqual({ kind: 'ignored' });
  });

  it('activates at once when the published page already has the previewed text, and flags in the background', async () => {
    const t = await setup();
    t.site.published = { ...t.site.published, version: 4, body: EDITED }; // published first, then previewed
    const out = await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    expect(out).toMatchObject({ version: 2, activated: { checking: 2 } });
    expect(await t.versions()).toEqual({ active: [2], staged: [] });
    // No flagging inside the resolver call: one queue event, and the flag pass reads as running (never "not checked") until it ends.
    expect(t.site.comments).toEqual([]);
    expect(t.flagQueue).toHaveLength(1);
    expect(await t.repo.latestStaging('pol1')).toMatchObject({ status: 'active', activatedPageVersion: 4, flaggingSince: T0 });
    expect((await t.repo.latestStaging('pol1'))?.unchecked).toBeUndefined();
    const [report] = await t.deliverFlags();
    expect(report?.flagged).toEqual(['RFS-1', 'RFS-2']);
    expect(await t.repo.latestStaging('pol1')).toMatchObject({ flagged: 2, unchecked: 0 });
    // A redelivered queue event changes nothing.
    t.flagQueue.push({ stagingId: (await t.repo.latestStaging('pol1'))!.id, pageVersion: 4 });
    const [again] = await t.deliverFlags();
    expect(again).toMatchObject({ flagged: [], already: ['RFS-1', 'RFS-2'] });
    expect(t.site.comments).toHaveLength(2);
    expect((await t.repo.latestStaging('pol1'))?.flagged).toBe(2);
    // An event for another page version, or an unknown staging, is ignored.
    expect(await runFlags('nope', 4, t.trigger)).toBeNull();
    expect(await runFlags((await t.repo.latestStaging('pol1'))!.id, 9, t.trigger)).toBeNull();
  });
});

describe('UI gate 2 C-B1a: one source for "open requests affected" and the target version', () => {
  it('N1: the stored count only for a caller who is page editor and project admin now; otherwise the visible open affected rows', async () => {
    const t = await setup();
    const rows = [row('RFS-1', true, 'pass', 'block'), row('RFS-2', true, 'pass', 'block'), row('RFS-3', true, 'pass', 'pass'), row('RFS-4', false, 'pass', 'block')];
    const replayId = await t.preview(rows);
    const hiddenKey = 'RFS-2';
    t.deps.visibleIssueKeys = async (keys) => new Set(keys.filter((k) => k !== hiddenKey));
    const stored = rows.filter((r) => r.open && r.after === 'block' && r.before === 'pass').map((r) => r.key);
    const visibleOnly = stored.filter((k) => k !== hiddenKey).length;
    expect((await getReplay({ replayId }, CONTEXT, t.deps)).result!.openAffectedCount).toBe(stored.length);
    for (const who of [{ canEdit: false, admin: true }, { canEdit: true, admin: false }]) {
      Object.assign(t.site, who);
      expect((await getReplay({ replayId }, CONTEXT, t.deps)).result!.openAffectedCount).toBe(visibleOnly);
    }
  });

  it('someHidden: a failed chunk with hidden keys counts even when an earlier chunk was dropped entirely', async () => {
    const t = await setup();
    const rows = [row('RFS-1', true, 'pass', 'block')];
    const replayId = await t.preview(rows);
    const result: StoredReplayResult = {
      rows, partial: true, processed: 1, elapsedMs: 1,
      failed: [{ keys: ['RFS-8'], reason: 'a' }, { keys: ['RFS-9'], reason: 'b' }, { keys: ['RFS-10', 'RFS-11'], reason: 'c' }],
    };
    await t.repo.updateReplay(replayId, { status: 'done', result });
    // RFS-8 (whole first chunk) and RFS-11 hidden; RFS-9 and RFS-10 visible
    t.deps.visibleIssueKeys = async (keys) => new Set(keys.filter((k) => k !== 'RFS-8' && k !== 'RFS-11'));
    const view = (await getReplay({ replayId }, CONTEXT, t.deps)).result!;
    expect(view.failed).toEqual([{ keys: ['RFS-9'], reason: 'b' }, { keys: ['RFS-10'], reason: 'c' }]);
    expect(view.someHidden).toBe(true);
    t.deps.visibleIssueKeys = async (keys) => new Set(keys.filter((k) => k !== 'RFS-8'));
    // only a whole chunk hidden: still hidden rows
    expect((await getReplay({ replayId }, CONTEXT, t.deps)).result!.someHidden).toBe(true);
    t.deps.visibleIssueKeys = async (keys) => new Set(keys);
    expect((await getReplay({ replayId }, CONTEXT, t.deps)).result!.someHidden).toBe(false);
  });

  it('the replay stores the count once; getReplay, stageChange and the staging all read it, even with hidden rows', async () => {
    const t = await setup();
    const rows = [row('RFS-1', true, 'pass', 'block'), row('RFS-2', true, 'pass', 'block'), row('RFS-3', true, 'pass', 'pass'), row('RFS-4', false, 'pass', 'block')];
    const expected = rows.filter((r) => r.open && r.after === 'block' && r.before === 'pass').length;
    const replayId = await t.preview(rows);
    // The caller can't view RFS-2: the rows shown drop it, the figure does not.
    t.deps.visibleIssueKeys = async (keys) => new Set(keys.filter((k) => k !== 'RFS-2'));
    const view = await getReplay({ replayId }, CONTEXT, t.deps);
    expect(view.result!.openAffectedCount).toBe(expected);
    expect(view.result!.notRead).toBe(0);
    expect(view.result!.rules.length).toBeGreaterThan(0);
    const before = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps);
    const out = await stageChange({ replayId }, CONTEXT, t.deps);
    expect(out.openAffected).toBe(expected);
    expect(out.version).toBe(before.policy!.nextVersion);
    const after = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps);
    expect(after.staging).toMatchObject({ version: out.version, openAffected: expected });
    // the cheap poll (any page viewer) never carries the counts (security gate 2 L3)
    expect((await getDraftStatus({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging).not.toHaveProperty('openAffected');
  });

  it('the flow: stage card, staged message, Flag, byline and active line all say the same version and count', async () => {
    const t = await setup();
    // A run as the consumer stores it: the count computed once over every row (RFS-2 is one the caller can't view).
    const rows = [row('RFS-1', true, 'pass', 'block'), row('RFS-2', true, 'pass', 'block'), row('RFS-3', true, 'pass', 'pass'), row('RFS-4', false, 'pass', 'block')];
    const started = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, t.deps);
    const stored: StoredReplayResult = { rows, failed: [], partial: false, processed: rows.length, elapsedMs: 10, openAffected: summarize(rows).openAffected };
    await t.repo.updateReplay(started.replayId, { status: 'done', result: stored });
    t.deps.visibleIssueKeys = async (keys) => new Set(keys.filter((k) => k !== 'RFS-2'));
    const N = stored.openAffected!.length;
    const words = (n: number) => `${n} open request${n === 1 ? '' : 's'}`;

    // 1. The stage card: THE target version from the server, THE count from the replay.
    const before = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps);
    const view = await getReplay({ replayId: started.replayId }, CONTEXT, t.deps);
    const V = before.policy!.nextVersion;
    const card = stageCard(V, openAffectedOf(view.result!));
    // 2. Stage it: the Flag.
    const result = await stageChange({ replayId: started.replayId }, CONTEXT, t.deps);
    const flag = stagedFlag(result);
    // 3. The editor's staged message and the byline's line, from the state after staging.
    const staged = (await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging!;
    const message = stagedMessage(staged);
    const byline = stagingText(staged);
    // 4. Publish the previewed text; the flagging runs; the active line.
    await t.publish(EDITED);
    await t.deliverFlags();
    const live = (await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging!;
    const active = stagingText(live);

    for (const text of [card.title, flag.title, message.title, byline, active]) expect(text).toContain(`v${V}`);
    for (const text of [card.help, flag.description, message.body]) expect(text).toContain(words(N));
    expect(active).toContain(`${N} request${N === 1 ? '' : 's'} flagged`);
    expect(result.version).toBe(V);
    expect(live).toMatchObject({ version: V, state: 'active', flagged: N });
  });

  it('a stored count wins over the rows (computed once, at the end of the run)', async () => {
    const t = await setup();
    const replayId = await t.preview([row('RFS-1', true, 'pass', 'block')]);
    const stored = (await t.repo.getReplay(replayId))!.result as StoredReplayResult;
    await t.repo.updateReplay(replayId, { status: 'done', result: { ...stored, openAffected: ['RFS-1', 'RFS-9'] } });
    expect((await getReplay({ replayId }, CONTEXT, t.deps)).result!.openAffectedCount).toBe(2);
    expect((await stageChange({ replayId }, CONTEXT, t.deps)).openAffected).toBe(2);
  });

  it('the next version is latest + 1 (or in force + 1), the same function everywhere', () => {
    expect(nextVersionOf(0, null)).toBe(1);
    expect(nextVersionOf(1, 1)).toBe(2);
    expect(nextVersionOf(2, 1)).toBe(3);
    expect(nextVersionOf(1, 3)).toBe(4);
  });
});

describe('stageChange', () => {
  it('refuses anyone but the preview creator, and a caller who lost edit or admin rights', async () => {
    const t = await setup();
    const replayId = await t.preview();
    await expect(stageChange({ replayId }, { accountId: 'acc-other' }, t.deps)).rejects.toBeInstanceOf(AuthzError);
    await expect(stageChange({ replayId: 'nope' }, CONTEXT, t.deps)).rejects.toBeInstanceOf(AuthzError);
    await expect(stageChange({ replayId: '../../x' }, CONTEXT, t.deps)).rejects.toBeInstanceOf(AuthzError);
    await expect(stageChange({ replayId }, {}, t.deps)).rejects.toBeInstanceOf(AuthzError);
    t.site.canEdit = false;
    await expect(stageChange({ replayId }, CONTEXT, t.deps)).rejects.toBeInstanceOf(AuthzError);
    t.site.canEdit = true;
    t.site.admin = false;
    await expect(stageChange({ replayId }, CONTEXT, t.deps)).rejects.toBeInstanceOf(AuthzError);
    expect(await t.versions()).toEqual({ active: [1], staged: [] });
    expect(await t.repo.latestStaging('pol1')).toBeNull();
  });

  it('refuses a preview that is not done or has expired, with typed codes', async () => {
    const t = await setup();
    const running = await t.preview(undefined, 'running');
    await expect(stageChange({ replayId: running }, CONTEXT, t.deps)).rejects.toThrow(STAGE_NOT_DONE);
    const res = await editorResolver(stageChange, () => t.deps)({ payload: { replayId: running }, context: CONTEXT });
    expect(res).toEqual({ ok: false, error: STAGE_NOT_DONE, code: 'PREVIEW_NOT_DONE' });

    const done = await t.preview([row('RFS-9', true, 'pass', 'block')]);
    t.site.now = new Date(Date.parse(T0) + 15 * 86_400_000);
    const expired = await editorResolver(stageChange, () => t.deps)({ payload: { replayId: done }, context: CONTEXT });
    expect(expired).toEqual({ ok: false, error: PREVIEW_EXPIRED, code: 'PREVIEW_EXPIRED' });
    expect(await t.versions()).toEqual({ active: [1], staged: [] });
  });

  it('refuses when the rules in force changed since the preview', async () => {
    const t = await setup();
    const replayId = await t.preview();
    const [first] = activeRules();
    await t.repo.saveRules([{ ...first, id: 'extra', requirement: { ...first.requirement, minCount: 3 } }]);
    const res = await editorResolver(stageChange, () => t.deps)({ payload: { replayId }, context: CONTEXT });
    expect(res).toEqual({ ok: false, error: STAGE_RULES_CHANGED, code: 'PREVIEW_AGAIN' });
  });

  it('re-staging replaces the earlier staged set', async () => {
    const t = await setup();
    const first = await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    t.site.draft = OTHER_EDIT;
    const second = await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    expect([first.version, second.version]).toEqual([2, 3]);
    expect(await t.versions()).toEqual({ active: [1], staged: [3] });
    expect((await t.repo.listRules('pol1')).filter((r) => r.version === 2).every((r) => r.status === 'retired')).toBe(true);
    expect(await t.repo.latestStaging('pol1')).toMatchObject({ version: 3, status: 'staged' });
    // Publishing the first staged text now does nothing; the second activates.
    expect(await t.publish(EDITED)).toMatchObject({ kind: 'differs', version: 3 });
    expect(await t.publish(OTHER_EDIT)).toMatchObject({ kind: 'activated', version: 3 });
    expect(await t.versions()).toEqual({ active: [3], staged: [] });
  });

  it('stages a sentence the preview could not read with its rule as it was, and says so', async () => {
    const t = await setup();
    t.site.draft = PUBLISHED.replace('Refunds over $500 require', 'Refunds over $300 should probably get');
    const out = await stageChange({ replayId: await t.preview([]) }, CONTEXT, t.deps);
    expect(out.notPreviewed).toBe(1);
    const staged = await t.repo.listRules('pol1', 'staged');
    const carried = staged.find((r) => r.conditions.some((c) => c.fieldId === AMOUNT && c.value === 500));
    expect(carried).toBeDefined();
    // It now cites the sentence's new text (the old one is gone from the staged text).
    const draft = splitSentences(t.site.draft);
    expect(draft.map((s) => s.id)).toContain(carried!.sentenceIds[0]);
    expect((await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging).toMatchObject({ state: 'staged', notPreviewed: 1 });
  });
});

describe('daily purge', () => {
  it('purges replays older than 14 days and limiter counters older than 2 days', async () => {
    const t = await setup();
    await t.preview();
    await t.deps.guarded({ user: LEAD }, 'draft', async () => 1);
    t.site.now = new Date(Date.parse(T0) + 3 * 86_400_000);
    await t.deps.guarded({ user: LEAD }, 'draft', async () => 1);
    expect(t.repo.limitKeys().length).toBeGreaterThan(1);
    expect(await dailyPurge({ repo: t.repo })).toMatchObject({ replays: 0 });
    // Only the counters of the window 3 days ago went; today's stays.
    expect(t.repo.limitKeys().every((k) => k.endsWith(new Date(Date.parse(T0) + 3 * 86_400_000).toISOString().slice(0, 13) + ':00:00.000Z'))).toBe(true);
    t.site.now = new Date(Date.parse(T0) + 15 * 86_400_000);
    expect(await dailyPurge({ repo: t.repo })).toMatchObject({ replays: 1 });
  });

  it('L5: purges a staging older than 90 days together with its notices, never sooner', async () => {
    const { STAGING_RETENTION_DAYS } = await import('../../src/store/repo');
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    await t.publish(EDITED);
    const at = (d: number) => new Date(Date.parse(T0) + d * 86_400_000);
    const staleBefore = T0;
    // the activation's notices guard against a second comment
    expect(await t.repo.claimNotice('pol1', 2, 'RFS-1', staleBefore)).toBe(false);
    t.site.now = at(STAGING_RETENTION_DAYS - 1);
    expect(await dailyPurge({ repo: t.repo })).toMatchObject({ stagings: 0 });
    expect(await t.repo.latestStaging('pol1')).not.toBeNull();
    t.site.now = at(STAGING_RETENTION_DAYS + 1);
    expect(await dailyPurge({ repo: t.repo })).toMatchObject({ stagings: 1 });
    expect(await t.repo.latestStaging('pol1')).toBeNull();
    // its notices went with it: the key can be claimed again
    expect(await t.repo.claimNotice('pol1', 2, 'RFS-1', staleBefore)).toBe(true);
    // the audit stays: decisions and policy versions are never purged
    expect(await t.repo.getVersion('pol1', 2)).not.toBeNull();
  });
});

describe('fix round 1: timeouts, ordered writes, half-done activations', () => {
  it('measures the flagging budget from function entry and records what was not checked', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    t.site.published = { ...t.site.published, version: 4, body: EDITED };
    // The function started 100 s ago (a slow page read, say): the 90 s budget is already spent.
    const out = await onPageUpdated(t.event(), { ...t.trigger, startedAt: Date.now() - 100_000 });
    expect(out).toMatchObject({ kind: 'activated', flags: { flagged: [], unchecked: ['RFS-1', 'RFS-2'] } });
    expect(t.site.comments).toEqual([]);
    expect(await t.repo.latestStaging('pol1')).toMatchObject({ status: 'active', unchecked: 2 });
    expect((await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging).toMatchObject({ state: 'active', flagged: 0, unchecked: 2 });
    // A redelivery with time left finishes them.
    expect(await onPageUpdated(t.event(), t.trigger)).toMatchObject({ flags: { flagged: ['RFS-1', 'RFS-2'] } });
    expect(await t.repo.latestStaging('pol1')).toMatchObject({ flagged: 2, unchecked: 0 });
  });

  it('counts each comment right after it is posted (never overwritten)', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const seen: (number | undefined)[] = [];
    const counting = {
      ...t.trigger,
      postComment: async (key: string, text: string, mark: { policyId: string; version: number }) => {
        seen.push((await t.repo.latestStaging('pol1'))?.flagged);
        await t.trigger.postComment(key, text, mark);
      },
    };
    t.site.published = { ...t.site.published, version: 4, body: EDITED };
    await onPageUpdated(t.event(), counting);
    expect(seen).toEqual([undefined, 1]); // RFS-1 was counted before RFS-2's comment
    expect((await t.repo.latestStaging('pol1'))?.flagged).toBe(2);
  });

  it('a claim without a comment can be taken over after 10 minutes (a killed run), never sooner', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    // A run claimed RFS-1 and was killed before commenting (the claim was never released).
    await t.repo.claimNotice('pol1', 2, 'RFS-1', '1970-01-01T00:00:00.000Z');
    t.site.published = { ...t.site.published, version: 4, body: EDITED };
    const first = await onPageUpdated(t.event(), t.trigger);
    expect(first).toMatchObject({ flags: { flagged: ['RFS-2'], already: ['RFS-1'] } });
    t.site.now = new Date(Date.parse(T0) + 5 * 60_000);
    expect(await onPageUpdated(t.event(), t.trigger)).toMatchObject({ flags: { flagged: [], already: ['RFS-1', 'RFS-2'] } });
    t.site.now = new Date(Date.parse(T0) + 11 * 60_000);
    // RFS-1's claim is stale and has no comment: taken over. RFS-2 was commented: never again.
    expect(await onPageUpdated(t.event(), t.trigger)).toMatchObject({ flags: { flagged: ['RFS-1'], already: ['RFS-2'] } });
    expect(t.site.comments.map((c) => c.key).sort()).toEqual(['RFS-1', 'RFS-2']);
  });

  it('two tabs staging at once: exactly one staged set, the other told to reload', async () => {
    const t = await setup();
    const a = await t.preview();
    t.site.draft = OTHER_EDIT;
    const b = await t.preview();
    const results = await Promise.allSettled([stageChange({ replayId: a }, CONTEXT, t.deps), stageChange({ replayId: b }, CONTEXT, t.deps)]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused[0].reason.message).toBe(STAGE_RACED);
    expect(await t.versions()).toEqual({ active: [1], staged: [2] });
    expect((await t.repo.listRules('pol1', 'staged')).length).toBe(2); // one set, not two sets mixed in v2
    // The same preview twice in one tab: refused while it is staged.
    const winner = (await t.repo.latestStaging('pol1'))!.replayId;
    const again = await editorResolver(stageChange, () => t.deps)({ payload: { replayId: winner }, context: CONTEXT });
    expect(again).toEqual({ ok: false, error: STAGE_ALREADY(2) });
  });

  it('a staging that fails half-way leaves the earlier staged set as it was', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const before = await t.repo.latestStaging('pol1');
    t.site.draft = OTHER_EDIT;
    const replayId = await t.preview();
    const failing = { ...t.deps, repo: Object.assign(Object.create(t.repo), { saveRules: async () => { throw new Error('store down'); } }) as MemoryRepo };
    await expect(stageChange({ replayId }, CONTEXT, failing)).rejects.toThrow('store down');
    expect(await t.versions()).toEqual({ active: [1], staged: [2] });
    expect(await t.repo.latestStaging('pol1')).toEqual(before);
    expect(await t.repo.latestVersion('pol1')).toBe(2); // the half-written v3 was rolled back
    // The earlier staging still activates on its publish.
    expect(await t.publish(EDITED)).toMatchObject({ kind: 'activated', version: 2 });
  });

  it('a redelivery finishes an activation killed between activateStaged and markStagingActive', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const crashing = { ...t.trigger, repo: Object.assign(Object.create(t.repo), { markStagingActive: async () => { throw new Error('killed'); } }) as MemoryRepo };
    t.site.published = { ...t.site.published, version: 4, body: EDITED };
    await expect(onPageUpdated(t.event(), crashing)).rejects.toThrow('killed');
    // Half done: v2 is live, but the staging still says staged and nobody was flagged.
    expect(await t.versions()).toEqual({ active: [2], staged: [] });
    expect((await t.repo.latestStaging('pol1'))?.status).toBe('staged');
    expect(t.site.comments).toEqual([]);
    // The same event again: marked active, flags run.
    expect(await onPageUpdated(t.event(), t.trigger)).toMatchObject({ kind: 'activated', version: 2, flags: { flagged: ['RFS-1', 'RFS-2'] } });
    expect(await t.repo.latestStaging('pol1')).toMatchObject({ status: 'active', activatedPageVersion: 4, flagged: 2 });
  });

  it('in production the page trigger only activates: the flagging goes to the flag queue', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const queued = { ...t.trigger, pushFlags: async (stagingId: string, pageVersion: number) => { t.flagQueue.push({ stagingId, pageVersion }); } };
    t.site.published = { ...t.site.published, version: 4, body: EDITED };
    expect(await onPageUpdated(t.event(), queued)).toMatchObject({ kind: 'activated', version: 2, flags: null });
    expect(await t.versions()).toEqual({ active: [2], staged: [] });
    expect(t.site.comments).toEqual([]);
    expect(await t.repo.latestStaging('pol1')).toMatchObject({ status: 'active', flaggingSince: T0 });
    const [report] = await t.deliverFlags();
    expect(report?.flagged).toEqual(['RFS-1', 'RFS-2']);
    expect(await t.repo.latestStaging('pol1')).toMatchObject({ flagged: 2, unchecked: 0 });
    // A redelivered page event queues the flags again; the consumer finds nothing left to do.
    expect(await onPageUpdated(t.event(), queued)).toMatchObject({ kind: 'activated', flags: null });
    const [again] = await t.deliverFlags();
    expect(again).toMatchObject({ flagged: [], already: ['RFS-1', 'RFS-2'] });
    expect(t.site.comments).toHaveLength(2);
  });

  it('a staging older than 14 days never activates', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    t.site.now = new Date(Date.parse(T0) + 15 * 86_400_000);
    expect(await t.publish(EDITED)).toEqual({ kind: 'expired', version: 2 });
    expect(await t.versions()).toEqual({ active: [1], staged: [2] });
    expect((await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging).toMatchObject({ state: 'staged', expired: true });
  });

  describe('L9: a later version approved in the editor (no staging row) expires after 14 days too', () => {
    /** v2 drafted from EDITED and approved in the editor: its rules staged, no staging row. */
    async function approvedUnpublished(t: Awaited<ReturnType<typeof setup>>) {
      const sentences = splitSentences(EDITED);
      await t.repo.saveVersion({ id: 'v2', policyId: 'pol1', version: 2, pageVersion: 3, sentences, publishedAt: T0, source: 'fallback' });
      const cat = { ...CAT, sentences: new Map(sentences.map((x) => [x.id, x])) };
      const rules = fallbackCandidates(sentences, cat, 'RFS').candidates.map((c, i) => buildRule(c, i + 1, cat, { policyId: 'pol1', version: 2, projectKey: 'RFS', id: `v2-${i + 1}` }).rule!);
      await t.repo.saveRules(rules, { createdBy: LEAD });
      await t.repo.stageRules('pol1', 2, rules.map((r) => r.id), LEAD);
      expect(await t.repo.latestStaging('pol1')).toBeNull();
      expect(await t.versions()).toEqual({ active: [1], staged: [2] });
    }
    const days = (n: number) => new Date(Date.parse(T0) + n * 86_400_000);

    it('within 14 days of its version, publishing its text activates it', async () => {
      const t = await setup();
      await approvedUnpublished(t);
      t.site.now = days(13);
      expect((await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging).toBeNull();
      expect(await t.publish(EDITED)).toMatchObject({ kind: 'activated', version: 2 });
    });

    it('after 14 days: publishing its text does not activate it, and the editor says Preview again', async () => {
      const t = await setup();
      await approvedUnpublished(t);
      t.site.now = days(15);
      expect(await t.publish(EDITED)).toEqual({ kind: 'expired', version: 2 });
      expect(await t.versions()).toEqual({ active: [1], staged: [2] });
      const st = (await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging!;
      expect(st).toMatchObject({ version: 2, state: 'staged', stagedAt: T0, expired: true });
      expect(stagingText(st)).toContain("won't go live");
      // Unstage clears it, like an expired staging
      expect(await unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps)).toEqual({ version: 2 });
      expect(await t.versions()).toEqual({ active: [1], staged: [] });
    });
  });

  it('Unstage withdraws the staged change; the same checks as staging', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    t.site.admin = false;
    await expect(unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps)).rejects.toBeInstanceOf(AuthzError);
    t.site.admin = true;
    t.site.canEdit = false;
    await expect(unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps)).rejects.toBeInstanceOf(AuthzError);
    await expect(unstageChange({ pageId: PAGE_ID }, {}, t.deps)).rejects.toBeInstanceOf(AuthzError);
    t.site.canEdit = true;
    expect(await t.versions()).toEqual({ active: [1], staged: [2] });
    expect(await unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps)).toEqual({ version: 2 });
    expect(await t.versions()).toEqual({ active: [1], staged: [] });
    expect((await t.repo.latestStaging('pol1'))?.status).toBe('withdrawn');
    expect((await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging).toBeNull();
    expect(await t.publish(EDITED)).toEqual({ kind: 'nothing-staged' });
    await expect(unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps)).rejects.toThrow(UNSTAGE_NOTHING);
  });
});

describe('fix round 2: unstage order, unstage racing a publish', () => {
  it('Unstage retires the rules first: a retire failure withdraws nothing, and a retry finishes', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const failing = { ...t.deps, repo: Object.assign(Object.create(t.repo), { retireStagedRules: async () => { throw new Error('store down'); } }) as MemoryRepo };
    await expect(unstageChange({ pageId: PAGE_ID }, CONTEXT, failing)).rejects.toThrow('store down');
    expect((await t.repo.latestStaging('pol1'))?.status).toBe('staged');
    expect(await t.versions()).toEqual({ active: [1], staged: [2] });
    expect(await unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps)).toEqual({ version: 2 });
    expect((await t.repo.latestStaging('pol1'))?.status).toBe('withdrawn');
    expect(await t.versions()).toEqual({ active: [1], staged: [] });
  });

  it('a retry carries on when the staging is withdrawn but its rules are still staged', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    await t.repo.withdrawStaging((await t.repo.latestStaging('pol1'))!.id); // an old half-done unstage
    expect(await t.versions()).toEqual({ active: [1], staged: [2] });
    expect(await unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps)).toEqual({ version: 2 });
    expect(await t.versions()).toEqual({ active: [1], staged: [] });
    await expect(unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps)).rejects.toThrow(UNSTAGE_NOTHING);
  });

  it('an unstage that lands while the publish activates: the activation stands, nobody is flagged, the UI says so', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const id = (await t.repo.latestStaging('pol1'))!.id;
    // The unstage's withdraw lands between activateStaged and markStagingActive.
    const racing = {
      ...t.trigger,
      repo: Object.assign(Object.create(t.repo), {
        markStagingActive: async (sid: string, pv: number, at: string) => {
          await t.repo.withdrawStaging(sid);
          return t.repo.markStagingActive(sid, pv, at);
        },
      }) as MemoryRepo,
    };
    t.site.published = { ...t.site.published, version: 4, body: EDITED };
    expect(await onPageUpdated(t.event(), racing)).toMatchObject({ kind: 'activated', version: 2, flags: null, unstagedLate: true });
    expect(await t.versions()).toEqual({ active: [2], staged: [] });
    expect(await t.repo.getStaging(id)).toMatchObject({ status: 'active', activatedPageVersion: 4, unstagedLate: true });
    expect(t.site.comments).toEqual([]);
    expect((await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging).toMatchObject({ state: 'active', unstagedLate: true });
    // Redeliveries and a queued flag event flag nobody either.
    expect(await onPageUpdated(t.event(), t.trigger)).toMatchObject({ kind: 'activated', flags: null });
    expect(await runFlags(id, 4, t.trigger)).toBeNull();
    expect(t.site.comments).toEqual([]);
  });

  it('an unstage that retires the rules before the publish activates them: nothing goes live', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const racing = {
      ...t.trigger,
      repo: Object.assign(Object.create(t.repo), {
        activateStaged: async (pid: string, pv: number, by?: string) => {
          await unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps); // lands right before the activation
          return t.repo.activateStaged(pid, pv, by);
        },
      }) as MemoryRepo,
    };
    t.site.published = { ...t.site.published, version: 4, body: EDITED };
    expect(await onPageUpdated(t.event(), racing)).toEqual({ kind: 'nothing-staged' });
    expect(await t.versions()).toEqual({ active: [1], staged: [] });
    expect((await t.repo.latestStaging('pol1'))?.status).toBe('withdrawn');
  });

  it('a redelivery of the activating publish leaves the state of the last flag pass alone', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const queued = { ...t.trigger, pushFlags: async (stagingId: string, pageVersion: number) => { t.flagQueue.push({ stagingId, pageVersion }); } };
    t.site.published = { ...t.site.published, version: 4, body: EDITED };
    await onPageUpdated(t.event(), queued);
    expect(await t.repo.latestStaging('pol1')).toMatchObject({ flaggingSince: T0 }); // being flagged, not "not checked"
    await t.deliverFlags();
    expect((await t.repo.latestStaging('pol1'))?.unchecked).toBe(0);
    await onPageUpdated(t.event(), queued); // redelivered: re-queues, but doesn't mark the finished pass as running again
    expect((await t.repo.latestStaging('pol1'))?.unchecked).toBe(0);
    expect((await t.repo.latestStaging('pol1'))?.flaggingSince).toBeUndefined();
  });
});

describe('task 16p bug 1: the flag count while the flag consumer works', () => {
  const queuedTrigger = (t: Awaited<ReturnType<typeof setup>>) => ({
    ...t.trigger, pushFlags: async (stagingId: string, pageVersion: number) => { t.flagQueue.push({ stagingId, pageVersion }); },
  });

  it('reads "flagging N open requests…" (never "not checked") until the consumer finishes, then the final count', async () => {
    const t = await setup();
    const staged = await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const open = staged.openAffected;
    t.site.published = { ...t.site.published, version: 4, body: EDITED };
    await onPageUpdated(t.event(), queuedTrigger(t));

    // Active, the consumer hasn't run: pending, not "not checked".
    const pending = (await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging!;
    expect(pending).toMatchObject({ state: 'active', flagging: true, flagged: 0, openAffected: open });
    expect(pending).not.toHaveProperty('unchecked');
    expect(stagingText(pending)).toBe(`v2 active · flagging ${open} open requests…`);
    expect(stagingText(pending)).not.toContain('not checked');
    // The cheap poll sees that the flag pass is still running (no counts: L3), so the editor keeps polling.
    const polled = (await getDraftStatus({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging!;
    expect(polled).toMatchObject({ state: 'active', flagging: true });
    for (const k of ['flagged', 'unchecked', 'openAffected']) expect(polled).not.toHaveProperty(k);

    // The consumer runs: the final count, and the poll sees the pass is over.
    const [report] = await t.deliverFlags();
    const done = (await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging!;
    expect(done).toMatchObject({ state: 'active', flagged: report!.flagged.length, unchecked: 0 });
    expect(done).not.toHaveProperty('flagging');
    expect(stagingText(done)).toBe(`v2 active · ${report!.flagged.length} requests flagged`);
    expect((await getDraftStatus({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging).not.toHaveProperty('flagging');
  });

  it('a flag queue that refuses the event is a real "not checked" outcome at once', async () => {
    const t = await setup();
    const staged = await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    t.site.published = { ...t.site.published, version: 4, body: EDITED };
    await onPageUpdated(t.event(), { ...t.trigger, pushFlags: async () => { throw new Error('queue down'); } });
    const st = (await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging!;
    expect(st).toMatchObject({ state: 'active', flagged: 0, unchecked: staged.openAffected });
    expect(st).not.toHaveProperty('flagging');
    expect(stagingText(st)).toBe(`v2 active · 0 requests flagged · ${staged.openAffected} not checked`);
  });

  it('a flag pass that never finishes stops reading as pending after FLAGGING_STALE_MS: then it is not checked', async () => {
    const t = await setup();
    const staged = await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    t.site.published = { ...t.site.published, version: 4, body: EDITED };
    await onPageUpdated(t.event(), queuedTrigger(t));
    t.site.now = new Date(t.site.now.getTime() + FLAGGING_STALE_MS - 1);
    expect((await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging).toMatchObject({ flagging: true });
    t.site.now = new Date(t.site.now.getTime() + 2);
    const st = (await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging!;
    expect(st).not.toHaveProperty('flagging');
    expect(st).toMatchObject({ flagged: 0, unchecked: staged.openAffected });
  });

  it('a stage that activates at once flags in the background and reads as pending until the consumer runs', async () => {
    const t = await setup();
    t.site.published = { ...t.site.published, version: 4, body: EDITED };
    const out = await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    expect(out.activated).toEqual({ checking: out.openAffected });
    expect((await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging).toMatchObject({ state: 'active', flagging: true, flagged: 0 });
    await t.deliverFlags();
    const st = (await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).staging!;
    expect(st).toMatchObject({ flagged: out.openAffected, unchecked: 0 });
    expect(st).not.toHaveProperty('flagging');
  });
});

describe('task 16p bug 3: a discarded staging frees its version number', () => {
  const nextOf = async (t: Awaited<ReturnType<typeof setup>>) => (await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps)).policy!.nextVersion;

  it('stage v2, unstage it (never live): the next staging is v2 again, and the withdrawn staging stays on record', async () => {
    const t = await setup();
    const active = (await t.repo.listRules('pol1', 'active'))[0].version;
    expect(await nextOf(t)).toBe(active + 1);
    const first = await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    expect(first.version).toBe(active + 1);
    const discarded = (await t.repo.latestStaging('pol1'))!;
    await unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps);
    // The number is free again: the editor, the preview and the stage all say v2.
    expect(await t.repo.latestVersion('pol1')).toBe(active);
    expect(await nextOf(t)).toBe(active + 1);
    expect(await t.repo.getVersion('pol1', first.version)).toBeNull();
    t.site.draft = OTHER_EDIT;
    const second = await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    expect(second.version).toBe(first.version);
    // Audit: the discarded staging is kept (who, when, the previewed text, withdrawn); it no longer owns the number.
    expect(await t.repo.getStaging(discarded.id)).toMatchObject({ status: 'withdrawn', stagedBy: LEAD, expected: discarded.expected });
    // The new v2 is whole: its own rules only, and it goes live on publish.
    expect(await t.versions()).toEqual({ active: [active], staged: [second.version] });
    expect(await t.publish(OTHER_EDIT)).toMatchObject({ kind: 'activated', version: second.version });
  });

  it('re-staging over a staged change frees the replaced number once the new one is unstaged too', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps); // v2
    t.site.draft = OTHER_EDIT;
    const replaced = await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps); // v3 replaces v2 (v2 never live)
    expect(replaced.version).toBe(3);
    expect(await t.repo.getVersion('pol1', 2)).toBeNull();
    await unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps);
    expect(await nextOf(t)).toBe(2);
  });

  it('never frees a number that went live, or that a decision cites', async () => {
    const t = await setup();
    // v2 goes live; v3 is staged and unstaged: v3 is free, v2 never is.
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    await t.publish(EDITED);
    expect(await t.repo.reclaimVersion('pol1', 2, (await t.repo.getVersion('pol1', 2))!.id, (await t.repo.latestStaging('pol1'))!.id)).toBe(false);
    expect(await t.repo.getVersion('pol1', 2)).not.toBeNull();
    t.site.draft = OTHER_EDIT;
    expect((await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps)).version).toBe(3);
    // A decision citing v3 (whatever logged it) keeps the number.
    await t.repo.logDecision({ issueKey: 'RFS-1', policyId: 'pol1', ruleId: 'x', ruleVersion: 3, policyVersion: 3, result: 'block', reason: 'r', evidence: {}, at: T0 });
    await unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps);
    expect(await t.repo.getVersion('pol1', 3)).not.toBeNull();
    expect(await nextOf(t)).toBe(4);
  });

  it('an unstage that lands while the publish activates keeps the number (it went live)', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const racing = {
      ...t.trigger,
      repo: Object.assign(Object.create(t.repo), {
        markStagingActive: async (sid: string, pv: number, at: string) => {
          await unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps); // the whole unstage, between activation and mark
          return t.repo.markStagingActive(sid, pv, at);
        },
      }) as MemoryRepo,
    };
    t.site.published = { ...t.site.published, version: 4, body: EDITED };
    expect(await onPageUpdated(t.event(), racing)).toMatchObject({ kind: 'activated', version: 2, unstagedLate: true });
    expect(await t.repo.getVersion('pol1', 2)).toMatchObject({ pageVersion: 4 });
    expect(await nextOf(t)).toBe(3);
  });

  it('concurrency: two tabs staging at once after a discard get one v2, the other is told to reload; nothing is lost', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    await unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps);
    const a = await t.preview(); // EDITED again: the discarded preview is reused
    t.site.draft = OTHER_EDIT;
    const b = await t.preview();
    const results = await Promise.allSettled([stageChange({ replayId: a }, CONTEXT, t.deps), stageChange({ replayId: b }, CONTEXT, t.deps)]);
    const ok = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof stageChange>>> => r.status === 'fulfilled');
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok.map((r) => r.value.version)).toEqual([2]);
    expect(refused.map((r) => r.reason.message)).toEqual([STAGE_RACED]);
    // The winner's v2 is whole: its version row, its staging, its staged rules (one set, never mixed).
    const st = (await t.repo.latestStaging('pol1'))!;
    expect(st).toMatchObject({ status: 'staged', version: 2 });
    expect(await t.repo.getVersion('pol1', 2)).not.toBeNull();
    expect((await t.repo.listRules('pol1', 'staged')).every((r) => r.version === 2)).toBe(true);
    expect((await t.repo.listRules('pol1', 'staged')).length).toBe(2);
    // A reclaim racing the winner never takes its staged number from it.
    expect(await t.repo.reclaimVersion('pol1', 2, (await t.repo.getVersion('pol1', 2))!.id, (await t.repo.latestStaging('pol1'))!.id)).toBe(false);
  });

  it('concurrency: a late reclaim of the discarded v2, landing between the new v2 row and its staging, never deletes the new row', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const discardedRow = (await t.repo.getVersion('pol1', 2))!.id;
    const discardedStaging = (await t.repo.latestStaging('pol1'))!.id;
    // The first unstage's reclaim is slow: it lands later, below.
    const slow = { ...t.deps, repo: Object.assign(Object.create(t.repo), { reclaimVersion: async () => false }) as MemoryRepo };
    await unstageChange({ pageId: PAGE_ID }, CONTEXT, slow);
    await t.repo.reclaimVersion('pol1', 2, discardedRow, discardedStaging); // a retry frees it
    t.site.draft = OTHER_EDIT;
    const b = await t.preview();
    let reclaimed: boolean | undefined;
    const racing = {
      ...t.deps,
      repo: Object.assign(Object.create(t.repo), {
        saveRules: async (...args: Parameters<MemoryRepo['saveRules']>) => {
          // the discarded row's reclaim, and an unpinned guess at the new row, both land right after createVersion
          reclaimed = (await t.repo.reclaimVersion('pol1', 2, discardedRow, discardedStaging)) || (await t.repo.reclaimVersion('pol1', 2, 'some-other-row', discardedStaging));
          return t.repo.saveRules(...args);
        },
      }) as MemoryRepo,
    };
    expect((await stageChange({ replayId: b }, CONTEXT, racing)).version).toBe(2);
    expect(reclaimed).toBe(false);
    expect(await t.repo.getVersion('pol1', 2)).not.toBeNull();
    expect(await t.publish(OTHER_EDIT)).toMatchObject({ kind: 'activated', version: 2 });
  });
});

describe('task 16p bug 3 review: nothing stale shares (policy, version) with the version that reuses the number', () => {
  it('discard v2, re-stage v2, publish it; the old staging ages out and is purged: v2\'s notices stay, no second comment', async () => {
    const { STAGING_RETENTION_DAYS } = await import('../../src/store/repo');
    const day = 86_400_000;
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const old = (await t.repo.latestStaging('pol1'))!;
    await unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps);
    // The discarded staging no longer holds the number (it keeps it as -2 for the record).
    expect(await t.repo.getStaging(old.id)).toMatchObject({ status: 'withdrawn', version: -old.version });

    t.site.now = new Date(Date.parse(T0) + 10 * day);
    const again = await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    expect(again.version).toBe(old.version);
    await t.publish(EDITED);
    const comments = t.site.comments.length;
    expect(comments).toBe(2);
    const staleBefore = t.site.now.toISOString();
    expect(await t.repo.claimNotice('pol1', again.version, 'RFS-1', staleBefore)).toBe(false);

    // The old staging ages out; the new one doesn't.
    t.site.now = new Date(Date.parse(T0) + (STAGING_RETENTION_DAYS + 1) * day);
    expect(await dailyPurge({ repo: t.repo })).toMatchObject({ stagings: 1 });
    expect(await t.repo.getStaging(old.id)).toBeNull();
    expect(await t.repo.latestStaging('pol1')).toMatchObject({ status: 'active', version: again.version });
    // v2's dedupe is intact: no claim can be taken, and a redelivered publish comments on nobody.
    expect(await t.repo.claimNotice('pol1', again.version, 'RFS-1', staleBefore)).toBe(false);
    expect(await t.repo.claimNotice('pol1', again.version, 'RFS-2', staleBefore)).toBe(false);
    await onPageUpdated(t.event(), t.trigger);
    expect(t.site.comments).toHaveLength(comments);
  });

  it('the purge never deletes the notices of a (policy, version) that a newer staging still holds', async () => {
    const { STAGING_RETENTION_DAYS } = await import('../../src/store/repo');
    const day = 86_400_000;
    const t = await setup();
    // A stale staging that still says v2 (a legacy row, or a reclaim that never renumbered it) beside a live v2.
    await t.repo.createStaging({
      id: 'stale', policyId: 'pol1', version: 2, stagedBy: LEAD, stagedAt: T0, basePageVersion: 3, expected: [], openAffected: [],
      changedRuleIds: [], notPreviewed: [], status: 'withdrawn',
    });
    t.site.now = new Date(Date.parse(T0) + 10 * day);
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    await t.publish(EDITED);
    t.site.now = new Date(Date.parse(T0) + (STAGING_RETENTION_DAYS + 1) * day);
    expect(await dailyPurge({ repo: t.repo })).toMatchObject({ stagings: 1 });
    expect(await t.repo.claimNotice('pol1', 2, 'RFS-1', T0)).toBe(false);
  });
});

describe('fix round 1 S4: a publish never stamps a version row it did not read the text of', () => {
  it('a publish trigger racing a reused number: v2 is discarded and re-staged with other text mid-trigger; nothing activates', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps); // v2 = EDITED (row A)
    t.site.draft = OTHER_EDIT;
    const otherPreview = await t.preview();
    let calls = 0;
    let rowB = '';
    const racing = {
      ...t.trigger,
      repo: Object.assign(Object.create(t.repo), {
        getVersion: async (policyId: string, version: number) => {
          // the stamp's read: just before it, v2 is unstaged (row A freed) and re-staged as v2 with OTHER text (row B)
          if (++calls === 2) {
            await unstageChange({ pageId: PAGE_ID }, CONTEXT, t.deps);
            expect((await stageChange({ replayId: otherPreview }, CONTEXT, t.deps)).version).toBe(2);
            rowB = (await t.repo.getVersion('pol1', 2))!.id;
          }
          return t.repo.getVersion(policyId, version);
        },
      }) as MemoryRepo,
    };
    t.site.published = { ...t.site.published, version: 4, body: EDITED };
    expect(await onPageUpdated(t.event(), racing)).toEqual({ kind: 'nothing-staged' });
    // Row B is untouched and still waits for ITS text; v1 stays in force.
    expect(await t.repo.getVersion('pol1', 2)).toMatchObject({ id: rowB, pageVersion: 0 });
    expect(await t.versions()).toEqual({ active: [1], staged: [2] });
    expect(await t.publish(OTHER_EDIT)).toMatchObject({ kind: 'activated', version: 2 });
  });

  it('stampVersion is a compare-and-set on the row id and the page version read', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const row = (await t.repo.getVersion('pol1', 2))!;
    expect(await t.repo.stampVersion('pol1', 2, 'another-row', 0, 4)).toBe(false);
    expect(await t.repo.stampVersion('pol1', 2, row.id, 3, 4)).toBe(false); // not the value read
    expect(await t.repo.stampVersion('pol1', 2, row.id, 0, 4)).toBe(true);
    expect(await t.repo.getVersion('pol1', 2)).toMatchObject({ id: row.id, pageVersion: 4 });
    expect(await t.repo.stampVersion('pol1', 2, row.id, 0, 5)).toBe(false); // already stamped by someone else
  });
});

describe('task 16q: the editor quote reads a waiting edit forwards (in force struck, edit underlined)', () => {
  const OLD = SENTENCES.find((x) => x.text.includes('$500'))!.text;
  const NEW = splitSentences(EDITED).find((x) => x.text.includes('$300'))!.text;
  /** The quoted §2 and the diff its words show (SentenceText runs wordDiff(before, text)). */
  const quotedMain = (state: Awaited<ReturnType<typeof getPolicyState>>) => {
    const q = sentencesWithEdit(state);
    const main = q.find((x) => /\$(500|300|350)\b/.test(x.text))!;
    return { q, main, parts: main.diff === 'changed' && main.before ? wordDiff(main.before, main.text) : [] };
  };

  it('staged, not yet published: $500 struck -> $300 underlined, the staged rule not "changed since the draft"', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    const state = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps);
    expect(state.staging).toMatchObject({ version: 2, state: 'staged' });
    expect(state.stagedChange).toBe(true);
    // the root cause: the server's diff runs from the staged version (old side) to the published page (new side)
    const raw = state.sentences.find((x) => x.diff === 'changed')!;
    expect(raw).toMatchObject({ text: OLD, before: NEW });
    const { q, main, parts } = quotedMain(state);
    expect(policyTextTitle(state, q)).toBe('Policy text · staged edit');
    expect(main).toMatchObject({ text: NEW, before: OLD, change: 'staged' });
    expect(parts).toEqual(wordDiff(OLD, NEW));
    expect(parts.filter((p) => p.kind === 'del').map((p) => p.text).join('')).toContain('$500');
    expect(parts.filter((p) => p.kind === 'ins').map((p) => p.text).join('')).toContain('$300');
    expect(state.rules.staged.length).toBeGreaterThan(0);
    expect(state.rules.staged.every((r) => r.cites.every((c) => !c.changed))).toBe(true);
  });

  it('fix round 1: a later version approved in the editor (staged rules, no live staging row) reads forwards too', async () => {
    const t = await setup();
    // v2 drafted with $300 while the published page still says $500 (v1 in force); its draft rules approved in the editor
    const sentences = splitSentences(EDITED);
    await t.repo.saveVersion({ id: 'v2', policyId: 'pol1', version: 2, pageVersion: 3, sentences, publishedAt: T0, source: 'fallback' });
    const cat = { ...CAT, sentences: new Map(sentences.map((x) => [x.id, x])) };
    const rules = fallbackCandidates(sentences, cat, 'RFS').candidates.map((c, i) => buildRule(c, i + 1, cat, { policyId: 'pol1', version: 2, projectKey: 'RFS', id: `v2-${i + 1}` }).rule!);
    await t.repo.saveRules(rules, { createdBy: LEAD });
    const approved = await approveRules({ pageId: PAGE_ID, projectKey: 'RFS', ruleIds: rules.map((r) => r.id) }, CONTEXT, t.deps);
    expect(approved).toMatchObject({ activatesOnPublish: true });
    expect(await t.versions()).toEqual({ active: [1], staged: [2] });
    expect((await t.repo.latestStaging('pol1'))?.status ?? null).not.toBe('staged');

    const state = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps);
    expect(state.stagedChange).toBe(true);
    const { q, main, parts } = quotedMain(state);
    expect(main).toMatchObject({ text: NEW, before: OLD, change: 'staged' });
    expect(parts).toEqual(wordDiff(OLD, NEW));
    expect(policyTextTitle(state, q)).toBe('Policy text · staged edit');
    expect(state.rules.staged.every((r) => r.cites.every((c) => !c.changed))).toBe(true);

    // the page published with other text ($350): the page is the newer text, read as it is
    await t.publish(OTHER_EDIT);
    const differs = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps);
    expect(differs.stagedChange).toBeUndefined();
    const d = quotedMain(differs);
    expect(d.main).toMatchObject({ before: NEW, diff: 'changed' });
    expect(d.main.text).toContain('$350');
    expect(d.main.change).toBeUndefined();
    expect(policyTextTitle(differs, d.q)).toBe(`Policy text · page edit ${differs.pageVersion}`);
  });

  it('an unstaged page draft: $500 struck -> $300 underlined, from the page draft', async () => {
    const t = await setup(); // the page draft says $300, nothing previewed or staged
    const state = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps);
    expect(state.stagedChange).toBeUndefined();
    expect(state.pageDraftDiffers).toBe(true);
    const { main, parts } = quotedMain(state);
    expect(main).toMatchObject({ text: NEW, before: OLD, change: 'draft' });
    expect(parts).toEqual(wordDiff(OLD, NEW));
    expect(policyTextTitle(state, sentencesWithEdit(state))).toBe('Policy text · page draft');
  });

  it('published with the staged text (equal): no diff; published with other text: the page change reads as before', async () => {
    const t = await setup();
    await stageChange({ replayId: await t.preview() }, CONTEXT, t.deps);
    expect(await t.publish(OTHER_EDIT)).toMatchObject({ kind: 'differs' });
    const differs = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps);
    expect(differs.stagedChange).toBeUndefined();
    // v2 drafted $300, the page now says $350: the page is the newer text
    const d = quotedMain(differs);
    const OTHER_TEXT = splitSentences(OTHER_EDIT).find((x) => x.text.includes('$350'))!.text;
    expect(d.main).toMatchObject({ text: OTHER_TEXT, before: NEW });
    expect(d.main.change).toBeUndefined();

    expect(await t.publish(EDITED)).toMatchObject({ kind: 'activated', version: 2 });
    const live = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps);
    expect(live.stagedChange).toBeUndefined();
    expect(live.pageDraftDiffers).toBeUndefined();
    const { q, parts } = quotedMain(live);
    expect(parts).toEqual([]);
    expect(q.every((x) => x.diff === 'same' && x.before === undefined && x.change === undefined)).toBe(true);
    expect(policyTextTitle(live, q)).toBe(`Policy text · page edit ${live.pageVersion}`);
  });
});
