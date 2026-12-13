import { beforeEach, describe, expect, it, vi } from 'vitest';

const { asUser, asApp } = vi.hoisted(() => ({
  asUser: { requestJira: vi.fn(), requestConfluence: vi.fn() },
  asApp: { requestJira: vi.fn(), requestConfluence: vi.fn() },
}));
vi.mock('@forge/api', () => {
  const route = (s: TemplateStringsArray, ...v: unknown[]) =>
    s.reduce((a, p, i) => a + p + (i < v.length ? encodeURIComponent(String(v[i])) : ''), '');
  return { default: { asUser: () => asUser, asApp: () => asApp }, route, assumeTrustedRoute: (s: string) => s };
});

import {
  APPROVAL_REQUEST_PROPERTY, NEEDS_ACTION_PROPERTY, addIssueLabel, getMyDisplayName, getUserDisplayNames, postApprovalRequest, postNeedsActionComment,
  getUsers, recentApprovalRequests, safeImageUrl, visibleIssueKeys, visibleIssues,
} from '../../src/platform/jira';
import { PlatformError } from '../../src/platform/http';

const ok = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body });

beforeEach(() => {
  for (const c of [asUser, asApp]) {
    c.requestJira.mockReset();
    c.requestConfluence.mockReset();
  }
});

describe('visibleIssueKeys (one JQL search as the caller)', () => {
  it('sends one key-only search as the user and keeps only asked keys Jira returned', async () => {
    asUser.requestJira.mockResolvedValueOnce(ok({ issues: [{ key: 'PAY-1' }, { key: 'OTHER-9' }] }));
    const out = await visibleIssueKeys(['PAY-1', 'PAY-2', 'PAY-1', 'bad key) OR (x']);
    expect([...out]).toEqual(['PAY-1']);
    expect(asUser.requestJira).toHaveBeenCalledTimes(1);
    expect(asApp.requestJira).not.toHaveBeenCalled();
    const [path, init] = asUser.requestJira.mock.calls[0];
    expect(path).toBe('/rest/api/3/search/jql');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ jql: 'key in ("PAY-1", "PAY-2")', fields: ['key'], maxResults: 100 });
  });

  it('400 (none visible) is an empty set; other failures throw; nothing valid sends nothing', async () => {
    asUser.requestJira.mockResolvedValueOnce(ok({ errorMessages: ['Issue does not exist or you do not have permission to see it.'] }, 400));
    expect((await visibleIssueKeys(['PAY-1'])).size).toBe(0);
    asUser.requestJira.mockResolvedValueOnce(ok({}, 500));
    await expect(visibleIssueKeys(['PAY-1'])).rejects.toBeInstanceOf(PlatformError);
    asUser.requestJira.mockClear();
    expect((await visibleIssueKeys(['nope'])).size).toBe(0);
    expect(asUser.requestJira).not.toHaveBeenCalled();
  });
});

describe('visibleIssues (taste-3 ruling 2): the same one search as the caller, with each issue type', () => {
  it('asks for issuetype only, keeps asked keys, and keeps an icon only on an Atlassian host', async () => {
    const site = 'https://acme.atlassian.net/rest/api/2/universal_avatar/view/type/issuetype/avatar/10318?size=medium';
    asUser.requestJira.mockResolvedValueOnce(ok({ issues: [
      { key: 'PAY-1', fields: { issuetype: { name: 'Task', iconUrl: site } } },
      { key: 'PAY-2', fields: { issuetype: { name: 'Bug', iconUrl: 'https://evil.example/x.png' } } },
      { key: 'PAY-3', fields: {} },
      { key: 'OTHER-9', fields: { issuetype: { name: 'Task' } } },
    ] }));
    const out = await visibleIssues(['PAY-1', 'PAY-2', 'PAY-3', 'PAY-4']);
    expect([...out]).toEqual([['PAY-1', { name: 'Task', iconUrl: site }], ['PAY-2', { name: 'Bug' }], ['PAY-3', null]]);
    expect(asUser.requestJira).toHaveBeenCalledTimes(1);
    expect(asApp.requestJira).not.toHaveBeenCalled();
    expect(JSON.parse(asUser.requestJira.mock.calls[0][1].body)).toEqual({ jql: 'key in ("PAY-1", "PAY-2", "PAY-3", "PAY-4")', fields: ['issuetype'], maxResults: 100 });
    // the visibility answer is visibleIssueKeys' own
    asUser.requestJira.mockResolvedValueOnce(ok({ errorMessages: ['none'] }, 400));
    expect((await visibleIssues(['PAY-1'])).size).toBe(0);
  });

  it('safeImageUrl keeps https URLs on the site, the avatar service or Gravatar, nothing else', () => {
    const keep = [
      'https://acme.atlassian.net/images/icons/issuetypes/task.svg',
      'https://secure.gravatar.com/avatar/abc?d=https%3A%2F%2Favatar-management--avatars.us-west-2.prod.public.atl-paas.net%2Finitials%2FSO-4.png',
      'https://avatar-management--avatars.us-west-2.prod.public.atl-paas.net/initials/SO-4.png',
      'https://api.atlassian.com/ex/jira/x/avatar.png',
    ];
    for (const u of keep) expect(safeImageUrl(u), u).toBe(new URL(u).toString());
    const drop = [
      'http://acme.atlassian.net/x.png', 'https://acme.atlassian.net.evil.example/x.png', 'https://evil.example/atlassian.net/x.png',
      'https://user:pw@acme.atlassian.net/x.png', 'https://acme.atlassian.net:8443/x.png', 'javascript:alert(1)', 'data:image/png;base64,AAAA', 42, undefined,
    ];
    for (const u of drop) expect(safeImageUrl(u), String(u)).toBeUndefined();
  });
});

describe('visibleIssueKeys: a key from a deleted project', () => {
  it('a 400 naming an unknown key retries ONCE without it, so the rest of the page survives', async () => {
    asUser.requestJira
      .mockResolvedValueOnce(ok({ errorMessages: ["An issue with key 'GONE-7' does not exist for field 'key'."] }, 400))
      .mockResolvedValueOnce(ok({ issues: [{ key: 'PAY-1' }] }));
    const out = await visibleIssueKeys(['PAY-1', 'GONE-7', 'PAY-2']);
    expect([...out]).toEqual(['PAY-1']);
    expect(asUser.requestJira).toHaveBeenCalledTimes(2);
    expect(JSON.parse(asUser.requestJira.mock.calls[1][1].body).jql).toBe('key in ("PAY-1", "PAY-2")');
  });

  it('a 400 that names no asked key, or names them all, is "none visible" with no retry', async () => {
    asUser.requestJira.mockResolvedValueOnce(ok({ errorMessages: ['Issue does not exist or you do not have permission to see it.'] }, 400));
    expect((await visibleIssueKeys(['PAY-1', 'PAY-2'])).size).toBe(0);
    expect(asUser.requestJira).toHaveBeenCalledTimes(1);
    asUser.requestJira.mockReset();
    asUser.requestJira.mockResolvedValueOnce(ok({ errorMessages: ["'PAY-1' and 'PAY-2' do not exist"] }, 400));
    expect((await visibleIssueKeys(['PAY-1', 'PAY-2'])).size).toBe(0);
    expect(asUser.requestJira).toHaveBeenCalledTimes(1);
  });

  it('a second 400 after the retry is still "none visible" (fail closed)', async () => {
    asUser.requestJira
      .mockResolvedValueOnce(ok({ errorMessages: ["An issue with key 'GONE-7' does not exist"] }, 400))
      .mockResolvedValueOnce(ok({ errorMessages: [] }, 400));
    expect((await visibleIssueKeys(['PAY-1', 'GONE-7'])).size).toBe(0);
    expect(asUser.requestJira).toHaveBeenCalledTimes(2);
  });
});

describe('approval request comments', () => {
  it('posts the comment AS THE USER: plain ADF text, no mentions, with the Rulebook property', async () => {
    asUser.requestJira.mockResolvedValueOnce(ok({ id: '1' }, 201));
    await postApprovalRequest('PAY-1', '§ Rulebook: Finance approval is needed before Pay refund.', 'rule-1');
    expect(asApp.requestJira).not.toHaveBeenCalled();
    const [path, init] = asUser.requestJira.mock.calls[0];
    expect(path).toBe('/rest/api/3/issue/PAY-1/comment');
    expect(JSON.parse(init.body)).toEqual({
      body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: '§ Rulebook: Finance approval is needed before Pay refund.' }] }] },
      properties: [{ key: APPROVAL_REQUEST_PROPERTY, value: { ruleId: 'rule-1' } }],
    });
    asUser.requestJira.mockResolvedValueOnce(ok({}, 403));
    await expect(postApprovalRequest('PAY-1', 'x', 'rule-1')).rejects.toBeInstanceOf(PlatformError);
  });

  it("reads Rulebook's earlier requests from the comments' property", async () => {
    asApp.requestJira.mockResolvedValueOnce(ok({
      comments: [
        { created: '2026-07-10T11:55:00.000+0000', properties: [{ key: APPROVAL_REQUEST_PROPERTY, value: { ruleId: 'rule-1' } }] },
        { created: '2026-07-10T11:50:00.000+0000', properties: [] },
        { created: '2026-07-10T11:40:00.000+0000', properties: [{ key: 'other', value: { ruleId: 'rule-1' } }] },
      ],
    }));
    expect(await recentApprovalRequests('PAY-1')).toEqual([{ ruleId: 'rule-1', created: '2026-07-10T11:55:00.000Z' }]);
    expect(String(asApp.requestJira.mock.calls[0][0])).toContain('/rest/api/3/issue/PAY-1/comment?orderBy=-created');
  });
});

describe('names', () => {
  it('reads display names as the user, ignoring malformed ids', async () => {
    asUser.requestJira.mockResolvedValueOnce(ok({ values: [{ accountId: 'a1', displayName: 'Dana Cho' }] }));
    expect(await getUserDisplayNames(['a1', 'a1', 'bad id&x=1'])).toEqual({ a1: 'Dana Cho' });
    expect(String(asUser.requestJira.mock.calls[0][0])).toBe('/rest/api/3/user/bulk?maxResults=50&accountId=a1');
    asUser.requestJira.mockClear();
    expect(await getUserDisplayNames([])).toEqual({});
    // taste-3 ruling 2: the same one read, with the 24 px avatar when it is on an allowed host
    asUser.requestJira.mockResolvedValueOnce(ok({ values: [
      { accountId: 'a1', displayName: 'Dana Cho', avatarUrls: { '24x24': 'https://secure.gravatar.com/avatar/a1?s=24', '48x48': 'https://secure.gravatar.com/avatar/a1?s=48' } },
      { accountId: 'a2', displayName: 'Lee Park', avatarUrls: { '24x24': 'https://tracker.example/a2.png' } },
      { accountId: 'a3', displayName: 'Mia Novak' },
    ] }));
    expect(await getUsers(['a1', 'a2', 'a3'])).toEqual({
      a1: { displayName: 'Dana Cho', avatarUrl: 'https://secure.gravatar.com/avatar/a1?s=24' },
      a2: { displayName: 'Lee Park' },
      a3: { displayName: 'Mia Novak' },
    });
    expect(asUser.requestJira.mock.calls.at(-1)![0]).toBe('/rest/api/3/user/bulk?maxResults=50&accountId=a1&accountId=a2&accountId=a3');
    asUser.requestJira.mockClear();
    expect(asUser.requestJira).not.toHaveBeenCalled();
    asUser.requestJira.mockResolvedValueOnce(ok({ displayName: 'Lee Lead' }));
    expect(await getMyDisplayName()).toBe('Lee Lead');
  });
});

describe('needs-action comment and label (Task 14)', () => {
  it('posts AS THE APP an internal comment (JSM: never shown to the customer), marked with the policy and version', async () => {
    asApp.requestJira.mockResolvedValueOnce(ok({ id: '1' }, 201));
    const text = '§ Rulebook: A policy changed to v2 (§2 now over $300): this request needs Finance approval before Pay refund.';
    await postNeedsActionComment('RFS-1', text, { policyId: 'p1', version: 2 });
    expect(asUser.requestJira).not.toHaveBeenCalled();
    const [path, init] = asApp.requestJira.mock.calls[0];
    expect(path).toBe('/rest/api/3/issue/RFS-1/comment');
    expect(JSON.parse(init.body)).toEqual({
      body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
      properties: [{ key: 'sd.public.comment', value: { internal: true } }, { key: NEEDS_ACTION_PROPERTY, value: { policyId: 'p1', version: 2 } }],
    });
    asApp.requestJira.mockResolvedValueOnce(ok({}, 400));
    await expect(postNeedsActionComment('RFS-1', text, { policyId: 'p1', version: 2 })).rejects.toBeInstanceOf(PlatformError);
  });

  it('adds the label AS THE APP without notifications; when Jira refuses that flag, once more with them', async () => {
    asApp.requestJira.mockResolvedValueOnce(ok(null, 204));
    await addIssueLabel('RFS-1', 'rulebook-needs-action');
    const [path, init] = asApp.requestJira.mock.calls[0];
    expect(path).toBe('/rest/api/3/issue/RFS-1?notifyUsers=false');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ update: { labels: [{ add: 'rulebook-needs-action' }] } });
    expect(asApp.requestJira).toHaveBeenCalledTimes(1);
    // notifyUsers=false needs Administer Jira: refused, the same edit goes once more with notifications
    asApp.requestJira.mockReset();
    asApp.requestJira.mockResolvedValueOnce(ok({}, 403)).mockResolvedValueOnce(ok(null, 204));
    await addIssueLabel('RFS-1', 'rulebook-needs-action');
    expect(asApp.requestJira.mock.calls.map((c) => c[0])).toEqual(['/rest/api/3/issue/RFS-1?notifyUsers=false', '/rest/api/3/issue/RFS-1']);
    // both refused: a PlatformError; a 404 is not retried
    asApp.requestJira.mockReset();
    asApp.requestJira.mockResolvedValueOnce(ok({}, 400)).mockResolvedValueOnce(ok({}, 400));
    await expect(addIssueLabel('RFS-1', 'x')).rejects.toBeInstanceOf(PlatformError);
    asApp.requestJira.mockReset();
    asApp.requestJira.mockResolvedValueOnce(ok({}, 404));
    await expect(addIssueLabel('RFS-1', 'x')).rejects.toBeInstanceOf(PlatformError);
    expect(asApp.requestJira).toHaveBeenCalledTimes(1);
  });
});
