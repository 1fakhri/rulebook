import { describe, expect, it } from 'vitest';
import { parseSentence, type FieldCatalog, type TransitionCatalog } from '../../src/domain/parseFallback';
import { splitSentences } from '../../src/domain/sentences';
import { SAMPLE_GROUP, SAMPLE_PROJECT_NAME, SAMPLE_SPACE_NAME, sampleRule } from '../../src/sample/data';
import { MAIN_SENTENCE, POLICY_SENTENCES, policyStorage } from '../../src/sample/policy';
import { fallbackCandidates } from '../../src/resolvers/editor';

// The sample's own catalog, as the catalogs read it after setup (Request date is a date field: not in the catalog).
const FIELDS: FieldCatalog = [
  { id: 'customfield_20001', name: 'Amount', type: 'number' },
  { id: 'customfield_20002', name: 'Customer plan', type: 'option' },
  { id: 'customfield_10071', name: 'Amount', type: 'text' }, // a site may already have a text "Amount"
  { id: 'summary', name: 'Summary', type: 'text' },
];
const TRANSITIONS: TransitionCatalog = [
  { id: '11', name: 'Approve', toStatusId: '10022' },
  { id: '21', name: 'Withdraw approval', toStatusId: '10023' },
  { id: '31', name: 'Pay refund', toStatusId: '10400' },
  { id: '41', name: 'Reopen', toStatusId: '10023' },
];
// a site may hold groups whose names start like the sample's ("Finance 2", "Finance (EU)"): only the exact name matches
const GROUPS = ['jira-admins-site', SAMPLE_GROUP, `${SAMPLE_GROUP} 2`, `${SAMPLE_GROUP} (EU)`];
const opts = { groups: GROUPS, projectKey: 'RFS' };

describe('sample policy page', () => {
  const sentences = splitSentences(policyStorage());

  it('splits into exactly the page sentences, in order: the policy keeps §1-§3, the sample notice closes the page', () => {
    expect(sentences.map((s) => s.text)).toEqual(POLICY_SENTENCES.map((s) => s.text));
    expect(sentences[0].text).toMatch(/^This page is the refund policy/);
    expect(sentences.slice(1, 3).map((s) => s.text.match(/\$[\d,]+/)?.[0])).toEqual(['$500', '$5,000']);
    expect(sentences.at(-2)!.text).toBe('Sample policy created by Rulebook.');
    expect(sentences.at(-1)!.text).toBe(`Delete the ${SAMPLE_PROJECT_NAME} project, the ${SAMPLE_SPACE_NAME} space and the ${SAMPLE_GROUP} group to remove it.`);
    expect(sentences[MAIN_SENTENCE].text).toContain('$500');
  });

  it('the notice names what the setup really created: another group or project name, or no space of its own', () => {
    const names = { group: `${SAMPLE_GROUP} 2`, project: `${SAMPLE_PROJECT_NAME} 2`, space: null };
    const texts = splitSentences(policyStorage(names)).map((s) => s.text);
    expect(texts.at(-1)).toBe(`Delete the ${names.project} project, this page and the ${names.group} group to remove it.`);
    expect(texts[0]).toContain(`the ${names.project} project.`);
    expect(texts.filter((t) => t.includes(`${names.group} approval`))).toHaveLength(2);
    // the department in the judgment sentence is never renamed
    expect(texts.find((t) => t.includes('billing dispute'))).toContain(', and Finance should use judgment');
  });

  it('each sentence maps to a rule or goes to needs-a-human as tagged', () => {
    const outcome = sentences.map((s) => (parseSentence(s, FIELDS, TRANSITIONS, opts).rule ? 'rule' : 'needs-human'));
    expect(outcome).toEqual(POLICY_SENTENCES.map((s) => s.expect));
    // the four kinds the page must carry
    const parsed = sentences.map((s) => parseSentence(s, FIELDS, TRANSITIONS, opts));
    expect(parsed.some((p) => p.rule?.exceptions.length)).toBe(true);
    expect(parsed.some((p) => p.rule?.requirement.minCount === 2)).toBe(true);
    expect(parsed.some((p) => /judgment/.test(p.needsHuman ?? ''))).toBe(true);
  });

  it('the main sentence is the generator rule at $500, and editing it to $300 gives the $300 rule', () => {
    const main = sentences.find((s) => s.text.includes('$500'))!;
    const ids = { amount: 'customfield_20001', plan: 'customfield_20002', toStatusId: '10400', transitionId: '31' };
    const pick = (r: { scope: object; conditions: unknown; exceptions: unknown; requirement: unknown }) => ({
      scope: r.scope, conditions: r.conditions, exceptions: r.exceptions, requirement: r.requirement,
    });
    const at500 = parseSentence(main, FIELDS, TRANSITIONS, opts).rule!;
    expect(pick(at500)).toEqual(pick(sampleRule(500, ids)));
    const edited = { ...main, text: main.text.replace('$500', '$300') };
    expect(pick(parseSentence(edited, FIELDS, TRANSITIONS, opts).rule!)).toEqual(pick(sampleRule(300, ids)));
  });

  it('draft without Rovo lists only the requirement-like sentences it could not map', () => {
    const cat = { sentences: new Map(sentences.map((s) => [s.id, s])), fields: FIELDS, transitions: TRANSITIONS, issueTypes: ['Task'], groups: GROUPS };
    const out = fallbackCandidates(sentences, cat, 'RFS');
    expect(out.candidates).toHaveLength(POLICY_SENTENCES.filter((s) => s.expect === 'rule').length);
    const listed = (note: RegExp) => POLICY_SENTENCES.filter((s) => note.test(s.note)).every((s) => out.needsHuman.some((n) => n.includes(s.text.replace(/\.$/, ''))));
    expect(listed(/ambiguous/)).toBe(true);
    const notRules = POLICY_SENTENCES.filter((s) => s.note.startsWith('not a rule'));
    expect(notRules.length).toBeGreaterThan(0);
    expect(notRules.some((s) => out.needsHuman.some((n) => n.includes(s.text.replace(/\.$/, ''))))).toBe(false);
  });

  it('the group name matches word by word, never a longer name, and an ambiguous one goes to a human', () => {
    const s = sentences.find((x) => x.text.includes('$5,000'))!;
    expect(parseSentence(s, FIELDS, TRANSITIONS, opts).rule?.requirement.group).toBe(SAMPLE_GROUP);
    const paren = { ...s, text: s.text.replace(SAMPLE_GROUP, `${SAMPLE_GROUP} (EU)`) };
    expect(parseSentence(paren, FIELDS, TRANSITIONS, opts).rule?.requirement.group).toBe(`${SAMPLE_GROUP} (EU)`);
    const twin = parseSentence(s, FIELDS, TRANSITIONS, { ...opts, groups: [SAMPLE_GROUP, SAMPLE_GROUP.toLowerCase()] });
    expect(twin.rule).toBeUndefined();
    expect(twin.needsHuman).toMatch(/more than one group/);
  });
});
