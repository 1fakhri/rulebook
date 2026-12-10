import { describe, expect, it } from 'vitest';
import { enforcementOf } from '../../src/resolvers/enforcement';
import { LIMITS, LimitError, createLimiter } from '../../src/security/limits';
import { MemoryRepo } from '../../src/store/memoryRepo';
import { windowStartIso } from '../../src/store/repo';

const APP = '35c913d0-fae3-4e8c-a7f0-4f8bd57251ae';
const OURS = { ruleKey: 'forge:expression-validator', parameters: { key: `ari:cloud:ecosystem::extension/${APP}/env-1/static/rulebook-validator` } };
const OTHER = { ruleKey: 'forge:expression-validator', parameters: { key: 'ari:cloud:ecosystem::extension/other-app/env/static/x' } };
const caller = { accountId: 'acc-lead' } as never;
const T0 = '2026-12-11T10:00:00.000Z';
const PAY = [{ projectKey: 'PAY', transitions: [{ id: '31', name: '', toStatusId: '10003' }] }];

function setup() {
  let now = new Date(T0);
  const repo = new MemoryRepo(() => now);
  const limiter = createLimiter(repo, () => now);
  const reads: string[] = [];
  const kinds: string[] = [];
  let workflow = [
    { id: '31', name: 'Pay refund', toStatusId: '10003', validators: [OURS, OTHER] },
    { id: '31', name: 'Close', toStatusId: '10009', validators: [] },
  ];
  const deps = {
    appId: APP,
    repo,
    now: () => now,
    guarded: (k: { user: string }, kind: string, run: () => Promise<unknown>) => (kinds.push(kind), limiter.guarded(k as never, kind as never, run as never)),
    getWorkflowTransitions: async (k: string) => (reads.push(k), workflow),
  };
  return {
    deps: deps as never, repo, reads, kinds,
    later: (ms: number) => { now = new Date(now.getTime() + ms); },
    setWorkflow: (w: typeof workflow) => { workflow = w; },
    raw: deps,
  };
}

describe('enforcementOf (review 16b round 1; security gate 2 re-check 1, N2)', () => {
  it("fills a name not given from the workflow it already read (one read, under the 'workflow' limiter)", async () => {
    const t = setup();
    const out = await enforcementOf(t.deps, caller, PAY);
    expect(out.get('PAY')).toEqual([{ transitionId: '31', transitionName: 'Pay refund', state: 'runs' }]);
    expect(t.reads).toEqual(['PAY']);
    expect(t.kinds).toEqual(['workflow']);
  });

  it('N2: cached per project for 5 minutes; only a miss reads the workflow and is charged', async () => {
    const t = setup();
    await enforcementOf(t.deps, caller, PAY);
    t.later(4 * 60_000);
    t.setWorkflow([]); // a change within the 5 minutes is not seen: the cache answers
    expect((await enforcementOf(t.deps, caller, PAY)).get('PAY')![0].state).toBe('runs');
    expect(t.reads).toEqual(['PAY']);
    expect(t.kinds).toEqual(['workflow']);
    t.later(2 * 60_000);
    expect((await enforcementOf(t.deps, caller, PAY)).get('PAY')![0].state).toBe('unknown');
    expect(t.reads).toEqual(['PAY', 'PAY']);
    expect(t.kinds).toEqual(['workflow', 'workflow']);
  });

  it("N2: the cache keeps only Rulebook's own validators, and invalidating it reads again", async () => {
    const t = setup();
    await enforcementOf(t.deps, caller, PAY);
    expect(JSON.stringify(await t.repo.getWorkflowCache('PAY', T0))).not.toContain('other-app');
    await t.repo.clearWorkflowCache('PAY');
    await enforcementOf(t.deps, caller, PAY);
    expect(t.reads).toEqual(['PAY', 'PAY']);
  });

  it('N2: an unreadable workflow is not cached; over the workflow limit the state is unknown and nothing is read', async () => {
    const t = setup();
    t.raw.getWorkflowTransitions = async (k: string) => { t.reads.push(k); throw new Error('boom'); };
    expect((await enforcementOf(t.deps, caller, PAY)).get('PAY')![0].state).toBe('unknown');
    expect(await t.repo.getWorkflowCache('PAY', T0)).toBeNull();
    const cap = LIMITS.workflow.buckets[0].limit;
    for (let i = 1; i < cap; i++) await t.raw.guarded({ user: 'acc-lead' }, 'workflow', async () => 1);
    t.reads.length = 0;
    expect((await enforcementOf(t.deps, caller, PAY)).get('PAY')![0].state).toBe('unknown');
    expect(t.reads).toEqual([]);
  });

  it("N2: the 'workflow' kind is 60 per user per hour with no install bucket", async () => {
    expect(LIMITS.workflow).toEqual({ windowSeconds: 3600, buckets: [{ scope: 'user', limit: 60 }] });
    const t = setup();
    const ok = async () => 1;
    for (let i = 0; i < 60; i++) await t.raw.guarded({ user: 'u1' }, 'workflow', ok);
    await expect(t.raw.guarded({ user: 'u1' }, 'workflow', ok)).rejects.toThrow(LimitError);
    expect(await t.raw.guarded({ user: 'u2' }, 'workflow', ok)).toBe(1);
    expect(await t.repo.reserveLimit('workflow:install:install', windowStartIso(new Date(T0), 3600))).toBe(1);
  });
});
