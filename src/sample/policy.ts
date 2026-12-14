/**
 * The sample policy page: the policy itself, then the sample notice as its last paragraph (taste-3 ruling 1: the
 * sample is labelled once per surface owner, here in the page body; fix round 1: last, so the policy's own sentences
 * keep §1-§3). Each sentence is tagged with what Rulebook's strict
 * fallback parser should make of it against the sample's own catalog (test/sample/policy.test.ts checks every tag):
 *
 * - rule: the fallback parser maps it to a rule (Rovo does too).
 * - needs-human: the parser can't map it; requirement-like ones are listed under "needs a human".
 */

import { SAMPLE_GROUP, SAMPLE_PROJECT_NAME, SAMPLE_SPACE_NAME } from './data';

export const POLICY_TITLE = 'Refund & Payments Policy';

export type PolicySentence = { text: string; expect: 'rule' | 'needs-human'; note: string };

/**
 * The names the setup really used: the approvers' group ("Finance", or "Finance 2"... when that name is someone
 * else's), the project's name, and the space's name (null when the page went to a space the setup didn't create).
 */
export type SampleNames = { group: string; project: string; space: string | null };

const DEFAULT_NAMES: SampleNames = { group: SAMPLE_GROUP, project: SAMPLE_PROJECT_NAME, space: SAMPLE_SPACE_NAME };

/** The notice's second sentence names exactly what the setup created, so deleting those removes the sample. */
const removeLine = (n: SampleNames): string =>
  n.space
    ? `Delete the ${n.project} project, the ${n.space} space and the ${n.group} group to remove it.`
    : `Delete the ${n.project} project, this page and the ${n.group} group to remove it.`;

/** The sentences, in page order, naming the objects the setup really created. */
export function policySentences(names: string | Partial<SampleNames> = {}): PolicySentence[] {
  const n: SampleNames = { ...DEFAULT_NAMES, ...(typeof names === 'string' ? { group: names } : names) };
  return [
    {
      text: `This page is the refund policy for customers of the ${n.project} project.`,
      expect: 'needs-human',
      note: 'not a rule: describes the page',
    },
    {
      text: `Refunds over $500 require ${n.group} approval before payment unless the customer is on an Enterprise plan.`,
      expect: 'rule',
      note: 'the main rule, with the Enterprise exception',
    },
    {
      text: `Refunds over $5,000 require two ${n.group} approvals before payment.`,
      expect: 'rule',
      note: 'two approvals',
    },
    {
      // "Finance" here is the department, never the group's name: it stays as written when the group is "Finance 2".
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
    // the sample notice closes the page (lead ruling, fix round 1): the policy keeps §1-§3 as every guide cites them
    { text: 'Sample policy created by Rulebook.', expect: 'needs-human', note: 'not a rule: the sample notice' },
    { text: removeLine(n), expect: 'needs-human', note: 'not a rule: the sample notice, what to delete' },
  ];
}

/** The page's sentences with the default names (what a fresh site gets). */
export const POLICY_SENTENCES: PolicySentence[] = policySentences();

/** Index (0-based) of the main $500 sentence (after the page description). */
export const MAIN_SENTENCE = POLICY_SENTENCES.findIndex((s) => s.text.includes('$500'));

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Confluence storage format of the page: four short paragraphs (no headings, so every line is a sentence), then the
 * sample notice as the last paragraph, in italics.
 */
export function policyStorage(names: string | Partial<SampleNames> = {}): string {
  const [s1, s2, s3, s4, s5, s6, n1, n2] = policySentences(names).map((s) => esc(s.text));
  return `<p>${s1}</p><p>${s2} ${s3}</p><p>${s4} ${s5}</p><p>${s6}</p><p><em>${n1} ${n2}</em></p>`;
}
