import { describe, it, expect, vi, beforeEach } from 'vitest';

const { requestJira, requestConfluence } = vi.hoisted(() => ({ requestJira: vi.fn(), requestConfluence: vi.fn() }));
vi.mock('@forge/api', () => {
  const route = (s: TemplateStringsArray, ...v: unknown[]) =>
    s.reduce((a, p, i) => a + p + (i < v.length ? encodeURIComponent(String(v[i])) : ''), '');
  const client = { requestJira, requestConfluence };
  return { default: { asUser: () => client, asApp: () => client }, route };
});

import {
  getIssue, getIssueProjectKey, getRequestTypeFieldId, getRequestTypeFieldIdCached, getTransitionsHistory, getUserGroups, resetRequestTypeFieldIdCache,
} from '../../src/platform/jira';
import { getApprovals } from '../../src/platform/jsm';
import { canUserReadPage, canViewPage, getPageStorage, getPageVersions, listSpaces } from '../../src/platform/confluence';
import { PlatformError } from '../../src/platform/http';
import {
  MAX_FIELDS, ProjectLookupError, getFieldCatalog, getGroupNames, getIssueTypeCatalog, getSpaceKey, getTransitionCatalog, getWorkflowTransitions,
} from '../../src/platform/catalogs';
import { buildEvidence } from '../../src/domain/evidence';
import { evaluateRule } from '../../src/domain/evaluate';
import { AMOUNT_RULE } from '../fixtures/policies';
import { DANA, GOVERNED, GROUPS, HISTORY_APPROVED, ISSUE } from '../fixtures/evidence';

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const fail = (status: number) => ({ ok: false, status, json: async () => ({ secret: 'body' }) });
const urlOf = (fn: typeof requestJira, n = 0) => String(fn.mock.calls[n][0]);

beforeEach(() => {
  requestJira.mockReset();
  requestConfluence.mockReset();
});

describe('jira wrappers', () => {
  it('getIssue calls the issue URL and throws PlatformError without body', async () => {
    requestJira.mockResolvedValueOnce(ok({ id: '1', key: 'A-1', fields: {} }));
    await getIssue('A-1', 'user');
    expect(urlOf(requestJira)).toBe('/rest/api/3/issue/A-1');
    requestJira.mockResolvedValueOnce(fail(403));
    const err = await getIssue('A-1', 'app').catch((e) => e);
    expect(err).toBeInstanceOf(PlatformError);
    expect(err.status).toBe(403);
    expect(err.message).not.toContain('secret');
  });

  it('getTransitionsHistory keeps only status items and paginates', async () => {
    requestJira.mockResolvedValueOnce(
      ok({
        total: 2,
        values: [
          {
            created: 't1',
            author: { accountId: 'u1', displayName: 'U' },
            items: [
              { field: 'status', fieldId: 'status', to: '3', toString: 'Approved' },
              { field: 'summary', toString: 'x' },
            ],
          },
        ],
      }),
    );
    requestJira.mockResolvedValueOnce(
      ok({ total: 2, values: [{ created: 't2', items: [{ field: 'status', to: '4', toString: 'Paid' }] }] }),
    );
    const h = await getTransitionsHistory('A-1');
    expect(urlOf(requestJira)).toContain('/changelog?startAt=0&maxResults=100');
    expect(urlOf(requestJira, 1)).toContain('startAt=1');
    expect(h.map((x) => x.toName)).toEqual(['Approved', 'Paid']);
    requestJira.mockResolvedValueOnce(fail(500));
    await expect(getTransitionsHistory('A-1')).rejects.toBeInstanceOf(PlatformError);
  });

  it('getUserGroups maps names', async () => {
    requestJira.mockResolvedValueOnce(ok([{ name: 'Finance' }]));
    expect(await getUserGroups('acc 1')).toEqual(['Finance']);
    expect(urlOf(requestJira)).toBe('/rest/api/3/user/groups?accountId=acc%201');
  });

  it('getIssue requests explicit fields when given', async () => {
    requestJira.mockResolvedValueOnce(ok({ id: '1', key: 'A-1', fields: {} }));
    await getIssue('A-1', 'app', ['project', 'customfield_1']);
    expect(urlOf(requestJira)).toBe('/rest/api/3/issue/A-1?fields=project%2Ccustomfield_1');
  });

  it('getUserGroups gives [] for a 404 (deleted user) and throws on other errors', async () => {
    requestJira.mockResolvedValueOnce(fail(404));
    expect(await getUserGroups('gone')).toEqual([]);
    requestJira.mockResolvedValueOnce(fail(500));
    await expect(getUserGroups('x')).rejects.toBeInstanceOf(PlatformError);
  });

  it('getRequestTypeFieldId finds the JSM Request Type field, undefined without JSM', async () => {
    requestJira.mockResolvedValueOnce(ok([
      { id: 'summary', schema: { system: 'summary' } },
      { id: 'customfield_10010', schema: { custom: 'com.atlassian.servicedesk:vp-origin' } },
    ]));
    expect(await getRequestTypeFieldId()).toBe('customfield_10010');
    expect(urlOf(requestJira)).toBe('/rest/api/3/field');
    requestJira.mockResolvedValueOnce(ok([{ id: 'summary' }]));
    expect(await getRequestTypeFieldId()).toBeUndefined();
  });

  it('getRequestTypeFieldIdCached calls Jira once per process after a success, and retries after a failure', async () => {
    resetRequestTypeFieldIdCache();
    requestJira.mockResolvedValueOnce(fail(500));
    await expect(getRequestTypeFieldIdCached()).rejects.toBeInstanceOf(PlatformError);
    requestJira.mockResolvedValueOnce(ok([{ id: 'customfield_10010', schema: { custom: 'com.atlassian.servicedesk:vp-origin' } }]));
    expect(await getRequestTypeFieldIdCached()).toBe('customfield_10010');
    expect(await getRequestTypeFieldIdCached()).toBe('customfield_10010');
    expect(requestJira).toHaveBeenCalledTimes(2);
  });
});

const approvalPage = (isLastPage: boolean, accountId: string, decision = 'approved', completed: string | undefined = '2026-11-30T10:00:00.000+0000') => ({
  isLastPage,
  values: [
    {
      ...(completed ? { completedDate: { iso8601: completed } } : {}),
      approvers: [{ approver: { accountId, displayName: accountId }, approverDecision: decision }],
    },
  ],
});

describe('jsm wrapper', () => {
  it('maps approvers incl. pending, normalises timestamps, 404 on first page gives []', async () => {
    requestJira.mockResolvedValueOnce(
      ok({
        isLastPage: true,
        values: [
          {
            completedDate: { iso8601: '2026-11-30T10:00:00.000+0000' },
            approvers: [
              { approver: { accountId: 'a', displayName: 'A' }, approverDecision: 'approved' },
              { approver: { accountId: 'b' }, approverDecision: 'pending' },
            ],
          },
        ],
      }),
    );
    const r = (await getApprovals('A-1')).entries;
    expect(urlOf(requestJira)).toContain('/rest/servicedeskapi/request/A-1/approval');
    expect(r).toEqual([
      { accountId: 'a', displayName: 'A', decision: 'approved', at: '2026-11-30T10:00:00.000Z' },
      { accountId: 'b', displayName: '', decision: 'pending', at: '2026-11-30T10:00:00.000Z' },
    ]);
    requestJira.mockResolvedValueOnce(fail(404));
    expect(await getApprovals('A-1')).toEqual({ present: false, entries: [], notFound: true });
  });

  it('403 and 500 throw instead of falling back', async () => {
    for (const status of [403, 500]) {
      requestJira.mockResolvedValueOnce(fail(status));
      const err = await getApprovals('A-1').catch((e) => e);
      expect(err).toBeInstanceOf(PlatformError);
      expect(err.status).toBe(status);
    }
  });

  it('missing completedDate gives empty at', async () => {
    requestJira.mockResolvedValueOnce(ok(approvalPage(true, 'a', 'approved', '')));
    expect((await getApprovals('A-1')).entries[0].at).toBe('');
  });

  it('paginates, a later-page error throws, and the page cap throws TRUNCATED', async () => {
    requestJira.mockResolvedValueOnce(ok(approvalPage(false, 'a')));
    requestJira.mockResolvedValueOnce(ok(approvalPage(true, 'b')));
    const r = (await getApprovals('A-1')).entries;
    expect(r.map((x) => x.accountId)).toEqual(['a', 'b']);
    expect(urlOf(requestJira, 1)).toContain('start=1');

    requestJira.mockReset();
    requestJira.mockResolvedValueOnce(ok(approvalPage(false, 'a')));
    requestJira.mockResolvedValueOnce(fail(404));
    await expect(getApprovals('A-1')).rejects.toBeInstanceOf(PlatformError);

    requestJira.mockReset();
    requestJira.mockResolvedValue(ok(approvalPage(false, 'a')));
    const err = await getApprovals('A-1').catch((e) => e);
    expect(err).toBeInstanceOf(PlatformError);
    expect(err.code).toBe('TRUNCATED');
    expect(requestJira).toHaveBeenCalledTimes(10);
  });
});

describe('jsm presence and veto', () => {
  it('an approval object with no approvers is still present', async () => {
    requestJira.mockResolvedValueOnce(ok({ isLastPage: true, values: [{ approvers: [] }] }));
    expect(await getApprovals('A-1')).toEqual({ present: true, entries: [] });
  });

  it('a decline (undated, or without accountId, or finalDecision) vetoes approvals on the same object only', async () => {
    requestJira.mockResolvedValueOnce(
      ok({
        isLastPage: true,
        values: [
          {
            approvers: [
              { approver: { accountId: 'a' }, approverDecision: 'approved' },
              { approver: { accountId: 'b' }, approverDecision: 'declined' },
            ],
          },
          { approvers: [{ approver: { accountId: 'c' }, approverDecision: 'approved' }, { approverDecision: 'declined' }] },
          { finalDecision: 'declined', approvers: [{ approver: { accountId: 'd' }, approverDecision: 'approved' }] },
          { completedDate: { iso8601: '2026-11-30T10:00:00Z' }, approvers: [{ approver: { accountId: 'e' }, approverDecision: 'approved' }] },
        ],
      }),
    );
    const { entries } = await getApprovals('A-1');
    expect(entries.map((e) => [e.accountId, e.decision])).toEqual([
      ['b', 'declined'],
      ['e', 'approved'],
    ]);
  });
});

describe('getApprovals -> buildEvidence -> evaluateRule', () => {
  const decided = (approvers: unknown[]) => ok({ isLastPage: true, values: [{ completedDate: { iso8601: '2026-07-10T09:00:00Z' }, approvers }] });
  const run = async () => evaluateRule(AMOUNT_RULE, buildEvidence(ISSUE, HISTORY_APPROVED, await getApprovals('PAY-1'), GROUPS, GOVERNED)).result;

  it('baseline approval passes', async () => {
    requestJira.mockResolvedValueOnce(decided([{ approver: { accountId: DANA }, approverDecision: 'approved' }]));
    expect(await run()).toBe('pass');
  });

  it('undated or unidentified decline on the same object blocks', async () => {
    requestJira.mockResolvedValueOnce(
      ok({ isLastPage: true, values: [{ approvers: [{ approver: { accountId: DANA }, approverDecision: 'approved' }, { approver: { accountId: 'acc-erin' }, approverDecision: 'declined' }] }] }),
    );
    expect(await run()).toBe('block');
    requestJira.mockResolvedValueOnce(decided([{ approver: { accountId: DANA }, approverDecision: 'approved' }, { approverDecision: 'declined' }]));
    expect(await run()).toBe('block');
  });

  it('empty approval object blocks despite history', async () => {
    requestJira.mockResolvedValueOnce(ok({ isLastPage: true, values: [{ approvers: [] }] }));
    expect(await run()).toBe('block');
  });
});

describe('fail-closed caps and timestamps', () => {
  it('changelog: cap throws TRUNCATED, later-page error throws, +0000 timestamps normalised', async () => {
    const page = { total: 100000, values: [{ created: '2026-11-30T10:00:00.000+0000', items: [{ field: 'status', to: '1', toString: 'Approved' }] }] };
    requestJira.mockResolvedValueOnce(ok(page));
    requestJira.mockResolvedValueOnce(ok({ total: 2, values: [] }));
    const h = await getTransitionsHistory('A-1');
    expect(h[0].at).toBe('2026-11-30T10:00:00.000Z');

    requestJira.mockReset();
    requestJira.mockResolvedValueOnce(ok(page));
    requestJira.mockResolvedValueOnce(fail(500));
    await expect(getTransitionsHistory('A-1')).rejects.toBeInstanceOf(PlatformError);

    requestJira.mockReset();
    requestJira.mockResolvedValue(ok(page));
    const err = await getTransitionsHistory('A-1').catch((e) => e);
    expect(err.code).toBe('TRUNCATED');
    expect(requestJira).toHaveBeenCalledTimes(20);

    requestJira.mockReset();
    requestJira.mockResolvedValueOnce(ok({ total: 1, values: [{ created: 'garbage', items: [{ field: 'status', to: '1', toString: 'X' }] }] }));
    expect((await getTransitionsHistory('A-1'))[0].at).toBe('');
  });

  it('page versions: cap throws TRUNCATED, later-page error throws', async () => {
    const page = { results: [{ number: 1, createdAt: '2026-11-30T10:00:00.000+0000' }], _links: { next: '/wiki/api/v2/pages/9/versions?cursor=c' } };
    requestConfluence.mockResolvedValue(ok(page));
    const err = await getPageVersions('9', 'app').catch((e) => e);
    expect(err.code).toBe('TRUNCATED');
    expect(requestConfluence).toHaveBeenCalledTimes(10);

    requestConfluence.mockReset();
    requestConfluence.mockResolvedValueOnce(ok(page));
    requestConfluence.mockResolvedValueOnce(fail(500));
    await expect(getPageVersions('9', 'app')).rejects.toBeInstanceOf(PlatformError);
  });
});

describe('confluence wrappers', () => {
  it('listSpaces asks for team spaces first and falls back to every current space only when there are none', async () => {
    requestConfluence.mockResolvedValueOnce(ok({ results: [{ id: 7, key: 'OPS', name: 'Operations' }] }));
    expect(await listSpaces('user')).toEqual([{ id: '7', key: 'OPS', name: 'Operations' }]);
    expect(urlOf(requestConfluence)).toContain('type=global');
    expect(requestConfluence).toHaveBeenCalledTimes(1);
    requestConfluence.mockReset();
    requestConfluence.mockResolvedValueOnce(ok({ results: [] }));
    requestConfluence.mockResolvedValueOnce(ok({ results: [{ id: '9', key: '~me', name: 'Dana' }] }));
    expect(await listSpaces('user')).toEqual([{ id: '9', key: '~me', name: 'Dana' }]);
    expect(urlOf(requestConfluence, 1)).not.toContain('type=');
  });

  it('getPageStorage adds get-draft and throws on non-2xx', async () => {
    requestConfluence.mockResolvedValueOnce(ok({ id: '9' }));
    await getPageStorage('9', { draft: true, as: 'user' });
    expect(urlOf(requestConfluence)).toBe('/wiki/api/v2/pages/9?body-format=storage&get-draft=true');
    requestConfluence.mockResolvedValueOnce(fail(404));
    await expect(getPageStorage('9', { as: 'app' })).rejects.toBeInstanceOf(PlatformError);
  });

  it('getPageVersions follows cursor', async () => {
    requestConfluence.mockResolvedValueOnce(
      ok({ results: [{ number: 2 }], _links: { next: '/wiki/api/v2/pages/9/versions?cursor=abc&limit=50' } }),
    );
    requestConfluence.mockResolvedValueOnce(ok({ results: [{ number: 1 }] }));
    const v = await getPageVersions('9', 'app');
    expect(v).toHaveLength(2);
    expect(urlOf(requestConfluence, 1)).toContain('cursor=abc');
  });
});

describe('catalogs (Task 8)', () => {
  it('getFieldCatalog maps number, option (single and multi) and string fields, custom first, capped', async () => {
    requestJira.mockResolvedValueOnce(ok([
      { id: 'summary', name: 'Summary', custom: false, schema: { type: 'string' } },
      { id: 'customfield_1', name: 'Refund amount', custom: true, schema: { type: 'number' } },
      { id: 'customfield_2', name: 'Customer plan', custom: true, schema: { type: 'option' } },
      { id: 'customfield_3', name: 'Regions', custom: true, schema: { type: 'array', items: 'option' } },
      { id: 'customfield_4', name: 'Labels-ish', custom: true, schema: { type: 'array', items: 'string' } },
      { id: 'duedate', name: 'Due date', custom: false, schema: { type: 'date' } },
    ]));
    expect(await getFieldCatalog('user')).toEqual([
      { id: 'customfield_1', name: 'Refund amount', type: 'number' },
      { id: 'customfield_2', name: 'Customer plan', type: 'option' },
      { id: 'customfield_3', name: 'Regions', type: 'option' },
      { id: 'summary', name: 'Summary', type: 'text' },
    ]);
    expect(urlOf(requestJira)).toBe('/rest/api/3/field');
    requestJira.mockResolvedValueOnce(ok(Array.from({ length: 300 }, (_, i) => ({ id: `f${i}`, name: `F${i}`, schema: { type: 'number' } }))));
    expect(await getFieldCatalog('user')).toHaveLength(MAX_FIELDS);
  });

  const PRIO_FIELDS = [
    { id: 'priority', name: 'Priority', custom: false, schema: { type: 'priority', system: 'priority' } },
    { id: 'customfield_1', name: 'Refund amount', custom: true, schema: { type: 'number' } },
    // another field of schema type "priority" (not the system one) stays out: only the known id is read
    { id: 'customfield_9', name: 'Odd priority', custom: true, schema: { type: 'priority' } },
    { id: 'status', name: 'Status', custom: false, schema: { type: 'status' } },
  ];

  it("getFieldCatalog includes Jira's system Priority as an option field, with the site's priority names (post-submit B1, review I1)", async () => {
    requestJira
      .mockResolvedValueOnce(ok(PRIO_FIELDS))
      .mockResolvedValueOnce(ok({ values: [{ name: 'Highest', id: '1' }, { name: 'High', id: '2' }, { name: 'Medium', id: '3' }], isLast: true, total: 3 }));
    expect(await getFieldCatalog('user')).toEqual([
      { id: 'customfield_1', name: 'Refund amount', type: 'number' },
      { id: 'priority', name: 'Priority', type: 'option', options: ['Highest', 'High', 'Medium'] },
    ]);
    expect(urlOf(requestJira, 1)).toBe('/rest/api/3/priority/search?startAt=0&maxResults=50');
  });

  it('the priority list is read page by page, to its last page', async () => {
    const page = (from: number, n: number, isLast: boolean) => ok({ values: Array.from({ length: n }, (_, i) => ({ name: `P${from + i}` })), isLast, total: 60 });
    requestJira.mockResolvedValueOnce(ok(PRIO_FIELDS)).mockResolvedValueOnce(page(0, 50, false)).mockResolvedValueOnce(page(50, 10, true));
    const prio = (await getFieldCatalog('user')).find((f) => f.id === 'priority')!;
    expect(prio.options).toHaveLength(60);
    expect(urlOf(requestJira, 2)).toBe('/rest/api/3/priority/search?startAt=50&maxResults=50');
  });

  it("the priority list can't be read: Priority stays, with no options (the reader then fails closed)", async () => {
    requestJira.mockResolvedValueOnce(ok(PRIO_FIELDS)).mockResolvedValueOnce(fail(403));
    expect(await getFieldCatalog('user')).toEqual([
      { id: 'customfield_1', name: 'Refund amount', type: 'number' },
      { id: 'priority', name: 'Priority', type: 'option' },
    ]);
  });

  const project = { id: '10042', key: 'RFS', issueTypes: [{ id: '1', name: 'Task' }, { id: '2', name: 'Refund' }] };
  const bodyOf = (n: number) => JSON.parse(String((requestJira.mock.calls[n][1] as { body: string }).body));

  it('getTransitionCatalog reads only this project: bulk POST by (project, issue type) pairs', async () => {
    requestJira
      .mockResolvedValueOnce(ok(project))
      .mockResolvedValueOnce(ok({
        statuses: [{ id: '10002', statusReference: 'ref-approved' }, { id: '10003', statusReference: 'ref-paid' }],
        workflows: [{
          id: 'wf-team', scope: { type: 'PROJECT', project: { id: '10042' } },
          transitions: [
            { id: '1', name: 'Create', type: 'INITIAL', toStatusReference: 'ref-approved' },
            { id: '21', name: 'Approve', type: 'DIRECTED', toStatusReference: 'ref-approved' },
            { id: '31', name: 'Pay refund', type: 'DIRECTED', toStatusReference: 'ref-paid' },
            { id: '41', name: 'Broken', type: 'DIRECTED', toStatusReference: 'ref-unknown' },
          ],
        }],
      }));
    expect(await getTransitionCatalog('RFS')).toEqual([
      { id: '21', name: 'Approve', toStatusId: '10002' },
      { id: '31', name: 'Pay refund', toStatusId: '10003' },
    ]);
    expect(urlOf(requestJira, 0)).toBe('/rest/api/3/project/RFS');
    expect(urlOf(requestJira, 1)).toBe('/rest/api/3/workflows');
    expect((requestJira.mock.calls[1][1] as { method: string }).method).toBe('POST');
    expect(bodyOf(1)).toEqual({ projectAndIssueTypes: [{ projectId: '10042', issueTypeId: '1' }, { projectId: '10042', issueTypeId: '2' }] });
  });

  it('getWorkflowTransitions keeps each copy\'s destination status, resolved as the catalog does (review 16b round 1)', async () => {
    const check = { ruleKey: 'forge:expression-validator', parameters: { key: 'x' } };
    requestJira
      .mockResolvedValueOnce(ok(project))
      .mockResolvedValueOnce(ok({
        statuses: [{ id: '10002', statusReference: 'ref-approved' }, { id: '10009', statusReference: 'ref-closed' }],
        workflows: [
          { id: 'wf-a', scope: { type: 'PROJECT', project: { id: '10042' } }, transitions: [{ id: '21', name: 'Approve', type: 'DIRECTED', toStatusReference: 'ref-approved', validators: [check] }] },
          { id: 'wf-b', scope: { type: 'PROJECT', project: { id: '10042' } }, transitions: [
            { id: '21', name: 'Close', type: 'DIRECTED', toStatusReference: 'ref-closed' },
            { id: '41', name: 'Broken', type: 'DIRECTED', toStatusReference: 'ref-unknown' },
          ] },
        ],
      }));
    expect(await getWorkflowTransitions('RFS')).toEqual([
      { id: '21', name: 'Approve', toStatusId: '10002', validators: [check] },
      { id: '21', name: 'Close', toStatusId: '10009', validators: [] },
      { id: '41', name: 'Broken', validators: [] },
    ]);
  });

  it("getTransitionCatalog excludes another project's workflow and global workflows this project doesn't use", async () => {
    requestJira
      .mockResolvedValueOnce(ok(project))
      .mockResolvedValueOnce(ok({
        statuses: [{ id: '10003', statusReference: 'ref-paid' }, { id: '10009', statusReference: 'ref-other' }],
        workflows: [
          { id: 'wf-other-team', scope: { type: 'PROJECT', project: { id: '99999' } },
            transitions: [{ id: '51', name: 'Other team step', type: 'DIRECTED', toStatusReference: 'ref-other' }] },
          { id: 'wf-global-unused', scope: { type: 'GLOBAL' },
            transitions: [{ id: '61', name: 'Unused global step', type: 'DIRECTED', toStatusReference: 'ref-other' }] },
          { id: 'wf-global-ours', scope: { type: 'GLOBAL' },
            transitions: [{ id: '31', name: 'Pay refund', type: 'DIRECTED', toStatusReference: 'ref-paid' }] },
          { id: 'wf-no-scope', transitions: [{ id: '71', name: 'Unscoped', type: 'DIRECTED', toStatusReference: 'ref-other' }] },
        ],
      }))
      // projectUsages of wf-global-unused: two pages, neither lists 10042
      .mockResolvedValueOnce(ok({ projects: { values: [{ id: '10001' }], nextPageToken: 'n1' } }))
      .mockResolvedValueOnce(ok({ projects: { values: [{ id: '10002' }] } }))
      // projectUsages of wf-global-ours: second page lists 10042
      .mockResolvedValueOnce(ok({ projects: { values: [{ id: '10001' }], nextPageToken: 'n2' } }))
      .mockResolvedValueOnce(ok({ projects: { values: [{ id: 10042 }] } }));
    expect(await getTransitionCatalog('RFS')).toEqual([{ id: '31', name: 'Pay refund', toStatusId: '10003' }]);
    expect(urlOf(requestJira, 2)).toBe('/rest/api/3/workflow/wf-global-unused/projectUsages?maxResults=200');
    expect(urlOf(requestJira, 3)).toBe('/rest/api/3/workflow/wf-global-unused/projectUsages?maxResults=200&nextPageToken=n1');
    expect(urlOf(requestJira, 4)).toBe('/rest/api/3/workflow/wf-global-ours/projectUsages?maxResults=200');
    expect(requestJira).toHaveBeenCalledTimes(6);
  });

  it('getTransitionCatalog refuses a project without a usable id and reads no workflow', async () => {
    for (const bad of [{ key: 'RFS' }, { id: '' }, { id: null }, { id: 'abc' }]) {
      requestJira.mockReset();
      requestJira.mockResolvedValueOnce(ok({ ...bad, issueTypes: project.issueTypes }));
      const err = await getTransitionCatalog('RFS').catch((e) => e);
      expect(err).toBeInstanceOf(ProjectLookupError);
      expect(requestJira).toHaveBeenCalledTimes(1);
    }
  });

  it('getTransitionCatalog fails with a typed error on a forbidden bulk read', async () => {
    requestJira.mockResolvedValueOnce(ok(project)).mockResolvedValueOnce(fail(403));
    const err = await getTransitionCatalog('RFS').catch((e) => e);
    expect(err).toBeInstanceOf(PlatformError);
    expect(err.status).toBe(403);
  });

  it('getIssueTypeCatalog: issue types then JSM request types, deduped; no service desk (404) gives issue types only', async () => {
    requestJira
      .mockResolvedValueOnce(ok(project))
      .mockResolvedValueOnce(ok({ values: [{ name: 'Refund request' }, { name: 'refund' }], isLastPage: true }));
    expect(await getIssueTypeCatalog('RFS')).toEqual(['Task', 'Refund', 'Refund request']);
    expect(urlOf(requestJira, 1)).toBe('/rest/servicedeskapi/servicedesk/projectKey:RFS/requesttype?start=0&limit=50');
    requestJira.mockResolvedValueOnce(ok(project)).mockResolvedValueOnce(fail(404));
    expect(await getIssueTypeCatalog('RFS')).toEqual(['Task', 'Refund']);
  });

  it.each([400, 401, 403])('getIssueTypeCatalog: a site without Jira Service Management (service desk answers %i) gives issue types only (task C3)', async (status) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    requestJira.mockResolvedValueOnce(ok(project)).mockResolvedValueOnce(fail(status));
    expect(await getIssueTypeCatalog('KAN')).toEqual(['Task', 'Refund']);
  });

  it('getIssueTypeCatalog: a service desk that fails on a later page, or with a server error, still fails', async () => {
    requestJira.mockResolvedValueOnce(ok(project)).mockResolvedValueOnce(fail(500));
    expect(await getIssueTypeCatalog('RFS').catch((e) => e)).toBeInstanceOf(PlatformError);
  });

  it('canUserReadPage asks the permission check as the app for that user, and fails closed', async () => {
    requestConfluence.mockResolvedValueOnce(ok({ hasPermission: true }));
    expect(await canUserReadPage('98304', 'acc-1')).toBe(true);
    expect(urlOf(requestConfluence)).toBe('/wiki/rest/api/content/98304/permission/check');
    const init = requestConfluence.mock.calls[0][1];
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ subject: { type: 'user', identifier: 'acc-1' }, operation: 'read' });
    requestConfluence
      .mockResolvedValueOnce(ok({ hasPermission: false }))
      .mockResolvedValueOnce(ok({}))
      .mockResolvedValueOnce(fail(403))
      .mockRejectedValueOnce(new Error('net'));
    for (let i = 0; i < 4; i++) expect(await canUserReadPage('98304', 'acc-1')).toBe(false);
    requestConfluence.mockReset();
    expect(await canUserReadPage('1; x', 'acc-1')).toBe(false);
    expect(await canUserReadPage('98304', '')).toBe(false);
    expect(requestConfluence).not.toHaveBeenCalled();
  });

  it('canViewPage and getIssueProjectKey', async () => {
    requestConfluence.mockResolvedValueOnce(ok({ id: '1' })).mockResolvedValueOnce(fail(404)).mockRejectedValueOnce(new Error('net'));
    expect(await canViewPage('1')).toBe(true);
    expect(await canViewPage('1')).toBe(false);
    expect(await canViewPage('1')).toBe(false);
    expect(urlOf(requestConfluence)).toBe('/wiki/api/v2/pages/1');
    requestJira.mockResolvedValueOnce(ok({ fields: { project: { key: 'OPS' } } }));
    expect(await getIssueProjectKey('PAY-1', 'user')).toBe('OPS');
    expect(urlOf(requestJira)).toBe('/rest/api/3/issue/PAY-1?fields=project');
  });

  it('getGroupNames and getSpaceKey', async () => {
    requestJira.mockResolvedValueOnce(ok({ groups: [{ name: 'Finance' }, { name: '' }, { name: 'Legal' }] }));
    expect(await getGroupNames()).toEqual(['Finance', 'Legal']);
    expect(urlOf(requestJira)).toBe('/rest/api/3/groups/picker?maxResults=100');
    requestConfluence.mockResolvedValueOnce(ok({ key: 'OPS' }));
    expect(await getSpaceKey('65537')).toBe('OPS');
    expect(urlOf(requestConfluence)).toBe('/wiki/api/v2/spaces/65537');
  });
});
