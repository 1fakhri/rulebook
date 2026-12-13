import { describe, expect, it, vi } from 'vitest';
import type { FieldCatalog, TransitionCatalog } from '../../src/domain/parseFallback';
import type { Rule } from '../../src/domain/rules';
import { splitSentences } from '../../src/domain/sentences';
import type { PageStorage } from '../../src/platform/confluence';
import { PlatformError } from '../../src/platform/http';
import type { ReplayInput, StoredReplayResult } from '../../src/queue/replayConsumer';
import { editorResolver, fallbackCandidates } from '../../src/resolvers/editor';
import {
  NARROW_WINDOW, PREVIEW_EXPIRED, PREVIEW_STALE, PROPOSED_TOO_LONG, START_FAILED, TOO_MANY_OPEN, getReplay, startReplay, type ReplayDeps,
} from '../../src/resolvers/replay';
import { OLDER_OPEN_NOTE } from '../../src/queue/replayConsumer';
import type { ReplayRowView } from '../../src/resolvers/replayTypes';
import { buildRule } from '../../src/rules/builder';
import { planReplayRules } from '../../src/rules/replayPlan';
import { policyStorage } from '../../src/sample/policy';
import { AuthzError } from '../../src/security/authz';
import { LimitError, createLimiter } from '../../src/security/limits';
import { MemoryRepo } from '../../src/store/memoryRepo';
import { windowStartIso } from '../../src/store/repo';

const NOW = '2026-12-07T10:00:00.000Z';
const LEAD = 'acc-lead';
const PAGE_ID = '3407896';
const CONTEXT = { accountId: LEAD, installContext: 'ari:cloud:jira::site/1' };
const GROUP = 'Finance';
const FIELDS: FieldCatalog = [
  { id: 'customfield_20001', name: 'Amount', type: 'number' },
  { id: 'customfield_20002', name: 'Customer plan', type: 'option' },
];
const TRANSITIONS: TransitionCatalog = [
  { id: '11', name: 'Approve', toStatusId: '10022' },
  { id: '31', name: 'Pay refund', toStatusId: '10400' },
];
const PUBLISHED = policyStorage(GROUP);
const EDITED = PUBLISHED.replace('$500', '$300');
const SENTENCES = splitSentences(PUBLISHED);
const CAT = { fields: FIELDS, transitions: TRANSITIONS, issueTypes: ['Task'], groups: [GROUP] };

const page = (body: string): PageStorage => ({ id: PAGE_ID, title: 'Refund policy', spaceId: '1', version: { number: 3 }, body: { storage: { value: body } } });

/** The policy's active rules: the published page parsed and built the way draft-without-Rovo builds them. */
function activeRules(): Rule[] {
  const cat = { ...CAT, sentences: new Map(SENTENCES.map((s) => [s.id, s])) };
  return fallbackCandidates(SENTENCES, cat, 'RFS').candidates.map((c, i) => {
    const built = buildRule(c, i + 1, cat, { policyId: 'pol1', version: 1, projectKey: 'RFS', id: `active-${i + 1}` });
    return { ...built.rule!, status: 'active' as const };
  });
}

type Opts = {
  canEdit?: boolean; admin?: boolean; count?: number; open?: number; older?: number; draft?: string | 'missing'; pushFails?: boolean; visible?: (k: string) => boolean;
};

async function setup(initial: Opts = {}) {
  const opts: Opts = { count: 140, open: 5, older: 0, draft: EDITED, ...initial };
  const repo = new MemoryRepo(() => new Date(NOW));
  const limiter = createLimiter(repo, () => new Date(NOW));
  const order: string[] = [];
  await repo.upsertPolicy({ id: 'pol1', pageId: PAGE_ID, spaceKey: 'RB', title: 'Refund policy', currentVersion: 1, ownerAccountId: LEAD, createdAt: NOW, projectKey: 'RFS' });
  await repo.saveVersion({ id: 'v1', policyId: 'pol1', version: 1, pageVersion: 2, sentences: SENTENCES, publishedAt: NOW });
  await repo.saveRules(activeRules());
  const pushed: string[] = [];
  const visibleCalls: string[][] = [];
  const deps: ReplayDeps = {
    repo,
    prepare: async () => {},
    guarded: (key, kind, run) => {
      order.push(`guarded:${kind}`);
      return limiter.guarded(key, kind, run);
    },
    assertCanEditPage: async () => {
      order.push('editPage');
      if (opts.canEdit === false) throw new AuthzError();
    },
    assertProjectAdmin: async () => {
      order.push('projectAdmin');
      if (opts.admin === false) throw new AuthzError();
    },
    assertCanViewIssue: async () => {},
    getPage: async () => page(PUBLISHED),
    getDraftPage: async () => {
      if (opts.draft === 'missing') throw new PlatformError(404, 'getPageStorage');
      return page(opts.draft ?? PUBLISHED);
    },
    getSpaceKey: async () => 'RB',
    getFields: async () => FIELDS,
    getTransitions: async () => TRANSITIONS,
    getIssueTypes: async () => ['Task'],
    getGroups: async () => [GROUP],
    canViewPage: async () => true,
    getIssueProject: async () => 'RFS',
    check: {
      getIssue: async () => ({ id: '1', key: 'RFS-1', fields: {} }),
      getTransitionsHistory: async () => [],
      getApprovals: async () => ({ present: false, entries: [] }),
      getUserGroups: async () => [],
      getRequestTypeFieldId: async () => undefined,
    },
    now: () => new Date(NOW),
    listAdminProjects: async () => [],
    countIssues: vi.fn(async (jql: string) => {
      order.push('count');
      if (jql.includes('created <')) return opts.older!;
      if (jql.includes('created >=')) return opts.open!;
      return opts.count!;
    }),
    getDateFieldId: async () => 'customfield_20003',
    pushReplay: async (replayId) => {
      order.push('push');
      if (opts.pushFails) throw new Error('queue down');
      pushed.push(replayId);
    },
    visibleIssueKeys: async (keys) => {
      visibleCalls.push(keys);
      return new Set(keys.filter(opts.visible ?? (() => true)));
    },
  };
  return { repo, deps, opts, order, pushed, visibleCalls };
}

describe('startReplay', () => {
  it('L7: a caller over the replay limit is refused before any catalog or count read as the app', async () => {
    const { deps, order } = await setup();
    const reads: string[] = [];
    deps.getTransitions = async () => (reads.push('transitions'), []);
    deps.countIssues = vi.fn(async () => (reads.push('count'), 0));
    deps.guarded = async () => { order.push('guarded:replay'); throw new LimitError(); };
    await expect(startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, deps)).rejects.toThrow(LimitError);
    expect(reads).toEqual([]);
  });

  it('L7: a too-wide window leaves the replay bucket intact, but repeated ones hit the read limit before any more counts', async () => {
    const { deps, repo } = await setup({ count: 1001, open: 0 });
    const { LIMITS } = await import('../../src/security/limits');
    const counts = vi.fn(async () => 1001);
    deps.countIssues = counts;
    const reads = LIMITS.read.buckets[0].limit;
    for (let i = 0; i < reads; i++) await expect(startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, deps)).rejects.toThrow(NARROW_WINDOW);
    expect(counts).toHaveBeenCalledTimes(reads);
    await expect(startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, deps)).rejects.toThrow(LimitError);
    expect(counts).toHaveBeenCalledTimes(reads); // refused before counting
    expect(await repo.reserveLimit(`replay:user:${LEAD}`, windowStartIso(new Date(NOW), 3600))).toBe(1);
  });

  it('rejects windows over 1000', async () => {
    const { repo, deps, order } = await setup({ count: 1001, open: 0 });
    await expect(startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, deps)).rejects.toThrow(NARROW_WINDOW);
    expect(NARROW_WINDOW).toBe('Narrow the window (limit 1,000 requests).');
    // security gate 2 L7 (corrected): a read point paid for the counts and stays spent; no replay point was taken
    expect(order.indexOf('guarded:read')).toBeLessThan(order.indexOf('count'));
    expect(order).not.toContain('guarded:replay');
    expect(order).not.toContain('push');
    const w = windowStartIso(new Date(NOW), 3600);
    expect(await repo.reserveLimit(`read:user:${LEAD}`, w)).toBe(2);
    expect(await repo.reserveLimit(`replay:user:${LEAD}`, w)).toBe(1);
    // a window of exactly 1000 is fine
    const ok = await setup({ count: 1000, open: 0 });
    await expect(startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, ok.deps)).resolves.toMatchObject({ windowDays: 30 });
    expect(await repo.getReplay('x')).toBeNull();
  });

  it('previews the page draft: checks, counts, reserves, stores the rule sets and pushes one event', async () => {
    const { repo, deps, order, pushed } = await setup();
    const out = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, deps);
    expect(order).toEqual(['editPage', 'projectAdmin', 'guarded:read', 'count', 'count', 'count', 'guarded:replay', 'push']); // L7
    expect(pushed).toEqual([out.replayId]);
    expect(out).toMatchObject({ windowDays: 30, windowEnd: NOW, windowStart: '2026-11-07T10:00:00.000Z' });
    // security gate 2 L8: the window count (made as the app, over issues the caller may not view) is never returned
    expect(out).not.toHaveProperty('expected');
    expect(out.sentences).toEqual([
      expect.objectContaining({ kind: 'changed', preview: 'previewed', after: expect.stringContaining('$300') }),
    ]);
    const row = (await repo.getReplay(out.replayId))!;
    expect(row).toMatchObject({ status: 'queued', createdBy: LEAD, policyId: 'pol1', fromVersion: 1 });
    const input = row.input as ReplayInput;
    expect(input.oldRules.map((r) => r.conditions[0].value)).toEqual([500, 5000]);
    expect(input.newRules.map((r) => r.conditions[0].value).sort()).toEqual([300, 5000]);
    expect(input.newRules.find((r) => r.conditions[0].value === 5000)!.id).toBe('active-2'); // unchanged sentence: same rule
    expect(input.jql).toContain('project = "RFS"');
    expect(input.jql).toContain('status CHANGED TO 10400 AFTER "2026/11/06"');
    expect(input.jql).toContain('created >= "2026/09/07"'); // open requests: created in the last 90 days
    expect(input.openSince).toBe('2026-09-08T10:00:00.000Z');
    const counted = (deps.countIssues as any).mock.calls.map((c: string[]) => c[0]);
    expect(counted).toEqual([
      'project = "RFS" AND (status CHANGED TO 10400 AFTER "2026/11/06")',
      'project = "RFS" AND statusCategory != Done AND status NOT IN (10400) AND created >= "2026/09/07"',
      'project = "RFS" AND statusCategory != Done AND status NOT IN (10400) AND created < "2026/09/08"',
    ]);
    expect(out.notes).toEqual([]); // no older open requests: no note
    expect(input.requestDateFieldId).toBe('customfield_20003');
    expect(input.fields.map((f) => f.id)).toEqual(['customfield_20001', 'customfield_20002']);
  });

  it('refuses more than 1,000 open requests with the point refunded, and notes older open requests only when there are some', async () => {
    const many = await setup({ open: 1001 });
    await expect(startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, many.deps)).rejects.toThrow(TOO_MANY_OPEN);
    expect(TOO_MANY_OPEN).toBe('Too many open requests to preview (limit 1,000).');
    expect(many.order).toContain('guarded:read');
    expect(many.order).not.toContain('guarded:replay');
    expect(await many.repo.reserveLimit(`replay:user:${LEAD}`, windowStartIso(new Date(NOW), 3600))).toBe(1); // untouched
    const older = await setup({ older: 3 });
    const out = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, older.deps);
    expect(out.notes).toEqual([OLDER_OPEN_NOTE]);
    expect(OLDER_OPEN_NOTE).toBe("Open requests created more than 90 days ago aren't previewed.");
    expect(await getReplay({ replayId: out.replayId }, CONTEXT, older.deps)).toMatchObject({ notes: [OLDER_OPEN_NOTE] });
  });

  it('refuses a caller who cannot edit the page, or is not a project admin, before the count and the limiter', async () => {
    for (const o of [{ canEdit: false }, { admin: false }]) {
      const { deps, order } = await setup(o);
      await expect(startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, deps)).rejects.toThrow(AuthzError);
      expect(order).not.toContain('count');
      expect(order).not.toContain('guarded:replay');
    }
    const { deps } = await setup();
    await expect(startReplay({ pageId: PAGE_ID }, {}, deps)).rejects.toThrow(AuthzError); // no caller in context
  });

  it('refunds the limiter when the queue push is refused, and marks the replay failed', async () => {
    const { repo, deps } = await setup({ pushFails: true });
    // 7 refused starts in a row: each refunds, so the 6/user/hour limit is never reached.
    for (let i = 0; i < 7; i++) await expect(startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, deps)).rejects.toThrow(START_FAILED);
    const counts = await repo.reserveLimit(`replay:user:${LEAD}`, '2026-12-07T10:00:00.000Z');
    expect(counts).toBe(1); // only this probe's own point
  });

  it('counts a started replay against the 6/user/hour limit', async () => {
    const { deps } = await setup();
    // distinct windows: each is a new replay (an identical one would be reused)
    for (let i = 0; i < 6; i++) await startReplay({ pageId: PAGE_ID, draft: true, windowDays: i + 1 }, CONTEXT, deps);
    await expect(startReplay({ pageId: PAGE_ID, draft: true, windowDays: 7 }, CONTEXT, deps)).rejects.toThrow(LimitError);
  });

  describe('reuse (fix round 1)', () => {
    const at = (ms: number) => () => new Date(Date.parse(NOW) + ms);
    const probe = (repo: MemoryRepo) => repo.reserveLimit(`replay:user:${LEAD}`, '2026-12-07T10:00:00.000Z');

    it('a replay stored before Task 14 (no previewed text) is never reused: it could not be staged', async () => {
      const { repo, deps } = await setup();
      const first = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, deps);
      const stored = (await repo.getReplay(first.replayId))!;
      const { draftSentences: _d, ...oldInput } = stored.input as Record<string, unknown>;
      await repo.createReplay({ ...stored, id: 'old-replay', input: oldInput, createdAt: '2026-12-07T10:00:01.000Z' });
      const again = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, { ...deps, now: at(60_000) });
      expect(again.reused).toBeUndefined();
      expect(again.replayId).not.toBe('old-replay');
    });

    it('reopening the same preview returns the running replay: no count, no limiter point, no push', async () => {
      const { repo, deps, order, pushed } = await setup();
      const first = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, deps);
      order.length = 0;
      const again = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, { ...deps, now: at(5 * 60_000) });
      expect(again).toEqual({ ...first, reused: true });
      expect(first.reused).toBeUndefined();
      expect(order).toEqual(['editPage', 'projectAdmin']); // no count, no guarded:replay, no push
      expect(pushed).toEqual([first.replayId]);
      expect(await probe(repo)).toBe(2); // the first start's point + this probe
    });

    it('the same text as a proposed edit of the draft is the same input; a different window or text is a new replay', async () => {
      const { deps, pushed } = await setup();
      const first = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, deps);
      const sameText = splitSentences(EDITED).map((x) => x.text).join('\n');
      expect((await startReplay({ pageId: PAGE_ID, proposedText: sameText }, CONTEXT, deps)).replayId).toBe(first.replayId);
      const week = await startReplay({ pageId: PAGE_ID, draft: true, windowDays: 7 }, CONTEXT, deps);
      expect(week.replayId).not.toBe(first.replayId);
      expect(week.reused).toBeUndefined();
      const other = await startReplay({ pageId: PAGE_ID, proposedText: sameText.replace('$300', '$250') }, CONTEXT, deps);
      expect(other.replayId).not.toBe(first.replayId);
      expect(pushed).toHaveLength(3);
      // another user never gets this caller's replay
      const lead2 = await startReplay({ pageId: PAGE_ID, draft: true }, { ...CONTEXT, accountId: 'acc-2' }, deps);
      expect(lead2.replayId).not.toBe(first.replayId);
    });

    it('a done replay is reused for 15 minutes, then a new one starts; a failed or stale one is never reused', async () => {
      const { repo, deps } = await setup();
      const first = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, deps);
      await repo.updateReplay(first.replayId, { status: 'done', progress: 100, result: { rows: [], failed: [], partial: false, processed: 0, elapsedMs: 1 } });
      expect((await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, { ...deps, now: at(14 * 60_000) })).replayId).toBe(first.replayId);
      const later = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, { ...deps, now: at(16 * 60_000) });
      expect(later.replayId).not.toBe(first.replayId);
      expect(later.reused).toBeUndefined();

      const f = await setup();
      const failed = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, f.deps);
      await f.repo.updateReplay(failed.replayId, { status: 'failed' });
      expect((await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, f.deps)).replayId).not.toBe(failed.replayId);

      const st = await setup();
      const stale = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, st.deps);
      expect((await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, { ...st.deps, now: at(17 * 60_000) })).replayId).not.toBe(stale.replayId);
    });

    it('refusals the UI acts on carry a typed code', async () => {
      const narrow = await setup({ count: 1001 });
      expect(await editorResolver(startReplay, () => narrow.deps)({ payload: { pageId: PAGE_ID, draft: true }, context: CONTEXT }))
        .toEqual({ ok: false, error: NARROW_WINDOW, code: 'NARROW_WINDOW' });
      const open = await setup({ open: 1001 });
      expect(await editorResolver(startReplay, () => open.deps)({ payload: { pageId: PAGE_ID, draft: true }, context: CONTEXT }))
        .toEqual({ ok: false, error: TOO_MANY_OPEN, code: 'TOO_MANY_OPEN' });
      const { deps } = await setup();
      const r = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, deps);
      expect(await editorResolver(getReplay, () => ({ ...deps, now: at(15 * 86_400_000) }))({ payload: { replayId: r.replayId }, context: CONTEXT }))
        .toEqual({ ok: false, error: PREVIEW_EXPIRED, code: 'PREVIEW_EXPIRED' });
      // other refusals keep no code
      expect(await editorResolver(startReplay, () => deps)({ payload: { pageId: PAGE_ID, windowDays: 0 }, context: CONTEXT }))
        .toEqual({ ok: false, error: 'Choose a window between 1 and 90 days.' });
    });
  });

  it('uses proposedText when given, and rejects text over 60 KB or 200 sentences (never truncates)', async () => {
    const { deps, order } = await setup();
    const text = SENTENCES.map((s) => s.text.replace('$500', '$250')).join('\n');
    const out = await startReplay({ pageId: PAGE_ID, proposedText: text }, CONTEXT, deps);
    expect(out.sentences[0]).toMatchObject({ kind: 'changed', after: expect.stringContaining('$250'), preview: 'previewed' });
    order.length = 0;
    await expect(startReplay({ pageId: PAGE_ID, proposedText: 'x'.repeat(61 * 1024) }, CONTEXT, deps)).rejects.toThrow(PROPOSED_TOO_LONG);
    const many = Array.from({ length: 201 }, (_, i) => `Sentence number ${i}.`).join(' ');
    await expect(startReplay({ pageId: PAGE_ID, proposedText: many }, CONTEXT, deps)).rejects.toThrow(PROPOSED_TOO_LONG);
    await expect(startReplay({ pageId: PAGE_ID, proposedText: 42 }, CONTEXT, deps)).rejects.toThrow();
    expect(order.filter((o) => o === 'guarded:replay' || o === 'count')).toEqual([]);
  });

  it('falls back to the published page when there is no draft, and validates the window', async () => {
    const { deps } = await setup({ draft: 'missing' });
    const out = await startReplay({ pageId: PAGE_ID, draft: true, windowDays: 90 }, CONTEXT, deps);
    expect(out.sentences).toEqual([]); // published = version in force: nothing changed
    expect(out.windowDays).toBe(90);
    await expect(startReplay({ pageId: PAGE_ID, windowDays: 91 }, CONTEXT, deps)).rejects.toThrow(/between 1 and 90 days/);
    await expect(startReplay({ pageId: PAGE_ID, windowDays: 0 }, CONTEXT, deps)).rejects.toThrow(/between 1 and 90 days/);
  });
});

describe('planReplayRules (R2)', () => {
  const active = activeRules();
  const plan = (text: string) => planReplayRules(active, SENTENCES, splitSentences(text), CAT, { policyId: 'pol1', version: 2, projectKey: 'RFS' });

  it('an unchanged sentence keeps its active rule; a changed one is re-parsed', () => {
    const out = plan(EDITED);
    expect(out.oldRules).toEqual(active);
    const kept = out.newRules.find((r) => r.id === 'active-2');
    expect(kept).toBe(active[1]); // the very same rule
    const fresh = out.newRules.find((r) => r.id !== 'active-2')!;
    expect(fresh.conditions[0]).toMatchObject({ op: '>', value: 300 });
    expect(fresh.status).toBe('draft');
    expect(out.newRules).toHaveLength(2);
    expect(out.notPreviewed).toEqual([]);
  });

  it('a changed sentence that does not parse is not previewed: listed, and its active rule carried over', () => {
    const out = plan(PUBLISHED.replace('Refunds over $500 require', 'Refunds over $500 should usually require'));
    expect(out.notPreviewed).toHaveLength(1);
    expect(out.notPreviewed[0].text).toContain('should usually require');
    expect(out.notPreviewed[0].reason).toMatch(/^needs a human \(.+\); not previewed$/);
    expect(out.newRules.map((r) => r.id).sort()).toEqual(['active-1', 'active-2']);
    expect(out.sentences).toEqual([expect.objectContaining({ kind: 'changed', preview: 'not_previewed' })]);
  });

  it('a removed sentence drops its rules; an added requirement that does not parse is listed, other added text is not', () => {
    // the $5,000 sentence (the page's second rule) is removed
    const without = PUBLISHED.replace(SENTENCES.find((x) => x.text.includes('$5,000'))!.text.replace(/&/g, '&amp;'), '');
    const out = plan(`${without}<p>Refunds must be logged in the ledger.</p><p>Our office is in Lisbon.</p>`);
    expect(out.newRules.map((r) => r.id)).toEqual(['active-1']);
    expect(out.sentences).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'removed', preview: 'dropped' }),
      expect.objectContaining({ kind: 'added', preview: 'not_previewed', after: 'Refunds must be logged in the ledger.' }),
      expect.objectContaining({ kind: 'added', preview: 'no_rule', after: 'Our office is in Lisbon.' }),
    ]));
    expect(out.notPreviewed.map((n) => n.text)).toEqual(['"Refunds must be logged in the ledger"']);
  });
});

describe('getReplay', () => {
  const rowOf = (key: string, over: Partial<ReplayRowView> = {}): ReplayRowView => ({
    key, open: false, date: '2026-11-20', dateSource: 'request', values: [], approvers: [], before: 'not_applicable', after: 'block', reason: 'r', ...over,
  });

  async function started(opts: Opts = {}) {
    const s = await setup(opts);
    const out = await startReplay({ pageId: PAGE_ID, draft: true }, CONTEXT, s.deps);
    return { ...s, replayId: out.replayId };
  }

  it('is only for the replay creator', async () => {
    const { deps, replayId } = await started();
    await expect(getReplay({ replayId }, { accountId: 'acc-other' }, deps)).rejects.toThrow(AuthzError);
    await expect(getReplay({ replayId: 'no-such-replay' }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    await expect(getReplay({ replayId: '../x' }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    const queued = await getReplay({ replayId }, CONTEXT, deps);
    expect(queued).toMatchObject({ replayId, status: 'queued', progress: 0 });
    expect(queued).not.toHaveProperty('expected'); // L8
    // ... and only while they can still view the policy page (the replay quotes its sentences)
    deps.canViewPage = async () => false;
    await expect(getReplay({ replayId }, CONTEXT, deps)).rejects.toThrow(AuthzError);
  });

  it("drops rows on issues the caller can't view (one check per 50 keys) and counts only the rows shown", async () => {
    const { repo, deps, replayId, visibleCalls } = await started({ visible: (k) => k !== 'RFS-2' && k !== 'RFS-104' });
    const rows: ReplayRowView[] = [
      rowOf('RFS-1'),
      rowOf('RFS-2'),
      rowOf('RFS-3', { before: 'block', after: 'not_applicable' }),
      ...Array.from({ length: 117 }, (_, i) => rowOf(`RFS-${i + 4}`, { after: 'pass', before: 'pass' })),
      rowOf('RFS-200', { open: true }),
    ];
    const result: StoredReplayResult = {
      rows, failed: [{ keys: ['RFS-104', 'RFS-300'], reason: "Jira didn't answer for these requests (HTTP 500)." }], partial: true, processed: 123, elapsedMs: 4200,
    };
    await repo.updateReplay(replayId, { status: 'done', progress: 100, result });
    const view = await getReplay({ replayId }, CONTEXT, deps);
    expect(visibleCalls.map((c) => c.length)).toEqual([50, 50, 22]);
    expect(view.status).toBe('done');
    expect(view.result!.rows.map((r) => r.key)).not.toContain('RFS-2');
    expect(view.result!.rows.map((r) => r.key)).not.toContain('RFS-104');
    expect(view.result).toMatchObject({
      total: 119, someHidden: true, blockedBefore: 1, blockedAfter: 1, newlyBlocked: ['RFS-1'], newlyAllowed: ['RFS-3'], openAffected: ['RFS-200'],
      partial: true, elapsedMs: 4200,
    });
    expect(view.result!.failed).toEqual([{ keys: ['RFS-300'], reason: "Jira didn't answer for these requests (HTTP 500)." }]);
    // L8: counts over the rows the caller can view only: no hidden count, and "not read" counts visible unread keys
    expect(view.result).not.toHaveProperty('hidden');
    const visibleUnread = view.result!.failed.flatMap((f) => f.keys).length;
    expect(view.result!.notRead).toBe(visibleUnread);
  });

  it('taste-3 ruling 2: with visibleIssues wired, the same visibility search gives each shown row its issue type', async () => {
    const { repo, deps, replayId, visibleCalls } = await started();
    const typed: string[][] = [];
    deps.visibleIssues = async (keys) => {
      typed.push(keys);
      return new Map(keys.filter((k) => k !== 'RFS-2').map((k) => [k, k === 'RFS-3' ? null : { name: 'Task' }] as const));
    };
    const rows = [rowOf('RFS-1'), rowOf('RFS-2'), rowOf('RFS-3')];
    await repo.updateReplay(replayId, { status: 'done', progress: 100, result: { rows, failed: [], partial: false, processed: 3, elapsedMs: 10 } });
    const view = await getReplay({ replayId }, CONTEXT, deps);
    expect(typed).toEqual([['RFS-1', 'RFS-2', 'RFS-3']]);
    expect(visibleCalls).toHaveLength(0); // one search, not two
    expect(view.result!.rows.map((r) => [r.key, r.issueType])).toEqual([['RFS-1', { name: 'Task' }], ['RFS-3', undefined]]);
    // the stored rows are never changed
    expect(((await repo.getReplay(replayId))!.result as StoredReplayResult).rows.some((r) => 'issueType' in r)).toBe(false);
  });

  it('reports a queued or running replay silent for over 16 minutes as failed (without changing it)', async () => {
    const { repo, deps, replayId } = await started();
    deps.now = () => new Date(Date.parse(NOW) + 15 * 60_000);
    expect(await getReplay({ replayId }, CONTEXT, deps)).toMatchObject({ status: 'queued' });
    deps.now = () => new Date(Date.parse(NOW) + 17 * 60_000);
    expect(await getReplay({ replayId }, CONTEXT, deps)).toMatchObject({ status: 'failed', error: PREVIEW_STALE });
    expect((await repo.getReplay(replayId))!.status).toBe('queued');
    expect(PREVIEW_STALE).toBe('The preview took too long and stopped. Try a shorter window.');
  });

  it('refuses replays older than 14 days (after the creator check)', async () => {
    const { deps, replayId } = await started();
    deps.now = () => new Date(Date.parse(NOW) + 15 * 86_400_000);
    await expect(getReplay({ replayId }, CONTEXT, deps)).rejects.toThrow(PREVIEW_EXPIRED);
    expect(PREVIEW_EXPIRED).toBe('This preview has expired. Run it again.');
    await expect(getReplay({ replayId }, { accountId: 'acc-other' }, deps)).rejects.toThrow(AuthzError);
  });

  it('a failed replay gives its plain reason', async () => {
    const { repo, deps, replayId } = await started();
    await repo.updateReplay(replayId, { status: 'failed', result: { rows: [], failed: [], partial: false, processed: 0, elapsedMs: 0, error: 'boom' } });
    const view = await getReplay({ replayId }, CONTEXT, deps);
    expect(view).toMatchObject({ status: 'failed', error: 'boom' });
  });
});
