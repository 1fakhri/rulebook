import { describe, expect, it } from 'vitest';
import type { Rule } from '../../src/domain/rules';
import { MIGRATIONS } from '../../src/store/migrations';
import { MemoryRepo } from '../../src/store/memoryRepo';
import type { PolicyVersion } from '../../src/store/repo';

const rule = (id: string, version: number, status: Rule['status']): Rule => ({
  id, policyId: 'p1', version, status, sentenceIds: ['s1'],
  scope: { projectKey: 'ENG', transitionId: '31', transitionName: 'Done' },
  conditions: [{ fieldId: 'cost', fieldName: 'Cost', op: '>', value: 1000 }],
  exceptions: [],
  requirement: { type: 'approval', group: 'finance', minCount: 1, timing: 'before_transition' },
});
const pv = (version: number, pageVersion: number): PolicyVersion => ({
  id: `pv${version}`, policyId: 'p1', version, pageVersion, sentences: [{ id: 's1' }], publishedAt: '2026-01-01T00:00:00.000Z',
});

describe('repo (MemoryRepo)', () => {
  it('activateStaged retires previous active version', async () => {
    const repo = new MemoryRepo(() => new Date('2026-02-01T00:00:00.000Z'));
    await repo.saveVersion(pv(1, 5));
    await repo.saveVersion(pv(2, 6));
    await repo.saveRules([rule('r1', 1, 'active'), rule('r2', 2, 'staged'), rule('r3', 2, 'staged')]);
    const res = await repo.activateStaged('p1', 6, 'acc-owner');
    expect(res).toEqual({ activated: 2, retired: 1 });
    expect((await repo.listRules('p1', 'retired')).map((r) => r.id)).toEqual(['r1']);
    const active = await repo.listRules('p1', 'active');
    expect(active.map((r) => r.id).sort()).toEqual(['r2', 'r3']);
    expect(active[0].approvedAt).toBe('2026-02-01T00:00:00.000Z');
    expect(active[0].approvedBy).toBe('acc-owner');
    expect(await repo.listRules('p1', 'staged')).toEqual([]);
  });

  it('activateStaged with nothing staged throws and leaves active rules alone', async () => {
    const repo = new MemoryRepo();
    await repo.saveVersion(pv(2, 6));
    await repo.saveRules([rule('r1', 1, 'active')]);
    await expect(repo.activateStaged('p1', 6)).rejects.toThrow(/No staged rules/);
    expect(await repo.listRules('p1', 'active')).toHaveLength(1);
  });

  it('listDecisions filters by policy and result', async () => {
    const repo = new MemoryRepo();
    const base = { issueKey: 'ENG-1', reason: 'r', evidence: { approverAccountIds: ['a1'] } };
    await repo.logDecision({ ...base, policyId: 'p1', result: 'block', at: '2026-01-01T00:00:00.000Z' });
    await repo.logDecision({ ...base, policyId: 'p1', result: 'pass', at: '2026-01-02T00:00:00.000Z' });
    await repo.logDecision({ ...base, policyId: 'p2', result: 'block', at: '2026-01-03T00:00:00.000Z' });
    await repo.logDecision({ ...base, policyId: 'p1', result: 'not_checked', at: '2026-01-04T00:00:00.000Z' });
    expect((await repo.listDecisions({ policyId: 'p1', result: 'block' })).map((d) => d.at)).toEqual(['2026-01-01T00:00:00.000Z']);
    expect(await repo.listDecisions({ policyId: 'p1' })).toHaveLength(3);
    expect(await repo.listDecisions({ result: 'block' })).toHaveLength(2);
    expect(await repo.listDecisions({ result: 'not_checked' })).toHaveLength(1);
  });

  it('purgeReplays deletes older than 14 days', async () => {
    let now = new Date('2026-01-01T00:00:00.000Z');
    const repo = new MemoryRepo(() => now);
    const mk = (id: string) => ({ id, policyId: 'p1', fromVersion: 1, draftHash: 'h', windowStart: 'a', windowEnd: 'b' });
    await repo.createReplay(mk('old'));
    now = new Date('2026-01-10T00:00:00.000Z');
    await repo.createReplay(mk('new'));
    now = new Date('2026-01-16T00:00:00.000Z');
    expect(await repo.purgeReplays()).toBe(1);
    expect(await repo.getReplay('old')).toBeNull();
    expect(await repo.getReplay('new')).not.toBeNull();
  });

  it('decisions survive purge; replays update; samples round-trip; policies upsert by page', async () => {
    const repo = new MemoryRepo(() => new Date('2030-01-01T00:00:00.000Z'));
    await repo.logDecision({ issueKey: 'ENG-1', result: 'override', reason: 'x', evidence: {}, at: '2020-01-01T00:00:00.000Z' });
    await repo.createReplay({ id: 'rp', policyId: 'p1', fromVersion: 1, draftHash: 'h', windowStart: 'a', windowEnd: 'b', createdAt: '2029-12-31T00:00:00.000Z' });
    await repo.updateReplay('rp', { status: 'done', progress: 100, result: { blocked: 3 } });
    expect(await repo.getReplay('rp')).toMatchObject({ status: 'done', progress: 100, result: { blocked: 3 } });
    await repo.purgeReplays();
    expect(await repo.listDecisions()).toHaveLength(1);
    expect(await repo.getSample()).toBeNull();
    await repo.recordSample({ projectKey: 'ENG', pageId: '123', details: { issues: ['ENG-1'] } });
    expect(await repo.getSample('ENG')).toMatchObject({ projectKey: 'ENG', pageId: '123' });
    const p = { id: 'p1', pageId: '123', spaceKey: 'S', title: 'T', currentVersion: 1, ownerAccountId: 'a', createdAt: 'c' };
    await repo.upsertPolicy(p);
    await repo.upsertPolicy({ ...p, title: 'T2' });
    expect((await repo.getPolicyByPage('123'))?.title).toBe('T2');
  });
});

describe('migrations', () => {
  it('are a list of CREATE TABLE statements covering all 6 tables', () => {
    const tables = MIGRATIONS.map((m) => {
      const match = /^CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*)\)$/.exec(m.statement.trim());
      expect(match, m.name).not.toBeNull();
      expect(m.statement.includes(';'), m.name).toBe(false);
      return match![1];
    });
    expect(tables.sort()).toEqual(['decisions', 'policies', 'policy_versions', 'replays', 'rules', 'sample_setups']);
    expect(new Set(MIGRATIONS.map((m) => m.name)).size).toBe(MIGRATIONS.length);
  });
});
