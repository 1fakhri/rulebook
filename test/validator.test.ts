import { describe, expect, it } from 'vitest';
import type { Rule } from '../src/domain/rules';
import { describeConditions } from '../src/domain/evaluate';
import { splitSentences } from '../src/domain/sentences';
import type { JiraIssue } from '../src/platform/jira';
import type { JsmApprovals } from '../src/platform/jsm';
import { PlatformError } from '../src/platform/http';
import { MemoryRepo } from '../src/store/memoryRepo';
import type { Policy, StoredDecision } from '../src/store/repo';
import { validateTransition, type ValidatorDeps, type ValidatorPayload } from '../src/validator/governedTransition';
import { AMOUNT_RULE, POLICY_XHTML } from './fixtures/policies';

const NOW = '2026-07-10T12:00:00.000Z';
const HOME = '/jira/apps/app-1/env-1';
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

const blockMessage = (r: Rule) =>
  `Rulebook: ${POLICY.title} v${VERSION} §${SECTION} requires ${r.requirement.group} approval before ` +
  `${r.scope.transitionName} for ${describeConditions(r)}. No ${r.requirement.group} approval before ` +
  `${r.scope.transitionName}. View rule → ${HOME}#rule=${r.id}`;
const indeterminateMessage = (fieldName: string) =>
  `Rulebook: ${POLICY.title} v${VERSION} §${SECTION} can't be checked because ${fieldName} is empty. Fill it in and retry.`;

const issue = (fields: Record<string, unknown> = {}): JiraIssue => ({
  id: '1',
  key: 'PAY-1',
  fields: {
    project: { key: 'PAY' },
    issuetype: { name: 'Refund' },
    customfield_amount: 750,
    customfield_tier: { value: 'Standard', id: '10020', self: 'https://x/option/10020' },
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

async function setup(opts: { rules?: Rule[]; issue?: JiraIssue; jsm?: JsmApprovals; deps?: Partial<ValidatorDeps> } = {}) {
  const repo = new MemoryRepo();
  await repo.upsertPolicy(POLICY);
  await repo.saveVersion({ id: 'pv3', policyId: POLICY.id, version: VERSION, pageVersion: 7, sentences: SENTENCES, publishedAt: NOW });
  await repo.saveRules(opts.rules ?? [RULE]);
  const deps: ValidatorDeps = {
    repo,
    getIssue: async () => structuredClone(opts.issue ?? issue()),
    getTransitionsHistory: async () => [],
    getApprovals: async () => opts.jsm ?? none,
    getUserGroups: async (id) => (id === DANA ? ['Finance'] : []),
    getTransitionIdsTo: async () => ['31'],
    now: () => new Date(NOW),
    homeUrl: () => HOME,
    ...opts.deps,
  };
  return { repo, deps, decisions: () => repo.listDecisions() as Promise<StoredDecision[]> };
}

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
    expect(ds[0]).toMatchObject({ result: 'not_checked', reason: "Couldn't check: EvaluatorBoom.", ruleId: RULE.id });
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
    const { deps, decisions } = await setup({ issue: issue({ project: { key: 'OPS' } }) });
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    const other = await setup();
    expect(await validateTransition(payload({ transition: { id: 41, to: { id: '10004' } } }), other.deps)).toEqual({ result: true });
    expect(await decisions()).toEqual([]);
    expect(await other.decisions()).toEqual([]);
  });

  it('refuses with the can\'t-check message and logs indeterminate when a condition field is empty', async () => {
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

  it('multiple blocking rules give the first message and (and N more)', async () => {
    const r2: Rule = { ...RULE, id: 'rule-refund-legal', requirement: { ...RULE.requirement, group: 'Legal' } };
    const r3: Rule = { ...RULE, id: 'rule-refund-risk', requirement: { ...RULE.requirement, group: 'Risk' } };
    const { deps, decisions } = await setup({ rules: [RULE, r2, r3], jsm: none });
    const out = await validateTransition(payload(), deps);
    expect(out).toEqual({ result: false, errorMessage: `${blockMessage(RULE)} (and 2 more)` });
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
    const c = await setup({
      rules: [viaRequestType],
      issue: issue({ customfield_10010: { requestType: { id: '5', name: 'Refund Request' } } }),
    });
    expect((await validateTransition(payload(), c.deps)).result).toBe(false);
  });

  it('logging failure still returns result true', async () => {
    const { deps, repo } = await setup();
    repo.logDecision = async () => { throw new Error('db down'); };
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
  });

  it('decision evidence contains only the used field values', async () => {
    const { deps, decisions } = await setup({ jsm: approved });
    await validateTransition(payload(), deps);
    const [d] = await decisions();
    expect(Object.keys(d.evidence.fieldValues ?? {}).sort()).toEqual(['customfield_amount', 'customfield_tier']);
    expect(d.evidence.fieldValues).toEqual({ customfield_amount: 750, customfield_tier: 'Standard' });
    expect(d.evidence.approverAccountIds).toEqual([DANA]);
    expect(d.evidence.timestamps).toEqual({ transitionAt: NOW });
    expect(JSON.stringify(d)).not.toContain('secret customer details');
  });

  it('platform errors (incl. truncated history) fail open with the error class only', async () => {
    const { deps, decisions } = await setup({
      deps: { getTransitionsHistory: async () => { throw new PlatformError(0, 'getTransitionsHistory', 'TRUNCATED'); } },
    });
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    expect((await decisions())[0]).toMatchObject({ result: 'not_checked', reason: "Couldn't check: PlatformError." });
  });

  it('more than 20 approvers fails open', async () => {
    const many: JsmApprovals = {
      present: true,
      entries: Array.from({ length: 21 }, (_, i) => ({ accountId: `acc-${i}`, displayName: `U${i}`, decision: 'approved' as const, at: '2026-07-10T09:00:00.000Z' })),
    };
    let calls = 0;
    const { deps, decisions } = await setup({ jsm: many, deps: { getUserGroups: async () => { calls++; return []; } } });
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    expect(calls).toBe(0);
    expect((await decisions())[0]).toMatchObject({ result: 'not_checked', reason: 'Too many approvers to check.' });
  });

  it('group lookups are deduped per approver', async () => {
    const twice: JsmApprovals = { present: true, entries: [approved.entries[0], { ...approved.entries[0], at: '2026-07-10T10:00:00.000Z' }] };
    const seen: string[] = [];
    const { deps } = await setup({ jsm: twice, deps: { getUserGroups: async (id) => { seen.push(id); return ['Finance']; } } });
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    expect(seen).toEqual([DANA]);
  });

  it('times out and fails open', async () => {
    const { deps, decisions } = await setup({ deps: { timeoutMs: 20, getIssue: () => new Promise(() => {}) } });
    expect(await validateTransition(payload(), deps)).toEqual({ result: true });
    const ds = await decisions();
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ result: 'not_checked', reason: "Couldn't check: ValidatorTimeoutError." });
  });

  it('without a transition id in the payload, resolves it from the transitions into the destination status', async () => {
    let asked = '';
    const { deps } = await setup({ deps: { getTransitionIdsTo: async (_k, to) => { asked = to; return ['31']; } } });
    const out = await validateTransition(payload({ transition: { from: { id: '10002' }, to: { id: '10003' } } }), deps);
    expect(out.result).toBe(false);
    expect(asked).toBe('10003');
  });

  it('omits the View rule link when the home url is unavailable', async () => {
    const { deps } = await setup({ deps: { homeUrl: () => undefined } });
    const out = await validateTransition(payload(), deps);
    expect(out.errorMessage).toBe(blockMessage(RULE).replace(` View rule → ${HOME}#rule=${RULE.id}`, ''));
  });
});
