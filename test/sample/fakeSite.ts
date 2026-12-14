/**
 * A small in-memory Jira + Confluence site for the sample setup tests: just the endpoints setup.ts calls, with
 * the shapes the prototype run on the demo site returned (see task-10-report.md).
 */

type Res = { ok: boolean; status: number; text(): Promise<string> };
const res = (status: number, body?: unknown): Res => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
});

export type Call = { as: 'user' | 'app'; product: 'jira' | 'confluence'; method: string; path: string; body?: any };

export class FakeSite {
  calls: Call[] = [];
  /** Fail the nth call (1-based) matching a predicate, once. */
  failures: { match: (c: Call) => boolean; status: number; after?: boolean; left: number }[] = [];
  private seq = 100;
  fields: { id: string; name: string; description: string }[] = [];
  statuses = [
    { id: '10023', name: 'Requested', statusCategory: 'TODO', scope: { type: 'GLOBAL' } },
    { id: '10022', name: 'Approved', statusCategory: 'IN_PROGRESS', scope: { type: 'GLOBAL' } },
  ] as { id: string; name: string; statusCategory: string; scope: { type: string } }[];
  workflows: any[] = [];
  schemes: { id: number; name: string; description: string; defaultWorkflow: string }[] = [];
  projects: { id: string; key: string; name: string; description: string; schemeId?: string; admins: string[] }[] = [];
  contexts: { fieldId: string; id: string; description: string; isGlobalContext: boolean; options: string[] }[] = [];
  screens: { id: string; name: string; fields: string[] }[] = [];
  groups: { groupId: string; name: string; members: string[] }[] = [];
  spaces: { id: string; key: string; homepageId: string; description: string; name?: string }[] = [];
  pages: { id: string; spaceId: string; title: string; body: string; props: Record<string, unknown>; authorId?: string; createdAt?: string }[] = [];
  /** JQL search lags behind writes (eventual consistency): it returns nothing. */
  searchLags = false;
  /** The project has no "Administrators" role (a customised site). */
  noAdminRole = false;
  issues: { key: string; projectId: string; fields: any; status: string; history: { to: string; by: string }[]; createdBy: string }[] = [];
  takenKeys = new Set<string>(['HR']);
  canCreateSpace = true;
  forgeRuleId = 'ari:cloud:ecosystem::extension/app-1/env-1/static/rulebook-validator';

  /** The site's clock (page creation times). */
  clock: () => Date = () => new Date('2026-12-05T10:00:00Z');
  /** Projects the user can't browse (a GET as the user answers 404, as the app 200). */
  hiddenFromUser = new Set<string>();
  /** Transitions that ran with a validator on them: [issue key, validator keys]. */
  validated: [string, string[]][] = [];

  constructor(public readonly user: string) {}

  private id(): string {
    return String(++this.seq);
  }

  call = async (as: 'user' | 'app', product: 'jira' | 'confluence', method: string, path: string, body?: unknown): Promise<Res> => {
    const c: Call = { as, product, method, path: String(path), body };
    this.calls.push(c);
    const f = this.failures.find((x) => x.left > 0 && x.match(c));
    if (f && !f.after) {
      f.left--;
      return res(f.status, { errorMessages: ['injected'] });
    }
    const out = this.route(c);
    if (f?.after) {
      f.left--;
      return res(f.status, { errorMessages: ['injected after the write'] });
    }
    return out;
  };

  private route(c: Call): Res {
    const u = new URL(`https://site.test${c.path}`);
    const p = u.pathname;
    const q = (k: string) => u.searchParams.get(k) ?? '';
    const b = c.body;
    const M = `${c.method} ${p}`;
    let m: RegExpExecArray | null;

    // fields
    if (M === 'GET /rest/api/3/field/search') return res(200, { values: this.fields.filter((f) => f.name === q('query')) });
    if (M === 'POST /rest/api/3/field') {
      const f = { id: `customfield_${this.id()}`, name: b.name, description: b.description };
      this.fields.push(f);
      this.contexts.push({ fieldId: f.id, id: this.id(), description: 'Default', isGlobalContext: true, options: [] });
      return res(201, { id: f.id, name: f.name });
    }
    if ((m = /^GET \/rest\/api\/3\/field\/([^/]+)\/context$/.exec(M))) {
      return res(200, { values: this.contexts.filter((x) => x.fieldId === m![1]) });
    }
    if ((m = /^POST \/rest\/api\/3\/field\/([^/]+)\/context$/.exec(M))) {
      const ctx = { fieldId: m[1], id: this.id(), description: b.description, isGlobalContext: false, options: [] as string[], projectIds: b.projectIds };
      this.contexts.push(ctx);
      return res(201, { id: ctx.id });
    }
    if ((m = /^PUT \/rest\/api\/3\/field\/([^/]+)\/context\/([^/]+)\/project$/.exec(M))) {
      const ctx = this.contexts.find((x) => x.fieldId === m![1] && x.id === m![2]);
      if (!ctx) return res(404);
      (ctx as any).projectIds = [...((ctx as any).projectIds ?? []), ...b.projectIds];
      return res(204);
    }
    if ((m = /^(GET|POST) \/rest\/api\/3\/field\/([^/]+)\/context\/([^/]+)\/option$/.exec(M))) {
      const ctx = this.contexts.find((x) => x.fieldId === m![2] && x.id === m![3]);
      if (!ctx) return res(404);
      if (m[1] === 'POST') ctx.options.push(...b.options.map((o: any) => o.value));
      return res(200, { values: ctx.options.map((value) => ({ value })) });
    }

    // statuses and workflows
    if (M === 'GET /rest/api/3/statuses/search') return res(200, { values: this.statuses.filter((s) => s.name.includes(q('searchString'))) });
    if (M === 'GET /rest/api/3/workflows/search') {
      return res(200, { values: this.workflows.filter((w) => w.name.includes(q('queryString'))).map(({ id, name, description }) => ({ id, name, description })) });
    }
    if (M === 'POST /rest/api/3/workflows/create') {
      const refs = new Map<string, string>();
      for (const s of b.statuses) {
        let id = s.id;
        if (!id) {
          id = this.id();
          this.statuses.push({ id, name: s.name, statusCategory: s.statusCategory, scope: { type: 'GLOBAL' } });
        }
        refs.set(s.statusReference, id);
      }
      const w = b.workflows[0];
      const wf = {
        id: `wf-${this.id()}`,
        name: w.name,
        description: w.description,
        version: { versionNumber: 0, id: 'v0' },
        statuses: w.statuses.map((s: any) => ({ ...s, statusReference: refs.get(s.statusReference) })),
        transitions: w.transitions.map((t: any) => ({
          ...t,
          toStatusReference: refs.get(t.toStatusReference),
          links: t.links.map((l: any) => ({ fromStatusReference: refs.get(l.fromStatusReference) })),
          validators: [],
        })),
      };
      this.workflows.push(wf);
      return res(200, { statuses: this.statusesOf(wf), workflows: [wf] });
    }
    if (M === 'POST /rest/api/3/workflows') {
      const wf = this.workflows.find((w) => b.workflowIds.includes(w.id));
      return wf ? res(200, { statuses: this.statusesOf(wf), workflows: [JSON.parse(JSON.stringify(wf))] }) : res(404);
    }
    if (M === 'GET /rest/api/3/workflows/capabilities') {
      return res(200, { forgeRules: [{ ruleKey: 'forge:expression-validator', id: this.forgeRuleId, ruleType: 'Validator' }] });
    }
    if (M === 'POST /rest/api/3/workflows/update') {
      const w = b.workflows[0];
      const wf = this.workflows.find((x) => x.id === w.id);
      if (!wf || wf.version.id !== w.version.id) return res(409);
      wf.transitions = w.transitions;
      wf.version = { versionNumber: wf.version.versionNumber + 1, id: `v${wf.version.versionNumber + 1}` };
      return res(200, { workflows: [wf] });
    }

    // workflow schemes
    if (M === 'GET /rest/api/3/workflowscheme') return res(200, { values: this.schemes, isLast: true });
    if (M === 'POST /rest/api/3/workflowscheme') {
      const s = { id: Number(this.id()), name: b.name, description: b.description, defaultWorkflow: b.defaultWorkflow };
      this.schemes.push(s);
      return res(201, s);
    }
    if (M === 'GET /rest/api/3/workflowscheme/project') {
      const pr = this.projects.find((x) => x.id === q('projectId'));
      return res(200, { values: [{ workflowScheme: { id: Number(pr?.schemeId ?? 1) } }] });
    }
    if (M === 'PUT /rest/api/3/workflowscheme/project') {
      const pr = this.projects.find((x) => x.id === b.projectId);
      if (!pr || this.issues.some((i) => i.projectId === pr.id)) return res(400);
      pr.schemeId = b.workflowSchemeId;
      return res(204);
    }

    // projects
    if (M === 'GET /rest/api/3/projectvalidate/key') {
      const k = q('key');
      return res(200, this.takenKeys.has(k) || this.projects.some((x) => x.key === k) ? { errors: { projectKey: 'in use' } } : { errors: {} });
    }
    if (M === 'GET /rest/api/3/projectvalidate/validProjectName') return res(200, q('name'));
    if (M === 'POST /rest/api/3/project') {
      if (this.takenKeys.has(b.key) || this.projects.some((x) => x.key === b.key)) return res(400);
      const pr = { id: this.id(), key: b.key, name: b.name, description: b.description, admins: [] as string[] };
      this.projects.push(pr);
      this.screens.push({ id: this.id(), name: `${pr.key}: Task Management Default Issue Screen`, fields: ['summary'] });
      return res(201, { id: Number(pr.id), key: pr.key });
    }
    if ((m = /^GET \/rest\/api\/3\/project\/([^/]+)$/.exec(M))) {
      const pr = this.projects.find((x) => x.key === m![1] || x.id === m![1]);
      if (!pr || (c.as === 'user' && this.hiddenFromUser.has(pr.id))) return res(404);
      return res(200, { id: pr.id, key: pr.key, name: pr.name, description: pr.description, issueTypes: [{ id: '10002', name: 'Task' }, { id: '10003', name: 'Sub-task', subtask: true }] });
    }
    if (M === 'GET /rest/api/3/issuetypescreenscheme/project') return res(200, { values: [{ issueTypeScreenScheme: { id: `its-${q('projectId')}` } }] });
    if (M === 'GET /rest/api/3/issuetypescreenscheme/mapping') return res(200, { values: [{ screenSchemeId: q('issueTypeScreenSchemeId').replace('its-', 'ss-') }] });
    if (M === 'GET /rest/api/3/screenscheme') {
      const pr = this.projects.find((x) => `ss-${x.id}` === q('id'));
      const sc = this.screens.find((s) => s.name.startsWith(`${pr?.key}:`));
      return res(200, { values: [{ screens: { default: sc?.id, create: sc?.id } }] });
    }
    if (M === 'GET /rest/api/3/screens') return res(200, { values: this.screens.filter((s) => s.id === q('id')) });
    if ((m = /^GET \/rest\/api\/3\/screens\/([^/]+)\/tabs$/.exec(M))) return res(200, [{ id: 1, name: 'Field Tab' }]);
    if ((m = /^(GET|POST) \/rest\/api\/3\/screens\/([^/]+)\/tabs\/1\/fields$/.exec(M))) {
      const sc = this.screens.find((s) => s.id === m![2])!;
      if (m[1] === 'POST') {
        if (sc.fields.includes(b.fieldId)) return res(400);
        sc.fields.push(b.fieldId);
      }
      return res(200, sc.fields.map((id) => ({ id })));
    }
    if ((m = /^GET \/rest\/api\/3\/project\/([^/]+)\/role$/.exec(M))) {
      if (this.noAdminRole) return res(200, { Member: 'x/role/10019' });
      return res(200, { Administrators: `https://site.test/rest/api/3/project/${m[1]}/role/10002`, Member: 'x/role/10019' });
    }
    if ((m = /^(GET|POST) \/rest\/api\/3\/project\/([^/]+)\/role\/10002$/.exec(M))) {
      const pr = this.projects.find((x) => x.id === m![2])!;
      if (m[1] === 'POST') {
        if (pr.admins.includes(b.user[0])) return res(400);
        pr.admins.push(...b.user);
      }
      return res(200, { actors: pr.admins.map((accountId) => ({ actorUser: { accountId } })) });
    }

    // groups
    if (M === 'GET /rest/api/3/group/bulk') {
      return res(200, { values: this.groups.filter((g) => (q('groupId') ? g.groupId === q('groupId') : g.name.toLowerCase() === q('groupName').toLowerCase())) });
    }
    if (M === 'POST /rest/api/3/group') {
      if (this.groups.some((g) => g.name === b.name)) return res(400);
      const g = { groupId: `g-${this.id()}`, name: b.name, members: [] as string[] };
      this.groups.push(g);
      return res(201, g);
    }
    if (M === 'GET /rest/api/3/user/groups') {
      return res(200, this.groups.filter((g) => g.members.includes(q('accountId'))).map(({ groupId, name }) => ({ groupId, name })));
    }
    if (M === 'POST /rest/api/3/group/user') {
      const g = this.groups.find((x) => x.groupId === q('groupId'))!;
      if (g.members.includes(b.accountId)) return res(400);
      g.members.push(b.accountId);
      return res(201, {});
    }

    // issues
    if (M === 'POST /rest/api/3/issue/bulk') {
      const issues = b.issueUpdates.map((u: any) => {
        const pr = this.projects.find((x) => x.id === u.fields.project.id)!;
        const key = `${pr.key}-${this.issues.filter((i) => i.projectId === pr.id).length + 1}`;
        this.issues.push({ key, projectId: pr.id, fields: u.fields, status: 'Requested', history: [], createdBy: c.as === 'app' ? 'app' : this.user });
        return { id: this.id(), key };
      });
      return res(201, { issues, errors: [] });
    }
    if ((m = /^GET \/rest\/api\/3\/issue\/([^/]+)$/.exec(M))) {
      const i = this.issues.find((x) => x.key === m![1]);
      return i ? res(200, { key: i.key, fields: { summary: i.fields.summary } }) : res(404);
    }
    if (M === 'POST /rest/api/3/search/jql') {
      if (this.searchLags) return res(200, { issues: [] });
      const pid = /project = (\S+)/.exec(b.jql)?.[1];
      return res(200, { issues: this.issues.filter((i) => i.projectId === pid).map((i) => ({ key: i.key, fields: { summary: i.fields.summary } })) });
    }
    if ((m = /^GET \/rest\/api\/3\/issue\/([^/]+)\/changelog$/.exec(M))) {
      const i = this.issues.find((x) => x.key === m![1])!;
      return res(200, { values: i.history.map((h) => ({ author: { accountId: h.by }, items: [{ field: 'status', fieldId: 'status', toString: h.to }] })) });
    }
    if ((m = /^POST \/rest\/api\/3\/issue\/([^/]+)\/transitions$/.exec(M))) {
      const i = this.issues.find((x) => x.key === m![1])!;
      const pr = this.projects.find((x) => x.id === i.projectId)!;
      const scheme = this.schemes.find((s) => String(s.id) === String(pr.schemeId))!;
      const wf = this.workflows.find((w) => w.name === scheme.defaultWorkflow)!;
      const t = wf.transitions.find((x: any) => x.id === b.transition.id);
      const nameOf = (id: string) => this.statuses.find((s) => s.id === id)!.name;
      if (!t || !t.links.some((l: any) => nameOf(l.fromStatusReference) === i.status)) return res(400);
      if (t.validators?.length) this.validated.push([i.key, t.validators.map((v: any) => v.parameters?.key)]);
      i.status = nameOf(t.toStatusReference);
      i.history.push({ to: i.status, by: c.as === 'app' ? 'app' : this.user });
      return res(204);
    }

    // confluence
    if (M === 'GET /wiki/api/v2/spaces') {
      if (q('keys')) return res(200, { results: this.spaces.filter((s) => s.key === q('keys')).map((s) => ({ ...s, description: { plain: { value: s.description } } })) });
      return res(200, { results: [{ id: '900', key: 'TEAM', name: 'Team space' }] });
    }
    if (M === 'POST /wiki/api/v2/spaces') {
      if (!this.canCreateSpace) return res(403);
      const s = { id: this.id(), key: b.key, name: b.name, homepageId: this.id(), description: b.description.value };
      this.spaces.push(s);
      return res(200, s);
    }
    if (M === 'GET /wiki/api/v2/spaces/900/operations') return res(200, { operations: [{ operation: 'create', targetType: 'page' }] });
    if (c.method === 'GET' && /^\/wiki\/api\/v2\/spaces\/[^/]+$/.test(p)) {
      const sp = this.spaces.find((x) => x.id === p.split('/').pop());
      return sp ? res(200, { id: sp.id, key: sp.key, name: sp.name, homepageId: sp.homepageId }) : res(404);
    }
    if (M === 'GET /wiki/api/v2/pages') {
      return res(200, { results: this.pages.filter((x) => x.spaceId === q('space-id') && x.title === q('title')) });
    }
    if (M === 'POST /wiki/api/v2/pages') {
      if (this.pages.some((x) => x.spaceId === b.spaceId && x.title === b.title)) return res(400);
      const pg = {
        id: this.id(), spaceId: b.spaceId, title: b.title, body: b.body.value, props: {} as Record<string, unknown>,
        authorId: c.as === 'app' ? 'app' : this.user, createdAt: this.clock().toISOString(),
      };
      this.pages.push(pg);
      return res(200, pg);
    }
    if ((m = /^(GET|POST) \/wiki\/api\/v2\/pages\/([^/]+)\/properties$/.exec(M))) {
      const pg = this.pages.find((x) => x.id === m![2]);
      if (!pg) return res(404);
      if (m[1] === 'POST') {
        if (b.key in pg.props) return res(409);
        pg.props[b.key] = b.value;
        return res(200, { key: b.key, value: b.value });
      }
      return res(200, { results: Object.entries(pg.props).filter(([k]) => !q('key') || k === q('key')).map(([key, value]) => ({ key, value })) });
    }
    return res(599, { unrouted: M });
  }

  private statusesOf(wf: any) {
    const ids = new Set(wf.statuses.map((s: any) => s.statusReference));
    return this.statuses.filter((s) => ids.has(s.id)).map((s) => ({ ...s, statusReference: s.id, description: '' }));
  }
}
