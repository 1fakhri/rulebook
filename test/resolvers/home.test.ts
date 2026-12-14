import { describe, expect, it, vi } from 'vitest';
import type { Rule } from '../../src/domain/rules';
import { splitSentences } from '../../src/domain/sentences';
import { PlatformError } from '../../src/platform/http';
import type { JiraIssue } from '../../src/platform/jira';
import {
  ALREADY_REQUESTED_MESSAGE, CANT_COMMENT_MESSAGE, outcomeClause, DECISION_PAGE, RECENT_SHOWN, HIDDEN_POLICY_LOWER, HIDDEN_RULE_MESSAGE, HOME_GENERIC, HomeInputError, NOT_BLOCKED_MESSAGE, RULE_GONE_MESSAGE,
  getIssueGovernance, getPolicyRules, homeResolver, precheckClause, listDecisions, listPolicies, requestApproval, type HomeDeps,
} from '../../src/resolvers/home';
import { HIDDEN_POLICY } from '../../src/rovo/actions';
import { AUTHZ_MESSAGE, AuthzError } from '../../src/security/authz';
import { LIMIT_MESSAGE, LimitError } from '../../src/security/limits';
import { MemoryRepo } from '../../src/store/memoryRepo';
import { windowStartIso } from '../../src/store/repo';
import { HOST_PREFIX, NOT_CHECKED_INTERNAL, NOT_CHECKED_PLATFORM, notCheckedField, ruleSentence } from '../../src/domain/ruleWords';
import { notCheckedKind } from '../../src/domain/outcome';
import type { Decision, Policy, Repo } from '../../src/store/repo';
import { AMOUNT_RULE, POLICY_XHTML } from '../fixtures/policies';

const NOW = '2026-07-10T12:00:00.000Z';
const CALLER = 'acc-lead';
const DANA = 'acc-dana';
const CONTEXT = { accountId: CALLER, installContext: 'ari:cloud:jira::site/1' };
const SENTENCES = splitSentences(POLICY_XHTML);
const REFUND = SENTENCES[1];
const EXEMPT = SENTENCES[2];
const N_REFUND = 2;
const N_EXEMPT = 3;

const VISIBLE_POLICY: Policy = {
  id: 'policy-refunds', pageId: '1001', spaceKey: 'OPS', title: 'Refund policy', currentVersion: 1, ownerAccountId: CALLER,
  createdAt: '2026-06-01T00:00:00.000Z', projectKey: 'PAY',
};
const HIDDEN: Policy = {
  id: 'policy-legal', pageId: '2002', spaceKey: 'LEG', title: 'Secret vendor policy', currentVersion: 1, ownerAccountId: 'acc-other',
  createdAt: '2026-06-01T00:00:00.000Z', projectKey: 'PAY',
};
const R1: Rule = { ...AMOUNT_RULE, policyId: VISIBLE_POLICY.id, version: 1, sentenceIds: [REFUND.id] };
const R2: Rule = {
  ...AMOUNT_RULE, id: 'rule-legal', policyId: HIDDEN.id, version: 1, sentenceIds: [EXEMPT.id], exceptions: [],
  scope: { projectKey: 'PAY', transitionId: '21', transitionName: 'Approve', toStatusId: '10002' },
  requirement: { type: 'approval', group: 'Legal', minCount: 1, timing: 'before_transition' },
};
const SECRET_REASON = 'Vendor contracts over $500 need Legal (secret wording)';

const issue = (key = 'PAY-1'): JiraIssue => ({
  id: '1', key,
  fields: {
    project: { key: 'PAY' }, issuetype: { name: 'Refund' }, customfield_amount: 750, customfield_tier: { value: 'Standard', id: '1' },
    reporter: { accountId: 'acc-req' }, creator: { accountId: 'acc-req' },
  },
});
const pick = (i: JiraIssue, fields?: string[]): JiraIssue =>
  fields ? { ...i, fields: Object.fromEntries(fields.filter((f) => f in i.fields).map((f) => [f, i.fields[f]])) } : i;

const minutesAgo = (m: number) => new Date(Date.parse(NOW) - m * 60_000).toISOString();
const daysAgo = (d: number) => new Date(Date.parse(NOW) - d * 86_400_000).toISOString();

const decision = (over: Partial<Decision>): Decision => ({
  issueKey: 'PAY-1', policyId: R1.policyId, ruleId: R1.id, ruleVersion: 1, policyVersion: 1, result: 'pass',
  reason: 'For refund amounts over $500, 1 Finance approval before Pay refund is required, and it was given.',
  evidence: { fieldValues: { customfield_amount: 750, customfield_tier: 'Standard' }, approverAccountIds: [], timestamps: {} },
  actorAccountId: CALLER, at: minutesAgo(60), ...over,
});

/** A repo that records every method call, to prove refusals happen before any store read. */
function recording(repo: MemoryRepo): { repo: Repo; calls: string[] } {
  const calls: string[] = [];
  const proxy = new Proxy(repo, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv);
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => {
        calls.push(String(prop));
        return (v as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  }) as unknown as Repo;
  return { repo: proxy, calls };
}

type Opts = {
  canViewIssue?: boolean;
  /** Issue keys the caller can view (audit rows); default every key. */
  visibleKeys?: (key: string) => boolean;
  issueProject?: string;
  decisions?: Decision[];
  rules?: Rule[];
  marks?: { ruleId: string; created: string }[];
  post?: () => Promise<void>;
};

async function setup(opts: Opts = {}) {
  const mem = new MemoryRepo(() => new Date(NOW));
  await mem.upsertPolicy(VISIBLE_POLICY);
  await mem.upsertPolicy(HIDDEN);
  for (const p of [VISIBLE_POLICY, HIDDEN]) {
    await mem.saveVersion({ id: `${p.id}-v1`, policyId: p.id, version: 1, pageVersion: 3, sentences: SENTENCES, publishedAt: daysAgo(40) });
  }
  await mem.saveRules(opts.rules ?? [R1, R2]);
  for (const d of opts.decisions ?? []) await mem.logDecision(d);
  const { repo, calls } = recording(mem);
  const viewChecks: string[] = [];
  const searches: string[][] = [];
  const posts: { issueKey: string; text: string; ruleId: string }[] = [];
  const deps: HomeDeps = {
    repo,
    prepare: async () => {},
    guarded: async (_k, _kind, run) => run(),
    assertCanEditPage: async () => {},
    assertProjectAdmin: async () => {},
    assertCanViewIssue: async () => {
      if (opts.canViewIssue === false) throw new AuthzError();
    },
    getPage: async () => { throw new Error('not used'); },
    getSpaceKey: async () => 'OPS',
    getFields: async () => [],
    getTransitions: async () => [],
    getIssueTypes: async () => [],
    getGroups: async () => [],
    canViewPage: vi.fn(async (pageId: string) => {
      viewChecks.push(pageId);
      return pageId === VISIBLE_POLICY.pageId;
    }),
    getIssueProject: vi.fn(async () => opts.issueProject ?? 'PAY'),
    check: {
      getIssue: async (k, f) => pick(issue(k), f),
      getTransitionsHistory: async () => [],
      getApprovals: async () => ({ present: false, entries: [] }),
      getUserGroups: async () => [],
      getRequestTypeFieldId: async () => undefined,
    },
    now: () => new Date(NOW),
    visibleIssueKeys: vi.fn(async (keys: string[]) => {
      searches.push(keys);
      return new Set(keys.filter(opts.visibleKeys ?? (() => true)));
    }),
    getMyDisplayName: async () => 'Lee Lead',
    getUserDisplayNames: async (ids) => Object.fromEntries(ids.map((id) => [id, id === DANA ? 'Dana Cho' : id === CALLER ? 'Lee Lead' : 'Someone'])),
    recentApprovalRequests: async () => opts.marks ?? [],
    postApprovalRequest: async (issueKey, text, ruleId) => {
      if (opts.post) await opts.post();
      posts.push({ issueKey, text, ruleId });
    },
  };
  return { deps, mem, calls, viewChecks, searches, posts };
}

const BLOCKED = [
  decision({ at: minutesAgo(120), result: 'pass' }),
  decision({
    at: minutesAgo(30), result: 'block',
    reason: 'For refund amounts over $500, 1 Finance approval before Pay refund is required, but only 0 valid approvals were found.',
    evidence: {
      fieldValues: { customfield_amount: 750, customfield_tier: 'Standard' }, approverAccountIds: [DANA], timestamps: {},
      approvals: [{ accountId: DANA, displayName: 'Dana Cho', at: minutesAgo(45), inGroup: false }],
    },
  }),
  decision({ at: minutesAgo(30), policyId: HIDDEN.id, ruleId: R2.id, result: 'pass', reason: SECRET_REASON }),
  decision({ issueKey: 'PAY-2', at: minutesAgo(10), result: 'pass' }),
];

// ---------------------------------------------------------------------------------------------------------------

describe('getIssueGovernance', () => {
  it("refuses an issue the caller can't view before any store read", async () => {
    const { deps, calls } = await setup({ canViewIssue: false, decisions: BLOCKED });
    await expect(getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    expect(calls).toEqual([]);
    expect(deps.getIssueProject).not.toHaveBeenCalled();
  });

  it('refuses an anonymous caller and a malformed key before anything else', async () => {
    const { deps, calls } = await setup();
    await expect(getIssueGovernance({ issueKey: 'PAY-1' }, {}, deps)).rejects.toThrow(AuthzError);
    await expect(getIssueGovernance({ issueKey: 'PAY-1) OR (1=1' }, CONTEXT, deps)).rejects.toThrow(/issue key/);
    expect(calls).toEqual([]);
  });

  it('cites the governing rules, with title and sentence only for pages the caller can view', async () => {
    const { deps } = await setup();
    const out = await getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps);
    expect(out.projectKey).toBe('PAY');
    const visible = out.governedBy.find((g) => g.ruleId === R1.id)!;
    expect(visible.cite).toMatchObject({ policy: 'Refund policy', visible: true, version: 1, n: N_REFUND, sentence: REFUND.text, pageId: '1001' });
    expect(visible).toMatchObject({ transitionName: 'Pay refund', group: 'Finance', minCount: 1 });
    expect(ruleSentence(visible.rule!)).toBe('When Refund amount is over $500, unless Customer tier is Enterprise, require 1 Finance approval before Pay refund.');
    const hidden = out.governedBy.find((g) => g.ruleId === R2.id)!;
    expect(hidden.cite).toEqual({ policyId: HIDDEN.id, policy: HIDDEN_POLICY, visible: false, version: 1, n: N_EXEMPT, sentence: '', ns: [N_EXEMPT], sentences: [''] });
    // Policy content stays out of a hidden rule: no transition, group or conditions.
    expect(hidden.transitionName).toBeUndefined();
    expect(hidden.group).toBeUndefined();
    expect(hidden.rule).toBeUndefined();
    expect(JSON.stringify(hidden)).not.toMatch(/Legal|Approve/);
    expect(JSON.stringify(out)).not.toContain('Secret vendor policy');
    expect(JSON.stringify(out)).not.toContain(EXEMPT.text);
  });

  it('pre-checks each visible rule with the dry run ("If moved to Pay refund now"), never for a hidden page', async () => {
    const { deps } = await setup();
    const out = await getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps);
    const visible = out.governedBy.find((g) => g.ruleId === R1.id)!;
    expect(visible.precheck).toEqual({ verdict: 'block', text: 'would be blocked: no Finance approval yet' });
    expect(out.governedBy.find((g) => g.ruleId === R2.id)!.precheck).toBeUndefined();
  });

  it('the dry run runs under the panel limiter; over the limit the panel still answers, with no pre-check', async () => {
    const { deps } = await setup();
    const kinds: string[] = [];
    deps.guarded = async (_k, kind, run) => {
      kinds.push(kind);
      return run();
    };
    await getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps);
    expect(kinds).toEqual(['panel']);
    deps.guarded = async () => {
      throw new LimitError();
    };
    const out = await getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps);
    expect(out.governedBy.map((g) => g.ruleId).sort()).toEqual([R1.id, R2.id].sort());
    expect(out.scopeUncertain).toBe(true);
    expect(out.governedBy.every((g) => g.precheck === undefined)).toBe(true);
  });

  it('precheckClause words every verdict plainly', () => {
    const rule = { requirement: { group: 'Finance', minCount: 2 } };
    expect(precheckClause({ result: 'block', reason: 'x, but only 1 valid approval was found.' }, rule)!.text).toBe('would be blocked: only 1 of 2 Finance approvals so far');
    expect(precheckClause({ result: 'pass', reason: '' }, rule)!.text).toBe('would pass: 2 Finance approvals found');
    expect(precheckClause({ result: 'not_applicable', reason: 'The rule does not apply because the condition "Amount is over $500" is not met.' }, rule)!.text).toBe(
      'would pass: the rule doesn\'t apply (“Amount is over $500” isn\'t true)',
    );
    expect(precheckClause({ result: 'indeterminate', reason: 'Amount is empty' }, rule)!.text).toBe('would be blocked: Amount is empty');
    expect(precheckClause({ result: 'not_checked', reason: 'x' }, rule)).toBeNull();
  });

  it('takes the project from the stored issue, not the key prefix', async () => {
    const { deps } = await setup({ issueProject: 'OPS' });
    const out = await getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps);
    expect(out.projectKey).toBe('OPS');
    expect(out.governedBy).toEqual([]);
  });

  it('shows the last check and history of THIS issue, page-gated reasons, approvals and field values', async () => {
    const { deps } = await setup({ decisions: BLOCKED });
    const out = await getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps);
    expect(out.lastCheck?.at).toBe(minutesAgo(30));
    expect(out.lastCheck?.result).toBe('block');
    expect(out.lastCheck?.decisions.map((d) => d.result)).toEqual(['block', 'pass']);
    expect(out.history.map((c) => c.at)).toEqual([minutesAgo(120)]);
    expect(JSON.stringify(out)).not.toContain('PAY-2');

    const [block, hidden] = out.lastCheck!.decisions;
    expect(block.reason).toBe('No Finance approval found.');
    expect(ruleSentence(block.rule!)).toContain('require 1 Finance approval before Pay refund');
    expect(block.cite?.policy).toBe('Refund policy');
    expect(block.approvals).toEqual([{ displayName: 'Dana Cho', at: minutesAgo(45), inGroup: false }]);
    expect(block.fieldValues).toEqual([{ id: 'customfield_amount', name: 'Refund amount', value: '$750' }, { id: 'customfield_tier', name: 'Customer tier', value: 'Standard' }]);
    expect(block.actor).toBe('Lee Lead');
    expect(hidden.reason).toBe(`Passed a Rulebook policy (v1 §${N_EXEMPT}).`);
    expect(JSON.stringify(out)).not.toContain(SECRET_REASON);

    expect(out.canRequestApproval).toBe(true);
    expect(out.request).toEqual({ group: 'Finance', transitionName: 'Pay refund' });
  });

  it('an approver in the group shows the group; older decisions show names from a lookup', async () => {
    const { deps } = await setup({
      decisions: [
        decision({ at: minutesAgo(20), evidence: { fieldValues: {}, approverAccountIds: [DANA], approvals: [{ accountId: DANA, displayName: 'Dana Cho', at: minutesAgo(25), inGroup: true }] } }),
        decision({ at: minutesAgo(90), evidence: { fieldValues: {}, approverAccountIds: [DANA] } }),
      ],
    });
    const out = await getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps);
    expect(out.lastCheck?.decisions[0].approvals).toEqual([{ displayName: 'Dana Cho', at: minutesAgo(25), inGroup: true, group: 'Finance' }]);
    expect(out.history[0].decisions[0].approvals).toEqual([{ displayName: 'Dana Cho' }]);
    expect(out.canRequestApproval).toBe(false);
  });

  it("task 16p: the requester's own approval is listed and marked, never shown as the group's", async () => {
    const reason = 'When Amount is over $500, 1 Finance approval before Pay refund is required, but no valid approval was found.';
    const { deps } = await setup({
      decisions: [
        decision({
          result: 'block', reason, at: minutesAgo(5),
          evidence: { fieldValues: {}, approverAccountIds: [], approvals: [{ accountId: CALLER, displayName: 'Fakhri', at: minutesAgo(6), inGroup: true, requester: true }] },
        }),
      ],
    });
    const out = await getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps);
    const d = out.lastCheck!.decisions[0];
    expect(d.approvals).toEqual([{ displayName: 'Fakhri', at: minutesAgo(6), inGroup: true, requester: true }]);
    expect(d.reason).toBe('The requester approved, but no valid approval was found.');
  });

  it('fix round 1 S6: on a hidden policy, an approval carries no group membership (the group is policy content)', async () => {
    const { deps } = await setup({
      decisions: [
        decision({
          policyId: HIDDEN.id, ruleId: R2.id, result: 'block', reason: SECRET_REASON, at: minutesAgo(5),
          evidence: { fieldValues: {}, approverAccountIds: [], approvals: [
            { accountId: DANA, displayName: 'Dana Cho', at: minutesAgo(6), inGroup: false },
            { accountId: CALLER, displayName: 'Fakhri', at: minutesAgo(7), inGroup: true, requester: true },
          ] },
        }),
      ],
    });
    const out = await getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps);
    expect(out.lastCheck!.decisions[0].approvals).toEqual([
      { displayName: 'Dana Cho', at: minutesAgo(6) },
      { displayName: 'Fakhri', at: minutesAgo(7), requester: true },
    ]);
  });

  it('caps history at 20 decisions and offers no request when nothing is blocked', async () => {
    const many = Array.from({ length: 25 }, (_, i) => decision({ at: minutesAgo(10 + i) }));
    const { deps } = await setup({ decisions: many });
    const out = await getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps);
    expect(1 + out.history.length).toBe(20);
    expect(out.canRequestApproval).toBe(false);
    expect(out.request).toBeUndefined();
  });

  it('not governed: no rules, no decisions', async () => {
    const { deps } = await setup({ rules: [] });
    const out = await getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps);
    expect(out).toMatchObject({ governedBy: [], lastCheck: null, history: [], canRequestApproval: false, scopeUncertain: false });
  });

  it('a block whose rule is no longer active offers no request', async () => {
    const { deps } = await setup({ decisions: BLOCKED, rules: [{ ...R1, status: 'retired' }, R2] });
    const out = await getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps);
    expect(out.lastCheck?.result).toBe('block');
    expect(out.canRequestApproval).toBe(false);
  });
});

describe('requestApproval', () => {
  // Ruling: the comment never names the policy, even when the caller can view its page.
  const TEXT = `${HOST_PREFIX} Finance approval is needed before Pay refund (${HIDDEN_POLICY_LOWER} v1 §${N_REFUND}). Requested by Lee Lead.`;

  it("refuses an issue the caller can't view before any store read", async () => {
    const { deps, calls, posts } = await setup({ canViewIssue: false, decisions: BLOCKED });
    await expect(requestApproval({ issueKey: 'PAY-1' }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    expect(calls).toEqual([]);
    expect(posts).toEqual([]);
  });

  it('posts ONE comment as the caller with the exact text', async () => {
    const { deps, posts } = await setup({ decisions: BLOCKED });
    const out = await requestApproval({ issueKey: 'PAY-1' }, CONTEXT, deps);
    expect(out).toEqual({ posted: true, message: 'Asked for Finance approval in a comment on PAY-1.' });
    expect(posts).toEqual([{ issueKey: 'PAY-1', text: TEXT, ruleId: R1.id }]);
    expect(posts[0].text).not.toContain('Refund policy');
  });

  it("refuses when the blocking rule's policy page is hidden from the caller: nothing posted, no guard taken", async () => {
    const hiddenBlock = decision({ at: minutesAgo(5), policyId: HIDDEN.id, ruleId: R2.id, result: 'block', reason: SECRET_REASON });
    const { deps, posts, mem } = await setup({ decisions: [hiddenBlock] });
    await expect(requestApproval({ issueKey: 'PAY-1' }, CONTEXT, deps)).rejects.toThrow(HIDDEN_RULE_MESSAGE);
    expect(posts).toEqual([]);
    expect(HIDDEN_RULE_MESSAGE).not.toMatch(/Legal|Approve|Secret/);
    // The guard was never reserved: a reservation now is the first one in the window.
    expect(await mem.reserveLimit(`approval-request:PAY-1:${R2.id}`, windowStartIso(new Date(NOW), 600))).toBe(1);
    // And the panel offers no request for it.
    const panel = await getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps);
    expect(panel.canRequestApproval).toBe(false);
    expect(panel.request).toBeUndefined();
  });

  it('only when the last check was blocked', async () => {
    const passed = await setup({ decisions: [decision({ at: minutesAgo(5) })] });
    await expect(requestApproval({ issueKey: 'PAY-1' }, CONTEXT, passed.deps)).rejects.toThrow(NOT_BLOCKED_MESSAGE);
    const none = await setup();
    await expect(requestApproval({ issueKey: 'PAY-1' }, CONTEXT, none.deps)).rejects.toThrow(NOT_BLOCKED_MESSAGE);
    // An older block followed by a pass: not blocked now.
    const later = await setup({ decisions: [...BLOCKED.slice(0, 3), decision({ at: minutesAgo(1) })] });
    await expect(requestApproval({ issueKey: 'PAY-1' }, CONTEXT, later.deps)).rejects.toThrow(NOT_BLOCKED_MESSAGE);
    expect([...passed.posts, ...none.posts, ...later.posts]).toEqual([]);
  });

  it('only for a rule that is still active', async () => {
    const { deps, posts } = await setup({ decisions: BLOCKED, rules: [{ ...R1, status: 'retired' }, R2] });
    await expect(requestApproval({ issueKey: 'PAY-1' }, CONTEXT, deps)).rejects.toThrow(RULE_GONE_MESSAGE);
    expect(posts).toEqual([]);
  });

  it('refuses a repeat within 10 minutes (store guard and Rulebook comment)', async () => {
    const a = await setup({ decisions: BLOCKED });
    await requestApproval({ issueKey: 'PAY-1' }, CONTEXT, a.deps);
    await expect(requestApproval({ issueKey: 'PAY-1' }, CONTEXT, a.deps)).rejects.toThrow(ALREADY_REQUESTED_MESSAGE);
    expect(a.posts).toHaveLength(1);

    const recent = await setup({ decisions: BLOCKED, marks: [{ ruleId: R1.id, created: minutesAgo(9) }] });
    await expect(requestApproval({ issueKey: 'PAY-1' }, CONTEXT, recent.deps)).rejects.toThrow(ALREADY_REQUESTED_MESSAGE);
    expect(recent.posts).toEqual([]);

    const old = await setup({ decisions: BLOCKED, marks: [{ ruleId: R1.id, created: minutesAgo(11) }, { ruleId: 'other', created: minutesAgo(1) }] });
    await requestApproval({ issueKey: 'PAY-1' }, CONTEXT, old.deps);
    expect(old.posts).toHaveLength(1);
  });

  it("a caller who can't comment gets a plain refusal, and the guard back", async () => {
    let deny = true;
    const { deps, posts } = await setup({ decisions: BLOCKED, post: async () => { if (deny) throw new PlatformError(403, 'postApprovalRequest'); } });
    await expect(requestApproval({ issueKey: 'PAY-1' }, CONTEXT, deps)).rejects.toThrow(CANT_COMMENT_MESSAGE);
    deny = false;
    await requestApproval({ issueKey: 'PAY-1' }, CONTEXT, deps);
    expect(posts).toHaveLength(1);
  });

  it('L2: the per-issue/rule guard and a per-user read point are reserved before the app read of recent comments', async () => {
    const { deps, calls } = await setup({ decisions: BLOCKED });
    deps.guarded = async (_k, kind, run) => {
      calls.push(`guarded:${kind}`);
      return run();
    };
    deps.recentApprovalRequests = async () => {
      calls.push('recentApprovalRequests');
      return [];
    };
    await requestApproval({ issueKey: 'PAY-1' }, CONTEXT, deps);
    const at = (c: string) => calls.indexOf(c);
    expect(at('reserveLimit')).toBeGreaterThanOrEqual(0);
    expect(at('reserveLimit')).toBeLessThan(at('guarded:read'));
    expect(at('guarded:read')).toBeLessThan(at('recentApprovalRequests'));
  });

  it('L2: a repeat refused by the store guard, or a caller over the read limit, never reads Jira as the app', async () => {
    const reads: string[] = [];
    const a = await setup({ decisions: BLOCKED });
    a.deps.recentApprovalRequests = async (k) => (reads.push(k), []);
    await requestApproval({ issueKey: 'PAY-1' }, CONTEXT, a.deps);
    expect(reads).toEqual(['PAY-1']);
    await expect(requestApproval({ issueKey: 'PAY-1' }, CONTEXT, a.deps)).rejects.toThrow(ALREADY_REQUESTED_MESSAGE);
    expect(reads).toEqual(['PAY-1']);

    const b = await setup({ decisions: BLOCKED });
    b.deps.recentApprovalRequests = async (k) => (reads.push(k), []);
    const real = b.deps.guarded;
    b.deps.guarded = async () => { throw new LimitError(); };
    reads.length = 0;
    await expect(requestApproval({ issueKey: 'PAY-1' }, CONTEXT, b.deps)).rejects.toThrow(LimitError);
    expect(reads).toEqual([]);
    expect(b.posts).toEqual([]);
    // the per-issue guard was handed back: once under the limit again, the request goes through
    b.deps.guarded = real;
    await requestApproval({ issueKey: 'PAY-1' }, CONTEXT, b.deps);
    expect(b.posts).toHaveLength(1);
  });

  it('a failed post gives the guard back, so a retry works', async () => {
    let fail = true;
    const { deps, posts } = await setup({ decisions: BLOCKED, post: async () => { if (fail) throw new Error('jira down'); } });
    await expect(requestApproval({ issueKey: 'PAY-1' }, CONTEXT, deps)).rejects.toThrow('jira down');
    fail = false;
    await requestApproval({ issueKey: 'PAY-1' }, CONTEXT, deps);
    expect(posts).toHaveLength(1);
  });
});

describe('listPolicies', () => {
  it('UI gate 2 J-B1: tells project admins, and only them, whether Jira runs the check on the rules in force', async () => {
    const APP = '35c913d0-fae3-4e8c-a7f0-4f8bd57251ae';
    const check = { ruleKey: 'forge:expression-validator', parameters: { key: `ari:cloud:ecosystem::extension/${APP}/env-1/static/rulebook-validator` } };
    const { deps } = await setup();
    const reads: string[] = [];
    const ruleTransition = R1.scope.transitionId;
    Object.assign(deps, { appId: APP, getWorkflowTransitions: async (k: string) => (reads.push(k), [{ id: ruleTransition, name: R1.scope.transitionName, toStatusId: R1.scope.toStatusId, validators: [] }]) });
    const [row] = (await listPolicies({}, CONTEXT, deps)).policies;
    expect(row.enforcement).toEqual([{ transitionId: ruleTransition, transitionName: R1.scope.transitionName, state: 'missing' }]);
    expect(reads).toEqual([VISIBLE_POLICY.projectKey]);
    Object.assign(deps, { getWorkflowTransitions: async () => [{ id: ruleTransition, name: 'x', toStatusId: R1.scope.toStatusId, validators: [check] }, { id: ruleTransition, name: 'y', toStatusId: 'other', validators: [] }] });
    // N2: within 5 minutes the cached state answers, with no workflow read
    expect((await listPolicies({}, CONTEXT, deps)).policies[0].enforcement?.[0].state).toBe('missing');
    deps.now = () => new Date(Date.parse(NOW) + 6 * 60_000);
    expect((await listPolicies({}, CONTEXT, deps)).policies[0].enforcement?.[0].state).toBe('runs');
    // Not an admin of the project: no workflow read, no field.
    reads.length = 0;
    Object.assign(deps, {
      assertProjectAdmin: async () => { throw new AuthzError(); },
      getWorkflowTransitions: async (k: string) => (reads.push(k), []),
    });
    const [plain] = (await listPolicies({}, CONTEXT, deps)).policies;
    expect(plain.enforcement).toBeUndefined();
    expect(reads).toEqual([]);
  });

  it('lists only policies whose page the caller can view (one check per page)', async () => {
    const { deps, viewChecks } = await setup();
    const out = await listPolicies({}, CONTEXT, deps);
    expect(out.policies.map((p) => p.id)).toEqual([VISIBLE_POLICY.id]);
    expect(JSON.stringify(out)).not.toContain('Secret vendor policy');
    expect(viewChecks.sort()).toEqual(['1001', '2002']);
    expect(out.truncated).toBe(false);
    expect(out.anyPolicies).toBe(true);
  });

  it('anyPolicies: true when only hidden policies exist (no titles), false on an empty site', async () => {
    const hiddenOnly = await setup({ rules: [] });
    (hiddenOnly.deps.canViewPage as ReturnType<typeof vi.fn>).mockImplementation(async () => false);
    const out = await listPolicies({}, CONTEXT, hiddenOnly.deps);
    expect(out.policies).toEqual([]);
    expect(out.anyPolicies).toBe(true);
    expect(JSON.stringify(out)).not.toMatch(/Secret vendor policy|Refund policy/);
    const empty = new MemoryRepo(() => new Date(NOW));
    const none = await listPolicies({}, CONTEXT, { ...hiddenOnly.deps, repo: empty });
    expect(none.anyPolicies).toBe(false);
  });

  it('gives version, rules in force, last change and decisions in the last 30 days', async () => {
    const { deps } = await setup({
      decisions: [decision({ at: daysAgo(2) }), decision({ at: daysAgo(10), issueKey: 'PAY-3' }), decision({ at: daysAgo(45) })],
    });
    const [row] = (await listPolicies({}, CONTEXT, deps)).policies;
    expect(row).toMatchObject({ title: 'Refund policy', pageId: '1001', projectKey: 'PAY', version: 1, inForce: true, activeRules: 1, decisions30d: 2 });
    expect(row.lastChange).toBe(daysAgo(40));
  });

  it("counts transitions that couldn't be checked, only on issues and policies the caller can see (one search)", async () => {
    const notChecked = (over: Partial<Decision>) => decision({ result: 'not_checked', reason: "Couldn't check: PlatformError.", ...over });
    const { deps, searches } = await setup({
      visibleKeys: (k) => k !== 'PAY-9',
      decisions: [
        notChecked({ at: daysAgo(1) }),
        notChecked({ at: daysAgo(1), ruleId: 'other-rule' }), // same transition, second rule: counted once
        notChecked({ at: daysAgo(3), policyId: undefined, ruleId: undefined }), // failed before matching a policy
        notChecked({ at: daysAgo(2), issueKey: 'PAY-9' }), // issue the caller can't view
        notChecked({ at: daysAgo(2), policyId: HIDDEN.id, ruleId: R2.id, issueKey: 'PAY-4' }), // hidden policy
        notChecked({ at: daysAgo(40) }), // too old
      ],
    });
    const out = await listPolicies({}, CONTEXT, deps);
    expect(out.notChecked30d).toBe(2);
    expect(searches).toHaveLength(1);
    expect(searches[0].sort()).toEqual(['PAY-1', 'PAY-9']);
  });

  it('taste-3 ruling 4: the newest decisions on visible requests of visible policies, in the same one search, shaped as Decisions rows', async () => {
    const at = (m: number) => new Date(Date.parse(NOW) - m * 60_000).toISOString();
    const rows = [
      decision({ issueKey: 'PAY-7', policyId: HIDDEN.id, ruleId: R2.id, result: 'block', at: at(1), reason: SECRET_REASON }), // hidden policy
      decision({ issueKey: 'PAY-9', at: at(2) }), // a request the caller can't view
      ...Array.from({ length: 7 }, (_, i) => decision({ issueKey: `PAY-${10 + i}`, at: at(3 + i), result: i % 2 ? 'pass' : 'block' })),
      decision({ issueKey: 'PAY-30', policyId: undefined, ruleId: undefined, result: 'not_checked', at: at(4.5), reason: "Couldn't check: PlatformError." }),
    ];
    const { deps, searches } = await setup({ decisions: rows, visibleKeys: (k) => k !== 'PAY-9' });
    const out = await listPolicies({}, CONTEXT, deps);
    // expected from the inputs: visible policy or none, visible issue, newest first, RECENT_SHOWN of them
    const want = rows
      .filter((d) => (!d.policyId || d.policyId === VISIBLE_POLICY.id) && d.issueKey !== 'PAY-9')
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .slice(0, RECENT_SHOWN);
    expect(out.recent?.map((d) => [d.issueKey, d.result])).toEqual(want.map((d) => [d.issueKey, d.result]));
    expect(searches).toHaveLength(1); // the one visibility pass of the Policies home
    expect(searches.flat()).not.toContain('PAY-7');
    expect(JSON.stringify(out)).not.toContain(SECRET_REASON);
    expect(out.recent?.[0]).toMatchObject({ cite: { visible: true }, actor: 'Lee Lead' });
  });

  it('taste-3 ruling 4: a failed recent read leaves the list whole, without recent rows', async () => {
    const { deps } = await setup({ decisions: [decision({ at: daysAgo(1) })] });
    const real = deps.repo.listDecisions.bind(deps.repo);
    deps.repo.listDecisions = async (f) => (f?.policyIds ? Promise.reject(new Error('read failed')) : real(f));
    const out = await listPolicies({}, CONTEXT, deps);
    expect(out.recent).toBeUndefined();
    expect(out.policies).toHaveLength(1);
  });

  describe('30-day activity per policy (taste-2 ruling 5)', () => {
    const DAY = 86_400_000;
    /** n whole days and one hour ago: day index 29 - n of the 30-day window that ends now. */
    const dayIndexAgo = (n: number) => new Date(Date.parse(NOW) - n * DAY - 3_600_000).toISOString();
    const RESULTS: Decision['result'][] = ['block', 'pass', 'not_checked', 'indeterminate', 'not_applicable', 'override'];
    const KIND: Partial<Record<Decision['result'], 'blocked' | 'passed' | 'notChecked'>> = {
      block: 'blocked', pass: 'passed', not_checked: 'notChecked', indeterminate: 'notChecked',
    };
    /** Expected activity computed from the inputs: only the visible policy, visible issues, the last 30 days. */
    function expected(rows: { n: number; issueKey: string; policyId?: string; result: Decision['result'] }[], visible: (k: string) => boolean) {
      const days = Array.from({ length: 30 }, () => ({ blocked: 0, passed: 0, notChecked: 0 }));
      const total = { blocked: 0, passed: 0, notChecked: 0 };
      for (const r of rows) {
        const kind = KIND[r.result];
        if (r.policyId !== VISIBLE_POLICY.id || !visible(r.issueKey) || r.n > 29 || !kind) continue;
        total[kind]++;
        days[29 - r.n][kind]++;
      }
      return { ...total, days };
    }

    it('counts each outcome and each day over decisions on requests the caller can view, never a hidden one', async () => {
      const visible = (k: string) => k !== 'PAY-9';
      const rows = Array.from({ length: 48 }, (_, i) => ({
        n: (i * 7) % 35, // 0..34 days ago: some fall outside the window
        issueKey: i % 5 === 0 ? 'PAY-9' : `PAY-${(i % 4) + 1}`,
        policyId: i % 11 === 3 ? HIDDEN.id : VISIBLE_POLICY.id,
        result: RESULTS[i % RESULTS.length],
      }));
      const { deps, searches } = await setup({
        visibleKeys: visible,
        decisions: rows.map((r) => decision({
          at: dayIndexAgo(r.n), issueKey: r.issueKey, policyId: r.policyId, ruleId: r.policyId === HIDDEN.id ? R2.id : R1.id, result: r.result,
        })),
      });
      const out = await listPolicies({}, CONTEXT, deps);
      const want = expected(rows, visible);
      expect(want.blocked + want.passed + want.notChecked).toBeGreaterThan(0);
      expect(out.policies[0].activity30d).toEqual(want);
      expect(out.activitySince).toBe(new Date(Date.parse(NOW) - 30 * DAY).toISOString());
      expect(out.activityPartial).toBeUndefined();
      // the hidden issue was asked about (one search as the caller, the Decisions view's filter) and never counted
      expect(searches).toHaveLength(1);
      expect(searches[0]).toContain('PAY-9');
      const withHidden = expected(rows, () => true);
      expect(withHidden).not.toEqual(want);
      // nothing about the hidden policy or the hidden issue is in the answer
      expect(JSON.stringify(out)).not.toMatch(/PAY-9|Secret vendor policy/);
    });

    it('a policy whose only decisions are on requests the caller cannot view shows no checks, not their count', async () => {
      const { deps } = await setup({
        visibleKeys: (k) => k !== 'PAY-9',
        decisions: [decision({ issueKey: 'PAY-9', at: dayIndexAgo(1), result: 'block' }), decision({ issueKey: 'PAY-9', at: dayIndexAgo(3), result: 'pass' })],
      });
      const [row] = (await listPolicies({}, CONTEXT, deps)).policies;
      expect(row.activity30d).toEqual(expected([], () => true));
      // the site-wide figure stays a count over every request, as before
      expect(row.decisions30d).toBe(2);
    });

    it('checks at most 200 requests, 100 per search, and says when the counts are partial', async () => {
      const issues = 230;
      const { deps, searches } = await setup({
        decisions: Array.from({ length: issues }, (_, i) => decision({ issueKey: `PAY-${i + 1}`, at: new Date(Date.parse(NOW) - (i + 1) * 60_000).toISOString(), result: 'block' })),
      });
      const out = await listPolicies({}, CONTEXT, deps);
      expect(searches.map((k) => k.length)).toEqual([100, 100]);
      expect(out.activityPartial).toBe(true);
      expect(out.policies[0].activity30d?.blocked).toBe(200);
      // the newest requests are the ones counted
      expect(searches.flat()).toContain('PAY-1');
      expect(searches.flat()).not.toContain(`PAY-${issues}`);
    });

    it('decisions of hidden policies never use up the 500 the activity reads (the lean read asks for visible policies only)', async () => {
      const hidden = Array.from({ length: 600 }, (_, i) => decision({
        issueKey: 'PAY-7', policyId: HIDDEN.id, ruleId: R2.id, result: 'block', at: new Date(Date.parse(NOW) - (i + 1) * 1_000).toISOString(),
      }));
      const mine = [decision({ issueKey: 'PAY-1', at: dayIndexAgo(2), result: 'block' }), decision({ issueKey: 'PAY-2', at: dayIndexAgo(5), result: 'pass' })];
      const { deps, calls, searches } = await setup({ decisions: [...hidden, ...mine] });
      const out = await listPolicies({}, CONTEXT, deps);
      expect(out.policies[0].activity30d).toMatchObject({ blocked: 1, passed: 1, notChecked: 0 });
      expect(out.activityPartial).toBeUndefined();
      expect(calls).toContain('listActivity');
      // the only unfiltered-by-policy read left is the not-checked one; the hidden policy's issue is never searched
      expect(searches.flat()).not.toContain('PAY-7');
    });

    it("a failed activity read leaves the not-checked warning (and the other way round)", async () => {
      const nc = decision({ issueKey: 'PAY-3', at: dayIndexAgo(1), result: 'not_checked', reason: "Couldn't check: PlatformError." });
      const a = await setup({ decisions: [nc, decision({ at: dayIndexAgo(2), result: 'block' })] });
      a.deps.repo.listActivity = async () => { throw new Error('read failed'); };
      const outA = await listPolicies({}, CONTEXT, a.deps);
      expect(outA.notChecked30d).toBe(1);
      expect(outA.policies[0].activity30d).toBeUndefined();
      expect(outA.activitySince).toBeUndefined();

      const b = await setup({ decisions: [nc, decision({ at: dayIndexAgo(2), result: 'block' })] });
      const realList = b.deps.repo.listDecisions.bind(b.deps.repo);
      b.deps.repo.listDecisions = async (f) => (f?.result === 'not_checked' ? Promise.reject(new Error('read failed')) : realList(f));
      const outB = await listPolicies({}, CONTEXT, b.deps);
      expect(outB.notChecked30d).toBe(0);
      expect(outB.policies[0].activity30d).toMatchObject({ blocked: 1, passed: 0, notChecked: 1 });
    });

    it('when the visibility search fails, the list still answers, with no activity and no not-checked count', async () => {
      const { deps } = await setup({ decisions: [decision({ at: dayIndexAgo(1) })] });
      deps.visibleIssueKeys = vi.fn(async () => { throw new PlatformError(500, 'visibleIssueKeys'); });
      const out = await listPolicies({}, CONTEXT, deps);
      expect(out.policies).toHaveLength(1);
      expect(out.policies[0].activity30d).toBeUndefined();
      expect(out.activitySince).toBeUndefined();
      expect(out.notChecked30d).toBe(0);
    });
  });

  it('deep link: focuses a rule only when the caller can view its policy page', async () => {
    const { deps } = await setup();
    expect((await listPolicies({ focusRuleId: R1.id }, CONTEXT, deps)).focus).toEqual({ policyId: VISIBLE_POLICY.id, ruleId: R1.id });
    expect((await listPolicies({ focusRuleId: R2.id }, CONTEXT, deps)).focus).toEqual({ hidden: true });
    expect((await listPolicies({ focusRuleId: 'no-such-rule' }, CONTEXT, deps)).focus).toEqual({ hidden: true });
    expect((await listPolicies({ focusRuleId: "x' OR 1=1" }, CONTEXT, deps)).focus).toBeUndefined();
  });

  it('requires a caller', async () => {
    const { deps, calls } = await setup();
    await expect(listPolicies({}, {}, deps)).rejects.toThrow(AuthzError);
    expect(calls).toEqual([]);
  });
});

describe('getPolicyRules', () => {
  it("returns a visible policy's rules in force with their sentences; refuses a hidden one like a missing one", async () => {
    const { deps } = await setup();
    const out = await getPolicyRules({ policyId: VISIBLE_POLICY.id }, CONTEXT, deps);
    expect(out.rules).toHaveLength(1);
    expect(out.rules[0]).toMatchObject({ id: R1.id, version: 1, n: N_REFUND, sentence: REFUND.text, ns: [N_REFUND], sentences: [REFUND.text] });
    expect(ruleSentence(out.rules[0].rule)).toBe('When Refund amount is over $500, unless Customer tier is Enterprise, require 1 Finance approval before Pay refund.');
    await expect(getPolicyRules({ policyId: HIDDEN.id }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    await expect(getPolicyRules({ policyId: 'nope' }, CONTEXT, deps)).rejects.toThrow(AuthzError);
  });
});

describe('listDecisions (audit)', () => {
  const many = Array.from({ length: 60 }, (_, i) =>
    decision({ issueKey: `PAY-${i + 1}`, at: new Date(Date.parse(NOW) - (i + 1) * 60_000).toISOString() }));
  const odd = (k: string) => Number(k.split('-')[1]) % 2 === 1;

  it("never returns rows on issues the caller can't view; ONE search per page of 50", async () => {
    const { deps, searches } = await setup({ decisions: many, visibleKeys: odd });
    const first = await listDecisions({}, CONTEXT, deps);
    expect(searches).toHaveLength(1);
    expect(searches[0]).toHaveLength(DECISION_PAGE);
    expect(first.decisions.every((d) => odd(d.issueKey))).toBe(true);
    expect(first.decisions).toHaveLength(25);
    expect(first.decisions[0].issueKey).toBe('PAY-1'); // newest first
    expect(first.nextCursor).not.toBeNull();
    // security gate 2 L8: a "more pages" flag, never how many rows (visible or not) were looked at
    expect(first.morePages).toBe(true);
    expect(first).not.toHaveProperty('scanned');

    const second = await listDecisions({ cursor: first.nextCursor }, CONTEXT, deps);
    expect(searches).toHaveLength(2);
    expect(searches[1]).toHaveLength(10);
    expect(second.decisions.map((d) => d.issueKey)).toEqual(['PAY-51', 'PAY-53', 'PAY-55', 'PAY-57', 'PAY-59']);
    expect(second.nextCursor).toBeNull();
    const all = JSON.stringify([first, second]);
    for (let i = 2; i <= 60; i += 2) expect(all).not.toContain(`"PAY-${i}"`);
  });

  it('taste-3 ruling 2: with visibleIssues wired, the same ONE search also gives each row its issue type; avatars come with the names', async () => {
    const { deps, searches } = await setup({ decisions: many.slice(0, 6), visibleKeys: odd });
    const typed: string[][] = [];
    const types = (k: string) => (Number(k.split('-')[1]) % 3 === 0 ? { name: 'Bug' } : { name: 'Task', iconUrl: `https://acme.atlassian.net/icons/task.svg` });
    deps.visibleIssues = vi.fn(async (keys: string[]) => {
      typed.push(keys);
      return new Map(keys.filter(odd).map((k) => [k, types(k)] as const));
    });
    const avatar = (id: string) => `https://secure.gravatar.com/avatar/${id}`;
    deps.getUsers = vi.fn(async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, { displayName: id === CALLER ? 'Lee Lead' : 'Someone', avatarUrl: avatar(id) }])));
    const names = vi.spyOn(deps, 'getUserDisplayNames');
    const out = await listDecisions({}, CONTEXT, deps);
    // one visibility search in all (visibleIssueKeys is not called as well), and still only visible rows
    expect(typed).toHaveLength(1);
    expect(searches).toHaveLength(0);
    expect(names).not.toHaveBeenCalled();
    const want = many.slice(0, 6).map((d) => d.issueKey).filter(odd);
    expect(out.decisions.map((d) => d.issueKey)).toEqual(want);
    expect(out.decisions.map((d) => d.issueType)).toEqual(want.map(types));
    expect(out.decisions.every((d) => d.actor === 'Lee Lead' && d.actorAvatar === avatar(CALLER))).toBe(true);
  });

  it('taste-3 ruling 2: without visibleIssues or getUsers, rows carry no type and no avatar (and the old reads are used)', async () => {
    const { deps, searches } = await setup({ decisions: many.slice(0, 3) });
    const out = await listDecisions({}, CONTEXT, deps);
    expect(searches).toHaveLength(1);
    expect(out.decisions.some((d) => 'issueType' in d || 'actorAvatar' in d)).toBe(false);
    expect(out.decisions[0].actor).toBe('Lee Lead');
  });

  it('page-gates reasons and applies the filters', async () => {
    const { deps } = await setup({
      decisions: [
        decision({ at: daysAgo(1), policyId: HIDDEN.id, ruleId: R2.id, result: 'block', reason: SECRET_REASON }),
        decision({ at: daysAgo(2), result: 'block' }),
        decision({ at: daysAgo(3) }),
        decision({ at: daysAgo(20), result: 'block' }),
      ],
    });
    const blocks = await listDecisions({ result: 'block', from: daysAgo(7) }, CONTEXT, deps);
    expect(blocks.decisions.map((d) => d.at)).toEqual([daysAgo(1), daysAgo(2)]);
    expect(blocks.decisions[0].reason).toBe(`Blocked by a Rulebook policy (v1 §${N_EXEMPT}).`); // UI gate 2 J-m12
    expect(blocks.decisions[0].cite?.policy).toBe(HIDDEN_POLICY);
    expect(JSON.stringify(blocks)).not.toContain(SECRET_REASON);
    const byPolicy = await listDecisions({ policyId: VISIBLE_POLICY.id, to: daysAgo(2.5) }, CONTEXT, deps);
    expect(byPolicy.decisions.map((d) => d.at)).toEqual([daysAgo(3), daysAgo(20)]);
  });

  it('a hidden rule shows no transition, group, approver group or field names (raw field ids only)', async () => {
    const { deps } = await setup({
      decisions: [decision({
        at: daysAgo(1), policyId: HIDDEN.id, ruleId: R2.id, result: 'block', reason: SECRET_REASON,
        evidence: {
          fieldValues: { customfield_amount: 750 }, approverAccountIds: [DANA], timestamps: {},
          approvals: [{ accountId: DANA, displayName: 'Dana Cho', at: daysAgo(1.1), inGroup: true }],
        },
      })],
    });
    const [d] = (await listDecisions({}, CONTEXT, deps)).decisions;
    expect(d.cite?.visible).toBe(false);
    expect(d.transitionName).toBeUndefined();
    expect(d.group).toBeUndefined();
    // review fix S6: not even whether the approver is in the (hidden) group
    expect(d.approvals).toEqual([{ displayName: 'Dana Cho', at: daysAgo(1.1) }]);
    expect(d.fieldValues).toEqual([{ id: 'customfield_amount', name: 'customfield_amount', value: '750' }]);
    expect(JSON.stringify(d)).not.toMatch(/Legal|Approve|Refund amount|Secret/);
  });

  it('a decision whose rule is gone (cite missing) shows no rule details either', async () => {
    const { deps } = await setup({
      decisions: [decision({ at: daysAgo(1), ruleId: 'rule-deleted', evidence: { fieldValues: { customfield_amount: 750 }, approverAccountIds: [], timestamps: {} } })],
    });
    const [d] = (await listDecisions({}, CONTEXT, deps)).decisions;
    expect(d.cite).toBeUndefined();
    expect(d.transitionName).toBeUndefined();
    expect(d.fieldValues).toEqual([{ id: 'customfield_amount', name: 'customfield_amount', value: '750' }]);
  });

  it("a policyId filter for a page the caller can't view is refused like a missing policy, before any row is read", async () => {
    const { deps, calls, searches } = await setup({ decisions: [decision({ at: daysAgo(1), policyId: HIDDEN.id, ruleId: R2.id })] });
    await expect(listDecisions({ policyId: HIDDEN.id }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    await expect(listDecisions({ policyId: 'no-such-policy' }, CONTEXT, deps)).rejects.toThrow(AuthzError);
    expect(calls).not.toContain('listDecisions');
    expect(searches).toEqual([]);
  });

  it('nothing to show makes no search; a forged cursor is refused', async () => {
    const { deps, searches } = await setup();
    expect(await listDecisions({}, CONTEXT, deps)).toEqual({ decisions: [], morePages: false, nextCursor: null });
    expect(searches).toEqual([]);
    await expect(listDecisions({ cursor: 'not-a-cursor' }, CONTEXT, deps)).rejects.toThrow(HomeInputError);
  });
});

describe('decision wording (one rule sentence + an outcome clause)', () => {
  it('cites every source sentence of a rule', async () => {
    const both: Rule = { ...R1, sentenceIds: [REFUND.id, EXEMPT.id] };
    const { deps } = await setup({ rules: [both, R2] });
    const out = await getIssueGovernance({ issueKey: 'PAY-1' }, CONTEXT, deps);
    const g = out.governedBy.find((x) => x.ruleId === R1.id)!;
    expect(g.cite.ns).toEqual([N_REFUND, N_EXEMPT]);
    expect(g.cite.sentences).toEqual([REFUND.text, EXEMPT.text]);
  });

  it('outcome clauses: pass, block (none / some of N), did not apply, and plain copy for unchecked rows old and new', () => {
    const rule = { requirement: { group: 'Finance', minCount: 2 } };
    const ev = (inGroup: boolean[]) => ({ fieldValues: {}, approverAccountIds: [], timestamps: {}, approvals: inGroup.map((g, i) => ({ accountId: `a${i}`, displayName: 'X', at: NOW, inGroup: g })) });
    expect(outcomeClause({ result: 'block', reason: 'x', evidence: ev([false]) }, rule)).toBe('No Finance approval found.');
    expect(outcomeClause({ result: 'block', reason: 'x', evidence: ev([true, false]) }, rule)).toBe('Only 1 of 2 Finance approvals found.');
    expect(outcomeClause({ result: 'block', reason: 'but only 1 valid approval was found.', evidence: { fieldValues: {}, approverAccountIds: [], timestamps: {} } }, rule))
      .toBe('Only 1 of 2 Finance approvals found.');
    expect(outcomeClause({ result: 'pass', reason: 'x', evidence: ev([true]) }, { requirement: { group: 'Finance', minCount: 1 } })).toBe('Finance approval found.');
    expect(outcomeClause({ result: 'not_applicable', reason: 'The rule does not apply because the condition "Amount is over $500" is not met.', evidence: undefined as never }))
      .toBe("Didn't apply: “Amount is over $500” wasn't true.");
    expect(outcomeClause({ result: 'not_applicable', reason: 'The rule does not apply because of the exception "Customer plan is Enterprise".', evidence: undefined as never }))
      .toBe("Didn't apply: the exception “Customer plan is Enterprise” matched.");
    expect(outcomeClause({ result: 'not_checked', reason: "Couldn't check: PlatformError.", evidence: undefined as never })).toBe(NOT_CHECKED_INTERNAL);
    expect(outcomeClause({ result: 'not_checked', reason: NOT_CHECKED_INTERNAL, evidence: undefined as never })).toBe(NOT_CHECKED_INTERNAL);
    expect(outcomeClause({ result: 'indeterminate', reason: "Couldn't check right now: PlatformError.", evidence: undefined as never })).toBe(NOT_CHECKED_PLATFORM);
    expect(outcomeClause({ result: 'indeterminate', reason: 'Refund amount is empty', evidence: undefined as never }))
      .toBe('Not checked: Refund amount is empty, so Rulebook refused the transition.');
  });

  it("a missing field is said as the rule's field, for a caller who can view the policy only (round-2 fix 2)", async () => {
    const field = R1.conditions[0].fieldName;
    const stored = `Field ${field} was not found on this issue.`;
    const { deps } = await setup({
      decisions: [
        decision({ at: daysAgo(1), result: 'not_checked', reason: stored }),
        decision({ at: daysAgo(2), result: 'not_checked', reason: `Field ${R2.conditions[0].fieldName} was not found on this issue.`, policyId: R2.policyId, ruleId: R2.id }),
      ],
    });
    const [visible, hidden] = (await listDecisions({}, CONTEXT, deps)).decisions;
    expect(visible.reason).toBe(notCheckedField(field));
    expect(notCheckedKind(visible.reason)).toBe('field');
    expect(hidden.reason).toBe(`Let through: a Rulebook policy (v1 §${N_EXEMPT}) couldn't be checked.`);
    expect(notCheckedKind(hidden.reason)).toBeNull();
  });

  it('a missing-field row with no rule or policy never names the field (no rule at hand: the internal-error clause)', async () => {
    const field = R1.conditions[0].fieldName;
    const { deps } = await setup({
      decisions: [decision({ at: daysAgo(1), result: 'not_checked', reason: `Field ${field} was not found on this issue.`, policyId: undefined, ruleId: undefined, ruleVersion: undefined })],
    });
    const [d] = (await listDecisions({}, CONTEXT, deps)).decisions;
    expect(d.reason).toBe(NOT_CHECKED_INTERNAL);
    expect(d.reason).not.toContain(field);
    expect(notCheckedKind(d.reason)).toBe('internal');
  });

  it('an old raw error reason never reaches the view', async () => {
    const { deps } = await setup({ decisions: [decision({ at: daysAgo(1), result: 'not_checked', reason: "Couldn't check: TypeError." })] });
    const [d] = (await listDecisions({}, CONTEXT, deps)).decisions;
    expect(d.reason).toBe(NOT_CHECKED_INTERNAL);
    expect(JSON.stringify(d)).not.toContain('TypeError');
  });

  it('policy coverage: sentences of the version in force that its rules cite', async () => {
    const { deps } = await setup();
    const [row] = (await listPolicies({}, CONTEXT, deps)).policies;
    expect(row.coverage).toEqual({ mapped: 1, total: SENTENCES.length });
  });

  it('coverage and enforcement read rules and versions with one set query each, however many policies (gate 2 M1(b))', async () => {
    const APP = '35c913d0-fae3-4e8c-a7f0-4f8bd57251ae';
    const count = async (n: number) => {
      const { deps, mem, calls } = await setup();
      for (let i = 0; i < n; i++) {
        const p = { ...VISIBLE_POLICY, id: `policy-extra-${i}`, pageId: String(3000 + i), title: `Extra ${i}` };
        await mem.upsertPolicy(p);
        await mem.saveVersion({ id: `${p.id}-v1`, policyId: p.id, version: 1, pageVersion: 3, sentences: SENTENCES, publishedAt: daysAgo(40) });
        await mem.saveRules([{ ...R1, id: `rule-extra-${i}`, policyId: p.id }]);
      }
      Object.assign(deps, { appId: APP, getWorkflowTransitions: async () => [], canViewPage: async (id: string) => id !== HIDDEN.pageId });
      const out = await listPolicies({}, CONTEXT, deps);
      expect(out.policies).toHaveLength(n + 1);
      for (const row of out.policies) expect(row.coverage).toEqual({ mapped: 1, total: SENTENCES.length });
      return calls;
    };
    const one = await count(0);
    const many = await count(8);
    expect(many.length).toBe(one.length);
    expect(many.filter((c) => c === 'getVersion' || c === 'listRules')).toEqual([]);
    expect(many.filter((c) => c === 'getVersions')).toHaveLength(1);
    expect(many.filter((c) => c === 'listRulesForPolicies')).toHaveLength(1);
  });
});

describe('homeResolver', () => {
  it('typed refusals keep their message; anything else is generic; consent reaches the platform', async () => {
    const { deps } = await setup({ canViewIssue: false });
    const wrapped = homeResolver(getIssueGovernance, () => deps);
    expect(await wrapped({ payload: { issueKey: 'PAY-1' }, context: CONTEXT })).toEqual({ ok: false, error: AUTHZ_MESSAGE });
    const boom = homeResolver(async () => { throw new Error('secret detail'); }, () => deps);
    expect(await boom({ context: CONTEXT })).toEqual({ ok: false, error: HOME_GENERIC });
    const consent = homeResolver(async () => { throw Object.assign(new Error('x'), { name: 'NEEDS_AUTHENTICATION_ERR' }); }, () => deps);
    await expect(consent({ context: CONTEXT })).rejects.toThrow('x');
  });

  it('the caller comes from the context, never the payload', async () => {
    const { deps } = await setup({ decisions: BLOCKED });
    const wrapped = homeResolver(requestApproval, () => deps);
    expect(await wrapped({ payload: { issueKey: 'PAY-1', accountId: CALLER }, context: {} })).toEqual({ ok: false, error: AUTHZ_MESSAGE });
  });
});

describe('browse limiter on the home lists (security gate 2 M1(a))', () => {
  /** A real limiter over its own store, already at the caller's browse cap. */
  async function overBrowse(deps: HomeDeps) {
    const { createLimiter, LIMITS } = await import('../../src/security/limits');
    const counters = new MemoryRepo(() => new Date(NOW));
    const limiter = createLimiter(counters, () => new Date(NOW));
    const kinds: string[] = [];
    deps.guarded = (key, kind, run) => {
      kinds.push(kind);
      return limiter.guarded(key, kind, run);
    };
    const cap = LIMITS.browse.buckets[0].limit;
    for (let i = 0; i < cap; i++) await limiter.guarded({ user: CALLER }, 'browse', async () => 'ok');
    return kinds;
  }

  it('listPolicies and listDecisions charge one browse point each, before any read', async () => {
    const { deps, calls } = await setup({ decisions: BLOCKED });
    const kinds: string[] = [];
    deps.guarded = async (_k, kind, run) => {
      kinds.push(`${kind}@${calls.length}`);
      return run();
    };
    await listPolicies({}, CONTEXT, deps);
    const afterPolicies = calls.length;
    await listDecisions({}, CONTEXT, deps);
    expect(afterPolicies).toBeGreaterThan(0);
    // each charge came before that route's first store call
    expect(kinds.filter((k) => k.startsWith('browse'))).toEqual(['browse@0', `browse@${afterPolicies}`]);
    expect(calls.length).toBeGreaterThan(afterPolicies);
  });

  it('over the limit: the limit copy, and no store read, page check or issue search', async () => {
    const { deps, calls, viewChecks, searches } = await setup({ decisions: BLOCKED });
    await overBrowse(deps);
    for (const fn of [listPolicies, listDecisions]) {
      const res = await homeResolver(fn as never, () => deps)({ payload: {}, context: CONTEXT });
      expect(res).toEqual({ ok: false, error: LIMIT_MESSAGE });
    }
    expect(calls).toEqual([]);
    expect(viewChecks).toEqual([]);
    expect(searches).toEqual([]);
  });

  it('a bad cursor is refused before the limiter (input checks are never charged)', async () => {
    const { deps } = await setup();
    const kinds = await overBrowse(deps);
    kinds.length = 0;
    await expect(listDecisions({ cursor: '!!' }, CONTEXT, deps)).rejects.toThrow(HomeInputError);
    expect(kinds).toEqual([]);
  });
});
