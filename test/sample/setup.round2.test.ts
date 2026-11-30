import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/api', () => {
  const route = (s: TemplateStringsArray, ...v: unknown[]) =>
    s.reduce((a, p, i) => a + p + (i < v.length ? encodeURIComponent(String(v[i])) : ''), '');
  const fail = () => {
    throw new Error('no real platform calls in this test');
  };
  return { default: { asUser: fail, asApp: fail }, route };
});

import { POLICY_TITLE } from '../../src/sample/policy';
import { PAGE_PROPERTY, sampleStart, sampleStatus, sampleStep, setupSample, type SampleDetails } from '../../src/sample/setup';
import { JUDGE, ctx, harness } from './harness';

const FOREIGN = 'ari:cloud:ecosystem::extension/other-app/env-9/static/rulebook-validator';

describe('sample setup, fix round 2', () => {
  it('a carried workflow loses our validator before seeding and gets it back at the end; other apps’ rules stay', async () => {
    const h = harness();
    await setupSample(ctx(), h.deps);
    const wf = h.site.workflows[0];
    const paid = h.site.statuses.find((s) => s.name === 'Paid')!.id;
    const intoPaid = () => wf.transitions.filter((t: any) => t.toStatusReference === paid);
    // the first sample's seeding ran without any validator; it was attached at the end
    expect(h.site.validated).toEqual([]);
    expect(intoPaid()[0].validators.map((v: any) => v.parameters.key)).toEqual([h.site.forgeRuleId]);
    // someone else's rule with the same module key sits next to ours
    intoPaid()[0].validators.push({ ruleKey: 'forge:expression-validator', parameters: { key: FOREIGN, config: '{}' } });

    h.site.projects.splice(0, 1); // RFS deleted: stale, restart on RFS2 with the same (carried) workflow
    h.later();
    const out = await setupSample(ctx(), h.deps);
    expect(out.projectKey).toBe('RFS2');
    expect(h.site.workflows).toHaveLength(1);
    // during RFS2's seeding only the foreign rule was on "Pay refund": ours never ran
    const rfs2 = h.site.validated.filter(([key]) => key.startsWith('RFS2-'));
    expect(rfs2.length).toBeGreaterThan(0);
    expect(rfs2.every(([, keys]) => keys.length === 1 && keys[0] === FOREIGN)).toBe(true);
    // and ours is back afterwards, the foreign one untouched
    expect(intoPaid()[0].validators.map((v: any) => v.parameters.key).sort()).toEqual([FOREIGN, h.site.forgeRuleId].sort());
    const clear = h.site.calls.findIndex((c) => c.path === '/rest/api/3/workflows/update' && c.body.workflows[0].transitions.some((t: any) => t.validators?.length === 1));
    const firstRfs2Transition = h.site.calls.findIndex((c) => /RFS2-\d+\/transitions$/.test(c.path));
    expect(clear).toBeGreaterThan(-1);
    expect(clear).toBeLessThan(firstRfs2Transition);
    expect(((await h.repo.getSample('RFS2'))!.details as SampleDetails).created.validatorCleared).toBe(true);
  });

  it('a project that 404s for the user but exists for the app is not stale', async () => {
    const h = harness();
    await setupSample(ctx(), h.deps);
    h.site.hiddenFromUser.add(h.site.projects[0].id);
    expect((await sampleStatus({}, ctx(), h.deps)).state).toBe('ready');
    expect(((await h.repo.getSample('RFS'))!.details as SampleDetails).status).toBe('done');
    // sampleStart doesn't plan a new one either
    const v = await sampleStart({}, ctx(), h.deps);
    expect(v.status).toBe('done');
    expect(h.guarded).toHaveBeenCalledTimes(1);
    // gone for the app too: stale
    h.site.projects.splice(0, 1);
    expect((await sampleStatus({}, ctx(), h.deps)).state).toBe('stale');
  });

  it("a page marked with this setup's id is adopted only if the caller wrote it after the setup started", async () => {
    for (const [authorId, minutes, adopted] of [
      ['mallory', 1, false], // someone else copied the marker
      [JUDGE, -60, false], // written before this setup started
      [JUDGE, 1, true],
    ] as const) {
      const h = harness();
      h.site.canCreateSpace = false; // shared space 900, known in advance
      const v = await sampleStart({}, ctx(), h.deps);
      h.site.pages.push({
        id: '4242', spaceId: '900', title: POLICY_TITLE, body: 'planted', props: { [PAGE_PROPERTY]: v.setupId },
        authorId, createdAt: new Date(h.state.now.getTime() + minutes * 60_000).toISOString(),
      });
      h.later(2);
      let s = v;
      for (let i = 0; s.status === 'running' && i < 50; i++) s = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
      expect(s.status).toBe('done');
      const pageId = (await h.repo.getSample('RFS'))!.pageId;
      expect(pageId === '4242').toBe(adopted);
      if (!adopted) {
        expect(h.site.pages.find((p) => p.id === pageId)?.title).toBe(`${POLICY_TITLE} (RFS)`);
        expect(await h.repo.getPolicyByPage('4242')).toBeNull();
      }
    }
  });
});
