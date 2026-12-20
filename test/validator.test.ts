import { describe, expect, it } from 'vitest';
import type { Rule } from '../src/domain/rules';
import { describeConditions, evaluateRule } from '../src/domain/evaluate';
import { HOST_PREFIX, NOT_CHECKED_INTERNAL, NOT_CHECKED_INVALID, NOT_CHECKED_PLATFORM, NOT_CHECKED_STORE, requirementWords } from '../src/domain/ruleWords';
import { splitSentences } from '../src/domain/sentences';
import type { JiraIssue } from '../src/platform/jira';
import type { JsmApprovals } from '../src/platform/jsm';
import { PlatformError } from '../src/platform/http';
import { MemoryRepo } from '../src/store/memoryRepo';
import { createSchemaSetup } from '../src/store/schema';
import type { Policy, StoredDecision } from '../src/store/repo';
import { HIDDEN_POLICY, askApproverTail, STORE_RETRY_MESSAGE, validateTransition, type ValidatorDeps, type ValidatorPayload } from '../src/validator/governedTransition';
import { AMOUNT_RULE, POLICY_XHTML } from './fixtures/policies';

const NOW = '2026-07-10T12:00:00.000Z';
const DANA = 'acc-dana';
const REQUESTER = 'acc-requester';

const SENTENCES = splitSentences(POLICY_XHTML);
const SENTENCE = SENTENCES[1]; // "Refunds above $500 require Finance approval ..."
const POLICY: Policy = {
  id: AMOUNT_RULE.policyId, pageId: '98304', spaceKey: 'OPS', title: 'Refund policy', currentVersion: 3,
  ownerAccountId: 'acc-owner', createdAt: '2026-07-01T00:00:00.000Z',
};
const VERSION = 3;
const RULE: Rule = { ...AMOUNT_RULE, version: VERSION, status: 'active', sentenceIds: [SENTENCE.id] };
const SECTION = SENTENCES.findIndex((s) => s.id === SENTENCE.id) + 1;

const head = `${HOST_PREFIX} ${POLICY.title} v${VERSION} §${SECTION}`;
/** The plain next step that ends a block refusal: who can approve (Jira shows validator messages as plain text: no path, no link). */
const link = (r: Rule) => ` ${askApproverTail(r)}`;
const blockMessage = (r: Rule) =>
  `${head} requires ${requirementWords(r)} when ${describeConditions(r)}. ` +
  `No ${r.requirement.group} approval before ${r.scope.transitionName}.${link(r)}`;
const indeterminateMessage = (fieldName: string) =>
  `${head} can't be checked because ${fieldName} is empty. Fill it in and retry.`;
const unreadableMessage = (fieldName: string) =>
  `${head} can't be checked because ${fieldName} has a value Rulebook can't read. Set ${fieldName} on the issue, then retry.`;
const adminMessage = (reason: string) => `${head} can't be checked: ${reason}. Ask a Jira admin.`;
const retryMessage = `${head} can't be checked right now. Retry in a minute.`;

const issue = (fields: Record<string, unknown> = {}): JiraIssue => ({
  id: '1',
  key: 'PAY-1',
  fields: {
    project: { key: 'PAY' },
    issuetype: { name: 'Refund' },
    customfield_amount: 750,
    customfield_tier: { value: 'Standard', id: '10020', self: 'https://x/option/10020' },
    customfield_10010: { requestType: { id: '5', name: 'Refund Request' } },
    reporter: { accountId: REQUESTER, displayName: 'Rae' },
    creator: { accountId: REQUESTER },
    description: 'secret customer details',
    ...fields,
  },
});

const payload = (over: Partial<ValidatorPayload> = {}): ValidatorPayload => ({
  issue: { id: '1', key: 'PAY-1' },
  transition: { id: 31, from: { id: '10002' }, to: { id: '10003' } },
  user: { accountId: 'acc-payer' },
  modifiedFields: {},
  ...over,
});

const approved: JsmApprovals = {
  present: true,
  entries: [{ accountId: DANA, displayName: 'Dana', decision: 'approved', at: '2026-07-10T09:30:00.000Z' }],
};
const none: JsmApprovals = { present: false, entries: [] };

/** Mimics Jira's `?fields=`: only the requested fields that exist on the issue come back. */
function pick(i: JiraIssue, fields?: string[]): JiraIssue {
  const c = structuredClone(i);
  if (!fields) return c;
  return { ...c, fields: Object.fromEntries(fields.filter((f) => f in c.fields).map((f) => [f, c.fields[f]])) };
}

async function setup(opts: { rules?: Rule[]; issue?: JiraIssue; jsm?: JsmApprovals; deps?: Partial<ValidatorDeps> } = {}) {
  const repo = new MemoryRepo();
  await repo.upsertPolicy(POLICY);
  await repo.saveVersion({ id: 'pv3', policyId: POLICY.id, version: VERSION, pageVersion: 7, sentences: SENTENCES, publishedAt: NOW });
  await repo.saveRules(opts.rules ?? [RULE]);
  const deps: ValidatorDeps = {
    repo,
    getIssue: async (_key, fields) => pick(opts.issue ?? issue(), fields),
    getTransitionsHistory: async () => [],
    getApprovals: async () => opts.jsm ?? none,
    getUserGroups: async (id) => (id === DANA ? ['Finance'] : []),
    getRequestTypeFieldId: async () => 'customfield_10010',
    canUserViewPage: async () => true,
    now: () => new Date(NOW),
    ...opts.deps,
  };
  return { repo, deps, decisions: () => repo.listDecisions() as Promise<StoredDecision[]> };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('validator on the governed transition', () => {
  it('refuses with the quoted rule message', async () => {
    const { deps, decisions } = await setup();
    const out = await validateTransition(payload(), deps);
    expect(out).toEqual({ result: false, errorMessage: blockMessage(RULE) });
    const [d] = await decisions();
    expect(d).toMatchObject({
      issueKey: 'PAY-1', policyId: POLICY.id, ruleId: RULE.id, ruleVersion: VERSION, policyVersion: VERSION,
      result: 'block', actorAccountId: 'acc-payer', at: NOW,
    });
  });

  it('passes and logs pass', async () => {
    const { deps, decisions } = await setup({ jsm: approved });
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    const ds = await decisions();
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ result: 'pass', ruleId: RULE.id, issueKey: 'PAY-1' });
  });

  it('fails open and logs not_checked when evaluator throws', async () => {
    class EvaluatorBoom extends Error {}
    const { deps, decisions } = await setup({
      deps: { evaluate: () => { throw new EvaluatorBoom('secret detail'); } },
    });
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    const ds = await decisions();
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ result: 'not_checked', reason: NOT_CHECKED_INTERNAL, ruleId: RULE.id });
    expect(JSON.stringify(ds[0])).not.toContain('secret detail');
  });

  it('fails open when rule field missing in project', async () => {
    const i = issue();
    delete i.fields.customfield_amount;
    const { deps, decisions } = await setup({ issue: i });
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    const ds = await decisions();
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ result: 'not_checked', reason: 'Field Refund amount was not found on this issue.' });
  });

  it('ignores issues outside rule scope', async () => {
    let issueCalls = 0;
    const counting: Partial<ValidatorDeps> = { getIssue: async (_k, f) => { issueCalls++; return pick(issue(), f); } };
    const a = await setup({ deps: counting });
    expect(await validateTransition(payload({ issue: { id: '9', key: 'OPS-1' } }), a.deps)).toEqual({ result: true });
    // Other destination status.
    expect(await validateTransition(payload({ transition: { id: 41, to: { id: '10004' } } }), a.deps)).toEqual({ result: true });
    // Same destination, different transition id.
    expect(await validateTransition(payload({ transition: { id: 41, to: { id: '10003' } } }), a.deps)).toEqual({ result: true });
    expect(await a.decisions()).toEqual([]);
    expect(issueCalls).toBe(0); // scope is decided from the store and the payload before any Jira call
  });

  it('matches on the destination status when the payload has no transition id (the real Forge payload)', async () => {
    const { deps } = await setup();
    const out = await validateTransition(payload({ transition: { from: { id: '10002' }, to: { id: '10003' } } }), deps);
    expect(out).toEqual({ result: false, errorMessage: blockMessage(RULE) });
  });

  it("a payload without a destination status fails open with Couldn't match the transition, only when the project has rules", async () => {
    const a = await setup();
    expect(await validateTransition(payload({ transition: { from: { id: '10002' } } }), a.deps)).toEqual({ result: true });
    const ds = await a.decisions();
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ result: 'not_checked', reason: "Couldn't match the transition.", issueKey: 'PAY-1' });
    const b = await setup();
    expect(await validateTransition(payload({ issue: { key: 'OPS-1' }, transition: {} }), b.deps)).toEqual({ result: true });
    expect(await b.decisions()).toEqual([]);
  });

  it("refuses with the can't-check message and logs indeterminate when a condition field is empty", async () => {
    const { deps, decisions } = await setup({ issue: issue({ customfield_amount: null }) });
    const out = await validateTransition(payload(), deps);
    expect(out).toEqual({ result: false, errorMessage: indeterminateMessage(RULE.conditions[0].fieldName) });
    const ds = await decisions();
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ result: 'indeterminate', ruleId: RULE.id });
  });

  it('modifiedFields override issue fields', async () => {
    // Stored amount is below the threshold (rule not applicable); the transition screen raises it above.
    const { deps, decisions } = await setup({ issue: issue({ customfield_amount: 100 }) });
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    expect(await decisions()).toEqual([]); // not_applicable is not logged
    const out = await validateTransition(payload({ modifiedFields: { customfield_amount: 900 } }), deps);
    expect(out).toEqual({ result: false, errorMessage: blockMessage(RULE) });
    expect((await decisions())[0].evidence.fieldValues).toMatchObject({ customfield_amount: 900 });
  });

  it('multiple blocking rules give the first message with (and N more) before the link', async () => {
    const r2: Rule = { ...RULE, id: 'rule-refund-legal', requirement: { ...RULE.requirement, group: 'Legal' } };
    const r3: Rule = { ...RULE, id: 'rule-refund-risk', requirement: { ...RULE.requirement, group: 'Risk' } };
    const { deps, decisions } = await setup({ rules: [RULE, r2, r3], jsm: none });
    const out = await validateTransition(payload(), deps);
    expect(out).toEqual({ result: false, errorMessage: blockMessage(RULE).replace(link(RULE), ` (and 2 more)${link(RULE)}`) });
    expect((await decisions()).filter((d) => d.result === 'block')).toHaveLength(3);
  });

  it('issue type scope mismatch is ignored; a case-insensitive match is enforced', async () => {
    const bug: Rule = { ...RULE, scope: { ...RULE.scope, issueTypeOrRequestType: 'Bug' } };
    const a = await setup({ rules: [bug] });
    expect(await validateTransition(payload(), a.deps)).toEqual({ result: true });
    expect(await a.decisions()).toEqual([]);
    const refund: Rule = { ...RULE, scope: { ...RULE.scope, issueTypeOrRequestType: 'refund' } };
    const b = await setup({ rules: [refund] });
    expect((await validateTransition(payload(), b.deps)).result).toBe(false);
    const viaRequestType: Rule = { ...RULE, scope: { ...RULE.scope, issueTypeOrRequestType: 'Refund request' } };
    const c = await setup({ rules: [viaRequestType] });
    expect((await validateTransition(payload(), c.deps)).result).toBe(false);
  });

  it('a logging failure never changes the result: a block is still refused, a pass still passes', async () => {
    const { deps, repo } = await setup();
    repo.logDecision = async () => { throw new Error('db down'); };
    expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: blockMessage(RULE) });
    const b = await setup({ jsm: approved });
    b.repo.logDecision = async () => { throw new Error('db down'); };
    expect(await validateTransition(payload(), b.deps)).toEqual({ result: true });
  });

  it('a hanging decision write still returns the refusal, within the log budget', async () => {
    const { deps, repo } = await setup({ deps: { logTimeoutMs: 20, timeoutMs: 20 } });
    repo.logDecision = () => new Promise(() => {});
    const t = Date.now();
    expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: blockMessage(RULE) });
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('a failing policy read for the message still refuses (hidden title, no section)', async () => {
    const { deps, repo } = await setup();
    repo.getPolicy = async () => { throw new Error('db down'); };
    repo.getVersion = async () => { throw new Error('db down'); };
    const out = await validateTransition(payload(), deps);
    expect(out.result).toBe(false);
    expect(out.errorMessage).toMatch(new RegExp(`^${HOST_PREFIX} ${HIDDEN_POLICY} v${VERSION} §\\? requires 1 Finance approval`));
  });

  it('decision evidence contains only the used field values', async () => {
    const { deps, decisions } = await setup({ jsm: approved });
    await validateTransition(payload(), deps);
    const [d] = await decisions();
    expect(Object.keys(d.evidence.fieldValues ?? {}).sort()).toEqual(['customfield_amount', 'customfield_tier']);
    expect(d.evidence.fieldValues).toEqual({ customfield_amount: 750, customfield_tier: 'Standard' });
    expect(d.evidence.approverAccountIds).toEqual([DANA]);
    expect(d.evidence.timestamps).toEqual({ transitionAt: NOW });
    // The issue panel's evidence: who approved, when, and whether they are in the rule's group (no other group names).
    expect(d.evidence.approvals).toEqual([{ accountId: DANA, displayName: 'Dana', at: '2026-07-10T09:30:00.000Z', inGroup: true }]);
    expect(JSON.stringify(d)).not.toContain('secret customer details');
  });

  it('an approver outside the rule group is recorded as not in the group', async () => {
    const { deps, decisions } = await setup({ jsm: approved, deps: { getUserGroups: async () => ['Legal'] } });
    expect((await validateTransition(payload(), deps)).result).toBe(false);
    const [d] = await decisions();
    expect(d.evidence.approvals).toEqual([{ accountId: DANA, displayName: 'Dana', at: '2026-07-10T09:30:00.000Z', inGroup: false }]);
    expect(JSON.stringify(d.evidence)).not.toContain('Legal');
  });

  it('a platform error after rules are known refuses with retry and logs indeterminate (403, 429, 500)', async () => {
    for (const status of [403, 429, 500]) {
      const { deps, decisions } = await setup({
        deps: { getTransitionsHistory: async () => { throw new PlatformError(status, 'getTransitionsHistory'); } },
      });
      expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: retryMessage });
      const ds = await decisions();
      expect(ds).toHaveLength(1);
      expect(ds[0]).toMatchObject({ result: 'indeterminate', reason: NOT_CHECKED_PLATFORM, ruleId: RULE.id });
    }
  });

  it('a Jira 429 or 500 on the issue read (before type scope is confirmed) refuses', async () => {
    for (const status of [429, 500]) {
      const { deps, decisions } = await setup({ deps: { getIssue: async () => { throw new PlatformError(status, 'getIssue'); } } });
      expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: retryMessage });
      expect(await decisions()).toEqual([expect.objectContaining({ result: 'indeterminate', ruleId: RULE.id })]);
    }
  });

  it('network and Forge client errors from a platform call refuse, whatever their class', async () => {
    class FetchError extends Error { name = 'FetchError'; }
    const cases: Partial<ValidatorDeps>[] = [
      { getApprovals: async () => { throw new TypeError('fetch failed'); } },
      { getUserGroups: async () => { throw new FetchError('socket hang up'); } },
      { getRequestTypeFieldId: async () => { throw 'string thrown'; } }, // eslint-disable-line no-throw-literal
    ];
    const typed: Rule = { ...RULE, scope: { ...RULE.scope, issueTypeOrRequestType: 'Refund' } };
    for (const d of cases) {
      const { deps, decisions } = await setup({ rules: [typed], jsm: approved, deps: d });
      expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: retryMessage });
      expect((await decisions())[0]).toMatchObject({ result: 'indeterminate' });
    }
  });

  it('only rules still waiting on Jira are logged indeterminate; the message cites the first of them', async () => {
    // rule-small does not apply (amount 750 is not over 1000) and needs no history; RULE needs the approvals.
    const small: Rule = { ...RULE, id: 'rule-small', conditions: [{ ...RULE.conditions[0], value: 1000 }] };
    const { deps, decisions } = await setup({
      rules: [small, RULE],
      deps: { getApprovals: async () => { throw new PlatformError(429, 'getApprovals'); } },
    });
    expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: retryMessage });
    expect((await decisions()).map((d) => `${d.ruleId}:${d.result}`)).toEqual([`${RULE.id}:indeterminate`]);
  });

  describe('the first store read (security gate 2 M1(c): the validator runs only on transitions an admin governs)', () => {
    class ForgeSQLError extends Error {
      constructor(message: string, public responseDetails?: { status: number }) {
        super(message);
        this.name = 'ForgeSQLError'; // what @forge/sql's ForgeSQLError and ForgeSQLAPIError carry
      }
    }
    const storeFailures: [string, () => Promise<never>][] = [
      ['a Forge SQL error', async () => { throw new ForgeSQLError('sql unavailable', { status: 500 }); }],
      ['a Forge SQL throttle (429)', async () => { throw new ForgeSQLError('Too many requests', { status: 429 }); }],
      ['a platform error', async () => { throw new PlatformError(503, 'sql'); }],
      ['a 429 of any class', async () => { throw Object.assign(new Error('rate limited'), { status: 429 }); }],
      ['a Forge fetch error', async () => { throw Object.assign(new Error('socket hang up'), { name: 'FetchError' }); }],
    ];
    for (const [what, fail] of storeFailures) {
      it(`${what} on the rule read refuses with the store retry message and logs indeterminate`, async () => {
        const { deps, repo, decisions } = await setup();
        repo.listActiveRulesForProject = fail;
        expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: STORE_RETRY_MESSAGE });
        expect(await decisions()).toEqual([expect.objectContaining({ issueKey: 'PAY-1', result: 'indeterminate', reason: NOT_CHECKED_STORE })]);
      });
    }

    it('a failing schema check (prepare) refuses the same way', async () => {
      const { deps, decisions } = await setup({ deps: { prepare: async () => { throw new ForgeSQLError('Failed to execute migration'); } } });
      expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: STORE_RETRY_MESSAGE });
      expect((await decisions())[0]).toMatchObject({ result: 'indeterminate', reason: NOT_CHECKED_STORE });
    });

    it('the real schema setup (Task 16d) still refuses when the store keeps failing: only duplicate-object errors count as applied', async () => {
      const down = {
        executeDDL: async () => { throw new ForgeSQLError('sql unavailable', { status: 500 }); },
        prepare: () => ({ bindParams: () => ({ execute: async () => { throw new ForgeSQLError('sql unavailable'); } }) }),
      };
      const { deps, decisions } = await setup({ deps: { prepare: createSchemaSetup(down, { sleep: async () => {} }) } });
      expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: STORE_RETRY_MESSAGE });
      expect((await decisions())[0]).toMatchObject({ result: 'indeterminate', reason: NOT_CHECKED_STORE });
    });

    it('a duplicate ROW error from the store during schema setup is not read as applied (refuses)', async () => {
      const dup = {
        executeDDL: async () => { throw new ForgeSQLError("Duplicate entry 'x' for key 'PRIMARY'"); },
        prepare: () => ({ bindParams: () => ({ execute: async () => ({}) }) }),
      };
      const { deps } = await setup({ deps: { prepare: createSchemaSetup(dup, { sleep: async () => {} }) } });
      expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: STORE_RETRY_MESSAGE });
    });

    it('the time guard during the first store read refuses', async () => {
      const { deps, repo } = await setup({ deps: { timeoutMs: 20, logTimeoutMs: 20 } });
      repo.listActiveRulesForProject = () => new Promise(() => {});
      expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: STORE_RETRY_MESSAGE });
    });

    it('still refuses when logging fails too (logged only when logging works)', async () => {
      const { deps, repo } = await setup();
      repo.listActiveRulesForProject = async () => { throw new ForgeSQLError('sql unavailable'); };
      repo.logDecision = async () => { throw new ForgeSQLError('sql unavailable'); };
      expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: STORE_RETRY_MESSAGE });
    });

    it('a generic Error thrown by prepare during the store read refuses (no allowlist of error classes)', async () => {
      const { deps, decisions } = await setup({ deps: { prepare: async () => { throw new Error('connection reset'); } } });
      expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: STORE_RETRY_MESSAGE });
      expect((await decisions())[0]).toMatchObject({ result: 'indeterminate', reason: NOT_CHECKED_STORE });
    });

    it('an AbortError, a TypeError or a thrown string during the store read refuses', async () => {
      const throws: (() => never)[] = [
        () => { throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }); },
        () => { throw new TypeError('fetch failed'); },
        () => { throw 'socket closed'; },
      ];
      for (const t of throws) {
        const { deps, repo } = await setup();
        repo.listActiveRulesForProject = async () => t();
        expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: STORE_RETRY_MESSAGE });
      }
    });

    it('a TypeError from our evaluation after the rules loaded still fails open', async () => {
      const { deps, decisions } = await setup({ deps: { evaluate: () => { throw new TypeError("Cannot read properties of undefined (reading 'op')"); } } });
      expect(await validateTransition(payload(), deps)).toEqual({ result: true });
      expect((await decisions())[0]).toMatchObject({ result: 'not_checked', ruleId: RULE.id });
      const b = await setup({ deps: { evaluate: () => null as never } });
      expect(await validateTransition(payload(), b.deps)).toEqual({ result: true });
    });

    it('a project with no rules never refuses: the store answered, nothing to govern', async () => {
      const { deps } = await setup({ rules: [] });
      expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    });
  });

  it('our own code error after rules are known fails open (not a platform failure)', async () => {
    // A bug in our code (here: an evaluator answer the validator can't use) throws a TypeError outside any platform
    // call; the rules are known, but this is our error, so the transition is allowed and logged not_checked.
    const { deps, decisions } = await setup({ deps: { evaluate: () => null as never } });
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    expect((await decisions())[0]).toMatchObject({ result: 'not_checked', reason: NOT_CHECKED_INTERNAL, ruleId: RULE.id });
  });

  it('truncated history fails closed with the ask-an-admin message and logs indeterminate', async () => {
    const { deps, decisions } = await setup({
      deps: { getTransitionsHistory: async () => { throw new PlatformError(0, 'getTransitionsHistory', 'TRUNCATED'); } },
    });
    expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: adminMessage('the issue history is too long') });
    const ds = await decisions();
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ result: 'indeterminate', ruleId: RULE.id });
  });

  it('truncated history does not refuse an issue the rule does not apply to', async () => {
    let historyCalls = 0;
    const { deps, decisions } = await setup({
      issue: issue({ customfield_amount: 100 }),
      deps: { getTransitionsHistory: async () => { historyCalls++; throw new PlatformError(0, 'h', 'TRUNCATED'); } },
    });
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    expect(historyCalls).toBe(0);
    expect(await decisions()).toEqual([]);
  });

  it('more than 20 approvers fails closed', async () => {
    const many: JsmApprovals = {
      present: true,
      entries: Array.from({ length: 21 }, (_, i) => ({
        accountId: `acc-${i}`, displayName: `U${i}`, decision: 'approved' as const, at: '2026-07-10T09:00:00.000Z',
      })),
    };
    let calls = 0;
    const { deps, decisions } = await setup({ jsm: many, deps: { getUserGroups: async () => { calls++; return []; } } });
    expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: adminMessage('too many approvers') });
    expect(calls).toBe(0);
    expect((await decisions())[0]).toMatchObject({ result: 'indeterminate', ruleId: RULE.id });
  });

  it('group lookups are deduped per approver', async () => {
    const twice: JsmApprovals = { present: true, entries: [approved.entries[0], { ...approved.entries[0], at: '2026-07-10T10:00:00.000Z' }] };
    const seen: string[] = [];
    const { deps } = await setup({ jsm: twice, deps: { getUserGroups: async (id) => { seen.push(id); return ['Finance']; } } });
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    expect(seen).toEqual([DANA]);
  });

  it('the time guard after rules are known refuses with retry and logs indeterminate', async () => {
    const { deps, decisions } = await setup({ deps: { timeoutMs: 20, getIssue: () => new Promise(() => {}) } });
    expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: retryMessage });
    const ds = await decisions();
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ result: 'indeterminate', reason: NOT_CHECKED_PLATFORM });
  });

  it('a block refusal is plain text for Jira: it starts with "§ Rulebook:" and ends with directions, never a path', async () => {
    const { deps } = await setup();
    const out = await validateTransition(payload(), deps);
    expect(out.errorMessage).toBe(blockMessage(RULE));
    expect(out.errorMessage!.startsWith('§ Rulebook: ')).toBe(true);
    expect(out.errorMessage!.endsWith(` Ask someone else in the "${RULE.requirement.group}" group to approve it; the Rulebook panel on this issue can request it.`)).toBe(true);
    expect(out.errorMessage).not.toContain('See Apps');
    expect(out.errorMessage).not.toMatch(/\/jira\/|#rule=|View rule/);
    expect(STORE_RETRY_MESSAGE.startsWith('§ Rulebook: ')).toBe(true);
  });

  it("the refusal's tail names who can approve, from the rule's own group, and where to ask (post-submit fix A4)", () => {
    const legal: Rule = { ...RULE, requirement: { ...RULE.requirement, group: 'Legal (sample)' } };
    expect(askApproverTail(legal)).toBe('Ask someone else in the "Legal (sample)" group to approve it; the Rulebook panel on this issue can request it.');
    const two: Rule = { ...RULE, requirement: { ...RULE.requirement, minCount: 2 } };
    expect(askApproverTail(two)).toBe(`Ask someone else in the "${RULE.requirement.group}" group to approve it; the Rulebook panel on this issue can request it.`);
    // the requester's own approval never counts: the tail never tells them to approve it themselves
    for (const r of [RULE, legal, two]) expect(askApproverTail(r)).not.toMatch(/\byou\b|yourself|\n|https?:|\//i);
  });

  it('a rule on Priority (post-submit task B): blocks a High request without Finance, passes with it, skips Medium; the refusal reads naturally', async () => {
    const prio: Rule = { ...RULE, conditions: [{ fieldId: 'priority', fieldName: 'Priority', op: '=', value: 'High' }], exceptions: [] };
    const high = issue({ priority: { name: 'High', id: '2', self: 'https://x/priority/2' } });
    const blocked = await setup({ rules: [prio], issue: high });
    const out = await validateTransition(payload(), blocked.deps);
    expect(out.result).toBe(false);
    expect(out.errorMessage).toBe(
      `${head} requires 1 ${RULE.requirement.group} approval before ${RULE.scope.transitionName} when Priority is High. ` +
        `No ${RULE.requirement.group} approval before ${RULE.scope.transitionName}. ${askApproverTail(prio)}`,
    );
    const [d] = await blocked.decisions();
    expect(d).toMatchObject({ result: 'block' });
    const passed = await setup({ rules: [prio], issue: high, jsm: approved });
    expect(await validateTransition(payload(), passed.deps)).toEqual({ result: true });
    const medium = await setup({ rules: [prio], issue: issue({ priority: { name: 'Medium', id: '3' } }) });
    expect(await validateTransition(payload(), medium.deps)).toEqual({ result: true });
  });

  it('modifiedFields cannot change project, issue type or reporter (scope and identity come from the stored issue)', async () => {
    const typed: Rule = { ...RULE, scope: { ...RULE.scope, issueTypeOrRequestType: 'Refund' } };
    const a = await setup({ rules: [typed], jsm: approved });
    const out = await validateTransition(
      payload({ modifiedFields: { project: { key: 'OPS' }, issuetype: { name: 'Bug' }, reporter: { accountId: DANA }, creator: { accountId: DANA } } }),
      a.deps,
    );
    // Still in scope (project/type not overridden) and Dana's approval still counts (reporter not overridden).
    expect(out).toEqual({ result: true });
    expect(await a.decisions()).toEqual([expect.objectContaining({ result: 'pass', ruleId: RULE.id })]);
    // And a stored out-of-scope type is not pulled into scope by the payload.
    const b = await setup({ rules: [typed], issue: issue({ issuetype: { name: 'Bug' }, customfield_10010: null }) });
    expect(await validateTransition(payload({ modifiedFields: { issuetype: { name: 'Refund' } } }), b.deps)).toEqual({ result: true });
    expect(await b.decisions()).toEqual([]);
  });

  const TIER_RULE: Rule = {
    ...RULE,
    id: 'rule-tier',
    conditions: [{ fieldId: 'customfield_tier', fieldName: 'Customer tier', op: 'in', value: ['Standard', 'Gold'] }],
    exceptions: [],
  };

  it('an id-only modifiedFields value equal to the stored option uses the stored value', async () => {
    const { deps, decisions } = await setup({ rules: [TIER_RULE] });
    const out = await validateTransition(payload({ modifiedFields: { customfield_tier: { id: '10020' } } }), deps);
    expect(out).toEqual({ result: false, errorMessage: blockMessage(TIER_RULE) });
    expect((await decisions())[0].evidence.fieldValues).toEqual({ customfield_tier: 'Standard' });
  });

  it('an unreadable exception value does not refuse an approved (passing) transition', async () => {
    // RULE has the exception "Customer tier = Enterprise"; the screen sends an id-only tier we can't read.
    const { deps, decisions } = await setup({ jsm: approved });
    const out = await validateTransition(payload({ modifiedFields: { customfield_tier: { id: '10099' } } }), deps);
    expect(out).toEqual({ result: true });
    expect(await decisions()).toEqual([expect.objectContaining({ result: 'pass', ruleId: RULE.id })]);
  });

  it("an unreadable exception value on a blocking rule refuses as can't-be-checked", async () => {
    const { deps, decisions } = await setup({ jsm: none });
    const out = await validateTransition(payload({ modifiedFields: { customfield_tier: { id: '10099' } } }), deps);
    expect(out).toEqual({ result: false, errorMessage: unreadableMessage('Customer tier') });
    expect(await decisions()).toEqual([expect.objectContaining({ result: 'indeterminate', ruleId: RULE.id })]);
  });

  it("an id-only modifiedFields value that differs from the stored option refuses as can't-be-checked", async () => {
    const { deps, decisions } = await setup({ rules: [TIER_RULE], jsm: approved });
    const out = await validateTransition(payload({ modifiedFields: { customfield_tier: { id: '10099' } } }), deps);
    expect(out).toEqual({ result: false, errorMessage: unreadableMessage('Customer tier') });
    expect(await decisions()).toEqual([expect.objectContaining({ result: 'indeterminate', ruleId: TIER_RULE.id })]);
  });

  it('an invalid rule row is logged not_checked for this project only and the valid rules are still enforced', async () => {
    const bad: Rule = { ...RULE, id: 'rule-bad' };
    const otherProject: Rule = { ...RULE, id: 'rule-ops', scope: { ...RULE.scope, projectKey: 'OPS' } };
    const { repo, deps, decisions } = await setup({ rules: [RULE, bad, otherProject] });
    repo.corruptRule('rule-bad', VERSION, JSON.stringify({ ...bad, requirement: null }));
    repo.corruptRule('rule-ops', VERSION, JSON.stringify({ ...otherProject, requirement: null }));
    const out = await validateTransition(payload(), deps);
    expect(out).toEqual({ result: false, errorMessage: blockMessage(RULE) });
    const ds = await decisions();
    expect(ds.map((d) => `${d.ruleId}:${d.result}`).sort()).toEqual(['rule-bad:not_checked', `${RULE.id}:block`].sort());
    expect(ds.find((d) => d.ruleId === 'rule-bad')).toMatchObject({
      reason: NOT_CHECKED_INVALID, policyId: POLICY.id, ruleVersion: VERSION,
    });
  });

  it('an evaluator throw makes only that rule not_checked', async () => {
    const r2: Rule = { ...RULE, id: 'rule-throws' };
    const { deps, decisions } = await setup({
      rules: [RULE, r2],
      deps: { evaluate: (rule, ev) => { if (rule.id === 'rule-throws') throw new TypeError('x'); return evaluateRule(rule, ev); } },
    });
    expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: blockMessage(RULE) });
    const ds = await decisions();
    expect(ds.find((d) => d.ruleId === 'rule-throws')).toMatchObject({ result: 'not_checked', reason: NOT_CHECKED_INTERNAL });
    expect(ds.find((d) => d.ruleId === RULE.id)).toMatchObject({ result: 'block' });
  });

  it('writes stop at the log deadline and the computed refusal stands', async () => {
    const r2: Rule = { ...RULE, id: 'rule-second' };
    const { repo, deps } = await setup({ rules: [RULE, r2], deps: { timeoutMs: 30, logTimeoutMs: 20 } });
    const order: string[] = [];
    const real = repo.logDecision.bind(repo);
    let first = true;
    repo.logDecision = async (d) => {
      const id = await real(d);
      order.push(`${d.ruleId}:${d.result}`);
      if (first) {
        first = false;
        await sleep(80); // stall after the first real write, past the time guard
      }
      return id;
    };
    const out = await validateTransition(payload(), deps);
    expect(out.result).toBe(false);
    expect(out.errorMessage).toContain('(and 1 more)');
    await sleep(150); // let the stalled write wake up: no write starts after the deadline
    expect(order).toEqual([`${RULE.id}:block`]);
  });

  it('logging after a refusal on a platform failure is bounded in time', async () => {
    const { repo, deps } = await setup({ deps: { timeoutMs: 20, logTimeoutMs: 20, getIssue: () => new Promise(() => {}) } });
    repo.logDecision = () => new Promise(() => {});
    const t = Date.now();
    expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: retryMessage });
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('fail-open logging is bounded in time', async () => {
    const { repo, deps } = await setup({ deps: { timeoutMs: 20, logTimeoutMs: 20, evaluate: () => null as never } });
    repo.logDecision = () => new Promise(() => {});
    const t = Date.now();
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    expect(Date.now() - t).toBeLessThan(1000);
  });

  describe('policy title only for actors who can view the page (L1)', () => {
    const hiddenBlock = blockMessage(RULE).replace(`${HOST_PREFIX} ${POLICY.title} `, `${HOST_PREFIX} ${HIDDEN_POLICY} `);

    it('shows the title when the actor can view the page, asking once per page with the actor and page id', async () => {
      const r2: Rule = { ...RULE, id: 'rule-second' };
      const asked: string[] = [];
      const { deps } = await setup({ rules: [RULE, r2], deps: { canUserViewPage: async (p, a) => { asked.push(`${p}:${a}`); return true; } } });
      expect((await validateTransition(payload(), deps)).errorMessage).toContain(`${HOST_PREFIX} ${POLICY.title} v${VERSION}`);
      expect(asked).toEqual([`${POLICY.pageId}:acc-payer`]);
    });

    it("hides the title when the actor can't view the page", async () => {
      const { deps } = await setup({ deps: { canUserViewPage: async () => false } });
      expect(await validateTransition(payload(), deps)).toEqual({ result: false, errorMessage: hiddenBlock });
    });

    it('hides the title when the payload has no actor (and never asks)', async () => {
      let asked = 0;
      const { deps } = await setup({ deps: { canUserViewPage: async () => { asked++; return true; } } });
      expect(await validateTransition(payload({ user: undefined }), deps)).toEqual({ result: false, errorMessage: hiddenBlock });
      expect(asked).toBe(0);
    });

    it('hides the title when the check throws, hangs or is not wired', async () => {
      const a = await setup({ deps: { canUserViewPage: async () => { throw new PlatformError(403, 'permissionCheck'); } } });
      expect((await validateTransition(payload(), a.deps)).errorMessage).toBe(hiddenBlock);
      const b = await setup({ deps: { canUserViewPage: () => new Promise(() => {}), pageCheckMs: 20 } });
      expect((await validateTransition(payload(), b.deps)).errorMessage).toBe(hiddenBlock);
      const c = await setup({ deps: { canUserViewPage: undefined } });
      expect((await validateTransition(payload(), c.deps)).errorMessage).toBe(hiddenBlock);
    });

    it('the retry refusal on a platform failure is page-gated too', async () => {
      const { deps } = await setup({
        deps: { canUserViewPage: async () => false, getIssue: async () => { throw new PlatformError(429, 'getIssue'); } },
      });
      expect(await validateTransition(payload(), deps)).toEqual({
        result: false, errorMessage: `${HOST_PREFIX} ${HIDDEN_POLICY} v${VERSION} §${SECTION} can't be checked right now. Retry in a minute.`,
      });
    });
  });

  it('requests only the fields it needs, so existing-but-empty fields come back null', async () => {
    const seen: (string[] | undefined)[] = [];
    const spy: Partial<ValidatorDeps> = { getIssue: async (_k, f) => { seen.push(f); return pick(issue(), f); } };
    const typed: Rule = { ...RULE, scope: { ...RULE.scope, issueTypeOrRequestType: 'Refund' } };
    await validateTransition(payload(), (await setup({ deps: spy })).deps);
    await validateTransition(payload(), (await setup({ rules: [typed], deps: spy })).deps);
    expect(seen).toEqual([
      ['project', 'issuetype', 'reporter', 'creator', 'customfield_amount', 'customfield_tier'],
      ['project', 'issuetype', 'reporter', 'creator', 'customfield_amount', 'customfield_tier', 'customfield_10010'],
    ]);
  });

  it('an approver whose group lookup gives [] (404) does not fail the whole check', async () => {
    const two: JsmApprovals = {
      present: true,
      entries: [approved.entries[0], { accountId: 'acc-gone', displayName: 'Gone', decision: 'approved', at: '2026-07-10T09:00:00.000Z' }],
    };
    const { deps, decisions } = await setup({ jsm: two });
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    expect((await decisions())[0]).toMatchObject({ result: 'pass' });
  });
});

describe('task 16p bug 2: the requester\'s own approval is listed, marked, and never counts', () => {
  /** Shot S16: the requester (in Finance) raised the request, approved it through the workflow's Approve, then tried Pay refund. */
  const SELF = issue({ reporter: { accountId: REQUESTER, displayName: 'Rae' }, creator: { accountId: REQUESTER } });
  const inFinance = async (id: string) => (id === REQUESTER || id === DANA ? ['Finance'] : []);
  const selfHistory = [
    { to: '10001', toName: 'Requested', at: '2026-07-10T08:00:00.000Z', accountId: REQUESTER, displayName: 'Rae' },
    { to: '10002', toName: 'Approved', at: '2026-07-10T09:00:00.000Z', accountId: REQUESTER, displayName: 'Rae' },
  ];

  for (const path of ['status history', 'JSM approvals'] as const) {
    it(`${path}: refused exactly as before, and the decision lists the self-approval as the requester's`, async () => {
      const viaJsm = path === 'JSM approvals';
      const jsm: JsmApprovals = viaJsm
        ? { present: true, entries: [{ accountId: REQUESTER, displayName: 'Rae', decision: 'approved', at: '2026-07-10T09:00:00.000Z' }] }
        : none;
      const { deps, decisions } = await setup({
        issue: SELF, jsm, deps: { getUserGroups: inFinance, getTransitionsHistory: async () => (viaJsm ? [] : selfHistory) },
      });
      const out = await validateTransition(payload(), deps);
      // The decision itself: the same refusal and the same stored reason as with no approval at all.
      expect(out).toEqual({ result: false, errorMessage: blockMessage(RULE) });
      const [d] = await decisions();
      expect(d.result).toBe('block');
      expect(d.reason).toBe(evaluateRule(RULE, { fields: SELF.fields, approvals: [], requesterAccountId: REQUESTER, transitionAt: NOW }).reason);
      expect(d.reason).toMatch(/but no valid approval was found\.$/);
      expect(d.evidence.approverAccountIds).toEqual([]);
      // The evidence: the requester's approval, in Finance, marked as the requester's.
      expect(d.evidence.approvals).toEqual([{ accountId: REQUESTER, displayName: 'Rae', at: '2026-07-10T09:00:00.000Z', inGroup: true, requester: true }]);
    });
  }

  it('a valid approval beside the self-approval still passes, and both are listed', async () => {
    const jsm: JsmApprovals = { present: true, entries: [
      { accountId: REQUESTER, displayName: 'Rae', decision: 'approved', at: '2026-07-10T09:00:00.000Z' },
      { accountId: DANA, displayName: 'Dana', decision: 'approved', at: '2026-07-10T09:30:00.000Z' },
    ] };
    const { deps, decisions } = await setup({ issue: SELF, jsm, deps: { getUserGroups: inFinance } });
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    const [d] = await decisions();
    expect(d.evidence.approverAccountIds).toEqual([DANA]);
    expect(d.evidence.approvals).toEqual([
      { accountId: DANA, displayName: 'Dana', at: '2026-07-10T09:30:00.000Z', inGroup: true },
      { accountId: REQUESTER, displayName: 'Rae', at: '2026-07-10T09:00:00.000Z', inGroup: true, requester: true },
    ]);
  });
});
