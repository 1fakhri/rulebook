/**
 * The sample policy page. Six sentences, each tagged with what Rulebook's strict fallback parser should make of it
 * against the sample's own catalog (test/sample/policy.test.ts checks every tag):
 *
 * - rule: the fallback parser maps it to a rule (Rovo does too).
 * - needs-human: the parser can't map it; requirement-like ones are listed under "needs a human".
 */

export const POLICY_TITLE = 'Sample: Refund & Payments Policy';

import { SAMPLE_GROUP } from './data';

export type PolicySentence = { text: string; expect: 'rule' | 'needs-human'; note: string };

export const POLICY_SENTENCES: PolicySentence[] = [
  {
    text: 'This page is the refund policy for customers of the Refunds (sample) project.',
    expect: 'needs-human',
    note: 'not a rule: describes the page',
  },
  {
    text: 'Refunds over $500 require Finance (sample) approval before payment unless the customer is on an Enterprise plan.',
    expect: 'rule',
    note: 'the main rule, with the Enterprise exception',
  },
  {
    text: 'Refunds over $5,000 require two Finance (sample) approvals before payment.',
    expect: 'rule',
    note: 'two approvals',
  },
  {
    text: 'Refunds for customers in a billing dispute need extra care, and Finance should use judgment before paying them.',
    expect: 'needs-human',
    note: 'deliberately ambiguous: relies on judgment',
  },
  {
    text: 'An approval by the person who requested the refund does not count.',
    expect: 'needs-human',
    note: 'negation; the evaluator already ignores self-approvals',
  },
  {
    text: 'Each refund request records the amount, the customer plan and the request date.',
    expect: 'needs-human',
    note: 'not a rule: what a request holds',
  },
];

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The sentences naming the approvers' group the setup really uses ("Finance (sample)", or "Finance (sample) 2"...). */
export function policySentences(group: string = SAMPLE_GROUP): PolicySentence[] {
  return POLICY_SENTENCES.map((s) => ({ ...s, text: s.text.split(SAMPLE_GROUP).join(group) }));
}

/** Confluence storage format of the page: four short paragraphs (no headings, so every line is a sentence). */
export function policyStorage(group: string = SAMPLE_GROUP): string {
  const [s1, s2, s3, s4, s5, s6] = policySentences(group).map((s) => esc(s.text));
  return `<p>${s1}</p><p>${s2} ${s3}</p><p>${s4} ${s5}</p><p>${s6}</p>`;
}
