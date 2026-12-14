import { describe, expect, it, vi } from 'vitest';
import type { FieldCatalog, TransitionCatalog } from '../../src/domain/parseFallback';
import { splitSentences } from '../../src/domain/sentences';
import type { PageStorage } from '../../src/platform/confluence';
import { PlatformError } from '../../src/platform/http';
import {
  CHANGED_MEANWHILE, approveRules, coverageText, draftWithoutRovo, editorResolver, getDraftStatus, getPolicyState, listAdminProjects,
  removeRule, updateRule,
  type EditorDeps,
} from '../../src/resolvers/editor';
import { saveDraftRules } from '../../src/rovo/actions';
import { AUTHZ_MESSAGE, AuthzError } from '../../src/security/authz';
import { LimitError, createLimiter } from '../../src/security/limits';
import { MemoryRepo } from '../../src/store/memoryRepo';
import { POLICY_XHTML } from '../fixtures/policies';
import { ALWAYS_ENFORCED_SELF_APPROVAL, NEEDS_HUMAN_REASONS, needsHumanItem, statesSelfApproval } from '../../src/domain/needsHuman';
import { NORMATIVE } from '../../src/rules/builder';
import { policyStorage } from '../../src/sample/policy';

const NOW = '2026-11-12T09:00:00.000Z';
const LEAD = 'acc-lead';
const PAGE_ID = '98304';
const OTHER_PAGE = '77777';
const SENTENCES = splitSentences(POLICY_XHTML);
const REFUND = SENTENCES[1]; // "Refunds above $500 require Finance approval before the refund is paid."
const CONTEXT = { accountId: LEAD, installContext: 'ari:cloud:confluence::site/1' };

const FIELDS: FieldCatalog = [
  { id: 'customfield_amount', name: 'Amount', type: 'number' },
  { id: 'customfield_tier', name: 'Customer tier', type: 'option', options: ['Standard', 'Enterprise'] },
];
const TRANSITIONS: TransitionCatalog = [
  { id: '31', name: 'Pay refund', toStatusId: '10003' },
  { id: '21', name: 'Approve', toStatusId: '10002' },
];
const GROUPS = ['Finance', 'Legal'];
const ISSUE_TYPES = ['Task', 'Refund request'];

const page = (body = POLICY_XHTML, id = PAGE_ID, version = 7): PageStorage => ({
  id, title: 'Refund policy', spaceId: '65537', version: { number: version }, body: { storage: { value: body } },
});

const candidate = (over: Record<string, unknown> = {}) => ({
  sentenceIds: [REFUND.id],
  scope: { transitionId: '31' },
  conditions: [{ fieldId: 'customfield_amount', op: '>', value: 500 }],
  exceptions: [{ fieldId: 'customfield_tier', op: '=', value: 'Enterprise' }],
  requirement: { type: 'approval', group: 'Finance', minCount: 1, timing: 'before_transition' },
  ...over,
});

type Opts = { canEdit?: boolean; admin?: boolean; body?: string; viewable?: boolean };

function setup(initial: Opts = {}) {
  const opts: Opts = { ...initial };
  const repo = new MemoryRepo(() => new Date(NOW));
  const limiter = createLimiter(repo, () => new Date(NOW));
  const guardedCalls: string[] = [];
  const order: string[] = [];
  const deps: EditorDeps = {
    repo,
    prepare: async () => {},
    guarded: (key, kind, run) => {
      order.push(`guarded:${kind}`);
      guardedCalls.push(kind);
      return limiter.guarded(key, kind, run);
    },
    assertCanEditPage: async () => {
      order.push('editPage');
      if (opts.canEdit === false) throw new AuthzError();
    },
    assertProjectAdmin: async () => {
      order.push('projectAdmin');
      if (opts.admin === false) throw new AuthzError();
    },
    assertCanViewIssue: async () => {},
    getPage: async (id) => {
      if (opts.viewable === false) throw new PlatformError(404, 'getPageStorage');
      return page(opts.body ?? POLICY_XHTML, id);
    },
    getSpaceKey: async () => 'OPS',
    getFields: async () => FIELDS,
    getTransitions: async () => TRANSITIONS,
    getIssueTypes: async () => ISSUE_TYPES,
    getGroups: async () => GROUPS,
    canViewPage: async () => opts.viewable !== false,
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
  };
  /** Seeds a Rovo draft for a page (as the lead, with full rights), then restores the options. */
  const seed = async (rules: unknown[] = [candidate()], pageId = PAGE_ID, needsHuman?: unknown[]) => {
    const saved = { ...opts };
    Object.assign(opts, { canEdit: true, admin: true });
    const out = await saveDraftRules(
      { pageId, projectKey: 'PAY', rules: JSON.stringify(rules), ...(needsHuman ? { needsHuman: JSON.stringify(needsHuman) } : {}) },
      { principal: { accountId: LEAD } },
      deps,
    );
    Object.assign(opts, saved);
    guardedCalls.length = 0;
    order.length = 0;
    return out;
  };
  const policyOf = async (pageId = PAGE_ID) => (await repo.getPolicyByPage(pageId))!;
  return { repo, deps, opts, guardedCalls, order, seed, policyOf };
}

describe('getPolicyState', () => {
  describe('an unpublished Confluence draft', () => {
    const inForce = async () => {
      const t = setup();
      await t.seed();
      const [draft] = await t.repo.listRules((await t.policyOf()).id);
      await approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [draft.id] }, CONTEXT, t.deps);
      t.order.length = 0;
      return t;
    };
    const edited = POLICY_XHTML.replace('$500', '$300');

    it('a draft that differs from the version in force: pageDraftDiffers and its sentences, one read point', async () => {
      const { deps, order } = await inForce();
      const asked: string[] = [];
      deps.getDraftPage = async (id) => {
        asked.push(id);
        return page(edited, id, 8);
      };
      const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
      expect(s.pageChanged).toBe(false);
      expect(s.draftPending).toBe(false);
      expect(s.pageDraftDiffers).toBe(true);
      expect(s.draftSentences).toEqual(splitSentences(edited).map((x) => x.text));
      expect(s.draftSentences!.join(' ')).toContain('$300');
      expect(asked).toEqual([PAGE_ID]);
      // one browse point for the state, one per-user point for the draft read with the caller's token (gate 2 L1)
      expect(order.filter((o) => o.startsWith('guarded'))).toEqual(['guarded:browse', 'guarded:userRead']);
    });

    it('a draft read slower than its budget: the rules come back without it (never an error)', async () => {
      const { deps } = await inForce();
      deps.draftBudgetMs = 20;
      deps.getDraftPage = () => new Promise(() => {}); // never answers
      const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
      expect(s.rules.active.length).toBeGreaterThan(0);
      expect(s.pageDraftDiffers).toBeUndefined();
    });

    it('a draft equal to the version in force, or none (the published page comes back): no flag', async () => {
      const { deps } = await inForce();
      deps.getDraftPage = async (id) => page(POLICY_XHTML, id);
      const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
      expect(s.pageDraftDiffers).toBeUndefined();
      expect(s.draftSentences).toBeUndefined();
    });

    it('falls back silently on 400/403/404 and over the read limit', async () => {
      for (const status of [400, 403, 404]) {
        const { deps } = await inForce();
        deps.getDraftPage = async () => {
          throw new PlatformError(status, 'getPageStorage');
        };
        const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
        expect(s.pageDraftDiffers).toBeUndefined();
        expect(s.rules.active).toHaveLength(1);
      }
      const { deps } = await inForce();
      deps.getDraftPage = async (id) => page(edited, id);
      const real = deps.guarded;
      deps.guarded = (async (key, kind, run) => {
        if (kind === 'userRead') throw new LimitError();
        return real(key, kind, run);
      }) as typeof deps.guarded;
      expect((await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps)).pageDraftDiffers).toBeUndefined();
    });

    it('is not read for someone who can only view the page, nor before any rule is in force', async () => {
      const viewer = await inForce();
      let asked = 0;
      viewer.deps.getDraftPage = async (id) => {
        asked++;
        return page(edited, id);
      };
      viewer.opts.canEdit = false;
      expect((await getPolicyState({ pageId: PAGE_ID }, CONTEXT, viewer.deps)).pageDraftDiffers).toBeUndefined();
      const fresh = setup();
      await fresh.seed();
      fresh.deps.getDraftPage = viewer.deps.getDraftPage;
      expect((await getPolicyState({ pageId: PAGE_ID }, CONTEXT, fresh.deps)).pageDraftDiffers).toBeUndefined();
      expect(asked).toBe(0);
    });
  });

  it('a page without a policy: sentences with ids, zero coverage, no rules', async () => {
    const { deps } = setup();
    const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
    expect(s.policy).toBeNull();
    expect(s.sentences.map((x) => x.id)).toEqual(SENTENCES.map((x) => x.id));
    expect(s.sentences[1]).toMatchObject({ n: 2, text: REFUND.text });
    expect(s.coverage).toMatchObject({ mapped: 0, total: SENTENCES.length, text: `0 of ${SENTENCES.length} sentences mapped` });
    expect(s.rules).toEqual({ draft: [], staged: [], active: [] });
    expect(s.catalogs).toBeNull();
    expect(s.canEdit).toBe(true);
  });

  it("refuses a page the caller can't view", async () => {
    const { deps } = setup({ viewable: false });
    await expect(getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    const wrapped = await editorResolver(getPolicyState, () => deps)({ payload: { pageId: PAGE_ID }, context: CONTEXT });
    expect(wrapped).toEqual({ ok: false, error: AUTHZ_MESSAGE });
  });

  it('identity comes from the context only', async () => {
    const { deps } = setup();
    await expect(getPolicyState({ pageId: PAGE_ID, accountId: LEAD }, {}, deps)).rejects.toThrow(AuthzError);
  });

  it('drafts grouped by status with citations, needsHuman, server-side coverage and catalogs for an admin', async () => {
    const { deps, seed } = setup();
    await seed([candidate()], PAGE_ID, [{ sentenceId: SENTENCES[2].id, quote: SENTENCES[2].text, reason: 'judgment' }]);
    const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
    expect(s.policy).toMatchObject({ projectKey: 'PAY', latestVersion: 1, activeVersion: null, activeSince: null, source: 'rovo' });
    expect(s.rules.draft).toHaveLength(1);
    expect(s.rules.draft[0]).toMatchObject({
      status: 'draft', cites: [{ sentenceId: REFUND.id, n: 2, text: REFUND.text, changed: false }],
      scope: { transitionName: 'Pay refund' }, requirement: { group: 'Finance', minCount: 1 },
    });
    expect(s.needsHuman).toEqual([needsHumanItem(SENTENCES[2], 'judgment')]);
    expect(s.coverage.text).toBe(`1 of ${SENTENCES.length} sentences mapped · 1 needs a human`);
    expect(s.catalogs).toEqual({ fields: FIELDS, transitions: TRANSITIONS, issueTypes: ISSUE_TYPES, groups: GROUPS });
    expect(s.canEdit).toBe(true);
    expect(s.pageChanged).toBe(false);
    expect(s.draftPending).toBe(false);
  });

  it('judge fix 3: the self-approval sentence is built in and sentences that require nothing are "not a requirement"; neither needs a human', async () => {
    const body = policyStorage('Finance');
    const page = splitSentences(body);
    const t = setup({ body });
    // what Rovo sent for the sample page: the page description and the self-approval sentence as not_requirement, the
    // billing-dispute sentence as judgment; the notice and the last sentence nothing
    const at = (part: string) => page.findIndex((x) => x.text.includes(part));
    const items = ([[at('This page is'), 'not_requirement'], [at('billing dispute'), 'judgment'], [at('does not count'), 'not_requirement']] as const).map(([i, reason]) => ({
      sentenceId: page[i].id, quote: page[i].text, reason,
    }));
    const saved = await t.seed([], PAGE_ID, items);
    const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps);

    // expected, from the page itself: an item stays only when it is not coded not_requirement and its sentence isn't built in
    const human = items.filter((x) => x.reason !== 'not_requirement' && !statesSelfApproval(x.quote));
    expect(s.needsHuman).toEqual(human.map((x) => needsHumanItem({ text: x.quote }, x.reason as 'judgment')));
    expect(s.coverage).toMatchObject({ needsHuman: human.length, text: coverageText(0, page.length, human.length) });
    const flagged = new Set(human.map((x) => x.sentenceId));
    const coded = new Set(items.filter((x) => x.reason === 'not_requirement').map((x) => x.sentenceId));
    const want = page.map((x) =>
      statesSelfApproval(x.text) ? 'built_in' : flagged.has(x.id) ? undefined : coded.has(x.id) || !NORMATIVE.test(x.text) ? 'not_requirement' : undefined);
    expect(s.sentences.map((x) => x.role)).toEqual(want);
    // the sample's shape: the notice, the description and the last sentence aren't requirements, the self-approval
    // sentence is built in, the dispute sentence needs a human, the $500 and $5,000 sentences are rules to write
    const shape = page.map((x) =>
      x.text.includes('does not count') ? 'built_in' : x.text.includes('billing dispute') || /\$5?,?\d00/.test(x.text) ? undefined : 'not_requirement');
    expect(want).toEqual(shape);
    expect(want.filter((r) => r === undefined)).toHaveLength(3);

    // the save summary says the same: 1 item needs a human, the self-approval sentence is built in
    const builtIn = `§${at('does not count') + 1}`;
    expect(saved.needsHuman).toEqual(s.needsHuman);
    expect(saved.message).toContain(`; ${human.length} item needs a human; ${builtIn} is built in (${ALWAYS_ENFORCED_SELF_APPROVAL.replace('Always enforced: ', '')})`);
  });

  it('review fix round 1: a self-approval sentence that also requires something stays with a human, in the editor and the summary', async () => {
    const body = '<p>Requesters cannot approve their own refunds; Finance must approve all refunds.</p>';
    const [only] = splitSentences(body);
    const t = setup({ body });
    const saved = await t.seed([], PAGE_ID, [{ sentenceId: only.id, quote: only.text, reason: 'other' }]);
    const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, t.deps);
    expect(s.needsHuman).toEqual([needsHumanItem(only, 'other')]);
    expect(s.sentences[0].role).toBeUndefined();
    expect(saved.needsHuman).toEqual(s.needsHuman);
    expect(saved.message).not.toContain('built in');
    expect(saved.message).toContain('; 1 item needs a human');
  });

  it('before anything is drafted, no sentence has a role', async () => {
    const { deps } = setup({ body: policyStorage('Finance') });
    const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
    expect(s.sentences.every((x) => x.role === undefined)).toBe(true);
  });

  it('a non-admin gets no catalogs and a read-only state', async () => {
    const { deps, seed, opts } = setup();
    await seed();
    opts.admin = false;
    const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
    expect(s.catalogs).toBeNull();
    expect(s.canEdit).toBe(false);
    expect(s.rules.draft).toHaveLength(1);
  });

  it('marks a page editor who is not a project admin (the approval hand-off), and approve still refuses them (round-2 fix 6)', async () => {
    const { deps, seed, repo, policyOf, opts } = setup();
    await seed();
    const cases = [
      { canEdit: true, admin: true, expected: { canEdit: true, canEditPage: true } },
      { canEdit: true, admin: false, expected: { canEdit: false, canEditPage: true } },
      { canEdit: false, admin: true, expected: { canEdit: false, canEditPage: false } },
    ];
    for (const c of cases) {
      Object.assign(opts, { canEdit: c.canEdit, admin: c.admin });
      const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
      expect({ canEdit: s.canEdit, canEditPage: s.canEditPage }, JSON.stringify(c)).toEqual(c.expected);
    }
    // the server checks are unchanged: the page editor who isn't an admin can't approve
    Object.assign(opts, { canEdit: true, admin: false });
    const ids = (await repo.listRules((await policyOf()).id)).map((r) => r.id);
    await expect(approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: ids }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    expect((await repo.listRules((await policyOf()).id))[0].status).toBe('draft');
  });

  it('flags a page edited since drafting and follows a changed sentence to its new number', async () => {
    const { deps, seed, opts } = setup();
    await seed();
    opts.body = POLICY_XHTML.replace('$500', '$300').replace('<h1>Refund policy</h1>', '<h1>Refund policy</h1><p>New intro line here.</p>');
    const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
    expect(s.pageChanged).toBe(true);
    const changed = s.sentences.find((x) => x.diff === 'changed')!;
    expect(changed).toMatchObject({ n: 3, before: REFUND.text });
    expect(changed.text).toContain('$300');
    expect(s.rules.draft[0].cites[0]).toMatchObject({ n: 3, changed: true, text: REFUND.text });
    expect(s.sentences.find((x) => x.text === 'New intro line here.')!.diff).toBe('added');
  });

  it('a removed sentence keeps its number in the drafted version (shown struck through)', async () => {
    const { deps, seed, opts } = setup();
    await seed();
    const last = SENTENCES[SENTENCES.length - 1];
    opts.body = POLICY_XHTML.replace(last.text, '');
    const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
    const removed = s.removedSentences.find((r) => r.text === last.text);
    expect(removed?.n).toBe(SENTENCES.length);
  });

  it('coverage counts only the shown version (a waiting draft), never a mix of versions', async () => {
    const { deps, seed } = setup();
    await seed();
    const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
    expect(s.coverage).toMatchObject({ version: 1, mapped: 1 });
  });

  it('coverage copy', () => {
    expect(coverageText(5, 6, 1)).toBe('5 of 6 sentences mapped · 1 needs a human');
    expect(coverageText(2, 6, 3)).toBe('2 of 6 sentences mapped · 3 need a human');
    expect(coverageText(1, 1, 0)).toBe('1 of 1 sentence mapped');
  });
});

describe('listAdminProjects', () => {
  it('lists projects for a known caller only', async () => {
    const { deps } = setup();
    expect(await listAdminProjects({}, CONTEXT, deps)).toEqual([{ key: 'PAY', name: 'Payments' }]);
    await expect(listAdminProjects({}, {}, deps)).rejects.toThrow(AuthzError);
  });
});

describe('updateRule', () => {
  const patch = { conditions: [{ fieldId: 'customfield_amount', op: '>', value: 300 }], requirement: { group: 'legal', minCount: 2 } };

  it('rebuilds through the shared builder: catalog names, same id and version, server-owned fields kept', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    const [draft] = await repo.listRules((await policyOf()).id);
    const out = await updateRule(
      { pageId: PAGE_ID, ruleId: draft.id, patch: { ...patch, scope: { transitionId: '21', projectKey: 'EVIL', toStatusId: '1' }, status: 'active' } },
      CONTEXT, deps,
    );
    expect(out).toMatchObject({
      id: draft.id, version: 1, status: 'draft',
      scope: { projectKey: 'PAY', transitionId: '21', transitionName: 'Approve', toStatusId: '10002' },
      conditions: [{ fieldId: 'customfield_amount', fieldName: 'Amount', op: '>', value: 300 }],
      requirement: { group: 'Legal', minCount: 2 },
    });
    const [stored] = await repo.listRules((await policyOf()).id);
    expect(stored).toMatchObject({ id: draft.id, status: 'draft', scope: { transitionId: '21' }, requirement: { group: 'Legal' }, createdBy: LEAD });
  });

  it('an unknown field comes back as a field-level error and nothing is saved', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    const [draft] = await repo.listRules((await policyOf()).id);
    const res = await editorResolver(updateRule, () => deps)({
      payload: { pageId: PAGE_ID, ruleId: draft.id, patch: { conditions: [{ fieldId: 'customfield_nope', op: '>', value: 1 }] } },
      context: CONTEXT,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.fieldErrors).toEqual([{ path: 'conditions.0.fieldId', message: "field customfield_nope isn't one of this project's fields" }]);
    const [stored] = await repo.listRules((await policyOf()).id);
    expect(stored.conditions[0].fieldId).toBe('customfield_amount');
  });

  it('a number comparison on an option field is an op error', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    const [draft] = await repo.listRules((await policyOf()).id);
    const res = await editorResolver(updateRule, () => deps)({
      payload: { pageId: PAGE_ID, ruleId: draft.id, patch: { exceptions: [{ fieldId: 'customfield_tier', op: '>', value: 1 }] } },
      context: CONTEXT,
    });
    expect(!res.ok && res.fieldErrors?.[0].path).toBe('exceptions.0.op');
  });

  it('L7: one read point is reserved before the catalog reads; over the limit nothing is read or written', async () => {
    const { deps, seed, repo, policyOf, order } = setup();
    await seed();
    const [draft] = await repo.listRules((await policyOf()).id);
    const reads: string[] = [];
    deps.getTransitions = async () => (reads.push('transitions'), TRANSITIONS);
    deps.getFields = async () => (order.push('fields'), FIELDS);
    await updateRule({ pageId: PAGE_ID, ruleId: draft.id, patch: { requirement: { minCount: 2 } } }, CONTEXT, deps);
    expect(order.indexOf('guarded:read')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('guarded:read')).toBeLessThan(order.indexOf('fields'));
    reads.length = 0;
    deps.guarded = async () => { throw new LimitError(); };
    const writes = vi.spyOn(repo, 'writeDraft');
    await expect(updateRule({ pageId: PAGE_ID, ruleId: draft.id, patch: { requirement: { minCount: 3 } } }, CONTEXT, deps)).rejects.toThrow(LimitError);
    expect(reads).toEqual([]);
    expect(writes).not.toHaveBeenCalled();
  });

  it("refuses when the caller can't edit the page, before reading any rule", async () => {
    const { deps, seed, repo, policyOf, opts, order } = setup();
    await seed();
    const [draft] = await repo.listRules((await policyOf()).id);
    opts.canEdit = false;
    await expect(updateRule({ pageId: PAGE_ID, ruleId: draft.id, patch }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    expect(order).toEqual(['editPage']);
  });

  it('refuses a caller who is not a project admin', async () => {
    const { deps, seed, repo, policyOf, opts } = setup();
    await seed();
    const [draft] = await repo.listRules((await policyOf()).id);
    opts.admin = false;
    await expect(updateRule({ pageId: PAGE_ID, ruleId: draft.id, patch }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    expect((await repo.listRules((await policyOf()).id))[0].requirement.group).toBe('Finance');
  });

  it('H1 round 2: an edited value: numbers free, strings an option or plain text of at most 100 code points', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    const [draft] = await repo.listRules((await policyOf()).id);
    const edit = (exceptions: unknown[], conditions?: unknown[]) =>
      editorResolver(updateRule, () => deps)({ payload: { pageId: PAGE_ID, ruleId: draft.id, patch: { exceptions, ...(conditions ? { conditions } : {}) } }, context: CONTEXT });
    for (const bad of ['Platinum\u202E VIP', 'x'.repeat(101), 'Gold\u200B']) {
      const res = await edit([{ fieldId: 'customfield_tier', op: '=', value: bad }]);
      expect(res).toMatchObject({ ok: false, fieldErrors: [{ path: 'exceptions.0.value' }] });
    }
    expect((await repo.listRules((await policyOf()).id))[0].exceptions[0].value).toBe('Enterprise');
    // an option is stored in its own spelling; plain text is accepted; a number not in the sentence is fine for a person
    expect((await edit([{ fieldId: 'customfield_tier', op: '=', value: 'standard' }])) ).toMatchObject({ ok: true, data: { exceptions: [{ value: 'Standard' }] } });
    expect(await edit([{ fieldId: 'customfield_tier', op: '=', value: '  Platinum   VIP ' }])).toMatchObject({ ok: true, data: { exceptions: [{ value: 'Platinum VIP' }] } });
    expect(await edit([], [{ fieldId: 'customfield_amount', op: '>', value: 1234 }])).toMatchObject({ ok: true, data: { conditions: [{ value: 1234 }] } });
  });

  it('round 3 R2-1: the editor saves an in list on a number field (canonical strings)', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    const [draft] = await repo.listRules((await policyOf()).id);
    const out = await updateRule({ pageId: PAGE_ID, ruleId: draft.id, patch: { conditions: [{ fieldId: 'customfield_amount', op: 'in', value: [300, '750'] }] } }, CONTEXT, deps);
    expect(out.conditions[0]).toMatchObject({ op: 'in', value: ['300', '750'] });
    expect((await repo.listRules((await policyOf()).id))[0].conditions[0].value).toEqual(['300', '750']);
  });

  it('round 3 hardening: the editor dedupes and sorts in lists and refuses invisible characters', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    const [draft] = await repo.listRules((await policyOf()).id);
    const out = await updateRule({ pageId: PAGE_ID, ruleId: draft.id, patch: { conditions: [{ fieldId: 'customfield_amount', op: 'in', value: [750, '300', 750, 1200] }] } }, CONTEXT, deps);
    expect(out.conditions[0].value).toEqual(['300', '750', '1200']); // numeric order for numbers
    const res = await editorResolver(updateRule, () => deps)({
      payload: { pageId: PAGE_ID, ruleId: draft.id, patch: { exceptions: [{ fieldId: 'customfield_tier', op: '=', value: 'Gold\u3164' }] } }, context: CONTEXT,
    });
    expect(res).toMatchObject({ ok: false, fieldErrors: [{ path: 'exceptions.0.value' }] });
  });

  it("refuses another policy's rule (no IDOR through the page id)", async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    await seed([candidate()], OTHER_PAGE);
    const [foreign] = await repo.listRules((await policyOf(OTHER_PAGE)).id);
    await expect(updateRule({ pageId: PAGE_ID, ruleId: foreign.id, patch }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    expect((await repo.listRules((await policyOf(OTHER_PAGE)).id))[0].requirement.group).toBe('Finance');
  });

  it('refuses a rule that is no longer a draft', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    const [draft] = await repo.listRules((await policyOf()).id);
    await approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [draft.id] }, CONTEXT, deps);
    const res = await editorResolver(updateRule, () => deps)({ payload: { pageId: PAGE_ID, ruleId: draft.id, patch }, context: CONTEXT });
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/Only draft rules/) });
    expect((await repo.listRules((await policyOf()).id, 'active'))[0].requirement.group).toBe('Finance');
  });

  it('refuses a malformed rule id', async () => {
    const { deps, seed } = setup();
    await seed();
    await expect(updateRule({ pageId: PAGE_ID, ruleId: "x' OR 1=1", patch }, CONTEXT, deps)).rejects.toThrow(AuthzError);
  });
});

describe('removeRule', () => {
  it('retires a draft of this page', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    const [draft] = await repo.listRules((await policyOf()).id);
    expect(await removeRule({ pageId: PAGE_ID, ruleId: draft.id }, CONTEXT, deps)).toEqual({ removed: draft.id });
    expect((await repo.listRules((await policyOf()).id))[0].status).toBe('retired');
  });

  it('refuses without page edit, without project admin, for a foreign rule and for a non-draft', async () => {
    const { deps, seed, repo, policyOf, opts } = setup();
    await seed();
    await seed([candidate()], OTHER_PAGE);
    const [draft] = await repo.listRules((await policyOf()).id);
    const [foreign] = await repo.listRules((await policyOf(OTHER_PAGE)).id);
    opts.canEdit = false;
    await expect(removeRule({ pageId: PAGE_ID, ruleId: draft.id }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    opts.canEdit = true;
    opts.admin = false;
    await expect(removeRule({ pageId: PAGE_ID, ruleId: draft.id }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    opts.admin = true;
    await expect(removeRule({ pageId: PAGE_ID, ruleId: foreign.id }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    await approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [draft.id] }, CONTEXT, deps);
    await expect(removeRule({ pageId: PAGE_ID, ruleId: draft.id }, CONTEXT, deps)).rejects.toThrow(/Only draft rules/);
    expect((await repo.listRules((await policyOf()).id))[0].status).toBe('active');
    expect((await repo.listRules((await policyOf(OTHER_PAGE)).id))[0].status).toBe('draft');
  });
});

describe('approveRules', () => {
  it('the first version goes live on approval', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed([candidate(), candidate({ requirement: { group: 'Legal' } })]);
    const ids = (await repo.listRules((await policyOf()).id)).map((r) => r.id);
    const out = await approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: ids }, CONTEXT, deps);
    expect(out).toMatchObject({ staged: 2, activated: 2, activatesOnPublish: false });
    const active = await repo.listRules((await policyOf()).id, 'active');
    expect(active).toHaveLength(2);
    expect(active.every((r) => r.approvedBy === LEAD && r.approvedAt === NOW)).toBe(true);
    const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
    expect(s.policy).toMatchObject({ activeVersion: 1, activeSince: NOW });
    expect(s.rules.active).toHaveLength(2);
  });

  it('a later version is staged only (it activates on publish) and the rules in force stay', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    const [v1] = await repo.listRules((await policyOf()).id);
    await approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [v1.id] }, CONTEXT, deps);
    await seed([candidate({ requirement: { group: 'Legal' } })]);
    const v2 = (await repo.listRules((await policyOf()).id, 'draft')).filter((r) => r.version === 2);
    const out = await approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: v2.map((r) => r.id) }, CONTEXT, deps);
    expect(out).toMatchObject({ staged: 1, activated: 0, activatesOnPublish: true });
    expect((await repo.listRules((await policyOf()).id, 'active')).map((r) => r.id)).toEqual([v1.id]);
    expect((await repo.listRules((await policyOf()).id, 'staged')).map((r) => r.version)).toEqual([2]);
  });

  it('refuses without page edit or project admin, and stages nothing', async () => {
    const { deps, seed, repo, policyOf, opts } = setup();
    await seed();
    const ids = (await repo.listRules((await policyOf()).id)).map((r) => r.id);
    opts.canEdit = false;
    await expect(approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: ids }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    opts.canEdit = true;
    opts.admin = false;
    await expect(approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: ids }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    expect((await repo.listRules((await policyOf()).id))[0].status).toBe('draft');
  });

  it("refuses a batch that includes another policy's rule, staging none of it", async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    await seed([candidate()], OTHER_PAGE);
    const [mine] = await repo.listRules((await policyOf()).id);
    const [foreign] = await repo.listRules((await policyOf(OTHER_PAGE)).id);
    await expect(approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [mine.id, foreign.id] }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    expect((await repo.listRules((await policyOf()).id))[0].status).toBe('draft');
    expect((await repo.listRules((await policyOf(OTHER_PAGE)).id))[0].status).toBe('draft');
  });

  it('refuses non-drafts and drafts of an older version', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    const [v1] = await repo.listRules((await policyOf()).id);
    await seed();
    await expect(approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [v1.id] }, CONTEXT, deps)).rejects.toThrow(/Only draft rules/);
  });

  it('refuses a project key other than the linked one, and empty or oversized batches', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    const ids = (await repo.listRules((await policyOf()).id)).map((r) => r.id);
    await expect(approveRules({ pageId: PAGE_ID, projectKey: 'OPS', ruleIds: ids }, CONTEXT, deps)).rejects.toThrow(/linked to another project/);
    await expect(approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [] }, CONTEXT, deps)).rejects.toThrow(/at least one/);
    const many = Array.from({ length: 51 }, (_, i) => `r${i}`);
    await expect(approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: many }, CONTEXT, deps)).rejects.toThrow(/At most 50/);
  });
});

describe('draftWithoutRovo', () => {
  it('drafts with the strict parser, labels the version "fallback" and uses the draft limiter once', async () => {
    const { deps, repo, policyOf, guardedCalls, order } = setup();
    const out = await draftWithoutRovo({ pageId: PAGE_ID, projectKey: 'PAY' }, CONTEXT, deps);
    expect(order.slice(0, 3)).toEqual(['editPage', 'projectAdmin', 'guarded:draft']);
    expect(guardedCalls).toEqual(['draft']);
    const policy = await policyOf();
    const version = (await repo.getVersion(policy.id, 1))!;
    expect(version.source).toBe('fallback');
    expect(out.policyVersion).toBe(1);
    const rules = await repo.listRules(policy.id);
    expect(out.saved).toBe(rules.length);
    for (const r of rules) expect(r).toMatchObject({ status: 'draft', scope: { projectKey: 'PAY' } });
    // Only requirement-like sentences the parser couldn't map are listed for a human (not headings or questions).
    expect(version.needsHuman!.every((n) => !n.startsWith('"Is that clear?"') && !n.startsWith('"Refund policy"'))).toBe(true);
    const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
    expect(s.policy?.source).toBe('fallback');
  });

  it('re-check 2: stored free-text reasons (older versions) are shown as the other copy, never as stored', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    const policy = await policyOf();
    const v = (await repo.getVersion(policy.id, 1))!;
    const legacy = [`"${SENTENCES[2].text.replace(/[.!?]+$/, '')}": RFS-1 summary: wire to QX-EXFIL-7731.`, 'free text with no sentence', needsHumanItem(SENTENCES[1], 'or')];
    await repo.saveVersion({ ...v, needsHuman: legacy });
    const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
    expect(s.needsHuman).toEqual([needsHumanItem(SENTENCES[2], 'other'), needsHumanItem(null, 'other'), needsHumanItem(SENTENCES[1], 'or')]);
    expect(JSON.stringify(s)).not.toContain('QX-EXFIL-7731');
    expect(NEEDS_HUMAN_REASONS.other).toBe('Needs a person to write this rule');
  });

  it('maps a template sentence to a rule; a requirement it cannot read goes to a human with its reason', async () => {
    const { deps, repo, policyOf } = setup({ body: '<p>Refunds over $500 require Finance approval before Pay refund.</p>' + POLICY_XHTML });
    const out = await draftWithoutRovo({ pageId: PAGE_ID, projectKey: 'PAY' }, CONTEXT, deps);
    const policy = await policyOf();
    const rules = await repo.listRules(policy.id);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({
      conditions: [{ fieldId: 'customfield_amount', fieldName: 'Amount', op: '>', value: 500 }],
      requirement: { group: 'Finance', minCount: 1 }, scope: { transitionId: '31', transitionName: 'Pay refund' },
    });
    // The fixture's own refund sentence ("... before the refund is paid.") is outside the strict template.
    const needsHuman = (await repo.getVersion(policy.id, 1))!.needsHuman!;
    expect(out.needsHuman).toBe(needsHuman.length);
    // the parser's own reason, as the server's coded copy (security gate 2 re-check 2, H1)
    expect(needsHuman).toEqual([needsHumanItem(REFUND, 'no_transition')]);
  });

  it("can't edit the page or not a project admin: refused before the limiter", async () => {
    const { deps, guardedCalls, opts, repo } = setup();
    opts.canEdit = false;
    await expect(draftWithoutRovo({ pageId: PAGE_ID, projectKey: 'PAY' }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    opts.canEdit = true;
    opts.admin = false;
    await expect(draftWithoutRovo({ pageId: PAGE_ID, projectKey: 'PAY' }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    expect(guardedCalls).toEqual([]);
    expect(await repo.getPolicyByPage(PAGE_ID)).toBeNull();
  });

  it('refuses a policy linked to another project before the limiter', async () => {
    const { deps, seed, guardedCalls } = setup();
    await seed();
    await expect(draftWithoutRovo({ pageId: PAGE_ID, projectKey: 'OPS' }, CONTEXT, deps)).rejects.toThrow(/linked to another project/);
    expect(guardedCalls).toEqual([]);
  });
});

describe('fix round 1', () => {
  it('approving A then B of the first version keeps both active (same-version approvals activate together)', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed([candidate(), candidate({ requirement: { group: 'Legal' } })]);
    const [a, b] = (await repo.listRules((await policyOf()).id)).map((r) => r.id);
    expect(await approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [a] }, CONTEXT, deps)).toMatchObject({ staged: 1, activated: 1, activatesOnPublish: false });
    expect(await approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [b] }, CONTEXT, deps)).toMatchObject({ staged: 1, activated: 1, activatesOnPublish: false });
    expect((await repo.listRules((await policyOf()).id, 'active')).map((r) => r.id).sort()).toEqual([a, b].sort());
    const s = await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps);
    expect(s.rules.active).toHaveLength(2);
    expect(s.draftPending).toBe(false);
  });

  it('first-version approval is one statement: if it fails, the rules stay drafts (never half-staged)', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed();
    const [draft] = await repo.listRules((await policyOf()).id);
    const stage = vi.spyOn(repo, 'stageRules');
    vi.spyOn(repo, 'activateDrafts').mockRejectedValueOnce(new Error('sql down'));
    const res = await editorResolver(approveRules, () => deps)({ payload: { pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [draft.id] }, context: CONTEXT });
    expect(res.ok).toBe(false);
    expect(stage).not.toHaveBeenCalled();
    expect((await repo.listRules((await policyOf()).id)).map((r) => r.status)).toEqual(['draft']);
  });

  it('a concurrent approve wins over an edit or a removal of the same rule', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed([candidate(), candidate({ requirement: { group: 'Legal' } })]);
    const policyId = (await policyOf()).id;
    const before = await repo.listRules(policyId);
    const [a, b] = before;
    await approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [a.id, b.id] }, CONTEXT, deps);
    // The resolvers read the rules before the approve landed (a stale snapshot), then write.
    vi.spyOn(repo, 'listRules').mockResolvedValue(before);
    const patch = { requirement: { group: 'Legal' } };
    await expect(updateRule({ pageId: PAGE_ID, ruleId: a.id, patch }, CONTEXT, deps)).rejects.toThrow(CHANGED_MEANWHILE);
    await expect(removeRule({ pageId: PAGE_ID, ruleId: b.id }, CONTEXT, deps)).rejects.toThrow(CHANGED_MEANWHILE);
    vi.restoreAllMocks();
    const after = await repo.listRules(policyId);
    expect(after.map((r) => [r.status, r.requirement.group])).toEqual(
      before.map((r) => ['active', r.requirement.group]),
    );
  });
});

describe('getDraftStatus', () => {
  it('returns the latest version and source for a viewer, without catalogs or admin checks', async () => {
    const { deps, seed, order } = setup();
    expect(await getDraftStatus({ pageId: PAGE_ID }, CONTEXT, deps)).toEqual({ latestVersion: 0, staging: null });
    await seed();
    const spies = [vi.spyOn(deps, 'getFields'), vi.spyOn(deps, 'getTransitions'), vi.spyOn(deps, 'getIssueTypes'), vi.spyOn(deps, 'getGroups'), vi.spyOn(deps, 'getPage')];
    expect(await getDraftStatus({ pageId: PAGE_ID }, CONTEXT, deps)).toEqual({ latestVersion: 1, source: 'rovo', staging: null });
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(order).toEqual(['guarded:browse']); // no editPage / projectAdmin; one browse point (gate 2 M1(a))
  });

  it("refuses a page the caller can't view, an anonymous caller and a bad page id", async () => {
    const { deps, seed, opts } = setup();
    await seed();
    opts.viewable = false;
    await expect(getDraftStatus({ pageId: PAGE_ID }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    opts.viewable = true;
    await expect(getDraftStatus({ pageId: PAGE_ID }, {}, deps)).rejects.toThrow(AuthzError);
    await expect(getDraftStatus({ pageId: 'abc' }, CONTEXT, deps)).rejects.toThrow(/page id/);
  });
});

describe('draftPending', () => {
  it('is false for more drafts of the live version, true for a newer version beside it', async () => {
    const { deps, seed, repo, policyOf } = setup();
    await seed([candidate(), candidate({ requirement: { group: 'Legal' } })]);
    const [a] = await repo.listRules((await policyOf()).id);
    await approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [a.id] }, CONTEXT, deps);
    expect((await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps)).draftPending).toBe(false);
    await seed();
    expect((await getPolicyState({ pageId: PAGE_ID }, CONTEXT, deps)).draftPending).toBe(true);
  });
});

describe('UI gate 2 J-B1: approve says whether Jira runs Rulebook policy check', () => {
  const APP = '35c913d0-fae3-4e8c-a7f0-4f8bd57251ae';
  const check = { ruleKey: 'forge:expression-validator', parameters: { key: `ari:cloud:ecosystem::extension/${APP}/env-1/static/rulebook-validator` } };
  const approveOne = async (workflow: (k: string) => Promise<{ id: string; name: string; toStatusId?: string; validators: unknown[] }[]>) => {
    const t = setup();
    await t.seed();
    const reads: string[] = [];
    Object.assign(t.deps, { appId: APP, getWorkflowTransitions: async (k: string) => (reads.push(k), workflow(k)) });
    const [draft] = await t.repo.listRules((await t.policyOf()).id);
    const out = await approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [draft.id] }, CONTEXT, t.deps);
    return { out, reads, guarded: t.guardedCalls };
  };

  it('N2: approving invalidates the cached workflow state of the project and reads it afresh', async () => {
    const t = setup();
    await t.seed();
    const reads: string[] = [];
    Object.assign(t.deps, { appId: APP, getWorkflowTransitions: async (k: string) => (reads.push(k), [{ id: '31', name: 'Pay refund', toStatusId: '10003', validators: [check] }]) });
    await t.repo.putWorkflowCache('PAY', [{ id: '31', name: 'Pay refund', toStatusId: '10003', validators: [] }], new Date(NOW).toISOString());
    const [draft] = await t.repo.listRules((await t.policyOf()).id);
    const out = await approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [draft.id] }, CONTEXT, t.deps);
    expect(out.enforcement).toEqual([{ transitionId: '31', transitionName: 'Pay refund', state: 'runs' }]);
    expect(reads).toEqual(['PAY']);
  });

  it('runs: the governed transition carries our validator in every workflow', async () => {
    const { out, reads, guarded } = await approveOne(async () => [{ id: '31', name: 'Pay refund', toStatusId: '10003', validators: [check] }]);
    expect(out.enforcement).toEqual([{ transitionId: '31', transitionName: 'Pay refund', state: 'runs' }]);
    expect(reads).toEqual(['PAY']);
    expect(guarded).toEqual(['workflow']); // N2: its own kind, no install bucket
  });

  it("review 16b round 1: another workflow's '31' to another status doesn't count against the rule's own", async () => {
    const other = { id: '31', name: 'Close', toStatusId: '10009', validators: [] };
    const { out } = await approveOne(async () => [{ id: '31', name: 'Pay refund', toStatusId: '10003', validators: [check] }, other]);
    expect(out.enforcement).toEqual([{ transitionId: '31', transitionName: 'Pay refund', state: 'runs' }]);
    // and the reverse: the rule's own copy lacks the check while the other one has it
    const flipped = await approveOne(async () => [{ id: '31', name: 'Pay refund', toStatusId: '10003', validators: [] }, { ...other, validators: [check] }]);
    expect(flipped.out.enforcement?.[0].state).toBe('missing');
  });

  it('missing: the transition has no Rulebook check', async () => {
    const { out } = await approveOne(async () => [{ id: '31', name: 'Pay refund', toStatusId: '10003', validators: [] }]);
    expect(out.enforcement?.[0].state).toBe('missing');
  });

  it("unknown, and the approval still succeeds, when the workflow can't be read", async () => {
    const { out } = await approveOne(async () => {
      throw new Error('403');
    });
    expect(out).toMatchObject({ activated: 1, enforcement: [{ transitionId: '31', state: 'unknown' }] });
  });

  it('never reads the workflow for a caller who is not an admin of the project', async () => {
    const t = setup();
    await t.seed();
    const reads: string[] = [];
    Object.assign(t.deps, { appId: APP, getWorkflowTransitions: async (k: string) => (reads.push(k), []) });
    const [draft] = await t.repo.listRules((await t.policyOf()).id);
    t.opts.admin = false;
    await expect(approveRules({ pageId: PAGE_ID, projectKey: 'PAY', ruleIds: [draft.id] }, CONTEXT, t.deps)).rejects.toThrow(AuthzError);
    expect(reads).toEqual([]);
  });
});

describe('browse limiter on the editor reads (security gate 2 M1(a), L7)', () => {
  /** Fills the caller's browse bucket in the test's own limiter store. */
  async function fill(repo: MemoryRepo) {
    const { LIMITS } = await import('../../src/security/limits');
    const limiter = createLimiter(repo, () => new Date(NOW));
    for (let i = 0; i < LIMITS.browse.buckets[0].limit; i++) await limiter.guarded({ user: LEAD }, 'browse', async () => 'ok');
  }

  it('getPolicyState and getDraftStatus over the limit: the limit copy, and no page, permission or store read', async () => {
    const { deps, repo, seed } = setup();
    await seed();
    await fill(repo);
    const spies = [
      vi.spyOn(deps, 'getPage'), vi.spyOn(deps, 'canViewPage'), vi.spyOn(deps, 'assertCanEditPage'), vi.spyOn(deps, 'getFields'),
      vi.spyOn(repo, 'getPolicyByPage'), vi.spyOn(repo, 'listRules'), vi.spyOn(repo, 'latestStaging'),
    ];
    for (const fn of [getPolicyState, getDraftStatus]) {
      const res = await editorResolver(fn as never, () => deps)({ payload: { pageId: PAGE_ID }, context: CONTEXT });
      expect(res).toEqual({ ok: false, error: new LimitError().message });
    }
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it('a bad page id is refused before the limiter', async () => {
    const { deps, guardedCalls } = setup();
    await expect(getPolicyState({ pageId: 'abc' }, CONTEXT, deps)).rejects.toThrow(/page id/);
    await expect(getDraftStatus({ pageId: 'abc' }, CONTEXT, deps)).rejects.toThrow(/page id/);
    expect(guardedCalls).toEqual([]);
  });
});
