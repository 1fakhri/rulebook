/** As-user platform answers for test/rovo/mcp.test.ts (check-policy over MCP, Task 16j). */
export const PAGE_ID = '98304';
export const DANA = 'acc-dana';
export const REQUESTER = 'acc-requester';
export const APPROVED_AT = '2026-07-10T09:30:00.000Z';
export const ISSUE_FIELDS = {
  project: { key: 'PAY' },
  issuetype: { name: 'Refund' },
  customfield_amount: 750,
  customfield_tier: { value: 'Standard', id: '10020' },
  reporter: { accountId: REQUESTER },
  creator: { accountId: REQUESTER },
};

export const REQUEST_TYPE_FIELD = 'customfield_rt';
export type UserEnv = {
  pageVisible: boolean; approved: boolean; groupsStatus: number; consent: boolean; userPaths: string[];
  /** The project's type as Jira reports it on the issue ('service_desk' for a JSM project). */
  projectType: string;
  /** The JSM approvals read answers 404 to the caller (not a request, or a request they can't view). */
  approvals404: boolean;
  /** Issue fields the caller's read doesn't return. */
  hiddenFields: string[];
  /** The Request Type field as the caller sees it: listed in /field, and its value on the issue. */
  requestTypeField: boolean;
  requestTypeValue: string | null;
};

const res = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

/** What Jira or Confluence answers the CALLER for a path; anything unexpected is a 404. */
export async function userAnswer(env: UserEnv, product: 'jira' | 'confluence', path: string) {
  env.userPaths.push(path);
  if (env.consent) throw Object.assign(new Error('needs consent'), { name: 'NEEDS_AUTHENTICATION_ERR' });
  if (product === 'confluence') return path === `/wiki/api/v2/pages/${PAGE_ID}` && env.pageVisible ? res({ id: PAGE_ID }) : res({}, 404);
  if (path === '/rest/api/3/issue/PAY-1?fields=id') return res({ id: '1' });
  // An empty projectType: the read reports no projectTypeKey at all.
  const project = { ...ISSUE_FIELDS.project, ...(env.projectType ? { projectTypeKey: env.projectType } : {}) };
  if (path === '/rest/api/3/issue/PAY-1?fields=project') return res({ fields: { project } });
  if (path.startsWith('/rest/api/3/issue/PAY-1?fields=')) {
    const wanted = decodeURIComponent(path.slice(path.indexOf('=') + 1)).split(',');
    const all: Record<string, unknown> = {
      ...ISSUE_FIELDS, project,
      ...(env.requestTypeValue ? { [REQUEST_TYPE_FIELD]: { requestType: { name: env.requestTypeValue } } } : {}),
    };
    const fields = Object.fromEntries(Object.entries(all).filter(([k]) => wanted.includes(k) && !env.hiddenFields.includes(k)));
    return res({ id: '1', key: 'PAY-1', fields });
  }
  if (path.startsWith('/rest/api/3/issue/PAY-1/changelog?')) return res({ values: [], isLast: true });
  if (path.startsWith('/rest/servicedeskapi/request/PAY-1/approval?')) {
    if (env.approvals404) return res({}, 404);
    return res({
      values: env.approved
        ? [{ finalDecision: 'approved', completedDate: { iso8601: APPROVED_AT }, approvers: [{ approver: { accountId: DANA, displayName: 'Dana' }, approverDecision: 'approved' }] }]
        : [],
      isLastPage: true,
    });
  }
  if (path.startsWith('/rest/api/3/user/groups?')) {
    if (env.groupsStatus !== 200) return res({}, env.groupsStatus);
    return res(path.endsWith(`accountId=${DANA}`) ? [{ name: 'Finance' }] : []);
  }
  if (path === '/rest/api/3/field') {
    return res(env.requestTypeField ? [{ id: REQUEST_TYPE_FIELD, schema: { custom: 'com.atlassian.servicedesk:vp-origin' } }] : []);
  }
  return res({}, 404);
}
