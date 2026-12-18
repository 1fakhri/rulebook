import { describe, expect, it } from 'vitest';
import type { FieldCatalog, TransitionCatalog } from '../../src/domain/parseFallback';
import { splitSentences } from '../../src/domain/sentences';
import { MAX_TRY_CHARS, TRY_EXAMPLE, plainSentence, policyTitle, sentenceStorage, tryTooLongMessage, withTransition } from '../../src/domain/trySentence';
import type { PageStorage } from '../../src/platform/confluence';
import { TitleTakenError } from '../../src/platform/confluence';
import { PlatformError } from '../../src/platform/http';
import { draftWithoutRovo, editorResolver, getPolicyState } from '../../src/resolvers/editor';
import {
  NOT_IN_WORKFLOW, NO_CREATE_IN_SPACE, createPolicyFromSentence, draftFromSentence, governable, listCreatableSpaces, listTryTransitions, type TryDeps,
} from '../../src/resolvers/tryOwn';
import { AUTHZ_MESSAGE, AuthzError } from '../../src/security/authz';
import { LIMIT_MESSAGE, createLimiter } from '../../src/security/limits';
import { MemoryRepo } from '../../src/store/memoryRepo';

const NOW = '2026-12-09T09:00:00.000Z';
const LEAD = 'acc-lead';
const CONTEXT = { accountId: LEAD };
const FIELDS: FieldCatalog = [
  { id: 'customfield_amount', name: 'Amount', type: 'number' },
  { id: 'customfield_plan', name: 'Customer plan', type: 'option' },
];
const TRANSITIONS: TransitionCatalog = [
  { id: '31', name: 'Pay refund', toStatusId: '10003' },
  { id: '21', name: 'Approve refund', toStatusId: '10002' },
  // One id, two destinations (two workflows): a rule can't be scoped to it, so the picker never offers it.
  { id: '41', name: 'Close', toStatusId: '10004' },
  { id: '41', name: 'Close', toStatusId: '10005' },
];
const GROUPS = ['Finance', 'Support leads'];

type Opts = { admin?: boolean; canCreate?: boolean; taken?: string[]; hiddenTaken?: string[]; failSave?: boolean };

function setup(initial: Opts = {}) {
  const opts: Opts = { ...initial };
  const repo = new MemoryRepo(() => new Date(NOW));
  const limiter = createLimiter(repo, () => new Date(NOW));
  const order: string[] = [];
  const pages = new Map<string, PageStorage>();
  const created: { spaceId: string; title: string; storage: string }[] = [];
  let nextId = 5000;
  let depth = 0;
  const deps: TryDeps = {
    repo,
    prepare: async () => {},
    guarded: async (key, kind, run) => {
      order.push(`guarded:${kind}`);
      depth++;
      try {
        return await limiter.guarded(key, kind, run);
      } finally {
        depth--;
      }
    },
    assertCanEditPage: async () => {
      order.push('editPage');
    },
    assertProjectAdmin: async () => {
      order.push('projectAdmin');
      if (opts.admin === false) throw new AuthzError();
    },
    assertCanViewIssue: async () => {},
    getPage: async (id) => {
      order.push('getPage');
      const p = pages.get(id);
      if (!p) throw new Error('no page');
      return p;
    },
    getSpaceKey: async () => 'OPS',
    getFields: async () => {
      order.push('catalogs');
      return FIELDS;
    },
    getTransitions: async () => {
      // a transition read is a server read: it must run inside a limiter block (review 16b round 1, finding 3)
      order.push(depth > 0 ? 'getTransitions' : 'getTransitions:unguarded');
      return TRANSITIONS;
    },
    getIssueTypes: async () => ['Task'],
    getGroups: async () => GROUPS,
    canViewPage: async () => true,
    getIssueProject: async () => 'PAY',
    check: {
      getIssue: async () => ({ id: '1', key: 'PAY-1', fields: {} }),
      getTransitionsHistory: async () => [],
      getApprovals: async () => ({ present: false, entries: [] }),
      getUserGroups: async () => [],
      getRequestTypeFieldId: async () => undefined,
    },
    now: () => new Date(NOW),
    listAdminProjects: async () => [{ key: 'PAY', name: 'Payments' }],
    getProjectName: async () => 'Payments',
    listSpaces: async () => [
      { id: '100', key: 'ENG', name: 'Engineering' },
      { id: '200', key: 'OPS', name: 'Operations' },
    ],
    canCreatePageIn: async (spaceId) => opts.canCreate !== false && spaceId === '200',
    pageTitleTaken: async (_spaceId, title) => (opts.taken ?? []).includes(title),
    createPage: async (spaceId, title, storage) => {
      order.push(`createPage:${title}`);
      if ((opts.hiddenTaken ?? []).includes(title)) throw new TitleTakenError();
      const id = String(nextId++);
      created.push({ spaceId, title, storage });
      pages.set(id, { id, title, spaceId, version: { number: 1 }, body: { storage: { value: opts.failSave ? '<p>x</p>'.repeat(20000) : storage } } });
      return { id };
    },
  };
  return { repo, deps, opts, order, created, pages };
}

const input = (text: string, over: Record<string, unknown> = {}) => ({ text, projectKey: 'PAY', transitionId: '31', ...over });

describe('draftFromSentence', () => {
  it('rejects over 500 chars', async () => {
    const { deps, order } = setup();
    const long = `Refunds over $500 require Finance approval before Pay refund ${'x'.repeat(MAX_TRY_CHARS)}`;
    const n = Array.from(long).length;
    await expect(draftFromSentence(input(long), CONTEXT, deps)).rejects.toThrow(tryTooLongMessage(n));
    // Refused before anything: no admin check, no limiter point, no catalog read.
    expect(order).toEqual([]);
    const wrapped = await editorResolver(draftFromSentence, () => deps)({ payload: input(long), context: CONTEXT });
    expect(wrapped).toEqual({ ok: false, error: tryTooLongMessage(n) });
    // Exactly 500 is read, whole: never cut to fit.
    const pad = ' '.repeat(MAX_TRY_CHARS - TRY_EXAMPLE.length);
    const at500 = await draftFromSentence(input(TRY_EXAMPLE + pad), CONTEXT, deps);
    expect(at500.rule).toBeDefined();
    // Characters are counted as people count them (an accented letter or an emoji once).
    expect(Array.from('é😀').length).toBe(2);
  });

  it('rejects empty text and more than one sentence before any check', async () => {
    const { deps, order } = setup();
    await expect(draftFromSentence(input('   '), CONTEXT, deps)).rejects.toThrow('Paste a sentence from your policy first.');
    await expect(draftFromSentence(input(`${TRY_EXAMPLE} Refunds over $9 need Finance approval.`), CONTEXT, deps)).rejects.toThrow(
      'This text reads as 2 sentences. Paste one sentence at a time.',
    );
    expect(order).toEqual([]);
  });

  it('drafts the rule through the shared builder, with the shared rule wording', async () => {
    const { deps, order } = setup();
    const out = await draftFromSentence(input(TRY_EXAMPLE), CONTEXT, deps);
    expect(out).toEqual({
      rule: {
        conditions: [{ fieldId: 'customfield_amount', fieldName: 'Amount', op: '>', value: 500 }],
        exceptions: [],
        requirement: { group: 'Finance', minCount: 1 },
        scope: { transitionName: 'Pay refund' },
      },
      ruleText: 'When Amount is over $500, require 1 Finance approval before Pay refund.',
      sentence: TRY_EXAMPLE,
      completed: false,
    });
    expect(order.filter((o) => !o.startsWith('getTransitions'))).toEqual(['projectAdmin', 'guarded:draft', 'catalogs']);
    expect(order).not.toContain('getTransitions:unguarded');
  });

  it('identity comes from the context only', async () => {
    const { deps, order } = setup();
    await expect(draftFromSentence({ ...input(TRY_EXAMPLE), accountId: LEAD }, {}, deps)).rejects.toThrow(AuthzError);
    expect(order).toEqual([]);
  });

  it('a non-admin is refused before the limiter', async () => {
    const { deps, order, repo } = setup({ admin: false });
    const wrapped = await editorResolver(draftFromSentence, () => deps)({ payload: input(TRY_EXAMPLE), context: CONTEXT });
    expect(wrapped).toEqual({ ok: false, error: AUTHZ_MESSAGE });
    expect(order).toEqual(['projectAdmin']);
    expect(await repo.reserveLimit('draft:user:acc-lead', '2026-12-09T09:00:00.000Z')).toBe(1); // nothing was charged
  });

  it('a transition not in the project catalog is refused', async () => {
    const { deps } = setup();
    await expect(draftFromSentence(input(TRY_EXAMPLE, { transitionId: '99' }), CONTEXT, deps)).rejects.toThrow(NOT_IN_WORKFLOW('PAY'));
    // An id that leads to different statuses in different workflows can't scope a rule either.
    await expect(draftFromSentence(input(TRY_EXAMPLE, { transitionId: '41' }), CONTEXT, deps)).rejects.toThrow(NOT_IN_WORKFLOW('PAY'));
    await expect(draftFromSentence(input(TRY_EXAMPLE, { transitionId: '../x' }), CONTEXT, deps)).rejects.toThrow(
      'Pick the transition this rule applies to.',
    );
  });

  it('needs a human: the plain reason, no rule', async () => {
    const { deps } = setup();
    const out = await draftFromSentence(input('Large refunds should usually get a second look.'), CONTEXT, deps);
    expect(out.rule).toBeUndefined();
    expect(out.needsHuman).toMatch(/phrased as a suggestion/);
    const noGroup = await draftFromSentence(input('Refunds over $500 require Legal approval before Pay refund.'), CONTEXT, deps);
    expect(noGroup.needsHuman).toBe('no group named "Legal" in Jira');
  });

  it('a sentence naming no step gets the picked transition, and says so', async () => {
    const { deps } = setup();
    const out = await draftFromSentence(input('Refunds over $500 require Finance approval.', { transitionId: '21' }), CONTEXT, deps);
    expect(out.rule?.scope.transitionName).toBe('Approve refund');
    expect(out).toMatchObject({ completed: true, sentence: 'Refunds over $500 require Finance approval before Approve refund.' });
  });

  it('a sentence naming another step than the picked one is not moved to it', async () => {
    const { deps } = setup();
    const out = await draftFromSentence(input(TRY_EXAMPLE, { transitionId: '21' }), CONTEXT, deps);
    expect(out.needsHuman).toBe('it names the step “Pay refund”, but you picked “Approve refund”. Pick that transition, or change the sentence');
  });

  it('runs under the draft limiter', async () => {
    const { deps } = setup();
    for (let i = 0; i < 30; i++) await draftFromSentence(input(TRY_EXAMPLE), CONTEXT, deps);
    await expect(draftFromSentence(input(TRY_EXAMPLE), CONTEXT, deps)).rejects.toThrow(LIMIT_MESSAGE);
  });
});

describe('listTryTransitions', () => {
  it('offers the governable transitions of a project the caller administers', async () => {
    const { deps } = setup();
    expect(await listTryTransitions({ projectKey: 'PAY' }, CONTEXT, deps)).toEqual({
      projectKey: 'PAY',
      transitions: [{ id: '31', name: 'Pay refund' }, { id: '21', name: 'Approve refund' }],
    });
    expect(governable(TRANSITIONS).map((t) => t.id)).toEqual(['31', '21']);
  });
  it('refuses a non-admin before the limiter', async () => {
    const { deps, order } = setup({ admin: false });
    await expect(listTryTransitions({ projectKey: 'PAY' }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    expect(order).toEqual(['projectAdmin']);
  });
});

describe('listCreatableSpaces', () => {
  it("charges only the caller's own bucket (userRead: work done with the caller's token, no install bucket; gate 2 L1)", async () => {
    const { deps, order, repo } = setup();
    await listCreatableSpaces({}, CONTEXT, deps);
    expect(order.filter((o) => o.startsWith('guarded'))).toEqual(['guarded:userRead']);
    const { LIMITS } = await import('../../src/security/limits');
    const { windowStartIso } = await import('../../src/store/repo');
    expect(LIMITS.userRead.buckets.some((b) => b.scope === 'install')).toBe(false);
    // no install-wide counter was touched
    expect(await repo.reserveLimit('userRead:install:install', windowStartIso(new Date(NOW), 3600))).toBe(1);
  });

  it('lists only spaces where the caller can create pages, defaulting to the linked policy space', async () => {
    const { deps, repo } = setup();
    expect(await listCreatableSpaces({}, CONTEXT, deps)).toEqual({ spaces: [{ id: '200', key: 'OPS', name: 'Operations' }], defaultSpaceId: '200' });
    await repo.upsertPolicy({ id: 'p1', pageId: '1', spaceKey: 'OPS', title: 'Refunds', currentVersion: 0, ownerAccountId: LEAD, createdAt: NOW, projectKey: 'PAY' });
    expect((await listCreatableSpaces({ projectKey: 'PAY' }, CONTEXT, deps)).defaultSpaceId).toBe('200');
  });
  it("a non-admin of the project gets the creatable spaces but no default from that project's policy", async () => {
    const { deps, repo, order } = setup({ admin: false });
    deps.listSpaces = async () => [
      { id: '200', key: 'OPS', name: 'Operations' },
      { id: '300', key: 'FIN', name: 'Finance' },
    ];
    deps.canCreatePageIn = async () => true;
    await repo.upsertPolicy({ id: 'p1', pageId: '1', spaceKey: 'FIN', title: 'Refunds', currentVersion: 0, ownerAccountId: LEAD, createdAt: NOW, projectKey: 'PAY' });
    const out = await listCreatableSpaces({ projectKey: 'PAY' }, CONTEXT, deps);
    expect(out.defaultSpaceId).toBe('200'); // the first space, not the policy's (FIN)
    expect(order).toContain('projectAdmin');
    // An admin of PAY gets the policy's space as the default.
    const admin = setup();
    admin.deps.listSpaces = deps.listSpaces;
    admin.deps.canCreatePageIn = async () => true;
    await admin.repo.upsertPolicy({ id: 'p1', pageId: '1', spaceKey: 'FIN', title: 'Refunds', currentVersion: 0, ownerAccountId: LEAD, createdAt: NOW, projectKey: 'PAY' });
    expect((await listCreatableSpaces({ projectKey: 'PAY' }, CONTEXT, admin.deps)).defaultSpaceId).toBe('300');
  });
  it('no space: an empty list', async () => {
    const { deps } = setup({ canCreate: false });
    expect(await listCreatableSpaces({}, CONTEXT, deps)).toEqual({ spaces: [], defaultSpaceId: null });
  });
  it("Forge's consent prompt on a space check reaches the caller (not read as no space)", async () => {
    const { deps } = setup();
    deps.canCreatePageIn = async () => {
      throw Object.assign(new Error('consent'), { name: 'NEEDS_AUTHENTICATION_ERR' });
    };
    await expect(listCreatableSpaces({}, CONTEXT, deps)).rejects.toMatchObject({ name: 'NEEDS_AUTHENTICATION_ERR' });
    // Any other failure is still "can't create there".
    deps.canCreatePageIn = async () => {
      throw new PlatformError(500, 'operations');
    };
    expect(await listCreatableSpaces({}, CONTEXT, deps)).toEqual({ spaces: [], defaultSpaceId: null });
  });
  it('reads the project key as Jira does (trimmed, upper case) for the default space', async () => {
    const { deps, repo } = setup();
    deps.canCreatePageIn = async () => true;
    await repo.upsertPolicy({ id: 'p1', pageId: '1', spaceKey: 'OPS', title: 'Refunds', currentVersion: 0, ownerAccountId: LEAD, createdAt: NOW, projectKey: 'PAY' });
    expect((await listCreatableSpaces({ projectKey: ' pay ' }, CONTEXT, deps)).defaultSpaceId).toBe('200');
  });
});

describe('createPolicyFromSentence', () => {
  it('UI gate 2 J-B1: says whether Jira runs Rulebook policy check on the picked transition', async () => {
    const APP = '35c913d0-fae3-4e8c-a7f0-4f8bd57251ae';
    const { deps, order } = setup();
    let workflowReads = 0;
    Object.assign(deps, {
      appId: APP,
      getWorkflowTransitions: async () => (workflowReads++, [
        { id: '31', name: 'Pay refund', toStatusId: '10003', validators: [] },
        // another workflow's '31' to another status carries the check: not the picked transition (round 1, finding 2)
        { id: '31', name: 'Close', toStatusId: '10009', validators: [{ ruleKey: 'forge:expression-validator', parameters: { key: `ari:cloud:ecosystem::extension/${APP}/env-1/static/rulebook-validator` } }] },
      ]),
    });
    const transitionReads = () => order.filter((o) => o.startsWith('getTransitions')).length;
    // N2: a cached state from before the create is not trusted: the create invalidates it and reads afresh
    await deps.repo.putWorkflowCache('PAY', [{ id: '31', name: 'Pay refund', toStatusId: '10003', validators: [{ ruleKey: 'forge:expression-validator', parameters: { key: `ari:cloud:ecosystem::extension/${APP}/env-1/static/rulebook-validator` } }] }], new Date(NOW).toISOString());
    const out = await createPolicyFromSentence(input(TRY_EXAMPLE, { spaceId: '200' }), CONTEXT, deps);
    expect(out.enforcement).toEqual({ transitionId: '31', transitionName: 'Pay refund', state: 'missing' });
    expect(order.filter((o) => o.startsWith('guarded'))).toEqual(['guarded:draft', 'guarded:workflow']); // N2
    // Review 16b round 1, finding 3: the name comes from the guarded draft, so no transition read outside the limiter,
    // and the workflow is read once.
    expect(order).not.toContain('getTransitions:unguarded');
    expect(transitionReads()).toBeGreaterThan(0);
    expect(workflowReads).toBe(1);
  });

  it('creates the page as the caller, links the project and saves the rule as a draft through the shared save path', async () => {
    const { deps, created, repo, order } = setup();
    const out = await createPolicyFromSentence(input(TRY_EXAMPLE, { spaceId: '200' }), CONTEXT, deps);
    expect(created).toEqual([{ spaceId: '200', title: 'Policy: Payments (Rulebook)', storage: `<p>${TRY_EXAMPLE}</p>` }]);
    expect(out).toMatchObject({ pageId: '5000', title: 'Policy: Payments (Rulebook)', spaceKey: 'OPS', saved: 1, policyVersion: 1 });
    expect(out.message).toBe('Saved 1 draft rule for PAY. Drafts are not enforced until a person approves them in Rulebook.');
    const policy = await repo.getPolicyByPage(out.pageId);
    expect(policy).toMatchObject({ projectKey: 'PAY', spaceKey: 'OPS', title: 'Policy: Payments (Rulebook)', ownerAccountId: LEAD });
    const version = await repo.getVersion(policy!.id, 1);
    expect(version?.source).toBe('fallback');
    const rules = await repo.listRules(policy!.id);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ status: 'draft', version: 1, createdBy: LEAD, sentenceIds: [splitSentences(`<p>${TRY_EXAMPLE}</p>`)[0].id] });
    expect(rules[0].scope).toMatchObject({ projectKey: 'PAY', transitionId: '31', transitionName: 'Pay refund', toStatusId: '10003' });
    // One limiter point for the draft, the page and its saved draft; admin first.
    expect(order.filter((o) => o.startsWith('guarded'))).toEqual(['guarded:draft']);
    expect(order[0]).toBe('projectAdmin');

    // The editor opens on it with the drafted rule, and drafting the page again without Rovo reads the same rule.
    const state = await getPolicyState({ pageId: out.pageId }, CONTEXT, deps);
    expect(state.rules.draft).toHaveLength(1);
    const again = await draftWithoutRovo({ pageId: out.pageId, projectKey: 'PAY' }, CONTEXT, deps);
    expect(again.saved).toBe(1);
  });

  it('the same sentence, project and space again (a reload): opens the caller\'s earlier page, creates nothing', async () => {
    const { deps, created, repo } = setup();
    const first = await createPolicyFromSentence(input(TRY_EXAMPLE, { spaceId: '200' }), CONTEXT, deps);
    const again = await createPolicyFromSentence(input(`  ${TRY_EXAMPLE} `, { spaceId: '200' }), CONTEXT, deps);
    expect(created).toHaveLength(1);
    expect(again).toMatchObject({ pageId: first.pageId, title: first.title, spaceKey: 'OPS', saved: 1, existing: true });
    // Another sentence still gets its own page; an earlier page the caller can no longer view doesn't count.
    await createPolicyFromSentence(input('Refunds over $900 require Finance approval before Pay refund.', { spaceId: '200' }), CONTEXT, deps);
    expect(created).toHaveLength(2);
    // Another admin pasting the same sentence into the same space gets a page of their own.
    const other = await createPolicyFromSentence(input(TRY_EXAMPLE, { spaceId: '200' }), { accountId: 'acc-other-admin' }, deps);
    expect(created).toHaveLength(3);
    expect(other.existing).toBeUndefined();
    expect(other.pageId).not.toBe(first.pageId);
    expect((await repo.getPolicyByPage(other.pageId))?.ownerAccountId).toBe('acc-other-admin');
    // ...and their own retry then opens their page, not the first admin's.
    const otherAgain = await createPolicyFromSentence(input(TRY_EXAMPLE, { spaceId: '200' }), { accountId: 'acc-other-admin' }, deps);
    expect(otherAgain).toMatchObject({ pageId: other.pageId, existing: true });
    expect(created).toHaveLength(3);
    deps.canViewPage = async () => false;
    const hidden = await createPolicyFromSentence(input(TRY_EXAMPLE, { spaceId: '200' }), CONTEXT, deps).catch((e: Error) => e);
    expect(created.length).toBeGreaterThanOrEqual(3);
    expect((hidden as { existing?: true }).existing).toBeUndefined();
  });

  it('a sentence that named no step: the page carries the completed sentence', async () => {
    const { deps, created } = setup();
    await createPolicyFromSentence(input('Refunds over $500 require Finance approval.', { spaceId: '200' }), CONTEXT, deps);
    expect(created[0].storage).toBe(`<p>${withTransition('Refunds over $500 require Finance approval.', 'Pay refund')}</p>`);
  });

  it('title collision: appends " 2", " 3" (also when Confluence refuses a title the caller cannot see)', async () => {
    const { deps, created } = setup({ taken: [policyTitle('Payments')], hiddenTaken: [policyTitle('Payments', 2)] });
    const out = await createPolicyFromSentence(input(TRY_EXAMPLE, { spaceId: '200' }), CONTEXT, deps);
    expect(out.title).toBe('Policy: Payments (Rulebook) 3');
    expect(created.map((c) => c.title)).toEqual(['Policy: Payments (Rulebook) 3']);
  });

  it('a failed title pre-check counts as free: the page is still created (Confluence refuses a taken title itself)', async () => {
    const { deps, created } = setup({ hiddenTaken: [policyTitle('Payments')] });
    deps.pageTitleTaken = async () => {
      throw new PlatformError(500, 'findPageByTitle');
    };
    const out = await createPolicyFromSentence(input(TRY_EXAMPLE, { spaceId: '200' }), CONTEXT, deps);
    expect(out.title).toBe('Policy: Payments (Rulebook) 2');
    expect(created).toHaveLength(1);
  });

  it('refuses before the limiter: non-admin, bad space id; never creates a page for a sentence that needs a human', async () => {
    const a = setup({ admin: false });
    await expect(createPolicyFromSentence(input(TRY_EXAMPLE, { spaceId: '200' }), CONTEXT, a.deps)).rejects.toThrow(AuthzError);
    expect(a.order).toEqual(['projectAdmin']);
    const b = setup();
    await expect(createPolicyFromSentence(input(TRY_EXAMPLE, { spaceId: 'x' }), CONTEXT, b.deps)).rejects.toThrow('Pick the Confluence space');
    expect(b.order).toEqual([]);
    const c = setup();
    await expect(createPolicyFromSentence(input('Use judgment on refunds.', { spaceId: '200' }), CONTEXT, c.deps)).rejects.toThrow(
      "Rulebook can't turn this sentence into a rule yet",
    );
    expect(c.created).toEqual([]);
    await expect(createPolicyFromSentence(input(TRY_EXAMPLE, { spaceId: '200', transitionId: '99' }), CONTEXT, c.deps)).rejects.toThrow(
      NOT_IN_WORKFLOW('PAY'),
    );
    expect(c.created).toEqual([]);
  });

  it("Confluence refuses the create (no permission in the space): a plain refusal, no draft saved", async () => {
    const { deps, repo } = setup();
    deps.createPage = async () => {
      throw new PlatformError(403, 'createPage');
    };
    await expect(createPolicyFromSentence(input(TRY_EXAMPLE, { spaceId: '200' }), CONTEXT, deps)).rejects.toThrow(NO_CREATE_IN_SPACE);
    expect(await repo.listPolicies(50)).toEqual([]);
  });

  it('page created but its draft not saved: a plain message naming the page', async () => {
    const { deps } = setup({ failSave: true });
    await expect(createPolicyFromSentence(input(TRY_EXAMPLE, { spaceId: '200' }), CONTEXT, deps)).rejects.toThrow(
      /created the page “Policy: Payments \(Rulebook\)” but couldn't save its rule/,
    );
  });

  it('drops lone surrogate halves and U+FFFE / U+FFFF from the sentence', () => {
    expect(plainSentence('Refunds\uD800 over $500\uFFFE require\uDC00 Finance approval\uFFFF. 😀')).toBe(
      'Refunds over $500 require Finance approval. 😀',
    );
  });

  it('escapes the sentence into storage format', () => {
    expect(sentenceStorage('Refunds <b>over</b> $500 & more\nrequire Finance approval.')).toBe(
      '<p>Refunds &lt;b&gt;over&lt;/b&gt; $500 &amp; more require Finance approval.</p>',
    );
  });
});

// Post-submit task B4: a rule on a field value, end to end (Jira's Priority in the project's field catalog).
describe('Try your own: a rule on Priority', () => {
  const PRIORITY_SENTENCE = 'High priority requests require Finance approval before Pay refund.';
  const withPriority = () => {
    const s = setup();
    s.deps.getFields = async () => [...FIELDS, { id: 'priority', name: 'Priority', type: 'option' }];
    return s;
  };

  it('drafts "When Priority is High, …" through the shared builder', async () => {
    const { deps } = withPriority();
    expect(await draftFromSentence(input(PRIORITY_SENTENCE), CONTEXT, deps)).toEqual({
      rule: {
        conditions: [{ fieldId: 'priority', fieldName: 'Priority', op: '=', value: 'High' }],
        exceptions: [],
        requirement: { group: 'Finance', minCount: 1 },
        scope: { transitionName: 'Pay refund' },
      },
      ruleText: 'When Priority is High, require 1 Finance approval before Pay refund.',
      sentence: PRIORITY_SENTENCE,
      completed: false,
    });
  });

  it('without Priority in the catalog it needs a human, with the new reason', async () => {
    const { deps } = setup();
    expect(await draftFromSentence(input(PRIORITY_SENTENCE), CONTEXT, deps)).toEqual({
      needsHuman: 'no amount threshold (e.g. "over $500") or field value (e.g. "with High priority") found',
      sentence: PRIORITY_SENTENCE,
    });
  });

  it('creates the policy page and saves the rule as a draft', async () => {
    const { deps, repo } = withPriority();
    const out = await createPolicyFromSentence(input(PRIORITY_SENTENCE, { spaceId: '200' }), CONTEXT, deps);
    expect(out).toMatchObject({ saved: 1, policyVersion: 1 });
    const policy = await repo.getPolicyByPage(out.pageId);
    const rules = await repo.listRules(policy!.id);
    expect(rules).toHaveLength(1);
    expect(rules[0].conditions).toEqual([{ fieldId: 'priority', fieldName: 'Priority', op: '=', value: 'High' }]);
  });
});
