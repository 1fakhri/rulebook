import { describe, it, expect, vi, beforeEach } from 'vitest';

const { requestJira, requestConfluence } = vi.hoisted(() => ({ requestJira: vi.fn(), requestConfluence: vi.fn() }));
vi.mock('@forge/api', () => {
  const route = (s: TemplateStringsArray, ...v: unknown[]) =>
    s.reduce((a, p, i) => a + p + (i < v.length ? encodeURIComponent(String(v[i])) : ''), '');
  const client = { requestJira, requestConfluence };
  return { default: { asUser: () => client, asApp: () => client }, route };
});

import { getIssue, getTransitionsHistory, getUserGroups } from '../../src/platform/jira';
import { getApprovals } from '../../src/platform/jsm';
import { getPageStorage, getPageVersions } from '../../src/platform/confluence';
import { PlatformError } from '../../src/platform/http';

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
});

describe('jsm wrapper', () => {
  it('maps decided approvers, drops pending, 404 gives [], 500 throws', async () => {
    requestJira.mockResolvedValueOnce(
      ok({
        isLastPage: true,
        values: [
          {
            completedDate: { iso8601: 'T' },
            approvers: [
              { approver: { accountId: 'a', displayName: 'A' }, approverDecision: 'approved' },
              { approver: { accountId: 'b' }, approverDecision: 'pending' },
            ],
          },
        ],
      }),
    );
    const r = await getApprovals('A-1');
    expect(urlOf(requestJira)).toContain('/rest/servicedeskapi/request/A-1/approval');
    expect(r).toEqual([{ accountId: 'a', displayName: 'A', decision: 'approved', at: 'T' }]);
    requestJira.mockResolvedValueOnce(fail(404));
    expect(await getApprovals('A-1')).toEqual([]);
    requestJira.mockResolvedValueOnce(fail(500));
    await expect(getApprovals('A-1')).rejects.toBeInstanceOf(PlatformError);
  });
});

describe('confluence wrappers', () => {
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
