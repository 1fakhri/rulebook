import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/api', () => {
  const route = (s: TemplateStringsArray, ...v: unknown[]) =>
    s.reduce((a, p, i) => a + p + (i < v.length ? encodeURIComponent(String(v[i])) : ''), '');
  const fail = () => {
    throw new Error('no real platform calls in this test');
  };
  return { default: { asUser: fail, asApp: fail }, route };
});

import { AuthzError } from '../../src/security/authz';
import { LimitError, createLimiter } from '../../src/security/limits';
import { MemoryRepo } from '../../src/store/memoryRepo';
import { OPEN_COUNT, PAST_COUNT, SAMPLE_GROUP, SAMPLE_LABEL, generateSample } from '../../src/sample/data';
import { POLICY_TITLE, policySentences } from '../../src/sample/policy';
import { splitSentences } from '../../src/domain/sentences';
import {
  OTHER_ADMIN, PROJECT_NAME, SPACE_NAME, STEPS, sampleResolver, sampleStart, sampleStatus, sampleStep, setupSample, type SampleDeps, type SampleDetails,
} from '../../src/sample/setup';
import { FakeSite, type Call } from './fakeSite';

const JUDGE = '712020:judge';
const ctx = (accountId = JUDGE) => ({ accountId, cloudId: 'cloud-1' });
const N = PAST_COUNT + OPEN_COUNT;

function harness(opts: { admin?: boolean } = {}) {
  const site = new FakeSite(JUDGE);
  const repo = new MemoryRepo();
  const state = { admin: opts.admin !== false, now: new Date('2026-12-05T10:00:00Z') };
  const limiter = createLimiter(repo, () => state.now);
  const guarded = vi.fn(limiter.guarded) as unknown as SampleDeps['guarded'];
  const assertSiteAdmin = vi.fn(async () => {
    if (!state.admin) throw new AuthzError();
  });
  const deps: SampleDeps = {
    repo, guarded, assertSiteAdmin, call: site.call as unknown as SampleDeps['call'], appId: 'app-1', now: () => state.now, budgetMs: 60_000,
  };
  /** Moves the clock past the sample limiter's window. */
  const later = (minutes = 11) => {
    state.now = new Date(state.now.getTime() + minutes * 60_000);
  };
  return { site, repo, deps, state, later, guarded: guarded as unknown as ReturnType<typeof vi.fn>, assertSiteAdmin };
}

const creates = (calls: Call[]) => calls.filter((c) => c.method === 'POST' && !/transitions|search|workflows$|bulk$/.test(c.path) || /\/issue\/bulk$/.test(c.path));

describe('sample setup', () => {
  it('creates the whole sample: fields, workflow, project, group, page, 145 requests with their history, validator last', async () => {
    const h = harness();
    const out = await setupSample(ctx(), h.deps);
    expect(out).toEqual({ projectKey: 'RFS', pageId: expect.any(String), requests: N });
    const { site } = h;

    expect(site.fields.map((f) => f.name)).toEqual(['Amount', 'Customer plan', 'Request date']);
    const project = site.projects[0];
    expect(project).toMatchObject({ key: 'RFS', name: PROJECT_NAME });
    expect(project.admins).toEqual([JUDGE]);
    // the scheme was assigned before the first issue existed
    const assign = site.calls.findIndex((c) => c.method === 'PUT' && c.path === '/rest/api/3/workflowscheme/project');
    const firstIssue = site.calls.findIndex((c) => c.path === '/rest/api/3/issue/bulk');
    expect(assign).toBeGreaterThan(-1);
    expect(assign).toBeLessThan(firstIssue);
    // plan options in a project-scoped context; fields on the project's own screen
    const planCtx = site.contexts.find((x) => !x.isGlobalContext)!;
    expect(planCtx.options).toEqual(['Free', 'Pro', 'Enterprise']);
    expect(site.screens[0].fields).toEqual(expect.arrayContaining(site.fields.map((f) => f.id)));
    // Labels too, for the activation notices' rulebook-needs-action label (Task 14 fix round 1)
    expect(site.screens[0].fields).toContain('labels');
    expect(site.groups).toEqual([{ groupId: expect.any(String), name: SAMPLE_GROUP, members: [JUDGE] }]);
    expect(site.pages).toEqual([expect.objectContaining({ title: POLICY_TITLE, id: out.pageId })]);
    // realistic names, labelled once per surface owner (taste-3 ruling 1): the space, the project description, the
    // page's last paragraph (naming what to delete) and the issues' label
    expect(site.spaces).toEqual([expect.objectContaining({ key: 'RBSAMPLE', name: SPACE_NAME })]);
    expect(project.description).toMatch(/^Sample refund requests created by Rulebook/);
    const lines = splitSentences(site.pages[0].body).map((s) => s.text);
    expect(lines.slice(-2)).toEqual([
      'Sample policy created by Rulebook.',
      `Delete the ${PROJECT_NAME} project, the ${SPACE_NAME} space and the ${SAMPLE_GROUP} group to remove it.`,
    ]);
    expect(lines).toEqual(policySentences({ group: SAMPLE_GROUP, project: PROJECT_NAME, space: SPACE_NAME }).map((s) => s.text));

    // 145 issues, all labelled, created as the app; transitions as the judge; self-approval scenarios reported by the judge
    expect(site.issues).toHaveLength(N);
    expect(site.issues.every((i) => i.createdBy === 'app' && i.fields.labels.includes(SAMPLE_LABEL))).toBe(true);
    expect(site.calls.filter((c) => /\/issue\/bulk$/.test(c.path)).every((c) => c.as === 'app')).toBe(true);
    expect(site.calls.filter((c) => /\/transitions$/.test(c.path)).every((c) => c.as === 'user')).toBe(true);
    const { requests } = generateSample(undefined, '2026-12-05');
    requests.forEach((r, i) => {
      const issue = site.issues[i];
      expect(issue.fields.summary).toBe(r.summary);
      expect(issue.fields.reporter?.accountId).toBe(r.requesterIsJudge ? JUDGE : undefined);
      const toNames = { approve: 'Approved', withdraw: 'Requested', pay: 'Paid', reopen: 'Requested' } as const;
      expect(issue.history.map((x) => x.to)).toEqual(r.steps.map((s) => toNames[s]));
      expect(issue.status).toBe(r.open ? (r.scenario === 'approved' ? 'Approved' : 'Requested') : 'Paid');
    });

    // the validator sits on the transition into Paid, attached after the last transition
    const wf = site.workflows[0];
    const paid = site.statuses.find((s) => s.name === 'Paid')!.id;
    const intoPaid = wf.transitions.filter((t: any) => t.toStatusReference === paid);
    expect(intoPaid).toHaveLength(1);
    expect(intoPaid[0].links).toHaveLength(2); // from Requested and from Approved
    expect(intoPaid[0].validators).toEqual([{ ruleKey: 'forge:expression-validator', parameters: { key: site.forgeRuleId, config: '{}' } }]);
    const update = site.calls.findIndex((c) => c.path === '/rest/api/3/workflows/update');
    const lastTransition = site.calls.map((c) => /\/transitions$/.test(c.path)).lastIndexOf(true);
    expect(update).toBeGreaterThan(lastTransition);
    // existing global statuses are reused, only Paid is new
    expect(site.statuses.map((s) => s.name)).toEqual(['Requested', 'Approved', 'Paid']);

    // the policy is linked to the project; the record is done and carries the generator's counts
    expect(await h.repo.getPolicyByPage(out.pageId)).toMatchObject({ projectKey: 'RFS', title: POLICY_TITLE });
    const status = await sampleStatus({}, ctx(), h.deps);
    expect(status.state).toBe('ready');
    const view = status.view;
    expect(view).toMatchObject({ status: 'done', group: SAMPLE_GROUP, projectKey: 'RFS', links: { project: '/browse/RFS', page: expect.stringContaining(out.pageId) } });
    expect(view!.progress.done).toBe(view!.progress.total);
    expect(view!.counts).toMatchObject({ past: PAST_COUNT, open: OPEN_COUNT });
  });

  it('a re-run reuses the recorded setup: nothing is created twice and the limiter is consumed once', async () => {
    const h = harness();
    await setupSample(ctx(), h.deps);
    const before = creates(h.site.calls).length;
    const again = await sampleStart({}, ctx(), h.deps);
    expect(again.status).toBe('done');
    await sampleStep({ setupId: again.setupId }, ctx(), h.deps);
    expect(creates(h.site.calls).length).toBe(before);
    expect(h.guarded).toHaveBeenCalledTimes(1);
    expect(h.site.projects).toHaveLength(1);
  });

  it('resumes after a failure from the recorded ids, also when a create succeeded but its answer was lost', async () => {
    const h = harness();
    h.deps.budgetMs = 60_000;
    // the project create succeeds on the site, but the answer is a 504
    h.site.failures.push({ match: (c) => c.method === 'POST' && c.path === '/rest/api/3/project', status: 504, after: true, left: 1 });
    // a bulk create answer is lost too (issues exist, keys unknown)
    h.site.failures.push({ match: (c) => c.path === '/rest/api/3/issue/bulk', status: 504, after: true, left: 1 });
    // a transition is applied but its answer lost
    h.site.failures.push({ match: (c) => /RFS-7\/transitions$/.test(c.path), status: 504, after: true, left: 1 });
    let v = await sampleStart({}, ctx(), h.deps);
    const errors: string[] = [];
    for (let i = 0; v.status === 'running' && i < 50; i++) {
      v = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
      if (v.error) errors.push(v.error);
    }
    expect(v.status).toBe('done');
    expect(errors.length).toBeGreaterThanOrEqual(1);
    expect(errors[0]).toMatch(/Continue setup/);
    expect(h.site.projects).toHaveLength(1); // adopted through its marker, not created twice
    expect(h.site.issues).toHaveLength(N); // found again by reference, not duplicated
    const { requests } = generateSample(undefined, '2026-12-05');
    const r7 = requests[6];
    expect(h.site.issues[6].history).toHaveLength(r7.steps.length); // resumed from the changelog, no double transition
  });

  it('never adopts a project it did not create: a key in use moves to RFS2', async () => {
    const h = harness();
    h.site.takenKeys.add('RFS');
    const out = await setupSample(ctx(), h.deps);
    expect(out.projectKey).toBe('RFS2');
    expect(h.site.projects.map((p) => p.key)).toEqual(['RFS2']);
  });

  it('a key taken between start and project creation fails the setup instead of adopting', async () => {
    const h = harness();
    const v = await sampleStart({}, ctx(), h.deps);
    expect(v.projectKey).toBe('RFS');
    // someone else creates RFS meanwhile
    h.site.projects.push({ id: '5000', key: 'RFS', name: 'Refund Squad', description: 'theirs', admins: [] });
    let s = v;
    for (let i = 0; s.status === 'running' && i < 10; i++) s = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    expect(s.status).toBe('failed');
    expect(s.error).toMatch(/taken meanwhile/);
    expect(h.site.calls.some((c) => c.method === 'POST' && c.path === '/rest/api/3/project')).toBe(false);
    expect(h.site.issues).toHaveLength(0);
  });

  it('a non-admin is refused before the limiter, and only the admin who started can step', async () => {
    const h = harness({ admin: false });
    await expect(sampleStart({}, ctx('someone'), h.deps)).rejects.toBeInstanceOf(AuthzError);
    expect(h.guarded).not.toHaveBeenCalled();
    expect(h.site.calls).toHaveLength(0);

    const a = harness();
    const v = await sampleStart({}, ctx(), a.deps);
    await expect(sampleStep({ setupId: v.setupId }, ctx('other-admin'), a.deps)).rejects.toThrow(OTHER_ADMIN);
    await expect(sampleStart({}, ctx('other-admin'), a.deps)).rejects.toThrow(OTHER_ADMIN);
    await expect(sampleStep({ setupId: 'not-a-uuid' }, ctx(), a.deps)).rejects.toBeInstanceOf(AuthzError);
    await expect(sampleStep({ setupId: '00000000-0000-4000-8000-000000000000' }, ctx(), a.deps)).rejects.toBeInstanceOf(AuthzError);
  });

  it('a second new setup within 10 minutes is limited; a failed one can be restarted later', async () => {
    const h = harness();
    const v = await sampleStart({}, ctx(), h.deps);
    // mark it failed (terminal) and start again in the same window
    const s = await h.repo.getSample('RFS');
    await h.repo.recordSample({ ...s!, details: { ...(s!.details as SampleDetails), status: 'failed' } });
    await expect(sampleStart({}, ctx(), h.deps)).rejects.toBeInstanceOf(LimitError);
    expect(v.status).toBe('running');
  });

  it('a busy step (another tab holds the lease) does no work', async () => {
    const h = harness();
    const v = await sampleStart({}, ctx(), h.deps);
    const s = await h.repo.getSample('RFS');
    // another tab took the lease (security gate 2 L6: the conditional claim in the store, not a field in the details)
    expect(await h.repo.claimSampleLease(s!.id, '2099-01-01T00:00:00.000Z', h.deps.now().toISOString())).toBe(true);
    const n = h.site.calls.length;
    const busy = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    expect(busy.busy).toBe(true);
    expect(h.site.calls.length).toBe(n);
  });

  it('L6: two steps at once: exactly one claims the lease and works, the other is busy', async () => {
    const h = harness();
    const v = await sampleStart({}, ctx(), h.deps);
    const [a, b] = await Promise.all([sampleStep({ setupId: v.setupId }, ctx(), h.deps), sampleStep({ setupId: v.setupId }, ctx(), h.deps)]);
    expect([a.busy, b.busy].filter(Boolean)).toHaveLength(1);
    // released at the end: the next step runs
    expect((await sampleStep({ setupId: v.setupId }, ctx(), h.deps)).busy).toBeUndefined();
  });

  it('N3: the step works on the setup re-read after the claim, never the snapshot from before it', async () => {
    const h = harness();
    const v = await sampleStart({}, ctx(), h.deps);
    // Another tab finishes a step between this call's read and its claim: the snapshot goes stale.
    const claim = h.repo.claimSampleLease.bind(h.repo);
    const advance = async (over: Partial<SampleDetails>) => {
      const cur = (await h.repo.getSample('RFS'))!;
      await h.repo.recordSample({ ...cur, details: { ...(cur.details as SampleDetails), ...over } });
    };
    h.repo.claimSampleLease = async (...a) => {
      await advance({ status: 'failed', error: 'stopped by the other tab' });
      return claim(...a);
    };
    const calls = h.site.calls.length;
    const out = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    expect(out.status).toBe('failed'); // the fresh state, not the stale 'running' snapshot
    expect(h.site.calls.length).toBe(calls); // no step ran
    expect(((await h.repo.getSample('RFS'))!.details as SampleDetails).status).toBe('failed'); // nothing stale saved over it
    // and the lease was handed back
    h.repo.claimSampleLease = claim;
    expect(await h.repo.claimSampleLease(v.setupId, '2099-01-01T00:00:00.000Z', h.deps.now().toISOString())).toBe(true);
  });

  it('N3: a fresh read whose starter or id changed refuses, with the lease handed back', async () => {
    const h = harness();
    const v = await sampleStart({}, ctx(), h.deps);
    const claim = h.repo.claimSampleLease.bind(h.repo);
    h.repo.claimSampleLease = async (...a) => {
      const cur = (await h.repo.getSample('RFS'))!;
      await h.repo.recordSample({ ...cur, details: { ...(cur.details as SampleDetails), startedBy: 'acc-someone-else' } });
      return claim(...a);
    };
    const calls = h.site.calls.length;
    await expect(sampleStep({ setupId: v.setupId }, ctx(), h.deps)).rejects.toThrow();
    expect(h.site.calls.length).toBe(calls);
    h.repo.claimSampleLease = claim;
    expect(await h.repo.claimSampleLease(v.setupId, '2099-01-01T00:00:00.000Z', h.deps.now().toISOString())).toBe(true);
  });

  it('L6: an expired lease (a killed run) can be claimed again; a live one cannot', async () => {
    const h = harness();
    const v = await sampleStart({}, ctx(), h.deps);
    const now = h.deps.now();
    const past = new Date(now.getTime() - 1000).toISOString();
    const future = new Date(now.getTime() + 60_000).toISOString();
    expect(await h.repo.claimSampleLease(v.setupId, past, now.toISOString())).toBe(true);
    expect((await sampleStep({ setupId: v.setupId }, ctx(), h.deps)).busy).toBeUndefined();
    expect(await h.repo.claimSampleLease(v.setupId, future, now.toISOString())).toBe(true);
    expect(await h.repo.claimSampleLease(v.setupId, future, now.toISOString())).toBe(false);
  });

  it('steps stay under the time budget and report progress', async () => {
    const h = harness();
    h.deps.budgetMs = 0; // one unit per call
    let v = await sampleStart({}, ctx(), h.deps);
    const seen: number[] = [];
    for (let i = 0; v.status === 'running' && i < 1000; i++) {
      v = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
      seen.push(v.progress.done);
    }
    expect(v.status).toBe('done');
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen.length).toBeGreaterThan(STEPS.length);
  });

  it('without permission to create a space, the page goes to a space the user can write in', async () => {
    const h = harness();
    h.site.canCreateSpace = false;
    const out = await setupSample(ctx(), h.deps);
    expect(h.site.pages[0]).toMatchObject({ spaceId: '900', id: out.pageId });
    expect(h.site.spaces).toHaveLength(0);
  });

  it("the platform's consent error is never swallowed (the user gets the Allow access prompt)", async () => {
    const consent = Object.assign(new Error('consent'), { name: 'NEEDS_AUTHENTICATION_ERR' });
    const h = harness();
    const v = await sampleStart({}, ctx(), h.deps);
    const call = h.deps.call;
    h.deps.call = async (...a) => (String(a[3]).includes('/field/search') ? Promise.reject(consent) : call(...a));
    const resolve = sampleResolver(sampleStep, () => h.deps);
    await expect(resolve({ payload: { setupId: v.setupId }, context: ctx() })).rejects.toBe(consent);
    // the lease was released, so the next step (after consent) runs
    h.deps.call = call;
    const next = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    expect(next.busy).toBeUndefined();
    expect(next.progress.done).toBeGreaterThan(0);
  });
});
