import { route } from '@forge/api';
import { FORGE_VALIDATOR_RULE, RULEBOOK_CHECK_MODULE, isRulebookCheck } from '../domain/enforcement';
import { PlatformError, errorTag, type As, type Method, type Product, type RawRes, type Route } from '../platform/http';
import { AuthzError, callerFrom, isConsentError, type Caller } from '../security/authz';
import { LIMITS, LimitError, type GuardResult, type LimitKey, type LimitKind } from '../security/limits';
import { newId, type Repo, type SampleSetup } from '../store/repo';
import { storeWarmingRefusal, type StoreWarmingCode } from '../store/warming';
import {
  PLANS, SAMPLE_GROUP, SAMPLE_LABEL, SAMPLE_PROJECT_NAME, SAMPLE_SEED, SAMPLE_SPACE_NAME, generateSample, type SampleCounts, type SampleRequest, type Step,
} from './data';
import { POLICY_TITLE, policyStorage } from './policy';
import type { SampleProgress, SampleStatus, SampleStatusResult, SampleView } from './types';

/**
 * "Set up the sample": the judges' install path. Client-driven and resumable, because a Forge resolver has 25 s:
 *
 * - sampleStart: callerFrom, Administer Jira (as the caller), then guarded('sample') (once per installation per
 *   10 minutes), then a plan is recorded (sample_setups, status 'running'). A running or finished setup is returned
 *   as is, without touching the limiter.
 * - sampleStep: does the next units of work for about 12 s and records what it created after every unit, so the
 *   next call resumes from the recorded ids. Only the admin who started the setup can step it.
 * - sampleStatus: the latest setup, for the home page.
 *
 * Everything runs AS THE CALLER (their permissions apply, and they are the actor of every "Approve", which is what
 * the approval evidence reads), except creating the requests, which runs as the app: an issue's creator counts as
 * its requester, and a requester's own approval never counts, so the judge must not be the creator.
 *
 * Ownership (security-recipes section 5): objects are found again only through the recorded ids or a marker with
 * this setup's id in their description; a project key in use by anything else is never adopted (RFS2, RFS3... are
 * tried at the start). The group "Finance" is reused only when an earlier setup of this installation created it;
 * otherwise "Finance 2"... (the rules name it).
 */

export const PROJECT_NAME = SAMPLE_PROJECT_NAME;
export const SPACE_NAME = SAMPLE_SPACE_NAME;
export const KEY_BASE = 'RFS';
export const SPACE_KEY_BASE = 'RBSAMPLE';
export const ISSUE_BATCH = 25;
/** Upper bound of the issue walk after an unanswered bulk create (one batch, plus issues added by hand meanwhile). */
const RECONCILE_CAP = ISSUE_BATCH + 25;
export const STEP_BUDGET_MS = 12_000;
export const LEASE_MS = 40_000;
const MAX_KEYS = 9;
const MAX_NAMES = 5;
const VALIDATOR_MODULE = RULEBOOK_CHECK_MODULE;
const FORGE_VALIDATOR = FORGE_VALIDATOR_RULE;
const TEMPLATE = 'com.atlassian.jira-core-project-templates:jira-core-simplified-task-tracking';
const CF = 'com.atlassian.jira.plugin.system.customfieldtypes';

// ---------------------------------------------------------------------------------------------------------------
// Types

export type Http = Pick<RawRes, 'ok' | 'status' | 'text'>;

export type SampleDeps = {
  repo: Repo;
  prepare?: () => Promise<void>;
  /** Whether a failure means the brand-new database is still provisioning (storeWarming in production; src/store/warming.ts). */
  storeWarming?: (e: unknown) => boolean;
  guarded: <T>(key: LimitKey, kind: LimitKind, run: () => Promise<GuardResult<T>>) => Promise<GuardResult<T>>;
  assertSiteAdmin(accountId: string): Promise<void>;
  call(as: As, product: Product, method: Method, path: Route, body?: unknown): Promise<Http>;
  /** Rulebook's app id: picks our validator among the workflow's Forge rules. */
  appId?: string;
  /** The app's own account id, when known: a page it authored counts as written by the setup. */
  appAccountId?: string;
  now: () => Date;
  budgetMs?: number;
};

type FieldKey = 'amount' | 'plan' | 'requestDate';

export type Created = {
  fields?: Partial<Record<FieldKey, string>>;
  statuses?: { requested: string; approved: string; paid: string };
  workflowId?: string;
  workflowName?: string;
  transitions?: Record<Step, string>;
  schemeId?: string;
  projectId?: string;
  issueTypeId?: string;
  schemeAssigned?: boolean;
  planContextId?: string;
  screens?: string[];
  adminRole?: 'added' | 'already' | 'none';
  groupId?: string;
  /** The project's name as Jira holds it (the page's sample notice names it). */
  projectName?: string;
  /** The approvers' group's name ("Finance", or "Finance 2"... when that name is someone else's). */
  groupName?: string;
  /** True when a sample setup of this installation created the group (the only way an existing group is reused). */
  groupCreated?: boolean;
  /** @deprecated v6.0 rows: false meant "created by us". Read only through groupCreatedOf. */
  groupAdopted?: boolean;
  /** The project the plan context is scoped to (a context carried from an earlier setup gets the new project added). */
  planContextProjectId?: string;
  spaceId?: string;
  spaceKey?: string;
  /** The space's name as Confluence holds it (the page's sample notice names it when the setup created the space). */
  spaceName?: string;
  spaceCreated?: boolean;
  spaceHomepageId?: string;
  pageId?: string;
  pageTitle?: string;
  /** The page carries this setup's id in its `rulebook-sample` content property. */
  pageMarked?: boolean;
  policyId?: string;
  /** Transitions into Paid that carry the validator. */
  validatorOn?: number;
  /** Before seeding: our validator is not on the workflow (a carried workflow may still carry it from its first setup). */
  validatorCleared?: boolean;
};

export type SampleDetails = {
  status: SampleStatus;
  startedBy: string;
  startedAt: string;
  seed: number;
  today: string;
  /** Index into STEPS of the step to run next. */
  step: number;
  created: Created;
  /** Issue key per request (index = seq - 1), null until created. */
  issueKeys: (string | null)[];
  /** A bulk create was sent but its outcome not recorded: find its issues again before creating more. */
  createInFlight?: boolean;
  /** Requests whose transitions are all done, in order. */
  historyDone: number;
  counts: SampleCounts;
  error?: string;
  /** Things the admin should know that didn't stop the setup (shown in the panel). */
  warnings?: string[];
  /** Ids of earlier setups of this installation whose site-wide config this one reuses. */
  carriedFrom?: string[];
  leaseUntil?: string;
};

/** A refusal whose message is safe to show. `terminal` ends the setup (status 'failed'); otherwise the next step resumes. */
export class SampleError extends Error {
  constructor(message: string, public readonly terminal = false) {
    super(message);
    this.name = 'SampleError';
  }
}

export const SAMPLE_GENERIC = "Rulebook couldn't set up the sample right now. Try again in a moment.";
export const OTHER_ADMIN = 'Another admin is setting up the sample. They can finish it from this page.';
/**
 * Task C2: Confluence isn't connected for the app on this site (a fresh install can connect Jira only). Said before a
 * setup starts, and instead of "Confluence answered HTTP 403" when a step meets it (the setup stays resumable).
 */
export const CONFLUENCE_HOW =
  "Rulebook isn't connected to Confluence on this site yet. In admin.atlassian.com → Apps → Sites → your site → Connected apps → rulebook → Connections, connect Confluence";
export const CONFLUENCE_NOT_CONNECTED = `${CONFLUENCE_HOW}, then click Set up the sample again.`;
export const CONFLUENCE_NOT_CONNECTED_PAUSED = `${CONFLUENCE_HOW}, then click Continue setup.`;
/** Statuses that mean "Rulebook can't reach Confluence here", not a passing fault. */
const NOT_CONNECTED = new Set([401, 403, 404]);
/** The setup's Confluence calls (their `what` names a space or a page; no Jira call's does). */
const isConfluenceCall = (what: string) => /space|page/i.test(what);

type Ctx = {
  deps: SampleDeps;
  caller: Caller;
  setup: SampleSetup;
  d: SampleDetails;
  /** Written into what this setup creates. */
  marker: string;
  /** This setup's marker and those of earlier setups of this installation: objects carrying one are ours. */
  markers: string[];
  requests: SampleRequest[];
  firstHistoryUnit: boolean;
};

// ---------------------------------------------------------------------------------------------------------------
// Platform helpers

async function readJson<T>(res: Http): Promise<T> {
  try {
    const t = await res.text();
    return (t ? JSON.parse(t) : {}) as T;
  } catch {
    return {} as T;
  }
}

async function ok<T>(c: Ctx | SampleDeps, as: As, product: Product, method: Method, path: Route, what: string, body?: unknown): Promise<T> {
  const deps = 'deps' in c ? c.deps : c;
  const res = await deps.call(as, product, method, path, body);
  if (!res.ok) throw new PlatformError(res.status, what);
  return readJson<T>(res);
}

const jira = <T>(c: Ctx, method: Method, path: Route, what: string, body?: unknown) => ok<T>(c, 'user', 'jira', method, path, what, body);
const wiki = <T>(c: Ctx, method: Method, path: Route, what: string, body?: unknown) => ok<T>(c, 'user', 'confluence', method, path, what, body);

async function save(c: Ctx): Promise<void> {
  c.setup = await c.deps.repo.recordSample({
    id: c.setup.id,
    projectKey: c.setup.projectKey,
    pageId: c.d.created.pageId ?? '',
    details: c.d,
  });
}

const markerOf = (setupId: string): string => `Created by Rulebook sample setup ${setupId}.`;
/** Does this description carry the marker of a sample setup of this installation? */
const ours = (c: Ctx, s: unknown): boolean => typeof s === 'string' && c.markers.some((m) => s.includes(m));
export const PAGE_PROPERTY = 'rulebook-sample';
/** v6.0 rows recorded groupAdopted (false = we created it); newer rows record groupCreated. */
export const groupCreatedOf = (cr: Created): boolean => cr.groupCreated ?? cr.groupAdopted === false;

// ---------------------------------------------------------------------------------------------------------------
// Steps. Each run() does one unit and returns true when its step is complete.

const FIELD_SPECS: { key: FieldKey; name: string; type: string; searcherKey: string }[] = [
  { key: 'amount', name: 'Amount', type: `${CF}:float`, searcherKey: `${CF}:exactnumber` },
  { key: 'plan', name: 'Customer plan', type: `${CF}:select`, searcherKey: `${CF}:multiselectsearcher` },
  { key: 'requestDate', name: 'Request date', type: `${CF}:datepicker`, searcherKey: `${CF}:daterange` },
];

async function stepFields(c: Ctx): Promise<boolean> {
  const f = (c.d.created.fields ??= {});
  for (const spec of FIELD_SPECS) {
    if (f[spec.key]) continue;
    const found = await jira<{ values?: { id?: string; name?: string; description?: string }[] }>(
      c, 'GET', route`/rest/api/3/field/search?type=custom&query=${spec.name}&maxResults=50`, 'findField',
    );
    const mine = (found.values ?? []).find((v) => v.name === spec.name && ours(c, v.description));
    if (mine?.id) f[spec.key] = mine.id;
    else {
      const res = await jira<{ id?: string }>(c, 'POST', route`/rest/api/3/field`, 'createField', {
        name: spec.name, description: c.marker, type: spec.type, searcherKey: spec.searcherKey,
      });
      if (!res.id) throw new PlatformError(0, 'createField');
      f[spec.key] = res.id;
    }
    await save(c);
  }
  return true;
}

type WfTransition = { id?: string; name?: string; type?: string; toStatusReference?: string; links?: unknown[]; validators?: { ruleKey?: string; parameters?: { key?: string; config?: string } }[] };
type WfRead = {
  statuses?: { id?: string; name?: string; statusCategory?: string; statusReference?: string; description?: string }[];
  workflows?: { id?: string; name?: string; description?: string; version?: unknown; statuses?: unknown[]; transitions?: WfTransition[]; startPointLayout?: unknown }[];
};

const TRANSITION_NAMES: Record<Step, string> = { approve: 'Approve', withdraw: 'Withdraw approval', pay: 'Pay refund', reopen: 'Reopen' };

function adoptWorkflow(c: Ctx, read: WfRead): void {
  const wf = read.workflows?.[0];
  const byName = new Map((wf?.transitions ?? []).map((t) => [t.name ?? '', t]));
  const t = (s: Step) => byName.get(TRANSITION_NAMES[s]);
  const ids = { approve: t('approve')?.id, withdraw: t('withdraw')?.id, pay: t('pay')?.id, reopen: t('reopen')?.id };
  const st = { requested: t('withdraw')?.toStatusReference, approved: t('approve')?.toStatusReference, paid: t('pay')?.toStatusReference };
  if (!wf?.id || !wf.name || Object.values(ids).some((v) => !v) || Object.values(st).some((v) => !v)) {
    throw new PlatformError(0, 'readWorkflow');
  }
  c.d.created.workflowId = wf.id;
  c.d.created.workflowName = wf.name;
  c.d.created.transitions = ids as Record<Step, string>;
  c.d.created.statuses = st as Created['statuses'];
}

const readWorkflow = (c: Ctx, id: string) => jira<WfRead>(c, 'POST', route`/rest/api/3/workflows`, 'readWorkflow', { workflowIds: [id] });

/** A free name (or our own object under it): base, "base 2", ... Foreign objects under a name are skipped. */
async function freeName<T>(base: string, find: (name: string) => Promise<T | undefined>, isMine: (o: T) => boolean): Promise<{ name: string; mine?: T }> {
  for (let i = 1; i <= MAX_NAMES; i++) {
    const name = i === 1 ? base : `${base} ${i}`;
    const o = await find(name);
    if (!o) return { name };
    if (isMine(o)) return { name, mine: o };
  }
  throw new SampleError(`Too many objects named "${base}" already exist in Jira.`, true);
}

const STATUS_SPECS = [
  { key: 'requested', name: 'Requested', statusCategory: 'TODO' },
  { key: 'approved', name: 'Approved', statusCategory: 'IN_PROGRESS' },
  { key: 'paid', name: 'Paid', statusCategory: 'DONE' },
] as const;

async function stepWorkflow(c: Ctx): Promise<boolean> {
  if (c.d.created.workflowId) return true;
  type Found = { id?: string; name?: string; description?: string };
  const { name, mine } = await freeName<Found>(
    `${PROJECT_NAME} workflow (${c.setup.projectKey})`,
    async (n) => {
      const r = await jira<{ values?: Found[] }>(c, 'GET', route`/rest/api/3/workflows/search?queryString=${n}&maxResults=50`, 'findWorkflow');
      return (r.values ?? []).find((v) => v.name === n);
    },
    (o) => ours(c, o.description),
  );
  if (mine?.id) {
    adoptWorkflow(c, await readWorkflow(c, mine.id));
    await save(c);
    return true;
  }
  // Reuse global statuses with the exact names (a status is just a name); create the missing ones.
  const statuses: Record<string, unknown>[] = [];
  const ref: Record<string, string> = {};
  for (const s of STATUS_SPECS) {
    const r = await jira<{ values?: { id?: string; name?: string; statusCategory?: string; scope?: { type?: string } }[] }>(
      c, 'GET', route`/rest/api/3/statuses/search?searchString=${s.name}&maxResults=50`, 'findStatus',
    );
    const hit = (r.values ?? []).find((v) => v.name?.toLowerCase() === s.name.toLowerCase() && (v.scope?.type ?? 'GLOBAL') === 'GLOBAL' && v.id);
    ref[s.key] = globalThis.crypto.randomUUID();
    statuses.push(
      hit
        ? { id: hit.id, name: hit.name, statusCategory: hit.statusCategory ?? s.statusCategory, statusReference: ref[s.key] }
        : { name: s.name, statusCategory: s.statusCategory, statusReference: ref[s.key], description: c.marker },
    );
  }
  const link = (from: string) => ({ fromStatusReference: ref[from] });
  const body = {
    scope: { type: 'GLOBAL' },
    statuses,
    workflows: [{
      name,
      description: c.marker,
      statuses: STATUS_SPECS.map((s) => ({ statusReference: ref[s.key], properties: {} })),
      transitions: [
        { id: '1', name: 'Create', type: 'INITIAL', toStatusReference: ref.requested, links: [], properties: {} },
        { id: '11', name: TRANSITION_NAMES.approve, type: 'DIRECTED', toStatusReference: ref.approved, links: [link('requested')], properties: {} },
        { id: '21', name: TRANSITION_NAMES.withdraw, type: 'DIRECTED', toStatusReference: ref.requested, links: [link('approved')], properties: {} },
        // One "Pay refund" from Requested AND Approved: the validator governs both through the destination status.
        { id: '31', name: TRANSITION_NAMES.pay, type: 'DIRECTED', toStatusReference: ref.paid, links: [link('requested'), link('approved')], properties: {} },
        { id: '41', name: TRANSITION_NAMES.reopen, type: 'DIRECTED', toStatusReference: ref.requested, links: [link('paid')], properties: {} },
      ],
    }],
  };
  const res = await c.deps.call('user', 'jira', 'POST', route`/rest/api/3/workflows/create`, body);
  if (!res.ok) {
    // A timeout can still have created it: look again under our marker before failing.
    const again = await jira<{ values?: Found[] }>(c, 'GET', route`/rest/api/3/workflows/search?queryString=${name}&maxResults=50`, 'findWorkflow');
    const mine2 = (again.values ?? []).find((v) => v.name === name && ours(c, v.description));
    if (!mine2?.id) throw new PlatformError(res.status, 'createWorkflow');
    adoptWorkflow(c, await readWorkflow(c, mine2.id));
  } else {
    adoptWorkflow(c, await readJson<WfRead>(res));
  }
  await save(c);
  return true;
}

async function stepScheme(c: Ctx): Promise<boolean> {
  if (c.d.created.schemeId) return true;
  type Scheme = { id?: number | string; name?: string; description?: string };
  const all: Scheme[] = [];
  for (let startAt = 0, page = 0; page < 10; page++) {
    const r = await jira<{ values?: Scheme[]; isLast?: boolean }>(c, 'GET', route`/rest/api/3/workflowscheme?startAt=${String(startAt)}&maxResults=50`, 'listSchemes');
    const v = r.values ?? [];
    all.push(...v);
    startAt += v.length;
    if (r.isLast !== false || v.length === 0) break;
  }
  const { name, mine } = await freeName<Scheme>(
    `${PROJECT_NAME} scheme (${c.setup.projectKey})`,
    async (n) => all.find((s) => s.name === n),
    (o) => ours(c, o.description),
  );
  if (mine?.id !== undefined) c.d.created.schemeId = String(mine.id);
  else {
    const r = await jira<{ id?: number | string }>(c, 'POST', route`/rest/api/3/workflowscheme`, 'createScheme', {
      name, description: c.marker, defaultWorkflow: c.d.created.workflowName,
    });
    if (r.id === undefined) throw new PlatformError(0, 'createScheme');
    c.d.created.schemeId = String(r.id);
  }
  await save(c);
  return true;
}

export const KEY_TAKEN = (key: string) => `The project key ${key} was taken meanwhile, so the setup stopped.`;

async function adoptProject(c: Ctx, idOrKey: string): Promise<void> {
  const p = await jira<{ id?: string | number; name?: string; issueTypes?: { id?: string; name?: string; subtask?: boolean }[] }>(
    c, 'GET', route`/rest/api/3/project/${idOrKey}`, 'getProject',
  );
  const types = (p.issueTypes ?? []).filter((t) => !t.subtask && t.id);
  const task = types.find((t) => t.name === 'Task') ?? types[0];
  if (p.id === undefined || !task?.id) throw new PlatformError(0, 'getProject');
  c.d.created.projectId = String(p.id);
  c.d.created.issueTypeId = task.id;
  if (typeof p.name === 'string' && p.name.trim()) c.d.created.projectName = p.name.trim().slice(0, 80);
}

async function stepProject(c: Ctx): Promise<boolean> {
  if (c.d.created.projectId) return true;
  const key = c.setup.projectKey;
  const existing = await c.deps.call('user', 'jira', 'GET', route`/rest/api/3/project/${key}`);
  if (existing.ok) {
    const p = await readJson<{ description?: string }>(existing);
    if (!ours(c, p.description)) throw new SampleError(KEY_TAKEN(key), true); // never adopt a project we didn't create
    await adoptProject(c, key);
    await save(c);
    return true;
  }
  if (existing.status !== 404) throw new PlatformError(existing.status, 'getProject');
  const v = await jira<{ errors?: Record<string, string> }>(c, 'GET', route`/rest/api/3/projectvalidate/key?key=${key}`, 'validateKey');
  if (v.errors && Object.keys(v.errors).length) throw new SampleError(KEY_TAKEN(key), true);
  const nameRes = await c.deps.call('user', 'jira', 'GET', route`/rest/api/3/projectvalidate/validProjectName?name=${PROJECT_NAME}`);
  let name = PROJECT_NAME;
  if (nameRes.ok) {
    const t = (await nameRes.text()).trim();
    const parsed = t.startsWith('"') ? (JSON.parse(t) as string) : t;
    if (parsed && parsed.length <= 80) name = parsed;
  }
  const created = await jira<{ id?: string | number }>(c, 'POST', route`/rest/api/3/project`, 'createProject', {
    key,
    name,
    projectTypeKey: 'business',
    projectTemplateKey: TEMPLATE,
    leadAccountId: c.caller.accountId,
    assigneeType: 'UNASSIGNED',
    // The project's sample note (taste-3 ruling 1: labelled once per surface owner).
    description: `Sample refund requests created by Rulebook for trying it. You can delete this project when you are done. ${c.marker}`,
  });
  if (created.id === undefined) throw new PlatformError(0, 'createProject');
  await adoptProject(c, String(created.id));
  await save(c);
  return true;
}

/** Before any issue exists, so no status migration is needed. */
async function stepAssignScheme(c: Ctx): Promise<boolean> {
  if (c.d.created.schemeAssigned) return true;
  const { projectId, schemeId } = c.d.created;
  const cur = await jira<{ values?: { workflowScheme?: { id?: number | string } }[] }>(
    c, 'GET', route`/rest/api/3/workflowscheme/project?projectId=${projectId!}`, 'getProjectScheme',
  );
  if (String(cur.values?.[0]?.workflowScheme?.id ?? '') !== schemeId) {
    await jira(c, 'PUT', route`/rest/api/3/workflowscheme/project`, 'assignScheme', { workflowSchemeId: schemeId, projectId });
  }
  c.d.created.schemeAssigned = true;
  await save(c);
  return true;
}

/** "Customer plan" options live in a context scoped to the sample project (the field's global context can't be removed). */
async function stepPlanContext(c: Ctx): Promise<boolean> {
  const fid = c.d.created.fields!.plan!;
  if (!c.d.created.planContextId) {
    const list = await jira<{ values?: { id?: string; description?: string; isGlobalContext?: boolean }[] }>(
      c, 'GET', route`/rest/api/3/field/${fid}/context?maxResults=100`, 'listContexts',
    );
    const mine = (list.values ?? []).find((v) => !v.isGlobalContext && ours(c, v.description));
    if (mine?.id) c.d.created.planContextId = mine.id;
    else {
      const r = await jira<{ id?: string }>(c, 'POST', route`/rest/api/3/field/${fid}/context`, 'createContext', {
        name: PROJECT_NAME, description: c.marker, projectIds: [c.d.created.projectId], issueTypeIds: [],
      });
      if (!r.id) throw new PlatformError(0, 'createContext');
      c.d.created.planContextId = r.id;
      c.d.created.planContextProjectId = c.d.created.projectId;
    }
    await save(c);
  }
  const ctx = c.d.created.planContextId;
  if (c.d.created.planContextProjectId !== c.d.created.projectId) {
    // A context an earlier setup of ours created (for its own project): this project uses it too.
    await jira(c, 'PUT', route`/rest/api/3/field/${fid}/context/${ctx}/project`, 'assignContext', { projectIds: [c.d.created.projectId] });
    c.d.created.planContextProjectId = c.d.created.projectId;
    await save(c);
  }
  const opts = await jira<{ values?: { value?: string }[] }>(c, 'GET', route`/rest/api/3/field/${fid}/context/${ctx}/option?maxResults=100`, 'listOptions');
  const have = new Set((opts.values ?? []).map((o) => o.value));
  const missing = PLANS.filter((p) => !have.has(p));
  if (missing.length) {
    await jira(c, 'POST', route`/rest/api/3/field/${fid}/context/${ctx}/option`, 'addOptions', {
      options: missing.map((value) => ({ value, disabled: false })),
    });
  }
  return true;
}

/** Adds the three fields and Labels to the project's own screens (the template names them "<KEY>: ..."), never to shared ones. */
async function stepScreens(c: Ctx): Promise<boolean> {
  const pid = c.d.created.projectId!;
  const key = c.setup.projectKey;
  const its = await jira<{ values?: { issueTypeScreenScheme?: { id?: string } }[] }>(
    c, 'GET', route`/rest/api/3/issuetypescreenscheme/project?projectId=${pid}`, 'getScreenScheme',
  );
  const itsId = its.values?.[0]?.issueTypeScreenScheme?.id;
  if (!itsId) throw new PlatformError(0, 'getScreenScheme');
  const maps = await jira<{ values?: { screenSchemeId?: string }[] }>(
    c, 'GET', route`/rest/api/3/issuetypescreenscheme/mapping?issueTypeScreenSchemeId=${itsId}`, 'getScreenSchemeMapping',
  );
  const screenIds = new Set<string>();
  for (const ssId of new Set((maps.values ?? []).map((m) => m.screenSchemeId).filter((x): x is string => !!x))) {
    const ss = await jira<{ values?: { screens?: Record<string, number | string> }[] }>(c, 'GET', route`/rest/api/3/screenscheme?id=${ssId}`, 'getScreens');
    for (const sid of Object.values(ss.values?.[0]?.screens ?? {})) screenIds.add(String(sid));
  }
  // Labels too: activation notices (Task 14) label the open requests they flag (rulebook-needs-action).
  const fieldIds = [...FIELD_SPECS.map((s) => c.d.created.fields![s.key]!), 'labels'];
  const done: string[] = [];
  for (const sid of screenIds) {
    const sc = await jira<{ values?: { name?: string }[] }>(c, 'GET', route`/rest/api/3/screens?id=${sid}`, 'getScreen');
    if (!sc.values?.[0]?.name?.startsWith(`${key}:`)) continue;
    const tabs = await jira<{ id?: number | string }[]>(c, 'GET', route`/rest/api/3/screens/${sid}/tabs`, 'getTabs');
    const tab = Array.isArray(tabs) && tabs[0]?.id !== undefined ? String(tabs[0].id) : '';
    if (!tab) continue;
    const on = await jira<{ id?: string }[]>(c, 'GET', route`/rest/api/3/screens/${sid}/tabs/${tab}/fields`, 'getTabFields');
    const present = new Set((Array.isArray(on) ? on : []).map((f) => f.id));
    for (const fid of fieldIds) {
      if (!present.has(fid)) await jira(c, 'POST', route`/rest/api/3/screens/${sid}/tabs/${tab}/fields`, 'addScreenField', { fieldId: fid });
    }
    done.push(sid);
  }
  if (!done.length) throw new SampleError("Rulebook couldn't find the sample project's own screens, so its fields can't be shown.");
  c.d.created.screens = done;
  return true;
}

/** The project's Administrators role: drafting and approving rules needs Administer projects on the project. */
async function stepAccess(c: Ctx): Promise<boolean> {
  const pid = c.d.created.projectId!;
  const roles = await jira<Record<string, string>>(c, 'GET', route`/rest/api/3/project/${pid}/role`, 'getRoles');
  const roleId = /\/role\/(\d+)$/.exec(roles.Administrators ?? '')?.[1];
  if (!roleId) {
    c.d.created.adminRole = 'none';
    warn(c, `Add yourself to the ${c.setup.projectKey} project administrators to edit its rules.`);
    return true;
  }
  const role = await jira<{ actors?: { actorUser?: { accountId?: string } }[] }>(c, 'GET', route`/rest/api/3/project/${pid}/role/${roleId}`, 'getRole');
  if ((role.actors ?? []).some((a) => a.actorUser?.accountId === c.caller.accountId)) c.d.created.adminRole = 'already';
  else {
    await jira(c, 'POST', route`/rest/api/3/project/${pid}/role/${roleId}`, 'addRoleActor', { user: [c.caller.accountId] });
    c.d.created.adminRole = 'added';
  }
  return true;
}

function warn(c: Ctx, message: string): void {
  const w = (c.d.warnings ??= []);
  if (!w.includes(message)) w.push(message);
}

/**
 * The approvers' group. An existing group is reused only when a sample setup of this installation recorded that it
 * created it (carried into this plan). A name someone else holds is never adopted: "Finance 2", ... instead.
 */
async function stepGroup(c: Ctx): Promise<boolean> {
  const cr = c.d.created;
  if (cr.groupId && groupCreatedOf(cr)) {
    const still = await jira<{ values?: { groupId?: string; name?: string }[] }>(c, 'GET', route`/rest/api/3/group/bulk?groupId=${cr.groupId}`, 'findGroup');
    const g = (still.values ?? []).find((x) => x.groupId === cr.groupId);
    if (g?.name) cr.groupName = g.name;
    else {
      // deleted since: make a new one
      cr.groupId = undefined;
      cr.groupCreated = undefined;
    }
  } else if (cr.groupId) {
    cr.groupId = undefined; // never reuse a group we didn't create
  }
  if (!cr.groupId) {
    let made: { groupId?: string; name?: string } | undefined;
    for (let i = 1; i <= MAX_NAMES && !made; i++) {
      const name = i === 1 ? SAMPLE_GROUP : `${SAMPLE_GROUP} ${i}`;
      const g = await jira<{ values?: { name?: string }[] }>(c, 'GET', route`/rest/api/3/group/bulk?groupName=${name}`, 'findGroup');
      if ((g.values ?? []).some((x) => x.name?.toLowerCase() === name.toLowerCase())) continue; // someone else's
      const r = await jira<{ groupId?: string; name?: string }>(c, 'POST', route`/rest/api/3/group`, 'createGroup', { name });
      if (!r.groupId) throw new PlatformError(0, 'createGroup');
      made = { groupId: r.groupId, name: r.name ?? name };
    }
    if (!made) throw new SampleError(`Too many groups named "${SAMPLE_GROUP}" already exist in Jira.`);
    cr.groupId = made.groupId;
    cr.groupName = made.name;
    cr.groupCreated = true;
    cr.groupAdopted = undefined;
  }
  // The counts, the page and the rules name the real group.
  c.d.counts = generateSample(c.d.seed, c.d.today, cr.groupName).counts;
  await save(c);
  const mine = await jira<{ groupId?: string }[]>(c, 'GET', route`/rest/api/3/user/groups?accountId=${c.caller.accountId}`, 'getMyGroups');
  if (!(Array.isArray(mine) ? mine : []).some((g) => g.groupId === cr.groupId)) {
    await jira(c, 'POST', route`/rest/api/3/group/user?groupId=${cr.groupId!}`, 'addGroupMember', { accountId: c.caller.accountId });
  }
  return true;
}

type Space = { id?: string; key?: string; name?: string; homepageId?: string; description?: { plain?: { value?: string } } };

/** A space's name as Confluence answered it (trimmed, at most 80 characters), or undefined when it sent none. */
const spaceNameOf = (s: Space, fallback?: string): string | undefined =>
  typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 80) : fallback;

async function chooseSpace(c: Ctx): Promise<void> {
  const cr = c.d.created;
  for (let i = 1; i <= MAX_NAMES; i++) {
    const key = i === 1 ? SPACE_KEY_BASE : `${SPACE_KEY_BASE}${i}`;
    const look = await wiki<{ results?: Space[] }>(c, 'GET', route`/wiki/api/v2/spaces?keys=${key}&description-format=plain`, 'findSpace');
    const s = look.results?.[0];
    if (s) {
      if (!ours(c, s.description?.plain?.value)) continue;
      // A space an earlier setup made keeps the name it has now (it may predate the current sample names).
      Object.assign(cr, { spaceId: s.id, spaceKey: s.key, spaceName: spaceNameOf(s), spaceHomepageId: s.homepageId, spaceCreated: true });
      return;
    }
    const res = await c.deps.call('user', 'confluence', 'POST', route`/wiki/api/v2/spaces`, {
      name: SPACE_NAME, key, description: { value: `Sample policy created by Rulebook for trying it. ${c.marker}`, representation: 'plain' },
    });
    if (res.ok) {
      const sp = await readJson<Space>(res);
      if (!sp.id) throw new PlatformError(0, 'createSpace');
      Object.assign(cr, { spaceId: sp.id, spaceKey: sp.key ?? key, spaceName: spaceNameOf(sp, SPACE_NAME), spaceHomepageId: sp.homepageId, spaceCreated: true });
      return;
    }
    if (res.status === 401 || res.status === 403) break; // can't create spaces: use one we can write in
    if (res.status !== 400 && res.status !== 409) throw new PlatformError(res.status, 'createSpace');
  }
  const list = await wiki<{ results?: Space[] }>(c, 'GET', route`/wiki/api/v2/spaces?type=global&status=current&limit=25`, 'listSpaces');
  for (const s of list.results ?? []) {
    if (!s.id) continue;
    const ops = await wiki<{ operations?: { operation?: string; targetType?: string }[] }>(c, 'GET', route`/wiki/api/v2/spaces/${s.id}/operations`, 'spaceOps');
    if ((ops.operations ?? []).some((o) => o.operation === 'create' && o.targetType === 'page')) {
      Object.assign(cr, { spaceId: s.id, spaceKey: s.key, spaceName: spaceNameOf(s), spaceCreated: false });
      return;
    }
  }
  throw new SampleError("You can't create a Confluence space or a page in one, so Rulebook can't write the sample policy page.");
}

/** The page's `rulebook-sample` content property, or '' when it has none. */
async function pageMarker(c: Ctx, pageId: string): Promise<string> {
  const r = await wiki<{ results?: { key?: string; value?: unknown }[] }>(c, 'GET', route`/wiki/api/v2/pages/${pageId}/properties?key=${PAGE_PROPERTY}`, 'getPageProperty');
  const v = (r.results ?? []).find((x) => x.key === PAGE_PROPERTY)?.value;
  return typeof v === 'string' ? v : '';
}

/**
 * The policy page. A page is ours only when recorded, or when it carries this setup's id in its `rulebook-sample`
 * content property: a page with the title that isn't ours moves this one to "<title> (<KEY>)", "... 2".
 */
async function stepPage(c: Ctx): Promise<boolean> {
  const cr = c.d.created;
  if (!cr.spaceId) {
    await chooseSpace(c);
    await save(c);
    return false; // the page next, in its own unit
  }
  const group = cr.groupName ?? SAMPLE_GROUP;
  if (!cr.pageId) {
    if (cr.spaceCreated && !cr.spaceName) {
      // A space carried from an earlier setup recorded without its name: the notice names it as it is called now.
      // Best effort: without an answer the notice uses the sample's space name, as before.
      const sp = await wiki<Space>(c, 'GET', route`/wiki/api/v2/spaces/${cr.spaceId}`, 'getSpace').catch((e) => {
        if (isConsentError(e)) throw e;
        return {} as Space;
      });
      cr.spaceName = spaceNameOf(sp);
    }
    const key = c.setup.projectKey;
    const titles = [POLICY_TITLE, `${POLICY_TITLE} (${key})`, ...[2, 3, 4].map((i) => `${POLICY_TITLE} (${key}) ${i}`)];
    let title: string | undefined;
    for (const t of titles) {
      const found = await wiki<{ results?: { id?: string; authorId?: string; createdAt?: string }[] }>(
        c, 'GET', route`/wiki/api/v2/pages?space-id=${cr.spaceId}&title=${t}&status=current`, 'findPage',
      );
      const hit = found.results?.[0];
      const id = hit?.id;
      if (!id) {
        title = t;
        break;
      }
      // Ours only if written by the caller (or the app), no earlier than this setup, and marked with its id.
      const authors = [c.caller.accountId, ...(c.deps.appAccountId ? [c.deps.appAccountId] : [])];
      const created = Date.parse(hit.createdAt ?? '');
      const mineByOrigin = authors.includes(hit.authorId ?? '') && Number.isFinite(created) && created >= Date.parse(c.d.startedAt);
      if (mineByOrigin && (await pageMarker(c, id)) === c.setup.id) {
        cr.pageId = id;
        cr.pageTitle = t;
        break;
      }
    }
    if (!cr.pageId) {
      if (!title) throw new SampleError('Too many pages with the sample policy title already exist in that space.');
      const p = await wiki<{ id?: string }>(c, 'POST', route`/wiki/api/v2/pages`, 'createPage', {
        spaceId: cr.spaceId,
        status: 'current',
        title,
        ...(cr.spaceHomepageId ? { parentId: cr.spaceHomepageId } : {}),
        // The last paragraph is the sample notice, naming what this setup created (the space only when it made it).
        body: { representation: 'storage', value: policyStorage({ group, project: cr.projectName ?? PROJECT_NAME, space: cr.spaceCreated ? (cr.spaceName ?? SPACE_NAME) : null }) },
      });
      if (!p.id) throw new PlatformError(0, 'createPage');
      cr.pageId = p.id;
      cr.pageTitle = title;
      await save(c);
    }
  }
  if (!cr.pageMarked) {
    if ((await pageMarker(c, cr.pageId)) !== c.setup.id) {
      await wiki(c, 'POST', route`/wiki/api/v2/pages/${cr.pageId}/properties`, 'setPageProperty', { key: PAGE_PROPERTY, value: c.setup.id });
    }
    cr.pageMarked = true;
    await save(c);
  }
  if (!cr.policyId) {
    // Link the policy to the sample project now, so the byline knows its project before any rule is drafted. The
    // policy's id is this setup's id, so a policy row for the page that isn't ours is refused, never re-linked.
    const existing = await c.deps.repo.getPolicyByPage(cr.pageId);
    if (existing && existing.id !== c.setup.id) {
      throw new SampleError('The sample policy page is already a Rulebook policy of another project, so the setup stopped.', true);
    }
    const policy = await c.deps.repo.upsertPolicy({
      id: c.setup.id,
      pageId: cr.pageId,
      spaceKey: cr.spaceKey ?? '',
      title: cr.pageTitle ?? POLICY_TITLE,
      currentVersion: existing?.currentVersion ?? 0,
      ownerAccountId: existing?.ownerAccountId ?? c.caller.accountId,
      createdAt: existing?.createdAt ?? c.deps.now().toISOString(),
      projectKey: c.setup.projectKey,
    });
    cr.policyId = policy.id;
    await save(c);
  }
  return true;
}

const adf = (text: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

function issueFields(c: Ctx, r: SampleRequest): Record<string, unknown> {
  const f = c.d.created.fields!;
  return {
    project: { id: c.d.created.projectId },
    issuetype: { id: c.d.created.issueTypeId },
    summary: r.summary,
    labels: [SAMPLE_LABEL],
    description: adf(`Sample data created by Rulebook. ${r.customer} (${r.plan} plan) asked for a refund: ${r.reason.toLowerCase()}.`),
    [f.amount!]: r.amount,
    [f.plan!]: { value: r.plan },
    [f.requestDate!]: r.requestDate,
    ...(r.requesterIsJudge ? { reporter: { accountId: c.caller.accountId } } : {}),
  };
}

const REF_IN_SUMMARY = /\((R-\d+)\)$/;

/**
 * Finds issues an unanswered bulk create made, with strongly consistent reads (search is eventually consistent):
 * GET <KEY>-<n> from the highest recorded number + 1 until a 404, matching the reference in the summary.
 */
async function reconcileIssues(c: Ctx): Promise<void> {
  const key = c.setup.projectKey;
  const byRef = new Map(c.requests.map((r) => [r.ref, r.seq - 1]));
  const num = (k: string | null) => (k && k.startsWith(`${key}-`) ? Number(k.slice(key.length + 1)) : 0);
  let n = Math.max(0, ...c.d.issueKeys.map(num)) + 1;
  for (let walked = 0; walked < RECONCILE_CAP; walked++, n++) {
    const res = await c.deps.call('user', 'jira', 'GET', route`/rest/api/3/issue/${`${key}-${n}`}?fields=summary`);
    if (res.status === 404) return;
    if (!res.ok) throw new PlatformError(res.status, 'findIssue');
    const i = await readJson<{ key?: string; fields?: { summary?: string } }>(res);
    const ref = REF_IN_SUMMARY.exec(i.fields?.summary ?? '')?.[1];
    const idx = ref !== undefined ? byRef.get(ref) : undefined;
    if (idx !== undefined && !c.d.issueKeys[idx]) c.d.issueKeys[idx] = i.key ?? `${key}-${n}`;
  }
  throw new PlatformError(0, 'findIssue'); // more issues than one batch could have made: stop rather than guess
}

/** Is this one of the workflow's validators Rulebook's own check (our app id and module key)? */
function isOurValidator(v: { ruleKey?: string; parameters?: { key?: string } }, appId: string): boolean {
  return isRulebookCheck(v, appId);
}

/**
 * Before any seeded transition: a workflow carried from an earlier setup may already carry our check, which would
 * then run (and log decisions) on every seeded payment. Only our own Forge rule is removed; stepValidator attaches it
 * again at the end. A workflow without it is left as is.
 */
async function clearValidator(c: Ctx): Promise<void> {
  const wid = c.d.created.workflowId!;
  const read = await readWorkflow(c, wid);
  const wf = read.workflows?.[0];
  if (!wf?.id) throw new PlatformError(0, 'readWorkflow');
  const paid = c.d.created.statuses!.paid;
  const intoPaid = (wf.transitions ?? []).filter((t) => t.toStatusReference === paid);
  const forge = intoPaid.some((t) => (t.validators ?? []).some((v) => v.ruleKey === FORGE_VALIDATOR && v.parameters?.key?.endsWith(`/static/${VALIDATOR_MODULE}`)));
  if (forge) {
    const appId = c.deps.appId;
    if (!appId) throw new SampleError("Rulebook couldn't read its own app id, so it can't prepare the workflow. Try again in a minute.");
    let changed = false;
    for (const t of intoPaid) {
      const keep = (t.validators ?? []).filter((v) => !isOurValidator(v, appId));
      if (keep.length !== (t.validators ?? []).length) {
        t.validators = keep;
        changed = true;
      }
    }
    if (changed) await updateWorkflow(c, read, 'clearValidator');
  }
  c.d.created.validatorCleared = true;
  await save(c);
}

function updateWorkflow(c: Ctx, read: WfRead, what: string): Promise<unknown> {
  const wf = read.workflows![0];
  return jira(c, 'POST', route`/rest/api/3/workflows/update`, what, {
    statuses: (read.statuses ?? []).map((s) => ({
      id: s.id, name: s.name, statusCategory: s.statusCategory, statusReference: s.statusReference, description: s.description ?? '',
    })),
    workflows: [{ id: wf.id, version: wf.version, description: wf.description ?? '', statuses: wf.statuses, transitions: wf.transitions, startPointLayout: wf.startPointLayout }],
  });
}

async function stepIssues(c: Ctx): Promise<boolean> {
  if (!c.d.created.validatorCleared) await clearValidator(c);
  if (c.d.createInFlight) {
    await reconcileIssues(c);
    c.d.createInFlight = false;
    await save(c);
  }
  const batch = c.requests.filter((r) => !c.d.issueKeys[r.seq - 1]).slice(0, ISSUE_BATCH);
  if (!batch.length) return true;
  c.d.createInFlight = true;
  await save(c);
  // As the app: the judge must not be the creator (a requester's own approval never counts).
  const res = await c.deps.call('app', 'jira', 'POST', route`/rest/api/3/issue/bulk`, { issueUpdates: batch.map((r) => ({ fields: issueFields(c, r) })) });
  const body = await readJson<{ issues?: { key?: string }[]; errors?: { status?: number }[] }>(res);
  const issues = body.issues ?? [];
  if (res.ok && !(body.errors ?? []).length && issues.length === batch.length && issues.every((i) => i.key)) {
    batch.forEach((r, i) => (c.d.issueKeys[r.seq - 1] = issues[i].key!));
  } else {
    await reconcileIssues(c);
    if (batch.some((r) => !c.d.issueKeys[r.seq - 1])) {
      c.d.createInFlight = false;
      await save(c);
      throw new PlatformError(body.errors?.[0]?.status ?? res.status, 'createIssues');
    }
  }
  c.d.createInFlight = false;
  await save(c);
  return c.d.issueKeys.every(Boolean);
}

async function statusChanges(c: Ctx, key: string): Promise<number> {
  const r = await jira<{ values?: { items?: { field?: string; fieldId?: string }[] }[] }>(
    c, 'GET', route`/rest/api/3/issue/${key}/changelog?maxResults=100`, 'getChangelog',
  );
  return (r.values ?? []).reduce((n, v) => n + (v.items ?? []).filter((i) => i.fieldId === 'status' || i.field === 'status').length, 0);
}

/** One request's transitions, as the caller, in order (so "late" approvals really come after the payment). */
async function stepHistory(c: Ctx): Promise<boolean> {
  const i = c.d.historyDone;
  if (i >= c.requests.length) return true;
  const r = c.requests[i];
  const key = c.d.issueKeys[i];
  if (!key) throw new PlatformError(0, 'missingIssue');
  if (r.steps.length) {
    // Only the first request of a call can be half done (progress is recorded after every request).
    const done = c.firstHistoryUnit ? await statusChanges(c, key) : 0;
    for (const s of r.steps.slice(done)) {
      await jira(c, 'POST', route`/rest/api/3/issue/${key}/transitions`, 'transition', { transition: { id: c.d.created.transitions![s] } });
    }
  }
  c.firstHistoryUnit = false;
  c.d.historyDone = i + 1;
  await save(c);
  return c.d.historyDone >= c.requests.length;
}

/** Last, so the seeded history is not checked (and no seeding decision is logged): our check on every transition into Paid. */
async function stepValidator(c: Ctx): Promise<boolean> {
  const wid = c.d.created.workflowId!;
  const caps = await jira<{ forgeRules?: { ruleKey?: string; id?: string }[] }>(
    c, 'GET', route`/rest/api/3/workflows/capabilities?workflowId=${wid}`, 'getCapabilities',
  );
  const appId = c.deps.appId;
  if (!appId) throw new SampleError("Rulebook couldn't read its own app id, so it can't attach its check. Try again in a minute.");
  const rule = (caps.forgeRules ?? []).find((r) => isOurValidator({ ruleKey: r.ruleKey, parameters: { key: r.id } }, appId));
  if (!rule?.id) throw new SampleError("Rulebook's policy check isn't offered for this workflow yet. Try again in a minute.");
  const read = await readWorkflow(c, wid);
  const wf = read.workflows?.[0];
  if (!wf?.id) throw new PlatformError(0, 'readWorkflow');
  const paid = c.d.created.statuses!.paid;
  let on = 0;
  let changed = false;
  for (const t of wf.transitions ?? []) {
    if (t.toStatusReference !== paid) continue;
    on++;
    if (!(t.validators ?? []).some((v) => v.parameters?.key === rule.id)) {
      t.validators = [...(t.validators ?? []), { ruleKey: FORGE_VALIDATOR, parameters: { key: rule.id, config: '{}' } }];
      changed = true;
    }
  }
  if (changed) await updateWorkflow(c, read, 'attachValidator');
  c.d.created.validatorOn = on;
  return true;
}

type StepDef = { key: string; label: (d: SampleDetails) => string; run: (c: Ctx) => Promise<boolean> };

const n = (d: SampleDetails) => d.issueKeys.length;
export const STEPS: StepDef[] = [
  { key: 'fields', label: () => 'Creating the fields Amount, Customer plan and Request date', run: stepFields },
  { key: 'workflow', label: () => 'Creating the workflow Requested, Approved, Paid', run: stepWorkflow },
  { key: 'scheme', label: () => 'Creating the workflow scheme', run: stepScheme },
  { key: 'project', label: () => `Creating the project ${PROJECT_NAME}`, run: stepProject },
  { key: 'assignScheme', label: () => 'Giving the project its workflow', run: stepAssignScheme },
  { key: 'planContext', label: () => 'Adding the customer plans', run: stepPlanContext },
  { key: 'screens', label: () => 'Showing the fields on the project screens', run: stepScreens },
  { key: 'access', label: () => 'Making you an admin of the sample project', run: stepAccess },
  { key: 'group', label: (d) => `Adding you to ${d.created.groupName ?? SAMPLE_GROUP}`, run: stepGroup },
  { key: 'page', label: () => 'Writing the policy page in Confluence', run: stepPage },
  { key: 'issues', label: (d) => `Creating sample requests (${d.issueKeys.filter(Boolean).length} of ${n(d)})`, run: stepIssues },
  { key: 'history', label: (d) => `Recording approvals and payments (${d.historyDone} of ${n(d)})`, run: stepHistory },
  { key: 'validator', label: () => 'Attaching the Rulebook check to "Pay refund"', run: stepValidator },
];
const CONFIG_STEPS = STEPS.findIndex((s) => s.key === 'issues');

// ---------------------------------------------------------------------------------------------------------------
// Views

export function progressOf(d: SampleDetails): SampleProgress {
  const total = CONFIG_STEPS + 2 * n(d) + 1;
  if (d.status === 'done') return { done: total, total, label: 'The sample is ready', step: STEPS.length, steps: STEPS.length };
  const done = Math.min(d.step, CONFIG_STEPS) + d.issueKeys.filter(Boolean).length + d.historyDone + (d.step > STEPS.length - 1 ? 1 : 0);
  // The counting steps say how far they are, so the UI's bar agrees with "Step <n> of <steps>" (Task 16d).
  const key = STEPS[d.step]?.key;
  const partDone = key === 'issues' ? d.issueKeys.filter(Boolean).length : key === 'history' ? d.historyDone : undefined;
  return {
    done: Math.min(done, total), total, label: STEPS[d.step]?.label(d) ?? 'Finishing', step: Math.min(d.step + 1, STEPS.length), steps: STEPS.length,
    ...(partDone !== undefined && n(d) > 0 ? { part: { done: Math.min(partDone, n(d)), total: n(d) } } : {}),
  };
}

/** When a new setup may start after this one (the 'sample' limiter: once per installation per 10 minutes). */
export function retryHint(startedAt: string, now: Date): string {
  const t = Date.parse(startedAt);
  if (!Number.isFinite(t)) return 'You can start again in about 10 minutes.';
  const window = LIMITS.sample.windowSeconds * 1000;
  const minutes = Math.ceil((Math.floor(t / window) * window + window - now.getTime()) / 60_000);
  if (minutes <= 0) return 'You can start again now.';
  return `You can start again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

export function viewOf(s: SampleSetup, now: Date = new Date()): SampleView {
  const d = s.details as SampleDetails;
  const cr = d.created ?? {};
  const links: SampleView['links'] = {};
  if (cr.projectId) links.project = `/browse/${s.projectKey}`;
  if (cr.pageId && cr.spaceKey) links.page = `/wiki/spaces/${cr.spaceKey}/pages/${cr.pageId}`;
  const { scenarios: _s, ...counts } = d.counts;
  let error = d.error;
  if (d.status === 'failed') error = `${d.error ?? 'The setup stopped.'} ${retryHint(d.startedAt, now)}`;
  if (d.status === 'stale') error = `The sample project ${s.projectKey} no longer exists. Set up the sample again to make a new one.`;
  return {
    setupId: s.id,
    status: d.status,
    projectKey: s.projectKey,
    group: cr.groupName ?? SAMPLE_GROUP,
    ...(cr.projectName ? { projectName: cr.projectName } : {}),
    ...(cr.spaceName ? { spaceName: cr.spaceName } : {}),
    progress: progressOf(d),
    ...(error ? { error } : {}),
    ...(d.warnings?.length ? { warnings: d.warnings } : {}),
    ...(Object.keys(links).length ? { links } : {}),
    counts,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Resolvers

async function pickKey(deps: SampleDeps): Promise<string> {
  for (let i = 1; i <= MAX_KEYS; i++) {
    const key = i === 1 ? KEY_BASE : `${KEY_BASE}${i}`;
    if (await deps.repo.getSample(key)) continue; // a key an earlier setup of ours already recorded
    const v = await ok<{ errors?: Record<string, string> }>(deps, 'user', 'jira', 'GET', route`/rest/api/3/projectvalidate/key?key=${key}`, 'validateKey');
    if (!v.errors || Object.keys(v.errors).length === 0) return key;
  }
  throw new SampleError(`The project keys ${KEY_BASE} to ${KEY_BASE}${MAX_KEYS} are all in use.`);
}

/**
 * Site-wide configuration earlier setups of this installation created (newest first), reused by a new plan so a
 * restart never makes a second "Amount" field, workflow, scheme, group or space. Each piece comes with what it
 * depends on from the same setup (a workflow with its statuses, transitions and scheme; a plan context with its field).
 */
export function carryForward(earlier: SampleSetup[]): Created {
  const out: Created = {};
  const rows = earlier.map((r) => (r.details as SampleDetails | undefined)?.created).filter((c): c is Created => !!c);
  const fields: Partial<Record<FieldKey, string>> = {};
  for (const k of FIELD_SPECS.map((f) => f.key)) {
    const hit = rows.find((c) => c.fields?.[k]);
    if (hit) fields[k] = hit.fields![k];
  }
  if (Object.keys(fields).length) out.fields = fields;
  const ctx = rows.find((c) => c.planContextId && c.fields?.plan && c.fields.plan === fields.plan);
  if (ctx) Object.assign(out, { planContextId: ctx.planContextId, planContextProjectId: ctx.planContextProjectId ?? ctx.projectId });
  const wf = rows.find((c) => c.workflowId && c.workflowName && c.transitions && c.statuses);
  if (wf) {
    Object.assign(out, { workflowId: wf.workflowId, workflowName: wf.workflowName, transitions: wf.transitions, statuses: wf.statuses });
    if (wf.schemeId) out.schemeId = wf.schemeId;
  }
  const g = rows.find((c) => c.groupId && groupCreatedOf(c));
  if (g) Object.assign(out, { groupId: g.groupId, groupName: g.groupName ?? SAMPLE_GROUP, groupCreated: true });
  const sp = rows.find((c) => c.spaceId && c.spaceCreated);
  if (sp) Object.assign(out, { spaceId: sp.spaceId, spaceKey: sp.spaceKey, ...(sp.spaceName ? { spaceName: sp.spaceName } : {}), spaceHomepageId: sp.spaceHomepageId, spaceCreated: true });
  return out;
}

const statusOf = (s: SampleSetup | null): SampleStatus | undefined => (s?.details as SampleDetails | undefined)?.status;

/** A finished setup whose project was deleted since becomes 'stale' (recorded), so a fresh start is offered. */
async function checkStale(deps: SampleDeps, s: SampleSetup): Promise<SampleSetup> {
  const d = s.details as SampleDetails;
  if (d.status !== 'done' || !d.created?.projectId) return s;
  const res = await deps.call('user', 'jira', 'GET', route`/rest/api/3/project/${d.created.projectId}`);
  if (res.status !== 404) return s;
  // A 404 as the caller may only mean "no Browse permission": stale only when the app can't find it either.
  const asApp = await deps.call('app', 'jira', 'GET', route`/rest/api/3/project/${d.created.projectId}`);
  if (asApp.status !== 404) return s;
  return deps.repo.recordSample({ id: s.id, projectKey: s.projectKey, pageId: s.pageId, details: { ...d, status: 'stale' } });
}

export async function sampleStart(_input: unknown, context: unknown, deps: SampleDeps): Promise<SampleView> {
  const caller = callerFrom(context as Record<string, any>);
  await deps.assertSiteAdmin(caller.accountId); // before the limiter: a refused caller costs nothing
  await deps.prepare?.();
  let latest = await deps.repo.getSample();
  if (latest) latest = await checkStale(deps, latest);
  const st = statusOf(latest);
  if (latest && (st === 'running' || st === 'done')) {
    const d = latest.details as SampleDetails;
    if (st === 'running' && d.startedBy !== caller.accountId) throw new SampleError(OTHER_ADMIN);
    return viewOf(latest, deps.now());
  }
  await confluencePreflight(deps);
  const res = await deps.guarded({ user: caller.accountId }, 'sample', async () => {
    const projectKey = await pickKey(deps);
    const earlier = await deps.repo.listSamples();
    const now = deps.now();
    const today = now.toISOString().slice(0, 10);
    const created = carryForward(earlier);
    const sample = generateSample(SAMPLE_SEED, today, created.groupName);
    const details: SampleDetails = {
      status: 'running',
      startedBy: caller.accountId,
      startedAt: now.toISOString(),
      seed: SAMPLE_SEED,
      today,
      step: 0,
      created,
      issueKeys: sample.requests.map(() => null),
      historyDone: 0,
      counts: sample.counts,
      ...(earlier.length ? { carriedFrom: earlier.map((e) => e.id) } : {}),
    };
    return deps.repo.recordSample({ id: newId(), projectKey, pageId: '', details });
  });
  return viewOf(res as SampleSetup, deps.now());
}

/**
 * Before a setup creates anything: does Confluence answer the caller, as every setup step does (task C2)? The cheapest call the setup already
 * makes, a space lookup. 401, 403 or 404, or a "not installed" refusal, means it isn't connected: don't start. Any
 * other answer (Confluence works, or a passing fault the steps pause on and resume from) changes nothing.
 */
async function confluencePreflight(deps: SampleDeps): Promise<void> {
  let status: number;
  try {
    status = (await deps.call('user', 'confluence', 'GET', route`/wiki/api/v2/spaces?limit=1`)).status;
  } catch (e) {
    if (isConsentError(e)) throw e;
    if (e instanceof Error && /not installed|not.?connected|no.?installation/i.test(e.message)) throw new SampleError(CONFLUENCE_NOT_CONNECTED);
    return;
  }
  if (NOT_CONNECTED.has(status)) {
    console.warn(`sample start refused: Confluence preflight ${status}`);
    throw new SampleError(CONFLUENCE_NOT_CONNECTED);
  }
}

function messageOf(e: unknown, label: string): string {
  if (e instanceof SampleError) return e.message;
  if (e instanceof PlatformError) {
    if (isConfluenceCall(e.what) && NOT_CONNECTED.has(e.status)) return CONFLUENCE_NOT_CONNECTED_PAUSED;
    const who = isConfluenceCall(e.what) ? 'Confluence' : 'Jira';
    return e.status
      ? `Setup paused at "${label}": ${who} answered HTTP ${e.status}. Click "Continue setup" to resume.`
      : `Setup paused at "${label}": ${who} gave an unexpected answer. Click "Continue setup" to resume.`;
  }
  return `Setup paused at "${label}". Click "Continue setup" to resume.`;
}

export async function sampleStep(input: unknown, context: unknown, deps: SampleDeps): Promise<SampleView> {
  const caller = callerFrom(context as Record<string, any>);
  const setupId = (input as { setupId?: unknown } | null)?.setupId;
  if (typeof setupId !== 'string' || !/^[0-9a-f-]{36}$/i.test(setupId)) throw new AuthzError();
  await deps.prepare?.();
  const latest = await deps.repo.getSample();
  if (!latest || latest.id !== setupId) throw new AuthzError();
  const d = latest.details as SampleDetails;
  if (d.startedBy !== caller.accountId) throw new SampleError(OTHER_ADMIN);
  await deps.assertSiteAdmin(caller.accountId); // still an admin, every call
  const now = deps.now();
  if (d.status !== 'running') return viewOf(latest, now);
  // One conditional write claims the lease (security gate 2 L6): a second tab's step finds it held and does no work.
  if (!(await deps.repo.claimSampleLease(latest.id, new Date(now.getTime() + LEASE_MS).toISOString(), now.toISOString()))) {
    return { ...viewOf(latest, now), busy: true };
  }
  // The snapshot above was read before the claim: re-read and re-check under the lease, then work on the fresh state
  // only (security gate 2 re-check 1, N3). Any refusal hands the lease back.
  const fresh = await deps.repo.getSample().catch(async (e) => {
    await deps.repo.releaseSampleLease(latest.id).catch(() => {});
    throw e;
  });
  const fd = fresh?.details as SampleDetails | undefined;
  if (!fresh || fresh.id !== setupId || !fd || fd.startedBy !== caller.accountId) {
    await deps.repo.releaseSampleLease(latest.id).catch(() => {});
    if (fresh && fresh.id === setupId && fd) throw new SampleError(OTHER_ADMIN);
    throw new AuthzError();
  }
  if (fd.status !== 'running') {
    await deps.repo.releaseSampleLease(latest.id).catch(() => {});
    return viewOf(fresh, now);
  }

  const c: Ctx = {
    deps,
    caller,
    setup: fresh,
    d: fd,
    marker: markerOf(fresh.id),
    markers: [fresh.id, ...(fd.carriedFrom ?? [])].map(markerOf),
    requests: generateSample(fd.seed, fd.today).requests,
    firstHistoryUnit: true,
  };
  fd.error = undefined;
  fd.leaseUntil = undefined; // the lease lives in its own column now
  await save(c);
  const started = Date.now();
  const budget = deps.budgetMs ?? STEP_BUDGET_MS;
  try {
    // At least one unit per call, then more while the budget lasts.
    for (let first = true; fd.step < STEPS.length && (first || Date.now() - started < budget); first = false) {
      if (await STEPS[fd.step].run(c)) fd.step++;
      if (fd.step >= STEPS.length) fd.status = 'done';
      await save(c);
    }
  } catch (e) {
    if (isConsentError(e)) {
      await save(c);
      await deps.repo.releaseSampleLease(fresh.id);
      throw e; // the platform asks the user to allow access, then the next step resumes
    }
    fd.error = messageOf(e, STEPS[fd.step]?.label(fd) ?? 'Finishing');
    if (e instanceof SampleError && e.terminal) fd.status = 'failed';
    if (!(e instanceof SampleError || e instanceof PlatformError)) console.error(`sample step failed (${e instanceof Error ? e.name : 'UnknownError'})`);
    else console.warn(`sample step ${STEPS[fd.step]?.key} stopped: ${e instanceof PlatformError ? `${e.what} ${e.status}` : 'refused'}`);
  }
  await save(c);
  await deps.repo.releaseSampleLease(fresh.id);
  return viewOf(c.setup, deps.now());
}

/**
 * The home page's view. Admins get the full view (ids, links, counts, errors; a deleted project shows as 'stale');
 * anyone else only whether a sample is ready.
 */
export async function sampleStatus(_input: unknown, context: unknown, deps: SampleDeps): Promise<SampleStatusResult> {
  const caller = callerFrom(context as Record<string, any>);
  await deps.prepare?.();
  let admin = true;
  try {
    await deps.assertSiteAdmin(caller.accountId);
  } catch (e) {
    if (!(e instanceof AuthzError)) throw e;
    admin = false;
  }
  let latest = await deps.repo.getSample();
  if (!admin) return { state: statusOf(latest) === 'done' ? 'ready' : 'not_set_up' };
  if (!latest) return { state: 'not_set_up', canSetUp: true };
  latest = await checkStale(deps, latest);
  const st = statusOf(latest);
  const state = st === 'done' ? 'ready' : st === 'running' ? 'running' : st === 'failed' ? 'failed' : st === 'stale' ? 'stale' : 'not_set_up';
  return { state, view: viewOf(latest, deps.now()) };
}

/** The whole setup in one go (tests and scripts): start, then steps until it is no longer running. */
export async function setupSample(context: unknown, deps: SampleDeps, maxSteps = 500): Promise<{ projectKey: string; pageId: string; requests: number }> {
  let v = await sampleStart({}, context, deps);
  for (let i = 0; v.status === 'running' && i < maxSteps; i++) {
    v = await sampleStep({ setupId: v.setupId }, context, deps);
    if (v.error && v.status === 'running') throw new SampleError(v.error);
  }
  if (v.status !== 'done') throw new SampleError(v.error ?? SAMPLE_GENERIC);
  const s = await deps.repo.getSample(v.projectKey);
  return { projectKey: v.projectKey, pageId: s?.pageId ?? '', requests: (s?.details as SampleDetails).issueKeys.length };
}

export type SampleResult<T> = { ok: true; data: T } | { ok: false; error: string; code?: StoreWarmingCode };

/** `(req) => SampleResult<T>`: refusals keep their plain message; anything else becomes the generic one. */
export function sampleResolver<T>(
  fn: (input: unknown, context: unknown, deps: SampleDeps) => Promise<T>,
  depsFactory: () => SampleDeps,
): (req: { payload?: unknown; context?: unknown }) => Promise<SampleResult<T>> {
  return async (req) => {
    let deps: SampleDeps | undefined;
    try {
      deps = depsFactory();
      return { ok: true, data: await fn(req?.payload ?? {}, req?.context, deps) };
    } catch (e) {
      if (isConsentError(e)) throw e;
      if (e instanceof AuthzError || e instanceof LimitError || e instanceof SampleError) return { ok: false, error: e.message };
      // a brand-new installation's database still being set up (Task 16n): a code the UI waits on, logged as info
      const warming = storeWarmingRefusal(e, deps?.storeWarming, 'sample resolver');
      if (warming) return warming;
      console.error(`sample resolver failed (${errorTag(e)})`);
      return { ok: false, error: SAMPLE_GENERIC };
    }
  };
}
