import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FieldCatalog, TransitionCatalog } from '../../src/domain/parseFallback';
import type { ChangeHistory } from '../../src/domain/replay';
import type { Rule } from '../../src/domain/rules';
import { splitSentences } from '../../src/domain/sentences';
import type { PageStorage } from '../../src/platform/confluence';
import type { JiraIssue } from '../../src/platform/jira';
import { REPLAY_CHUNK, runReplay, type ConsumerDeps } from '../../src/queue/replayConsumer';
import { fallbackCandidates } from '../../src/resolvers/editor';
import { getReplay, startReplay, type ReplayDeps } from '../../src/resolvers/replay';
import type { ReplayView } from '../../src/resolvers/replayTypes';
import { buildRule } from '../../src/rules/builder';
import { JUDGE, SAMPLE_GROUP, SAMPLE_SEED, generateSample, historyOf, outcomeOf, sampleRule, type SampleRequest } from '../../src/sample/data';
import { policyStorage } from '../../src/sample/policy';
import { createLimiter } from '../../src/security/limits';
import { MemoryRepo } from '../../src/store/memoryRepo';
import {
  groupRows, headlineFigures, headlineText, layoutDays, layoutStrip, outcomeCounts, stripDate,
} from '../../static/ui/src/previewModel';

/**
 * Task 16e, end to end: the sample as setup really leaves it (every request paid within minutes of setup, Request
 * dates spread over the 29 days before), a preview started at T, then the same preview read at T + 8 h and T + 1 day,
 * and new previews at T + 1 day for 7, 30 and 90 days. The headline, the legend, the tabs and the strip must count the
 * same rows, every past row must sit on the window's axis, and the marks must spread over the window. Expected figures
 * come from the generator's own requests, never typed in.
 */

const SETUP = Date.parse('2026-12-11T02:00:00.000Z'); // the live demo's setup
const T = SETUP + 35 * 60_000; // the first preview, 02:35 UTC
const HOUR = 3_600_000;
const DAY = 86_400_000;
const LEAD = JUDGE;
const PAGE_ID = '3407896';
const CONTEXT = { accountId: LEAD, installContext: 'ari:cloud:jira::site/1' };
const GROUP = SAMPLE_GROUP;
const AMOUNT = 'customfield_20001';
const PLAN = 'customfield_20002';
const DATE = 'customfield_20003';
const PAID = '10400';
const APPROVED = '10022';
const FIELDS: FieldCatalog = [
  { id: AMOUNT, name: 'Amount', type: 'number' },
  { id: PLAN, name: 'Customer plan', type: 'option' },
];
const TRANSITIONS: TransitionCatalog = [
  { id: '11', name: 'Approve', toStatusId: APPROVED },
  { id: '31', name: 'Pay refund', toStatusId: PAID },
];
const PUBLISHED = policyStorage(GROUP);
const EDITED = PUBLISHED.replace('$500', '$300');
const SENTENCES = splitSentences(PUBLISHED);
const CAT = { fields: FIELDS, transitions: TRANSITIONS, issueTypes: ['Task'], groups: [GROUP] };
const page = (body: string): PageStorage => ({ id: PAGE_ID, title: 'Refund policy', spaceId: '1', version: { number: 3 }, body: { storage: { value: body } } });

function activeRules(): Rule[] {
  const cat = { ...CAT, sentences: new Map(SENTENCES.map((s) => [s.id, s])) };
  return fallbackCandidates(SENTENCES, cat, 'RFS').candidates.map((c, i) => {
    const built = buildRule(c, i + 1, cat, { policyId: 'pol1', version: 1, projectKey: 'RFS', id: `active-${i + 1}` });
    return { ...built.rule!, status: 'active' as const };
  });
}

/** The sample site as setup leaves it: each request's real transitions a few seconds apart, all right after SETUP. */
function sampleSite() {
  const sample = generateSample(SAMPLE_SEED, new Date(SETUP).toISOString().slice(0, 10), GROUP);
  const toId: Record<string, string> = { paid: PAID, approved: APPROVED, requested: '10023' };
  const issues: JiraIssue[] = [];
  const logs = new Map<string, ChangeHistory[]>();
  for (const r of sample.requests) {
    const id = String(10000 + r.seq);
    issues.push({
      id,
      key: `RFS-${r.seq}`,
      fields: {
        [AMOUNT]: r.amount, [PLAN]: { value: r.plan }, [DATE]: r.requestDate, created: new Date(SETUP).toISOString(),
        reporter: { accountId: r.requesterIsJudge ? JUDGE : 'rulebook-app' }, creator: { accountId: 'rulebook-app' },
        status: { statusCategory: { key: r.open ? 'new' : 'done' } }, project: { key: 'RFS', projectTypeKey: 'business' },
      },
    });
    // historyOf spaces steps a minute apart from its base: one base per request, all within the setup's half hour
    logs.set(id, historyOf(r, SETUP + r.seq * 10_000).map((h) => ({
      at: h.at, accountId: h.accountId, displayName: 'Judge',
      items: [{ fieldId: 'status', from: null, fromString: null, to: toId[h.to], toString: h.toName }],
    })));
  }
  return { sample, issues, logs };
}

async function world() {
  const clock = { ms: T };
  const now = () => new Date(clock.ms);
  const repo = new MemoryRepo(now);
  const limiter = createLimiter(repo, now);
  const at = new Date(SETUP).toISOString();
  await repo.upsertPolicy({ id: 'pol1', pageId: PAGE_ID, spaceKey: 'RB', title: 'Refund policy', currentVersion: 1, ownerAccountId: LEAD, createdAt: at, projectKey: 'RFS' });
  await repo.saveVersion({ id: 'v1', policyId: 'pol1', version: 1, pageVersion: 2, sentences: SENTENCES, publishedAt: at });
  await repo.saveRules(activeRules());
  const site = sampleSite();
  const pushed: string[] = [];
  const deps: ReplayDeps = {
    repo,
    prepare: async () => {},
    guarded: (key, kind, run) => limiter.guarded(key, kind, run),
    assertCanEditPage: async () => {},
    assertProjectAdmin: async () => {},
    assertCanViewIssue: async () => {},
    getPage: async () => page(PUBLISHED),
    getDraftPage: async () => page(EDITED),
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
    now,
    listAdminProjects: async () => [],
    countIssues: async () => site.issues.length,
    getDateFieldId: async () => DATE,
    pushReplay: async (id) => void pushed.push(id),
    visibleIssueKeys: async (keys) => new Set(keys),
  };
  const consumer: ConsumerDeps = {
    repo,
    // The JQL is Jira's to apply: every sample issue was paid after any window start here, so all of them match.
    searchPage: async (_jql, _fields, token) => {
      const from = token ? Number(token) : 0;
      const next = from + REPLAY_CHUNK;
      return { issues: site.issues.slice(from, next), ...(next < site.issues.length ? { nextPageToken: String(next) } : {}) };
    },
    bulkChangelogs: async (ids) => new Map(ids.map((id) => [id, site.logs.get(id) ?? []])),
    getApprovals: async () => ({ present: false, entries: [] }),
    getUserGroups: async (id) => (id === JUDGE ? [GROUP] : []),
    getRequestTypeFieldId: async () => undefined,
    now,
    sleep: async () => {},
  };
  /** Starts a preview of the edit (the page draft) at the clock's time and runs it to the end. */
  const preview = async (windowDays: number) => {
    const s = await startReplay({ pageId: PAGE_ID, draft: true, windowDays }, CONTEXT, deps);
    if (!s.reused) await runReplay(s.replayId, consumer);
    return s;
  };
  /** Reads a preview at the clock's time, with the browser's clock at the same time. */
  const read = async (replayId: string): Promise<ReplayView> => {
    vi.setSystemTime(clock.ms);
    return getReplay({ replayId }, CONTEXT, deps);
  };
  return { clock, site, preview, read };
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** What a window must hold, straight from the generator: past requests whose Request date is one of its days. */
function expected(requests: SampleRequest[], windowStart: string, windowEnd: string) {
  const at500 = sampleRule(500, undefined, GROUP);
  const at300 = sampleRule(300, undefined, GROUP);
  const blocked = (r: SampleRequest, rule: Rule) => outcomeOf(r, rule, GROUP) === 'block';
  const past = requests.filter((r) => !r.open && r.requestDate >= windowStart.slice(0, 10) && r.requestDate <= windowEnd.slice(0, 10));
  const open = requests.filter((r) => r.open);
  return {
    past: past.length,
    days: new Set(past.map((r) => r.requestDate)).size,
    newlyBlocked: past.filter((r) => blocked(r, at300) && !blocked(r, at500)).length,
    blockedBoth: past.filter((r) => blocked(r, at300) && blocked(r, at500)).length,
    openAffected: open.filter((r) => blocked(r, at300) && !blocked(r, at500)).length,
  };
}

/** Every surface of the preview, read the way the UI reads it (Preview.tsx and OutcomeStrip.tsx). */
function surfaces(view: ReplayView, windowDays: number) {
  const result = view.result!;
  const figures = headlineFigures(view, windowDays)!;
  const groups = groupRows(result.rows);
  const legend = outcomeCounts(result.rows);
  const strip = layoutStrip(result.rows, view.windowStart, view.windowEnd, 1300);
  const narrow = layoutDays(result.rows, view.windowStart, view.windowEnd, 375);
  return { result, figures, headline: headlineText(figures), groups, legend, strip, narrow };
}

/** The headline, legend, tabs and both strips agree, and the strip has a mark for every past row, inside the window. */
function expectOneSourceOfTruth(view: ReplayView, windowDays: number, want: ReturnType<typeof expected>) {
  const s = surfaces(view, windowDays);
  const windowDayCount = Math.round((Date.parse(view.windowEnd.slice(0, 10)) - Date.parse(view.windowStart.slice(0, 10))) / DAY) + 1;
  expect(windowDayCount).toBe(windowDays + 1);
  // the generator's figures
  expect(s.figures.pastTotal).toBe(want.past);
  expect(s.figures.newlyBlocked).toBe(want.newlyBlocked);
  expect(s.figures.openAffected).toBe(want.openAffected);
  expect(s.headline).toContain(`${want.newlyBlocked === 0 ? 'None' : want.newlyBlocked} of the last ${windowDays} days' ${want.past} request`);
  // legend = tabs = headline
  expect(s.legend.newly_blocked).toBe(s.figures.newlyBlocked);
  expect(s.legend.blocked).toBe(want.blockedBoth);
  expect(s.legend.newly_blocked + s.legend.blocked + s.legend.unchanged + s.legend.newly_allowed).toBe(s.figures.pastTotal);
  expect(s.groups.newlyBlocked).toHaveLength(s.figures.newlyBlocked);
  expect(s.groups.unchanged).toHaveLength(s.legend.unchanged + s.legend.blocked);
  expect(s.groups.newlyBlocked.length + s.groups.unchanged.length + s.groups.newlyAllowed.length).toBe(s.figures.pastTotal);
  // the server's own figures over the same rows
  expect(s.result.newlyBlocked).toHaveLength(s.figures.newlyBlocked);
  expect(s.result.rows.filter((r) => !r.open)).toHaveLength(s.figures.pastTotal);
  // the strip: one mark per past row, on the window's axis (never widened), spread over the request days
  expect(s.strip.ticks).toHaveLength(s.figures.pastTotal);
  expect(s.strip.days).toBe(windowDayCount);
  expect(s.strip.ticks.every((t) => t.day >= 0 && t.day < windowDayCount)).toBe(true);
  expect(s.strip.ticks.filter((t) => t.outcome === 'newly_blocked')).toHaveLength(s.figures.newlyBlocked);
  expect(new Set(s.strip.ticks.map((t) => t.day)).size).toBe(want.days);
  expect(s.narrow.days).toBe(windowDayCount);
  expect(s.narrow.columns.reduce((n, c) => n + c.rows.length, 0)).toBe(s.figures.pastTotal);
  expect(s.narrow.columns).toHaveLength(want.days);
  // every mark sits on its row's date, and that date is in the window
  for (const t of s.strip.ticks) {
    expect(stripDate(t.row)).toBe(t.row.date);
    expect(t.row.date >= view.windowStart.slice(0, 10) && t.row.date <= view.windowEnd.slice(0, 10)).toBe(true);
  }
  return s;
}

describe('the preview counts the same rows everywhere, whenever it is read (task 16e)', () => {
  afterEach(() => vi.useRealTimers());

  it('sample setup pays every request within minutes: the rows carry the setup time as transitionAt and their Request date as date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const w = await world();
    const s = await w.preview(30);
    const view = await w.read(s.replayId);
    const past = view.result!.rows.filter((r) => !r.open);
    expect(past.length).toBeGreaterThan(0);
    expect(past.every((r) => r.dateSource === 'request')).toBe(true);
    expect(new Set(past.map((r) => r.transitionAt!.slice(0, 10)))).toEqual(new Set([dayOf(SETUP)]));
    expect(new Set(past.map((r) => r.date)).size).toBeGreaterThan(20);
  });

  it('a 30-day preview computed at T reads the same at T, T + 8 h and T + 1 day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const w = await world();
    const s = await w.preview(30);
    const want = expected(w.site.sample.requests, s.windowStart, s.windowEnd);
    expect(want.past).toBe(w.site.sample.counts.past); // at T every request of the sample is in the last 30 days
    expect(want.days).toBeGreaterThan(20);
    const atT = expectOneSourceOfTruth(await w.read(s.replayId), 30, want);
    for (const later of [8 * HOUR, DAY]) {
      w.clock.ms = T + later;
      const view = await w.read(s.replayId);
      expect(view.windowStart).toBe(s.windowStart);
      expect(view.windowEnd).toBe(s.windowEnd);
      const then = expectOneSourceOfTruth(view, 30, want);
      expect(then.headline).toBe(atT.headline);
      expect(then.legend).toEqual(atT.legend);
      expect(then.strip.ticks.map((t) => [t.row.key, t.day])).toEqual(atT.strip.ticks.map((t) => [t.row.key, t.day]));
    }
  });

  it('within 15 minutes the same edit reuses the replay, whose window and rows still agree; at T + 8 h and T + 1 day it starts a new one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const w = await world();
    const first = await w.preview(30);
    w.clock.ms = T + 10 * 60_000;
    const again = await w.preview(30);
    expect(again.reused).toBe(true);
    expect([again.replayId, again.windowStart, again.windowEnd]).toEqual([first.replayId, first.windowStart, first.windowEnd]);
    expectOneSourceOfTruth(await w.read(again.replayId), 30, expected(w.site.sample.requests, again.windowStart, again.windowEnd));
    for (const later of [8 * HOUR, DAY]) {
      w.clock.ms = T + later;
      const fresh = await w.preview(30);
      expect(fresh.reused).toBeUndefined();
      expect(fresh.windowEnd).toBe(new Date(T + later).toISOString());
      expectOneSourceOfTruth(await w.read(fresh.replayId), 30, expected(w.site.sample.requests, fresh.windowStart, fresh.windowEnd));
    }
  });

  for (const windowDays of [7, 30, 90]) {
    it(`a ${windowDays}-day preview at T and at T + 1 day: headline, legend, tabs and strip agree, marks spread over the window`, async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      for (const at of [T, T + DAY]) {
        const w = await world();
        w.clock.ms = at;
        const s = await w.preview(windowDays);
        const want = expected(w.site.sample.requests, s.windowStart, s.windowEnd);
        expect(want.past).toBeGreaterThan(0);
        expect(want.days).toBeGreaterThan(1);
        if (windowDays === 7) expect(want.past).toBeLessThan(w.site.sample.counts.past); // the week holds only the week's requests
        if (windowDays === 90) expect(want.past).toBe(w.site.sample.counts.past);
        for (const later of [0, 8 * HOUR, DAY]) {
          w.clock.ms = at + later;
          expectOneSourceOfTruth(await w.read(s.replayId), windowDays, want);
        }
      }
    });
  }
});

