import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requestJira } = vi.hoisted(() => ({ requestJira: vi.fn() }));
vi.mock('@forge/api', () => {
  const route = (s: TemplateStringsArray, ...v: unknown[]) => s.reduce((a, p, i) => a + p + (i < v.length ? encodeURIComponent(String(v[i])) : ''), '');
  const client = { requestJira };
  return { default: { asUser: () => client, asApp: () => client }, route, assumeTrustedRoute: (s: string) => s };
});

import { getDateFieldId } from '../../src/platform/catalogs';
import { PlatformError } from '../../src/platform/http';
import { bulkChangelogs, countIssues, searchIssuesPage } from '../../src/platform/jira';

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const bodyOf = (n: number) => JSON.parse(String(requestJira.mock.calls[n][1].body));

beforeEach(() => requestJira.mockReset());

describe('replay platform reads', () => {
  it('bulkChangelogs posts ids and field filter, reads epoch-ms times (live shape), follows nextPageToken, sorts oldest first', async () => {
    requestJira
      .mockResolvedValueOnce(ok({
        issueChangeLogs: [{ issueId: '66405', changeHistories: [{
          id: '2', created: 1795993809726, author: { accountId: 'acc-1', displayName: 'Judge' },
          items: [{ field: 'status', fieldtype: 'jira', fieldId: 'status', from: '10023', fromString: 'Requested', to: '10304', toString: 'Paid' }],
        }] }],
        nextPageToken: 'p2',
      }))
      .mockResolvedValueOnce(ok({
        issueChangeLogs: [{ issueId: '66405', changeHistories: [{ id: '1', created: 1795993709726, author: {}, items: [{ fieldId: 'customfield_10843', fromString: '800', toString: '200' }] }] }],
      }));
    const out = await bulkChangelogs(['66405', '66406'], ['status', 'customfield_10843']);
    expect(String(requestJira.mock.calls[0][0])).toBe('/rest/api/3/changelog/bulkfetch');
    expect(bodyOf(0)).toEqual({ issueIdsOrKeys: ['66405', '66406'], maxResults: 1000, fieldIds: ['status', 'customfield_10843'] });
    expect(bodyOf(1).nextPageToken).toBe('p2');
    expect(out.get('66406')).toEqual([]);
    const list = out.get('66405')!;
    expect(list.map((h) => h.at)).toEqual([new Date(1795993709726).toISOString(), new Date(1795993809726).toISOString()]);
    expect(list[1]).toEqual({
      at: new Date(1795993809726).toISOString(), accountId: 'acc-1', displayName: 'Judge',
      items: [{ fieldId: 'status', from: '10023', fromString: 'Requested', to: '10304', toString: 'Paid' }],
    });
    // more than 10 fields: no filter (all fields)
    requestJira.mockResolvedValueOnce(ok({ issueChangeLogs: [] }));
    await bulkChangelogs(['1'], Array.from({ length: 11 }, (_, i) => `f${i}`));
    expect(bodyOf(2)).not.toHaveProperty('fieldIds');
  });

  it('searchIssuesPage and countIssues post the JQL as the app', async () => {
    requestJira.mockResolvedValueOnce(ok({ issues: [{ id: '1', key: 'RFS-1', fields: {} }], nextPageToken: 'n1' }));
    expect(await searchIssuesPage('project = "RFS"', ['status'], 't0')).toEqual({ issues: [{ id: '1', key: 'RFS-1', fields: {} }], nextPageToken: 'n1' });
    expect(bodyOf(0)).toEqual({ jql: 'project = "RFS"', fields: ['status'], maxResults: 100, nextPageToken: 't0' });
    requestJira.mockResolvedValueOnce(ok({ issues: [], isLast: true, nextPageToken: 'ignored' }));
    expect(await searchIssuesPage('x', [])).toEqual({ issues: [] });
    requestJira.mockResolvedValueOnce(ok({ count: 145 }));
    expect(await countIssues('project = "RFS"')).toBe(145);
    expect(String(requestJira.mock.calls[2][0])).toBe('/rest/api/3/search/approximate-count');
    requestJira.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({}) });
    await expect(countIssues('bad')).rejects.toBeInstanceOf(PlatformError);
  });

  it('getDateFieldId finds the one date field with that name', async () => {
    const fields = [
      { id: 'customfield_10071', name: 'Amount', schema: { type: 'string' } },
      { id: 'customfield_10845', name: 'Request date', schema: { type: 'date' } },
      { id: 'customfield_9', name: 'Request date', schema: { type: 'string' } },
    ];
    requestJira.mockResolvedValueOnce(ok(fields));
    expect(await getDateFieldId('Request date')).toBe('customfield_10845');
    requestJira.mockResolvedValueOnce(ok([...fields, { id: 'customfield_11', name: 'request date', schema: { type: 'date' } }]));
    expect(await getDateFieldId('Request date')).toBeUndefined();
  });
});
