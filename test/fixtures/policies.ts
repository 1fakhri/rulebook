import type { Evidence, Rule } from '../../src/domain/rules';

export const POLICY_XHTML = `<h1>Refund policy</h1>
<p>Refunds above <strong>$500</strong> require Finance approval before the refund is paid.</p>
<ul><li>Enterprise customers are exempt from this rule.</li><li>Refunds up to $1.5k are logged weekly!</li></ul>
<p>Questions go to&nbsp;support. Is that clear?</p>`;

export const THRESHOLD = 500;
export const TRANSITION_AT = '2026-07-10T12:00:00Z';

export const AMOUNT_RULE: Rule = {
  id: 'rule-refund-finance',
  policyId: 'policy-refunds',
  version: 1,
  status: 'active',
  sentenceIds: ['abc123def0'],
  scope: { projectKey: 'PAY', transitionId: '31', transitionName: 'Pay refund', toStatusId: '10003' },
  conditions: [{ fieldId: 'customfield_amount', fieldName: 'Refund amount', op: '>', value: THRESHOLD }],
  exceptions: [{ fieldId: 'customfield_tier', fieldName: 'Customer tier', op: '=', value: 'Enterprise' }],
  requirement: { type: 'approval', group: 'Finance', minCount: 1, timing: 'before_transition' },
};

export const REQUESTER = 'acc-requester';

export function evidence(over: Partial<Evidence> = {}): Evidence {
  return {
    fields: { customfield_amount: THRESHOLD + 250, customfield_tier: 'Standard' },
    approvals: [],
    requesterAccountId: REQUESTER,
    transitionAt: TRANSITION_AT,
    ...over,
  };
}

export function financeApproval(over: Partial<Evidence['approvals'][number]> = {}): Evidence['approvals'][number] {
  return {
    accountId: 'acc-dana',
    displayName: 'Dana',
    groups: ['finance'],
    at: '2026-07-10T11:00:00Z',
    decision: 'approved',
    ...over,
  };
}
