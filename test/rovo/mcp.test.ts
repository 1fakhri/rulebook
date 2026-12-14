import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Task 16j: check-policy as an MCP tool (manifest `rovo:mcp`). An MCP call runs as the invoking user and Forge may
 * refuse app-identity calls for it, so the production wiring of the action (src/index.ts rovoCheckDeps) must make no
 * asApp call at all. Here asApp() throws, and every platform read is answered as the user from the fixtures below.
 */
const env = vi.hoisted(() => ({
  appCalls: 0,
  /** Can the caller view the policy page (GET /wiki/api/v2/pages/{id} as the user)? */
  pageVisible: true,
  /** JSM approvals on the issue. */
  approved: false,
  /** Status of the approvers' groups read as the user (403 without "Browse users and groups"). */
  groupsStatus: 200,
  consent: false,
  userPaths: [] as string[],
  projectType: 'business',
  approvals404: false,
  hiddenFields: [] as string[],
  requestTypeField: false,
  requestTypeValue: null as string | null,
}));

vi.mock('@forge/resolver', () => ({
  default: class {
    define() {}
    getDefinitions() {
      return () => ({});
    }
  },
}));
vi.mock('@forge/events', () => ({ Queue: class { async push() {} } }));
vi.mock('@forge/sql', () => ({
  sql: {
    executeDDL: async () => { throw new Error('no sql in this test'); },
    prepare: () => ({ bindParams: () => ({ execute: async () => { throw new Error('no sql in this test'); } }) }),
  },
}));
vi.mock('@forge/api', async () => {
  const { userAnswer } = await import('./mcpFixtures');
  const route = (s: TemplateStringsArray, ...v: unknown[]) =>
    s.reduce((a, p, i) => a + p + (i < v.length ? encodeURIComponent(String(v[i])) : ''), '');
  const asUser = {
    requestJira: async (path: string) => userAnswer(env, 'jira', path),
    requestConfluence: async (path: string) => userAnswer(env, 'confluence', path),
  };
  return {
    default: {
      asUser: () => asUser,
      asApp: () => {
        env.appCalls++;
        throw new Error('asApp is not allowed for this invocation');
      },
    },
    route,
    assumeTrustedRoute: (s: string) => s,
    getAppContext: () => ({ appAri: { appId: 'app-1' }, appVersion: '8.26.0', environmentType: 'PRODUCTION' }),
  };
});

import { evaluateRule } from '../../src/domain/evaluate';
import type { Rule } from '../../src/domain/rules';
import { splitSentences } from '../../src/domain/sentences';
import { rovoCheckDeps } from '../../src/index';
import {
  CONSENT_MESSAGE, HIDDEN_POLICY, HIDDEN_SOURCE, POLICY_QUOTE_NOTE, UNCONFIRMED_WHY, checkPolicy, rovoAction, unconfirmedReason, type RovoDeps,
} from '../../src/rovo/actions';
import { userCheckDeps } from '../../src/rovo/checkDeps';
import { createLimiter } from '../../src/security/limits';
import { MemoryRepo } from '../../src/store/memoryRepo';
import type { Policy } from '../../src/store/repo';
import { AMOUNT_RULE, POLICY_XHTML } from '../fixtures/policies';
import { APPROVED_AT, DANA, ISSUE_FIELDS, PAGE_ID, REQUESTER } from './mcpFixtures';

const NOW = '2026-07-10T12:00:00.000Z';
const LEAD = 'acc-lead';
/** What an MCP call brings: the invoking user, and no Rovo agent in the payload context. */
const MCP_CONTEXT = { principal: { accountId: LEAD }, installContext: 'ari:cloud:jira::site/1' };
const SENTENCES = splitSentences(POLICY_XHTML);
const REFUND = SENTENCES[1];
const SECTION = SENTENCES.findIndex((s) => s.id === REFUND.id) + 1;
const POLICY: Policy = {
  id: AMOUNT_RULE.policyId, pageId: PAGE_ID, spaceKey: 'OPS', title: 'Refund policy', currentVersion: 3,
  ownerAccountId: LEAD, createdAt: '2026-07-01T00:00:00.000Z', projectKey: 'PAY',
};
const RULE: Rule = { ...AMOUNT_RULE, version: 3, status: 'active', sentenceIds: [REFUND.id] };

/** The production wiring of the action (src/index.ts), with the store and limiter in memory. */
async function wired(rules: Rule[] = [RULE]) {
  const repo = new MemoryRepo(() => new Date(NOW));
  await repo.upsertPolicy(POLICY);
  await repo.saveVersion({ id: 'pv3', policyId: POLICY.id, version: 3, pageVersion: 7, sentences: SENTENCES, publishedAt: NOW });
  await repo.saveRules(rules);
  const limiter = createLimiter(repo, () => new Date(NOW));
  const charges: { user: string; kind: string }[] = [];
  const deps: RovoDeps = {
    ...rovoCheckDeps(),
    repo,
    prepare: async () => {},
    guarded: (key, kind, run) => {
      charges.push({ user: key.user, kind });
      return limiter.guarded(key, kind, run);
    },
    now: () => new Date(NOW),
  };
  return { deps, repo, charges };
}

/** The evaluator's own reason for the fixture issue, so the expected answer is derived, never typed in. */
const evaluated = (approved: boolean) =>
  evaluateRule(RULE, {
    fields: { customfield_amount: ISSUE_FIELDS.customfield_amount, customfield_tier: ISSUE_FIELDS.customfield_tier.value },
    approvals: approved ? [{ accountId: DANA, displayName: 'Dana', decision: 'approved', at: APPROVED_AT, groups: ['Finance'] }] : [],
    requesterAccountId: REQUESTER,
    transitionAt: NOW,
  });

beforeEach(() => {
  Object.assign(env, {
    appCalls: 0, pageVisible: true, approved: false, groupsStatus: 200, consent: false, userPaths: [],
    projectType: 'business', approvals404: false, hiddenFields: [], requestTypeField: false, requestTypeValue: null,
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('check-policy over MCP (Task 16j): every read as the caller', () => {
  it('the dry-run reads (issue, history, approvals, groups, Request Type field) all go through asUser', async () => {
    env.approved = true;
    const check = userCheckDeps();
    await check.getIssue('PAY-1', ['project']);
    await check.getTransitionsHistory('PAY-1');
    await check.getApprovals('PAY-1');
    await check.getUserGroups(DANA);
    await check.getRequestTypeFieldId();
    expect(env.appCalls).toBe(0);
    expect(env.userPaths.map((p) => p.split('?')[0])).toEqual([
      '/rest/api/3/issue/PAY-1', '/rest/api/3/issue/PAY-1/changelog', '/rest/servicedeskapi/request/PAY-1/approval',
      '/rest/api/3/user/groups', '/rest/api/3/field',
    ]);
  });

  it('the Request Type field id is read once per invocation, never shared between invocations (minor 5)', async () => {
    const fieldReads = () => env.userPaths.filter((p) => p === '/rest/api/3/field').length;
    const one = userCheckDeps();
    await one.getRequestTypeFieldId();
    await one.getRequestTypeFieldId();
    expect(fieldReads()).toBe(1);
    await userCheckDeps().getRequestTypeFieldId();
    expect(fieldReads()).toBe(2);
    expect(env.appCalls).toBe(0);
  });

  for (const approved of [false, true]) {
    it(`answers in one self-contained line, ${approved ? 'with' : 'without'} the Finance approval, and never calls asApp`, async () => {
      env.approved = approved;
      const { deps } = await wired();
      const out = await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, deps);
      const want = evaluated(approved);
      expect(want.result).toBe(approved ? 'pass' : 'block');
      const ask = `Would moving PAY-1 to ${RULE.scope.transitionName} be allowed now?`;
      // Run 8 I1: the title is quoted (page text), and the note frames titles as data too
      const source = `§${SECTION} of "${POLICY.title}" v${RULE.version}`;
      expect(out.answer).toBe(
        approved
          ? `${ask} Yes: ${source} applies, and PAY-1 meets every Rulebook rule that applies now. ${want.reason}`
          : `${ask} No: ${source} applies. ${want.reason}`,
      );
      expect(out.wouldPassNow).toBe(approved);
      expect(out.note).toBe(POLICY_QUOTE_NOTE);
      expect(out.governedBy).toEqual([expect.objectContaining({ policy: POLICY.title, citation: `v3 §${SECTION}`, sentence: REFUND.text })]);
      expect(env.appCalls).toBe(0);
      // the caller's own checks ran as the caller too
      expect(env.userPaths).toContain('/rest/api/3/issue/PAY-1?fields=id');
      expect(env.userPaths).toContain(`/wiki/api/v2/pages/${PAGE_ID}`);
    });
  }

  it('a policy page the caller cannot view: no title, no §, no sentence anywhere in the result', async () => {
    env.pageVisible = false;
    const { deps } = await wired();
    const out = await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, deps);
    expect(out.answer).toBe(`Would moving PAY-1 be allowed now? No: ${HIDDEN_SOURCE} would refuse this move.`);
    expect(out.governedBy).toEqual([{ ruleId: RULE.id, policy: HIDDEN_POLICY, citation: `v${RULE.version}`, sentence: '', result: 'block' }]);
    const all = JSON.stringify(out);
    // Run 8 L2: no title, §, sentence, group, transition, field or threshold
    for (const secret of [POLICY.title, REFUND.text, '§', RULE.requirement.group, RULE.scope.transitionName, RULE.conditions[0].fieldName, String(RULE.conditions[0].value)]) {
      expect(all, secret).not.toContain(secret);
    }
    expect(env.appCalls).toBe(0);
  });

  it("an empty rule field: no, because Rulebook can't check it; an issue of a project without rules: yes", async () => {
    const { deps } = await wired();
    const saved = ISSUE_FIELDS.customfield_amount;
    (ISSUE_FIELDS as Record<string, unknown>).customfield_amount = null;
    try {
      const out = await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, deps);
      const why = evaluateRule(RULE, { fields: { customfield_amount: null, customfield_tier: 'Standard' }, approvals: [], requesterAccountId: REQUESTER, transitionAt: NOW });
      expect(why.result).toBe('indeterminate');
      expect(out.wouldPassNow).toBe(false);
      expect(out.answer).toBe(
        `Would moving PAY-1 to ${RULE.scope.transitionName} be allowed now? No: §${SECTION} of "${POLICY.title}" v${RULE.version} applies. ` +
        `Rulebook can't check it now (${why.reason.replace(/\.$/, '')}), so it would refuse the move.`,
      );
    } finally {
      (ISSUE_FIELDS as Record<string, unknown>).customfield_amount = saved;
    }
    const other = await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, { ...deps, repo: new MemoryRepo(() => new Date(NOW)) });
    expect(other.answer).toBe(`Yes: ${other.reason.slice('Yes. '.length)}`);
    expect(other.answer).toContain('No active Rulebook rule governs project PAY');
  });

  it('charges its own check limiter: one point per call, keyed by the caller, never the shared read bucket (Run 8 L3)', async () => {
    const { deps, repo, charges } = await wired();
    await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, deps);
    await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, deps);
    expect(charges).toEqual([{ user: LEAD, kind: 'check' }, { user: LEAD, kind: 'check' }]);
    // the next reservation in this hour is the third: nothing else was charged
    expect(await repo.reserveLimit(`check:user:${LEAD}`, NOW)).toBe(3);
    expect(await repo.reserveLimit(`read:user:${LEAD}`, NOW)).toBe(1);
    expect(await repo.reserveLimit('read:install:install', NOW)).toBe(1);
  });

  describe('where the caller sees less than the validator, never "yes" (Run 8 L1)', () => {
    const unconfirmed = (why: keyof typeof UNCONFIRMED_WHY) => unconfirmedReason('PAY-1', why);

    it('(a) a service desk request whose approvals answer 404 to the caller: null, not a history fallback', async () => {
      Object.assign(env, { projectType: 'service_desk', approvals404: true });
      const { deps } = await wired();
      const out = await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, deps);
      expect(out).toMatchObject({ wouldPassNow: null, answer: unconfirmed('approvals'), reason: unconfirmed('approvals') });
      // the same 404 on a project that isn't a service desk is "no JSM approvals": the answer stands
      Object.assign(env, { projectType: 'business' });
      const plain = await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, deps);
      expect(plain.wouldPassNow).toBe(evaluated(false).result === 'pass');
    });

    it('(a) fix round 2: a JSM 404 on an issue whose project type the read does not report is unconfirmed too', async () => {
      Object.assign(env, { projectType: '', approvals404: true });
      const { deps } = await wired();
      const out = await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, deps);
      expect(out).toMatchObject({ wouldPassNow: null, answer: unconfirmed('approvals') });
      // the same read without the 404: the answer stands
      env.approvals404 = false;
      const ok = await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, (await wired()).deps);
      expect(ok.wouldPassNow).toBe(evaluated(false).result === 'pass');
    });

    it('fix round 2: a "yes" while some of the project\'s rules could not be read is unconfirmed, not yes', async () => {
      env.approved = true;
      expect(evaluated(true).result).toBe('pass');
      const { deps, repo } = await wired();
      const real = repo.listActiveRulesForProject.bind(repo);
      vi.spyOn(repo, 'listActiveRulesForProject').mockImplementation(async (k) => ({
        ...(await real(k)), invalid: [{ id: 'rule-broken', policyId: POLICY.id, version: 3, projectKey: 'PAY' }],
      }));
      const out = await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, deps);
      expect(out).toMatchObject({ wouldPassNow: null, answer: unconfirmed('unreadRules'), reason: unconfirmed('unreadRules') });
      // a project without readable rules at all: the same
      const none = await wired([]);
      vi.spyOn(none.repo, 'listActiveRulesForProject').mockResolvedValue({ rules: [], invalid: [{ id: 'rule-broken', policyId: POLICY.id, version: 3, projectKey: 'PAY' }] });
      expect((await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, none.deps)).wouldPassNow).toBeNull();
      // a "no" stands, with the unread note
      env.approved = false;
      const no = await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, deps);
      expect(no.wouldPassNow).toBe(false);
      expect(no.answer).toMatch(/1 rule of this project couldn't be read; ask a Jira admin\.$/);
    });

    it("(b) a rule's condition field missing from the caller's read: null, not \"no rule applies\"", async () => {
      env.hiddenFields = [RULE.conditions[0].fieldId];
      const { deps } = await wired();
      const out = await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, deps);
      expect(out.governedBy.map((g) => g.result)).toEqual(['not_checked']);
      expect(out).toMatchObject({ wouldPassNow: null, answer: unconfirmed('field') });
      expect(out.answer).not.toContain(RULE.conditions[0].fieldName);
    });

    it('(c) a request-type-scoped rule on a service desk request whose request type the caller cannot see: null', async () => {
      // the issue's type is "Refund", so only its request type can put this rule in scope
      const SCOPED: Rule = { ...RULE, id: 'rule-scoped', scope: { ...RULE.scope, issueTypeOrRequestType: 'Refund request' } };
      // fresh deps per call, as in production (the Request Type field id is memoized per invocation)
      const ask = async () => checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, (await wired([SCOPED])).deps);
      env.projectType = 'service_desk';
      for (const [field, value] of [[false, null], [true, null]] as const) {
        Object.assign(env, { requestTypeField: field, requestTypeValue: value });
        const out = await ask();
        expect(out.governedBy, `field ${field}`).toEqual([]);
        expect(out, `field ${field}`).toMatchObject({ wouldPassNow: null, answer: unconfirmed('requestType') });
      }
      // seen and different: out of scope for sure, so yes
      Object.assign(env, { requestTypeField: true, requestTypeValue: 'Something else' });
      expect((await ask()).wouldPassNow).toBe(true);
      // seen and matching: the rule governs it
      env.requestTypeValue = 'Refund request';
      expect((await ask()).governedBy.map((g) => g.ruleId)).toEqual([SCOPED.id]);
      // not a service desk: request types don't exist, so an issue-type mismatch is certain
      Object.assign(env, { projectType: 'business', requestTypeField: false, requestTypeValue: null });
      expect((await ask()).wouldPassNow).toBe(true);
    });
  });

  it('without "Browse users and groups" it says it could not check with your permissions, never a wrong answer', async () => {
    env.approved = true;
    env.groupsStatus = 403;
    const { deps } = await wired();
    const out = await checkPolicy({ issueKey: 'PAY-1' }, MCP_CONTEXT, deps);
    expect(out.wouldPassNow).toBeNull();
    expect(out.answer).toMatch(/couldn't check PAY-1 with your Jira permissions/);
    expect(out.reason).toBe(out.answer);
    expect(env.appCalls).toBe(0);
  });

  it("a user who never allowed Rulebook access gets the consent message, not the generic one", async () => {
    env.consent = true;
    const { deps } = await wired();
    const handler = rovoAction(checkPolicy, () => deps);
    expect(await handler({ issueKey: 'PAY-1' }, MCP_CONTEXT)).toEqual({ error: CONSENT_MESSAGE });
  });

  it('logs where a call came from (a Rovo agent or not) without any user value', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { deps } = await wired();
    const handler = rovoAction(checkPolicy, () => deps);
    await handler({ issueKey: 'PAY-1' }, MCP_CONTEXT);
    await handler({ issueKey: 'PAY-1', context: { agentId: 'secret-agent-id', moduleKey: 'rulebook-agent', accountId: LEAD } }, MCP_CONTEXT);
    const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('rovo action call'));
    expect(lines).toEqual(['rovo action call agent=false moduleKey=-', 'rovo action call agent=true moduleKey=rulebook-agent']);
    expect(log.mock.calls.flat().join(' ')).not.toContain('secret-agent-id');
    expect(log.mock.calls.flat().join(' ')).not.toContain(LEAD);
  });
});

describe('manifest (Task 16j): the MCP server exposes only the read-only check', () => {
  const manifest = readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  /** The lines of a top-level module list (`  rovo:mcp:` up to the next module). */
  const moduleBlock = (name: string) => {
    const start = manifest.indexOf(`\n  ${name}:\n`);
    expect(start, name).toBeGreaterThan(0);
    const rest = manifest.slice(start + 1);
    const end = rest.slice(1).search(/\n {2}[a-zA-Z:]+:\n/);
    return rest.slice(0, end + 1);
  };

  it('one rovo:mcp module, a name of at most 30 characters, and check-policy as its only tool', () => {
    const mcp = moduleBlock('rovo:mcp');
    expect(mcp.match(/- key: /g)).toHaveLength(1);
    const name = mcp.match(/\n\s+name: (.+)\n/)![1].trim();
    expect(name.length).toBeLessThanOrEqual(30);
    const tools = [...mcp.slice(mcp.indexOf('tools:')).matchAll(/\n\s+- ([a-z-]+)/g)].map((m) => m[1]);
    expect(tools).toEqual(['check-policy']);
  });

  it('every tool is an existing GET action (save-draft-rules, a write, is never a tool)', () => {
    const mcp = moduleBlock('rovo:mcp');
    const actions = moduleBlock('action');
    const tools = [...mcp.slice(mcp.indexOf('tools:')).matchAll(/\n\s+- ([a-z-]+)/g)].map((m) => m[1]);
    for (const t of tools) {
      const block = actions.slice(actions.indexOf(`- key: ${t}\n`)).split(/\n {4}- key: /)[0];
      expect(block, t).toMatch(/\n\s+actionVerb: GET\n/);
    }
    expect(tools).not.toContain('save-draft-rules');
    expect(tools).not.toContain('read-policy-page');
  });

  it('app.rovo metadata: tag rulebk (at most 8), description at most 100, keywords at most 50 characters in all', () => {
    const rovo = manifest.slice(manifest.indexOf('\n  rovo:\n'));
    const tag = rovo.match(/\n\s+tag: (\S+)/)![1];
    const description = rovo.match(/\n\s+description: (.+)\n/)![1].trim();
    const keywords = [...rovo.slice(rovo.indexOf('keywords:')).matchAll(/\n {6}- (\S+)/g)].map((m) => m[1]);
    expect(tag).toBe('rulebk');
    expect(tag.length).toBeLessThanOrEqual(8);
    expect(description.length).toBeLessThanOrEqual(100);
    expect(keywords.length).toBeGreaterThan(0);
    expect(keywords.join('').length).toBeLessThanOrEqual(50);
  });
});
