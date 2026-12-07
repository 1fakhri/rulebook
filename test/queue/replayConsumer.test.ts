import { describe, expect, it, vi } from 'vitest';
import type { ChangeHistory } from '../../src/domain/replay';
import { PlatformError } from '../../src/platform/http';
import type { JiraIssue } from '../../src/platform/jira';
import {
  REPLAY_CHUNK, runReplay, windowJql, withBackoff, type ConsumerDeps, type ReplayInput, type StoredReplayResult,
} from '../../src/queue/replayConsumer';
import { JUDGE, SAMPLE_GROUP, SAMPLE_SEED, generateSample, historyOf, sampleRule } from '../../src/sample/data';
import { MemoryRepo } from '../../src/store/memoryRepo';

const NOW = '2026-01-02T00:00:00.000Z';
const AMOUNT = 'customfield_20001';
const PLAN = 'customfield_20002';
const DATE = 'customfield_20003';
const PAID = '10400';
const ids = { amount: AMOUNT, plan: PLAN, toStatusId: PAID, transitionId: '31' };

/** The generator's 145 requests as Jira would return them (history one minute apart from 2026-01-01). */
function sampleSite(projectTypeKey = 'business') {
  const sample = generateSample(SAMPLE_SEED, '2026-12-05');
  const base = Date.parse('2026-01-01T00:00:00.000Z');
  const toId: Record<string, string> = { paid: PAID, approved: '10022', requested: '10023' };
  const issues: JiraIssue[] = [];
  const logs = new Map<string, ChangeHistory[]>();
  for (const r of sample.requests) {
    const id = String(10000 + r.seq);
    issues.push({
      id,
      key: `RFS-${r.seq}`,
      fields: {
        [AMOUNT]: r.amount,
        [PLAN]: { value: r.plan },
        [DATE]: r.requestDate,
        reporter: { accountId: r.requesterIsJudge ? JUDGE : 'rulebook-app' },
        creator: { accountId: 'rulebook-app' },
        status: { statusCategory: { key: r.open ? 'new' : 'done' } },
        project: { key: 'RFS', projectTypeKey },
      },
    });
    logs.set(id, historyOf(r, base).map((h) => ({
      at: h.at, accountId: h.accountId, displayName: h.displayName,
      items: [{ fieldId: 'status', from: null, fromString: null, to: toId[h.to], toString: h.toName }],
    })));
  }
  return { sample, issues, logs };
}

const input = (over: Partial<ReplayInput> = {}): ReplayInput => ({
  v: 1,
  projectKey: 'RFS',
  jql: windowJql('RFS', [PAID], '2025-12-03T00:00:00.000Z'),
  expected: 145,
  windowDays: 30,
  windowStart: '2025-12-03T00:00:00.000Z',
  windowEnd: NOW,
  oldRules: [sampleRule(500, ids)],
  newRules: [sampleRule(300, ids)],
  fields: [{ id: AMOUNT, name: 'Amount', type: 'number' }, { id: PLAN, name: 'Customer plan', type: 'option' }],
  requestDateFieldId: DATE,
  sentences: [],
  notPreviewed: [],
  ...over,
});

function setup(site = sampleSite()) {
  const repo = new MemoryRepo(() => new Date(NOW));
  const calls = { search: 0, changelog: 0, approvals: 0, groups: [] as string[], sleeps: [] as number[] };
  const progress: number[] = [];
  const update = repo.updateReplay.bind(repo);
  repo.updateReplay = async (id, patch) => {
    if (patch.progress !== undefined) progress.push(patch.progress);
    return update(id, patch);
  };
  const deps: ConsumerDeps = {
    repo,
    prepare: async () => {},
    searchPage: vi.fn(async (_jql: string, _fields: string[], token?: string) => {
      calls.search++;
      const start = token ? Number(token) : 0;
      const issues = site.issues.slice(start, start + REPLAY_CHUNK);
      const next = start + REPLAY_CHUNK < site.issues.length ? String(start + REPLAY_CHUNK) : undefined;
      return { issues, ...(next ? { nextPageToken: next } : {}) };
    }),
    bulkChangelogs: vi.fn(async (issueIds: string[]) => {
      calls.changelog++;
      return new Map(issueIds.map((id) => [id, site.logs.get(id) ?? []]));
    }),
    getApprovals: vi.fn(async () => {
      calls.approvals++;
      return { present: false, entries: [] };
    }),
    getUserGroups: vi.fn(async (accountId: string) => {
      calls.groups.push(accountId);
      return accountId === JUDGE ? [SAMPLE_GROUP] : [];
    }),
    getRequestTypeFieldId: async () => undefined,
    now: () => new Date(NOW),
    sleep: async (ms: number) => {
      calls.sleeps.push(ms);
    },
  };
  const start = async (over: Partial<ReplayInput> = {}) => {
    await repo.createReplay({
      id: 'rp1', policyId: 'p1', fromVersion: 1, draftHash: 'h', windowStart: '2025-12-03T00:00:00.000Z', windowEnd: NOW,
      createdBy: 'acc-lead', input: input(over),
    });
  };
  const result = async () => {
    const r = (await repo.getReplay('rp1'))!;
    return { replay: r, result: r.result as StoredReplayResult };
  };
  return { site, repo, deps, calls, progress, start, result };
}

describe('replay consumer', () => {
  it("processes the window in chunks of 100, updating progress after each, and counts the generator's newly blocked", async () => {
    const { site, deps, calls, progress, start, result } = setup();
    await start();
    await runReplay('rp1', deps);
    const { replay, result: res } = await result();
    expect(replay.status).toBe('done');
    expect(replay.progress).toBe(100);
    expect(calls.search).toBe(2); // 100 + 45
    expect(calls.changelog).toBe(2);
    expect((deps.bulkChangelogs as any).mock.calls[0][0]).toHaveLength(100);
    expect((deps.bulkChangelogs as any).mock.calls[0][1]).toEqual(['status', AMOUNT, PLAN]);
    expect(progress).toEqual([0, 69, 99, 100]); // running, after chunk 1 (100 of 145), after chunk 2 (capped until done), done
    expect(res.rows).toHaveLength(145);
    expect(res.partial).toBe(false);
    expect(res.failed).toEqual([]);
    const newly = res.rows.filter((r) => !r.open && r.after === 'block' && r.before !== 'block');
    expect(newly).toHaveLength(site.sample.counts.newlyBlocked);
    const open = res.rows.filter((r) => r.open && r.after === 'block' && r.before !== 'block');
    expect(open).toHaveLength(site.sample.counts.openAffected);
    // Row details: Request date from the field, amount, plan, approvers at the time.
    const row = res.rows.find((r) => r.key === 'RFS-1')!;
    expect(row).toMatchObject({ date: site.sample.requests[0].requestDate, dateSource: 'request', amount: site.sample.requests[0].amount });
    expect(row.values).toEqual([{ field: 'Customer plan', value: site.sample.requests[0].plan }]);
    // Groups are read once per approver per run; business projects never ask JSM.
    expect(calls.groups).toEqual([JUDGE]);
    expect(calls.approvals).toBe(0);
  });

  it('records a failed chunk (keys and a plain reason) and carries on with the rest', async () => {
    const { deps, start, result } = setup();
    let n = 0;
    const inner = deps.bulkChangelogs;
    deps.bulkChangelogs = async (issueIds, fieldIds) => {
      if (++n === 1) throw new PlatformError(500, 'bulkChangelogs');
      return inner(issueIds, fieldIds);
    };
    await start();
    await runReplay('rp1', deps);
    const { replay, result: res } = await result();
    expect(replay.status).toBe('done');
    expect(res.partial).toBe(true);
    expect(res.failed).toHaveLength(1);
    expect(res.failed[0].keys).toHaveLength(100);
    expect(res.failed[0].keys[0]).toBe('RFS-1');
    expect(res.failed[0].reason).toBe("Jira didn't answer for these requests (HTTP 500).");
    expect(res.rows).toHaveLength(45);
  });

  it('backs off and retries when Jira answers 429', async () => {
    const { deps, calls, start, result } = setup();
    let n = 0;
    const inner = deps.bulkChangelogs;
    deps.bulkChangelogs = async (issueIds, fieldIds) => {
      if (++n <= 2) throw new PlatformError(429, 'bulkChangelogs');
      return inner(issueIds, fieldIds);
    };
    await start();
    await runReplay('rp1', deps);
    const { result: res } = await result();
    expect(res.failed).toEqual([]);
    expect(res.rows).toHaveLength(145);
    expect(calls.sleeps).toEqual([1000, 2000]);
  });

  it('fails the replay with a plain reason when the first search fails', async () => {
    const { deps, start, result } = setup();
    deps.searchPage = async () => {
      throw new PlatformError(400, 'searchIssues');
    };
    await start();
    await runReplay('rp1', deps);
    const { replay, result: res } = await result();
    expect(replay.status).toBe('failed');
    expect(res.error).toBe("Jira didn't answer for these requests (HTTP 400).");
  });

  it('reads JSM approvals only for service desk projects', async () => {
    const { deps, calls, start } = setup(sampleSite('service_desk'));
    await start();
    await runReplay('rp1', deps);
    expect(calls.approvals).toBe(145);
  });

  it('does nothing for a replay that already finished (redelivered event) or does not exist', async () => {
    const { repo, deps, calls, start } = setup();
    await start();
    await repo.updateReplay('rp1', { status: 'done', progress: 100, result: { rows: [] } });
    await runReplay('rp1', deps);
    await runReplay('nope', deps);
    expect(calls.search).toBe(0);
  });

  it('fails a replay whose stored input is unreadable', async () => {
    const { repo, deps } = setup();
    await repo.createReplay({ id: 'rp2', policyId: 'p1', fromVersion: 1, draftHash: 'h', windowStart: 'a', windowEnd: 'b', input: { v: 9 } });
    await runReplay('rp2', deps);
    expect((await repo.getReplay('rp2'))!.status).toBe('failed');
  });
});

describe('windowJql', () => {
  it('past requests that entered a governed status since the window start (a day early), and open ones', () => {
    expect(windowJql('RFS', ['10400'], '2026-11-07T09:00:00.000Z')).toBe(
      'project = "RFS" AND (status CHANGED TO 10400 AFTER "2026/11/06" OR (statusCategory != Done AND status NOT IN (10400))) ORDER BY created ASC',
    );
    expect(windowJql('RFS', ['1', '2'], '2026-11-07T00:00:00.000Z')).toContain(
      '(status CHANGED TO 1 AFTER "2026/11/06" OR status CHANGED TO 2 AFTER "2026/11/06" OR (statusCategory != Done AND status NOT IN (1, 2)))',
    );
    expect(() => windowJql('RFS', ['10400 OR 1=1'], '2026-11-07T00:00:00.000Z')).toThrow();
    expect(() => windowJql('rfs"', ['1'], '2026-11-07T00:00:00.000Z')).toThrow();
  });
});

describe('withBackoff', () => {
  it('retries 429 with doubling waits, then gives up; other errors throw at once', async () => {
    const sleeps: number[] = [];
    const sleep = async (ms: number) => {
      sleeps.push(ms);
    };
    const always429 = vi.fn(async () => {
      throw new PlatformError(429, 'x');
    });
    await expect(withBackoff(always429, sleep)).rejects.toMatchObject({ status: 429 });
    expect(always429).toHaveBeenCalledTimes(4);
    expect(sleeps).toEqual([1000, 2000, 4000]);
    const other = vi.fn(async () => {
      throw new PlatformError(500, 'x');
    });
    await expect(withBackoff(other, sleep)).rejects.toMatchObject({ status: 500 });
    expect(other).toHaveBeenCalledTimes(1);
  });
});
