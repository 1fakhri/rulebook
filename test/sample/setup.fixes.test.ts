import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/api', () => {
  const route = (s: TemplateStringsArray, ...v: unknown[]) =>
    s.reduce((a, p, i) => a + p + (i < v.length ? encodeURIComponent(String(v[i])) : ''), '');
  const fail = () => {
    throw new Error('no real platform calls in this test');
  };
  return { default: { asUser: fail, asApp: fail }, route };
});

import { parseSentence } from '../../src/domain/parseFallback';
import { splitSentences } from '../../src/domain/sentences';
import { AuthzError } from '../../src/security/authz';
import { LimitError } from '../../src/security/limits';
import { OPEN_COUNT, PAST_COUNT, SAMPLE_GROUP, generateSample } from '../../src/sample/data';
import { POLICY_TITLE } from '../../src/sample/policy';
import { PAGE_PROPERTY, PROJECT_NAME, sampleStart, sampleStatus, sampleStep, setupSample, type SampleDetails } from '../../src/sample/setup';
import { JUDGE, ctx, harness } from './harness';

const N = PAST_COUNT + OPEN_COUNT;
const details = async (h: ReturnType<typeof harness>, key: string) => (await h.repo.getSample(key))!.details as SampleDetails;

describe('sample setup, fix round 1', () => {
  it('a foreign "Finance" is never adopted: a new group, named on the page and in the counts', async () => {
    const h = harness();
    h.site.groups.push({ groupId: 'foreign-1', name: SAMPLE_GROUP, members: ['someone'] });
    const out = await setupSample(ctx(), h.deps);
    const foreign = h.site.groups.find((g) => g.groupId === 'foreign-1')!;
    expect(foreign.members).toEqual(['someone']); // the judge is NOT added to it
    const mine = h.site.groups.find((g) => g.groupId !== 'foreign-1')!;
    expect(mine).toMatchObject({ name: `${SAMPLE_GROUP} 2`, members: [JUDGE] });
    const page = h.site.pages.find((p) => p.id === out.pageId)!;
    expect(page.body).toContain(`require ${SAMPLE_GROUP} 2 approval`);
    expect(page.body).toContain(`two ${SAMPLE_GROUP} 2 approvals`);
    // the page's sentences map to rules on the new group
    const fields = [{ id: 'a', name: 'Amount', type: 'number' as const }, { id: 'p', name: 'Customer plan', type: 'option' as const }];
    const pay = [{ id: '31', name: 'Pay refund', toStatusId: '1' }];
    const groupsOf = splitSentences(page.body)
      .map((s) => parseSentence(s, fields, pay, { groups: [SAMPLE_GROUP, mine.name] }).rule?.requirement.group)
      .filter(Boolean);
    expect(groupsOf).toEqual([mine.name, mine.name]);
    const d = await details(h, 'RFS');
    expect(d.created).toMatchObject({ groupId: mine.groupId, groupName: mine.name, groupCreated: true });
    expect(d.counts).toEqual(generateSample(undefined, '2026-12-05', mine.name).counts);
    expect((await sampleStatus({}, ctx(), h.deps)).view?.group).toBe(mine.name);
  });

  it('an unanswered bulk create is resolved by issue reads, not by lagging search: no duplicates', async () => {
    const h = harness();
    h.site.searchLags = true;
    h.site.failures.push({ match: (c) => c.path === '/rest/api/3/issue/bulk', status: 504, after: true, left: 2 });
    let v = await sampleStart({}, ctx(), h.deps);
    const errors: string[] = [];
    for (let i = 0; v.status === 'running' && i < 60; i++) {
      v = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
      if (v.error) errors.push(v.error);
    }
    expect(v.status).toBe('done');
    expect(h.site.issues).toHaveLength(N);
    expect(new Set(h.site.issues.map((i) => i.fields.summary)).size).toBe(N);
    expect(h.site.calls.some((c) => c.path === '/rest/api/3/search/jql')).toBe(false);
    expect(h.site.calls.filter((c) => /^\/rest\/api\/3\/issue\/RFS-\d+\?fields=summary$/.test(c.path)).length).toBeGreaterThan(0);
    const d = await details(h, 'RFS');
    expect(d.createInFlight).toBeFalsy();
    expect(d.issueKeys).toEqual(h.site.issues.map((i) => i.key));
  });

  it('a restart after a failed setup reuses its site-wide config (no second "Amount") and says when to retry', async () => {
    const h = harness();
    const v = await sampleStart({}, ctx(), h.deps);
    h.deps.budgetMs = 0; // one unit per call: fields, workflow, scheme
    let s = v;
    for (let i = 0; i < 3; i++) s = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    h.site.takenKeys.add('RFS'); // then RFS is taken before the project step
    for (let i = 0; s.status === 'running' && i < 5; i++) s = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    expect(s.status).toBe('failed');
    expect(s.error).toMatch(/taken meanwhile/);
    expect(s.error).toMatch(/You can start again in \d+ minutes?\./);
    await expect(sampleStart({}, ctx(), h.deps)).rejects.toBeInstanceOf(LimitError);
    h.later();
    expect((await sampleStatus({}, ctx(), h.deps)).view?.error).toMatch(/You can start again now\./);
    h.deps.budgetMs = 60_000;
    const out = await setupSample(ctx(), h.deps);
    expect(out.projectKey).toBe('RFS2');
    expect(h.site.fields.filter((f) => f.name === 'Amount')).toHaveLength(1);
    expect(h.site.fields).toHaveLength(3);
    expect(h.site.workflows).toHaveLength(1);
    expect(h.site.schemes).toHaveLength(1);
    expect(h.site.issues).toHaveLength(N);
    expect(h.site.issues.every((i) => i.key.startsWith('RFS2-'))).toBe(true);
    expect((await details(h, 'RFS2')).carriedFrom).toEqual([v.setupId]);
  });

  it('a done setup whose project was deleted is stale; a fresh start reuses config and leaves the old page alone', async () => {
    const h = harness();
    await setupSample(ctx(), h.deps);
    const oldPage = h.site.pages[0];
    h.site.projects.splice(0, 1);
    const st = await sampleStatus({}, ctx(), h.deps);
    expect(st.state).toBe('stale');
    expect(st.view?.error).toMatch(/no longer exists/);
    h.later();
    const out = await setupSample(ctx(), h.deps);
    expect(out.projectKey).toBe('RFS2');
    expect(h.site.fields).toHaveLength(3);
    expect(h.site.groups).toHaveLength(1); // our own earlier group is reused
    expect(h.site.workflows).toHaveLength(1);
    expect(h.site.spaces).toHaveLength(1);
    const planContexts = h.site.contexts.filter((x) => !x.isGlobalContext) as unknown as { projectIds: string[] }[];
    expect(planContexts).toHaveLength(1);
    expect(planContexts[0].projectIds).toContain(h.site.projects[0].id);
    // the old page carries the old setup's marker, so it is not adopted: the new one has a project-suffixed title
    expect(h.site.pages).toHaveLength(2);
    const page = h.site.pages.find((p) => p.id === out.pageId)!;
    expect(page.title).toBe(`${POLICY_TITLE} (RFS2)`);
    expect(page.props[PAGE_PROPERTY]).toBe((await h.repo.getSample('RFS2'))!.id);
    expect(oldPage.props[PAGE_PROPERTY]).toBe((await h.repo.getSample('RFS'))!.id);
    expect((await h.repo.getPolicyByPage(oldPage.id))?.projectKey).toBe('RFS');
    expect((await h.repo.getPolicyByPage(out.pageId))?.projectKey).toBe('RFS2');
  });

  it('Task 16j: the notice and the setup view name the space and project as they are really called', async () => {
    const h = harness();
    const first = await setupSample(ctx(), h.deps);
    const d1 = await details(h, first.projectKey);
    const space = h.site.spaces[0];
    // recorded like the project's name, from Confluence's own answer
    expect(d1.created.spaceName).toBe(space.name);
    expect(d1.created.projectName).toBe(h.site.projects[0].name);
    const view = (await sampleStatus({}, ctx(), h.deps)).view!;
    expect(view).toMatchObject({ projectName: d1.created.projectName, spaceName: space.name });

    // a space carried from a setup recorded before 16j (no name) and renamed since: the new notice reads its real name
    space.name = 'Rulebook sample';
    const row = (await h.repo.getSample(first.projectKey))!;
    const { spaceName: _dropped, ...created } = (row.details as SampleDetails).created;
    await h.repo.recordSample({ ...row, details: { ...(row.details as SampleDetails), created } });
    h.site.projects.splice(0, 1);
    await sampleStatus({}, ctx(), h.deps); // stale
    h.later();
    const second = await setupSample(ctx(), h.deps);
    const page = h.site.pages.find((p) => p.id === second.pageId)!;
    const projectName = (await details(h, second.projectKey)).created.projectName!;
    expect(splitSentences(page.body).map((x) => x.text).at(-1)).toBe(
      `Delete the ${projectName} project, the ${space.name} space and the ${SAMPLE_GROUP} group to remove it.`,
    );
    expect((await details(h, second.projectKey)).created.spaceName).toBe(space.name);
  });

  it("a page with the title but without this setup's marker is never adopted", async () => {
    const h = harness();
    h.site.canCreateSpace = false; // the page goes to a shared space, where the user already has that title
    h.site.pages.push({ id: '555', spaceId: '900', title: POLICY_TITLE, body: 'their own policy', props: {} });
    const out = await setupSample(ctx(), h.deps);
    expect(out.pageId).not.toBe('555');
    expect(h.site.pages.find((p) => p.id === out.pageId)?.title).toBe(`${POLICY_TITLE} (RFS)`);
    // a space the setup didn't create is never named for deletion: the notice says "this page"
    expect(h.site.pages.find((p) => p.id === out.pageId)?.body).toContain(`Delete the ${PROJECT_NAME} project, this page and the ${SAMPLE_GROUP} group to remove it.`);
    // the setup view still names the space the page went to, for the setup copy (Task 16j)
    expect((await details(h, out.projectKey)).created).toMatchObject({ spaceCreated: false, spaceName: 'Team space' });
    expect((await sampleStatus({}, ctx(), h.deps)).view?.spaceName).toBe('Team space');
    expect(h.site.pages.find((p) => p.id === '555')).toMatchObject({ body: 'their own policy', props: {} });
    expect(await h.repo.getPolicyByPage('555')).toBeNull();
  });

  it('a policy row for the page that this setup did not create is refused, never re-linked', async () => {
    const h = harness();
    h.site.failures.push({ match: (c) => c.method === 'POST' && /\/properties$/.test(c.path), status: 500, left: 1 });
    let v = await sampleStart({}, ctx(), h.deps);
    for (let i = 0; v.status === 'running' && !v.error && i < 20; i++) v = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    expect(v.error).toMatch(/Continue setup/);
    const pageId = h.site.pages[0].id;
    await h.repo.upsertPolicy({ id: 'theirs', pageId, spaceKey: 'X', title: 't', currentVersion: 3, ownerAccountId: 'u', createdAt: 'x', projectKey: 'OPS' });
    v = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    expect(v.status).toBe('failed');
    expect(v.error).toMatch(/already a Rulebook policy/);
    expect(await h.repo.getPolicyByPage(pageId)).toMatchObject({ id: 'theirs', projectKey: 'OPS' });
  });

  it('every step call re-checks Administer Jira before any work', async () => {
    const h = harness();
    const v = await sampleStart({}, ctx(), h.deps);
    h.state.admin = false;
    const n = h.site.calls.length;
    await expect(sampleStep({ setupId: v.setupId }, ctx(), h.deps)).rejects.toBeInstanceOf(AuthzError);
    expect(h.site.calls.length).toBe(n);
    expect((await details(h, 'RFS')).step).toBe(0);
  });

  it('non-admins only learn whether a sample is ready (no ids, links or counts)', async () => {
    const h = harness();
    h.state.admin = false;
    expect(await sampleStatus({}, ctx('viewer'), h.deps)).toEqual({ state: 'not_set_up' });
    // An admin with no sample yet is told they can set one up (the home's first-run "Set up the sample").
    h.state.admin = true;
    expect(await sampleStatus({}, ctx(), h.deps)).toEqual({ state: 'not_set_up', canSetUp: true });
    await setupSample(ctx(), h.deps);
    h.state.admin = false;
    expect(await sampleStatus({}, ctx('viewer'), h.deps)).toEqual({ state: 'ready' });
    h.state.admin = true;
    expect(await sampleStatus({}, ctx(), h.deps)).toMatchObject({ state: 'ready', view: { projectKey: 'RFS' } });
  });

  it("the validator is matched by Rulebook's app id; without one the setup stops plainly", async () => {
    const h = harness();
    h.deps.appId = undefined;
    let v = await sampleStart({}, ctx(), h.deps);
    for (let i = 0; v.status === 'running' && !v.error && i < 50; i++) v = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    expect(v.error).toMatch(/own app id/);
    expect(h.site.calls.some((c) => c.path === '/rest/api/3/workflows/update')).toBe(false);
    h.deps.appId = 'app-2'; // another app's rule with the same module key is never picked
    v = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    expect(v.error).toMatch(/isn't offered/);
    h.deps.appId = 'app-1';
    v = await sampleStep({ setupId: v.setupId }, ctx(), h.deps);
    expect(v.status).toBe('done');
  });

  it('without an Administrators role the panel says what to do', async () => {
    const h = harness();
    h.site.noAdminRole = true;
    await setupSample(ctx(), h.deps);
    expect((await sampleStatus({}, ctx(), h.deps)).view?.warnings).toEqual(['Add yourself to the RFS project administrators to edit its rules.']);
  });

  it('a v6.0 record (groupAdopted: false, no groupName) still reads as our group, unchanged', async () => {
    const h = harness();
    await setupSample(ctx(), h.deps);
    const s = (await h.repo.getSample('RFS'))!;
    const d = s.details as SampleDetails;
    const old = { ...d, created: { ...d.created, groupCreated: undefined, groupName: undefined, groupAdopted: false } };
    await h.repo.recordSample({ ...s, details: old });
    const view = (await sampleStatus({}, ctx(), h.deps)).view!;
    expect(view).toMatchObject({ status: 'done', group: SAMPLE_GROUP });
    expect((await h.repo.getSample('RFS'))!.details).toEqual(old); // reading never rewrites the live record
  });
});
