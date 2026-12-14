import { describe, expect, it, vi } from 'vitest';
import type { Rule } from '../../src/domain/rules';
import { MIGRATIONS } from '../../src/store/migrations';
import { MemoryRepo } from '../../src/store/memoryRepo';
import { StoreError, normalizeLimit, type PolicyVersion } from '../../src/store/repo';
import { toRule } from '../../src/store/sqlRepo';

const rule = (id: string, version: number, status: Rule['status']): Rule => ({
  id, policyId: 'p1', version, status, sentenceIds: ['s1'],
  scope: { projectKey: 'ENG', transitionId: '31', transitionName: 'Done', toStatusId: '10001' },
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

describe('fix round 1 semantics (MemoryRepo; SqlRepo shares the helpers and mirrors the statements)', () => {
  const policy = { id: 'p1', pageId: '123', spaceKey: 'S', title: 'T', currentVersion: 1, ownerAccountId: 'a', createdAt: 'c1' };

  it('upsertPolicy keys on page_id: keeps id and created_at, updates mutable fields, returns stored policy', async () => {
    const repo = new MemoryRepo();
    await repo.upsertPolicy(policy);
    const out = await repo.upsertPolicy({ ...policy, id: 'other', title: 'T2', spaceKey: 'S2', currentVersion: 4, ownerAccountId: 'b', createdAt: 'c2' });
    expect(out).toEqual({ id: 'p1', pageId: '123', spaceKey: 'S2', title: 'T2', currentVersion: 4, ownerAccountId: 'b', createdAt: 'c1' });
    expect(await repo.getPolicyByPage('123')).toEqual(out);
  });

  it('upsertPolicy throws POLICY_CONFLICT when the id belongs to a different page', async () => {
    const repo = new MemoryRepo();
    await repo.upsertPolicy(policy);
    const err = await repo.upsertPolicy({ ...policy, pageId: '999' }).catch((e) => e);
    expect(err).toBeInstanceOf(StoreError);
    expect(err.code).toBe('POLICY_CONFLICT');
  });

  it('updateReplay on a missing id throws NOT_FOUND', async () => {
    const repo = new MemoryRepo();
    await expect(repo.updateReplay('nope', { status: 'done' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('normalizeLimit: default and max 500, below 1 or NaN falls back to 500', () => {
    expect(normalizeLimit()).toBe(500);
    expect(normalizeLimit(0)).toBe(500);
    expect(normalizeLimit(-5)).toBe(500);
    expect(normalizeLimit(Number.NaN)).toBe(500);
    expect(normalizeLimit(10)).toBe(10);
    expect(normalizeLimit(9999)).toBe(500);
  });

  it('listDecisions orders by at desc then id desc and applies the limit', async () => {
    const repo = new MemoryRepo();
    const base = { issueKey: 'ENG-1', reason: 'r', evidence: {}, result: 'pass' as const };
    await repo.logDecision({ ...base, id: 'a', at: '2026-01-01T00:00:00.000Z' });
    await repo.logDecision({ ...base, id: 'c', at: '2026-01-01T00:00:00.000Z' });
    await repo.logDecision({ ...base, id: 'b', at: '2026-01-01T00:00:00.000Z' });
    await repo.logDecision({ ...base, id: 'z', at: '2025-01-01T00:00:00.000Z' });
    expect((await repo.listDecisions()).map((d) => d.id)).toEqual(['c', 'b', 'a', 'z']);
    expect((await repo.listDecisions({ limit: 2 })).map((d) => d.id)).toEqual(['c', 'b']);
    expect(await repo.listDecisions({ limit: 0 })).toHaveLength(4);
  });

  it('logDecision with a duplicate id throws DUPLICATE', async () => {
    const repo = new MemoryRepo();
    const d = { id: 'x', issueKey: 'E-1', reason: 'r', evidence: {}, result: 'pass' as const, at: 'a' };
    await repo.logDecision(d);
    await expect(repo.logDecision(d)).rejects.toMatchObject({ code: 'DUPLICATE' });
  });

  it('activateStaged picks the highest policy version for a page_version', async () => {
    const repo = new MemoryRepo();
    await repo.saveVersion(pv(2, 7));
    await repo.saveVersion(pv(3, 7));
    await repo.saveRules([rule('r2', 2, 'staged'), rule('r3', 3, 'staged')]);
    const res = await repo.activateStaged('p1', 7);
    expect(res.activated).toBe(1);
    expect((await repo.listRules('p1', 'active')).map((r) => r.id)).toEqual(['r3']);
    expect((await repo.listRules('p1', 'staged')).map((r) => r.id)).toEqual(['r2']);
  });

  it('activateStaged leaves other policies untouched', async () => {
    const repo = new MemoryRepo();
    await repo.saveVersion(pv(2, 6));
    const other = (id: string, status: Rule['status']): Rule => ({ ...rule(id, 2, status), policyId: 'p2' });
    await repo.saveRules([rule('r1', 1, 'active'), rule('r2', 2, 'staged'), other('o1', 'active'), other('o2', 'staged')]);
    await repo.activateStaged('p1', 6);
    expect((await repo.listRules('p2', 'active')).map((r) => r.id)).toEqual(['o1']);
    expect((await repo.listRules('p2', 'staged')).map((r) => r.id)).toEqual(['o2']);
  });

  it('saveVersion on a duplicate (policy, version) keeps the original id', async () => {
    const repo = new MemoryRepo();
    await repo.saveVersion(pv(1, 5));
    await repo.saveVersion({ ...pv(1, 6), id: 'different' });
    await expect(repo.activateStaged('p1', 6)).rejects.toMatchObject({ code: 'NO_STAGED' });
  });

  it('listRules orders by version then id', async () => {
    const repo = new MemoryRepo();
    await repo.saveRules([rule('b', 2, 'draft'), rule('z', 1, 'draft'), rule('a', 2, 'draft')]);
    expect((await repo.listRules('p1')).map((r) => `${r.version}${r.id}`)).toEqual(['1z', '2a', '2b']);
  });

  it('saveRules rejects more than 50 rules for a policy version, allows exactly 50, and saves nothing on rejection', async () => {
    const repo = new MemoryRepo();
    const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => rule(`r${from + i}`, 1, 'draft'));
    await repo.saveRules(many(50));
    await repo.saveRules(many(50)); // re-saving the same rules is an update, not growth
    const err = await repo.saveRules(many(1, 50)).catch((e) => e);
    expect(err).toBeInstanceOf(StoreError);
    expect(err.code).toBe('RULE_CAP');
    expect(err.message).toBe('A policy can have at most 50 rules.');
    expect(await repo.listRules('p1')).toHaveLength(50);
    await repo.saveRules([rule('x', 2, 'draft')]); // other version has its own budget
    await expect(repo.saveRules(many(51, 100))).rejects.toMatchObject({ code: 'RULE_CAP' });
  });

  it('recordSample upserts on project_key: keeps id and created_at, updates page and details', async () => {
    let now = new Date('2026-01-01T00:00:00.000Z');
    const repo = new MemoryRepo(() => now);
    const first = await repo.recordSample({ projectKey: 'ENG', pageId: '1', details: { a: 1 } });
    now = new Date('2026-02-01T00:00:00.000Z');
    const second = await repo.recordSample({ projectKey: 'ENG', pageId: '2', details: { a: 2 } });
    expect(second).toEqual({ ...first, pageId: '2', details: { a: 2 } });
    expect(await repo.getSample('ENG')).toEqual(second);
    await repo.recordSample({ projectKey: 'OPS', pageId: '3' });
    expect(await repo.getSample()).toMatchObject({ projectKey: 'OPS' });
  });

  it('a corrupt rule row fails loudly on read (MemoryRepo and the SQL row mapper)', async () => {
    const repo = new MemoryRepo();
    await repo.saveRules([rule('r1', 1, 'draft')]);
    repo.corruptRule('r1', 1, JSON.stringify({ id: 'r1', policyId: 'p1', version: 1, status: 'draft' }));
    await expect(repo.listRules('p1')).rejects.toThrow();
    expect(() => toRule({
      id: 'r1', policy_id: 'p1', version: 1, status: 'bogus', sentence_ids: '[]',
      scope_json: '{}', conditions_json: '[]', exceptions_json: '[]', requirement_json: '{}',
    })).toThrow();
  });
});

describe('latestReplayFor (Task 13 fix round 1)', () => {
  it("returns the caller's newest replay with that input hash, never another user's", async () => {
    const repo = new MemoryRepo(() => new Date('2026-12-07T10:00:00.000Z'));
    const mk = (id: string, createdBy: string, inputHash: string, createdAt: string) =>
      repo.createReplay({ id, policyId: 'p1', fromVersion: 1, draftHash: 'h', windowStart: 'a', windowEnd: 'b', createdBy, inputHash, createdAt });
    await mk('old', 'acc-1', 'H', '2026-12-07T09:00:00.000Z');
    await mk('new', 'acc-1', 'H', '2026-12-07T09:30:00.000Z');
    await mk('other', 'acc-2', 'H', '2026-12-07T09:45:00.000Z');
    await mk('diff', 'acc-1', 'G', '2026-12-07T09:50:00.000Z');
    expect((await repo.latestReplayFor('acc-1', 'H'))?.id).toBe('new');
    expect((await repo.latestReplayFor('acc-2', 'H'))?.id).toBe('other');
    expect(await repo.latestReplayFor('acc-3', 'H')).toBeNull();
  });
});

describe('task 16p: reclaimVersion (MemoryRepo)', () => {
  const staging = (version: number, status: 'staged' | 'withdrawn' | 'active') => ({
    id: `st${version}${status}`, policyId: 'p1', version, stagedBy: 'a', stagedAt: '2026-01-01T00:00:00.000Z', basePageVersion: 1,
    expected: [], openAffected: [], changedRuleIds: [], notPreviewed: [], status,
  });
  const discarded = async () => {
    const repo = new MemoryRepo();
    await repo.saveVersion(pv(1, 5));
    await repo.saveRules([rule('r1', 1, 'active'), rule('r1', 2, 'retired'), rule('r2', 2, 'retired')]);
    await repo.saveVersion(pv(2, 0));
    await repo.createStaging(staging(2, 'withdrawn'));
    return repo;
  };

  it('frees a never-live version: its row and its retired rules go; the live version and the staging row stay', async () => {
    const repo = await discarded();
    expect(await repo.latestVersion('p1')).toBe(2);
    expect(await repo.reclaimVersion('p1', 2, 'pv2', 'st2withdrawn')).toBe(true);
    expect(await repo.latestVersion('p1')).toBe(1);
    expect((await repo.listRules('p1')).map((r) => `${r.id}@${r.version}`)).toEqual(['r1@1']);
    // the staging stays as the record, under -2: nothing stale shares (p1, 2) with a version that reuses the number
    expect(await repo.getStaging('st2withdrawn')).toMatchObject({ status: 'withdrawn', version: -2 });
  });

  it('refuses a version that went live, has live or staged rules, a live staging, a decision or a notice, or another row id', async () => {
    const cases: [string, (r: MemoryRepo) => Promise<unknown>][] = [
      ['went live', (r) => r.saveVersion(pv(2, 6))],
      ['a staged rule', (r) => r.saveRules([rule('r3', 2, 'staged')])],
      ['a live staging', (r) => r.createStaging(staging(2, 'active'))],
      ['a decision', (r) => r.logDecision({ issueKey: 'ENG-1', policyId: 'p1', policyVersion: 2, result: 'block', reason: 'x', evidence: {}, at: 'a' })],
      ['a notice', (r) => r.claimNotice('p1', 2, 'ENG-1', 'z')],
    ];
    for (const [why, make] of cases) {
      const repo = await discarded();
      await make(repo);
      expect(await repo.reclaimVersion('p1', 2, 'pv2', 'st2withdrawn'), why).toBe(false);
      expect(await repo.latestVersion('p1'), why).toBe(2);
      // S5: the staging was renumbered first; a refused delete puts it back
      expect((await repo.getStaging('st2withdrawn'))?.version, why).toBe(2);
    }
    expect(await (await discarded()).reclaimVersion('p1', 2, 'another-row', 'st2withdrawn')).toBe(false);
  });
});

describe('migrations', () => {
  it('are a list of CREATE TABLE statements covering all 10 tables, then ADD COLUMN migrations, then the feedback table', () => {
    const creates = MIGRATIONS.filter((m) => !m.statement.startsWith('ALTER TABLE'));
    const tables = creates.map((m) => {
      const match = /^CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*)\)$/.exec(m.statement.trim());
      expect(match, m.name).not.toBeNull();
      expect(m.statement.includes(';'), m.name).toBe(false);
      return match![1];
    });
    expect(tables.sort()).toEqual(['decisions', 'feedback', 'limits', 'notices', 'policies', 'policy_versions', 'replays', 'rules', 'sample_setups', 'stagings', 'workflow_cache']);
    expect(new Set(MIGRATIONS.map((m) => m.name)).size).toBe(MIGRATIONS.length);
    // Applied migrations are never edited: later changes are appended, in order, as single ALTER statements.
    expect(MIGRATIONS.slice(0, 7).every((m) => m.statement.startsWith('CREATE TABLE'))).toBe(true);
    const alters = MIGRATIONS.slice(7, 13);
    expect(alters.map((m) => m.name)).toEqual(['v008_policy_project', 'v009_version_needs_human', 'v010_version_source', 'v011_replay_created_by', 'v012_replay_input', 'v013_replay_updated_at']);
    // Task 13: a new table, appended as its own migration.
    expect(MIGRATIONS.slice(13).map((m) => m.name)).toEqual([
      'v014_feedback', 'v015_replay_input_hash', 'v016_stagings', 'v017_notices', 'v018_notice_commented_at', 'v019_staging_unchecked',
      'v020_staging_unstaged_late', 'v021_sample_lease', 'v022_workflow_cache', 'v023_staging_flagging_since',
    ]);
    // Task 16p: a flag pass that is still running is a column of its own, never a "not checked" count.
    expect(MIGRATIONS[22].statement).toBe('ALTER TABLE stagings ADD COLUMN flagging_since VARCHAR(32) NULL');
    // Security gate 2 L6: the sample lease column, claimed with a conditional UPDATE.
    expect(MIGRATIONS[20].statement).toBe('ALTER TABLE sample_setups ADD COLUMN lease_until VARCHAR(32) NULL');
    expect(MIGRATIONS[19].statement).toBe('ALTER TABLE stagings ADD COLUMN unstaged_late INT NULL');
    expect(MIGRATIONS[17].statement).toBe('ALTER TABLE notices ADD COLUMN commented_at VARCHAR(32) NULL');
    expect(MIGRATIONS[18].statement).toBe('ALTER TABLE stagings ADD COLUMN unchecked INT NULL');
    // Task 14: one notice per (policy, version, issue) is the primary key, so a redelivered event can't comment twice.
    expect(MIGRATIONS[16].statement).toContain('PRIMARY KEY (policy_id, version, issue_key)');
    expect(MIGRATIONS[13].statement).toContain('UNIQUE KEY uq_feedback_account (account_id)');
    expect(MIGRATIONS[14].statement).toBe('ALTER TABLE replays ADD COLUMN input_hash VARCHAR(64) NULL');
    for (const m of alters) {
      expect(m.statement).toMatch(/^ALTER TABLE \w+ ADD COLUMN \w+ [A-Z]+(\(\d+\))? NULL$/);
    }
  });
});

describe('policy project link and version bookkeeping (Task 8)', () => {
  const policy = { id: 'p1', pageId: '1', spaceKey: 'S', title: 'T', currentVersion: 0, ownerAccountId: 'a', createdAt: 'c' };

  it('upsertPolicy stores projectKey, keeps it when not given, updates it when given', async () => {
    const repo = new MemoryRepo();
    expect((await repo.upsertPolicy(policy)).projectKey).toBeUndefined();
    expect((await repo.upsertPolicy({ ...policy, projectKey: 'PAY' })).projectKey).toBe('PAY');
    expect((await repo.upsertPolicy({ ...policy, title: 'T2' })).projectKey).toBe('PAY');
    expect((await repo.getPolicyByPage('1'))!.projectKey).toBe('PAY');
  });

  it('latestVersion is the highest stored version, 0 without versions', async () => {
    const repo = new MemoryRepo();
    expect(await repo.latestVersion('p1')).toBe(0);
    await repo.saveVersion(pv(2, 5));
    await repo.saveVersion(pv(1, 4));
    await repo.saveVersion({ ...pv(9, 1), policyId: 'other' });
    expect(await repo.latestVersion('p1')).toBe(2);
  });

  it('needsHuman round-trips with the version', async () => {
    const repo = new MemoryRepo();
    await repo.saveVersion({ ...pv(1, 1), needsHuman: ['"Use judgment." relies on judgment.'] });
    expect((await repo.getVersion('p1', 1))!.needsHuman).toEqual(['"Use judgment." relies on judgment.']);
  });
});

describe('editor bookkeeping (Task 9)', () => {
  it('stageRules stages only the named drafts of that policy version and stamps the approver', async () => {
    const repo = new MemoryRepo(() => new Date('2026-02-01T00:00:00.000Z'));
    await repo.saveVersion(pv(1, 5));
    await repo.saveVersion(pv(2, 6));
    await repo.saveRules([
      rule('a', 2, 'draft'), rule('b', 2, 'draft'), rule('c', 2, 'active'), rule('d', 1, 'draft'),
      { ...rule('e', 2, 'draft'), policyId: 'p2' },
    ]);
    expect(await repo.stageRules('p1', 2, ['a', 'c', 'd', 'e', 'missing'], 'acc-lead')).toBe(1);
    expect((await repo.listRules('p1', 'staged')).map((r) => [r.id, r.approvedBy])).toEqual([['a', 'acc-lead']]);
    expect((await repo.listRules('p1', 'draft')).map((r) => r.id).sort()).toEqual(['b', 'd']);
    expect((await repo.listRules('p2', 'draft')).map((r) => r.id)).toEqual(['e']);
    expect(await repo.stageRules('p1', 2, [])).toBe(0);
    // Activation without an approver keeps the one stamped at staging; 'c' is already active in v2 and stays.
    await repo.activateStaged('p1', 6);
    const active = await repo.listRules('p1', 'active');
    expect(active.map((r) => [r.id, r.approvedBy])).toEqual([['a', 'acc-lead'], ['c', undefined]]);
  });

  it('same-version approvals activate together; a later version retires the earlier one', async () => {
    const repo = new MemoryRepo(() => new Date('2026-02-01T00:00:00.000Z'));
    await repo.saveVersion(pv(1, 5));
    await repo.saveVersion(pv(2, 6));
    await repo.saveRules([rule('a', 1, 'draft'), rule('b', 1, 'draft'), rule('c', 1, 'draft'), rule('x', 2, 'draft')]);
    expect(await repo.activateDrafts('p1', 1, ['a'], 'acc-lead')).toEqual({ activated: 1, retired: 0 });
    expect(await repo.activateDrafts('p1', 1, ['b'], 'acc-dana')).toEqual({ activated: 1, retired: 0 });
    const ids = async (status: Rule['status']) => (await repo.listRules('p1', status)).map((r) => r.id).sort();
    expect(await ids('active')).toEqual(['a', 'b']);
    // A later activateStaged of v1 keeps both.
    await repo.stageRules('p1', 1, ['c'], 'acc-lead');
    expect(await repo.activateStaged('p1', 5)).toEqual({ activated: 1, retired: 0 });
    expect(await ids('active')).toEqual(['a', 'b', 'c']);
    // Activating v2 retires v1's rules.
    await repo.stageRules('p1', 2, ['x']);
    expect(await repo.activateStaged('p1', 6, 'acc-lead')).toEqual({ activated: 1, retired: 3 });
    expect(await ids('active')).toEqual(['x']);
    expect(await ids('retired')).toEqual(['a', 'b', 'c']);
    // Nothing to activate: nothing retired.
    expect(await repo.activateDrafts('p1', 2, ['x', 'nope'])).toEqual({ activated: 0, retired: 0 });
    expect(await ids('active')).toEqual(['x']);
  });

  it('writeDraft writes only while the stored row is a draft of that policy', async () => {
    const repo = new MemoryRepo();
    await repo.saveRules([rule('d', 1, 'draft'), rule('s', 1, 'staged')]);
    expect(await repo.writeDraft({ ...rule('d', 1, 'draft'), requirement: { ...rule('d', 1, 'draft').requirement, group: 'legal' } })).toBe(true);
    expect((await repo.listRules('p1', 'draft'))[0].requirement.group).toBe('legal');
    expect(await repo.writeDraft({ ...rule('s', 1, 'retired') })).toBe(false);
    expect((await repo.listRules('p1', 'staged')).map((r) => r.id)).toEqual(['s']);
    expect(await repo.writeDraft({ ...rule('d', 1, 'retired'), policyId: 'p2' })).toBe(false);
    expect(await repo.writeDraft(rule('missing', 1, 'draft'))).toBe(false);
    expect(await repo.writeDraft(rule('d', 1, 'retired'))).toBe(true);
    expect((await repo.listRules('p1', 'retired')).map((r) => r.id)).toEqual(['d']);
  });

  it('source round-trips with the version', async () => {
    const repo = new MemoryRepo();
    await repo.saveVersion({ ...pv(1, 1), source: 'fallback' });
    expect((await repo.getVersion('p1', 1))!.source).toBe('fallback');
  });
});

describe('validator lookups (Task 7)', () => {
  const scoped = (id: string, projectKey: string, status: Rule['status'], policyId = 'p1'): Rule => ({
    ...rule(id, 1, status), policyId, scope: { projectKey, transitionId: '31', transitionName: 'Done', toStatusId: '10001' },
  });

  it('listActiveRulesForProject returns only active rules of that project across policies, ordered', async () => {
    const repo = new MemoryRepo();
    await repo.saveRules([
      scoped('b', 'ENG', 'active'), scoped('a', 'ENG', 'active', 'p2'), scoped('c', 'ENG', 'staged'),
      scoped('d', 'OPS', 'active'), scoped('e', 'ENG', 'retired'),
    ]);
    const eng = await repo.listActiveRulesForProject('ENG');
    expect(eng.rules.map((r) => `${r.policyId}/${r.id}`)).toEqual(['p1/b', 'p2/a']);
    expect(eng.invalid).toEqual([]);
    expect(await repo.listActiveRulesForProject('NONE')).toEqual({ rules: [], invalid: [] });
    expect(await repo.countActiveRules()).toBe(3);
  });

  it('listActiveRulesForProject isolates invalid rows: valid ones still returned, invalid listed with their project', async () => {
    const repo = new MemoryRepo();
    await repo.saveRules([scoped('ok', 'ENG', 'active'), scoped('bad', 'ENG', 'active'), scoped('other', 'OPS', 'active')]);
    repo.corruptRule('bad', 1, JSON.stringify({ ...scoped('bad', 'ENG', 'active'), conditions: 'nope' }));
    repo.corruptRule('other', 1, JSON.stringify({ ...scoped('other', 'OPS', 'active'), requirement: null }));
    const out = await repo.listActiveRulesForProject('ENG');
    expect(out.rules.map((r) => r.id)).toEqual(['ok']);
    expect(out.invalid).toEqual([{ id: 'bad', policyId: 'p1', version: 1, projectKey: 'ENG' }]);
    repo.corruptRule('ok', 1, '{not json');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const again = await repo.listActiveRulesForProject('ENG');
    expect(again.rules).toEqual([]);
    expect(again.invalid).toContainEqual({ id: 'ok', policyId: '', version: 1 });
    expect(warn.mock.calls.map((c) => c.join(' '))).toEqual(['rules: invalid active rule row with unreadable project: id=ok version=1']);
    warn.mockRestore();
    expect(await repo.countActiveRules()).toBe(2);
  });

  it('getPolicy and getVersion return stored rows or null', async () => {
    const repo = new MemoryRepo();
    const p = { id: 'p1', pageId: '123', spaceKey: 'S', title: 'T', currentVersion: 1, ownerAccountId: 'a', createdAt: 'c' };
    await repo.upsertPolicy(p);
    await repo.saveVersion(pv(1, 5));
    expect(await repo.getPolicy('p1')).toEqual(p);
    expect(await repo.getPolicy('nope')).toBeNull();
    expect(await repo.getVersion('p1', 1)).toEqual(pv(1, 5));
    expect(await repo.getVersion('p1', 2)).toBeNull();
    expect(await repo.getVersion('p2', 1)).toBeNull();
  });
});

describe('stored decision evidence is capped (security gate 2 L5)', () => {
  it('scalars at 200 code points, lists and maps at 20 entries; the result and reason are untouched', async () => {
    const { EVIDENCE_LIST_ITEMS, EVIDENCE_SCALAR_CHARS } = await import('../../src/store/repo');
    const repo = new MemoryRepo();
    const long = '\u{1F600}'.repeat(EVIDENCE_SCALAR_CHARS + 10); // multi-unit code points: counted as code points
    const many = Array.from({ length: EVIDENCE_LIST_ITEMS + 5 }, (_, i) => `v${i}`);
    const fieldValues: Record<string, unknown> = { text: long, list: [long, ...many], obj: { deep: long }, n: 7, nil: null };
    for (let i = 0; i < EVIDENCE_LIST_ITEMS + 5; i++) fieldValues[`f${i}`] = i;
    await repo.logDecision({
      issueKey: 'PAY-1', result: 'block', reason: 'kept as is', at: '2026-12-01T00:00:00.000Z',
      evidence: {
        fieldValues,
        approverAccountIds: many,
        approvals: many.map((m) => ({ accountId: m, displayName: long, at: 't', inGroup: true })),
        timestamps: { transitionAt: long },
      },
    });
    const [d] = await repo.listDecisions();
    const ev = d.evidence!;
    const cp = (s: unknown) => [...String(s)].length;
    expect(Object.keys(ev.fieldValues!)).toHaveLength(EVIDENCE_LIST_ITEMS);
    expect(cp(ev.fieldValues!.text)).toBe(EVIDENCE_SCALAR_CHARS);
    expect((ev.fieldValues!.list as string[])).toHaveLength(EVIDENCE_LIST_ITEMS);
    expect(cp((ev.fieldValues!.list as string[])[0])).toBe(EVIDENCE_SCALAR_CHARS);
    expect(typeof ev.fieldValues!.obj).toBe('string');
    expect(cp(ev.fieldValues!.obj)).toBeLessThanOrEqual(EVIDENCE_SCALAR_CHARS);
    expect(ev.fieldValues!.n).toBe(7);
    expect(ev.approverAccountIds).toHaveLength(EVIDENCE_LIST_ITEMS);
    expect(ev.approvals).toHaveLength(EVIDENCE_LIST_ITEMS);
    expect(cp(ev.approvals![0].displayName)).toBe(EVIDENCE_SCALAR_CHARS);
    expect(cp(ev.timestamps!.transitionAt)).toBe(EVIDENCE_SCALAR_CHARS);
    expect(d).toMatchObject({ result: 'block', reason: 'kept as is' });
  });
});
