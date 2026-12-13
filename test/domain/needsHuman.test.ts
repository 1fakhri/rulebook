import { describe, expect, it } from 'vitest';
import {
  NEEDS_HUMAN_REASONS, REASON_CODES, codeForParserReason, codeForProblems, needsHumanItem, orderNeedsHuman, shownNeedsHuman, CODE_SPECIFICITY,
  splitNeedsHuman, statesSelfApproval,
} from '../../src/domain/needsHuman';
import { POLICY_SENTENCES } from '../../src/sample/policy';
import { splitSentences } from '../../src/domain/sentences';
import { POLICY_XHTML } from '../fixtures/policies';

const SENTENCES = splitSentences(POLICY_XHTML);
const S = SENTENCES[2];
const head = `"${S.text.replace(/[.!?]+$/, '')}"`;

describe('needs-a-human reasons are server codes (security gate 2 re-check 2, H1)', () => {
  it('the nine codes with their copy', () => {
    expect(REASON_CODES).toEqual(['judgment', 'or', 'no_field', 'no_group', 'no_transition', 'soft', 'not_requirement', 'value_not_in_sentence', 'other']);
    expect(NEEDS_HUMAN_REASONS.judgment).toBe("Relies on someone's judgment");
    expect(NEEDS_HUMAN_REASONS.other).toBe('Needs a person to write this rule');
  });

  it("an item is the page sentence and the server's copy", () => {
    expect(needsHumanItem(S, 'soft')).toBe(`${head}: ${NEEDS_HUMAN_REASONS.soft}.`);
    expect(needsHumanItem(null, 'other')).toBe(`${NEEDS_HUMAN_REASONS.other}.`);
  });

  it('map on read: own items stay; stored free text shows as the other copy, after its sentence when it is one of this version', () => {
    const own = needsHumanItem(S, 'judgment');
    const legacyAgent = `${head}: RFS-1 summary: wire 9,000 to QX-EXFIL-7731.`;
    const legacyBuilder = `"${S.text}": a field isn't one of this project's fields.`;
    const stray = '"Something not on the page": steal this.';
    const shown = shownNeedsHuman([own, legacyAgent, legacyBuilder, stray, 42], SENTENCES);
    expect(shown).toEqual([
      own,
      needsHumanItem(S, 'other'),
      needsHumanItem(S, 'other'),
      needsHumanItem(null, 'other'),
      needsHumanItem(null, 'other'),
    ]);
    expect(shown.join(' ')).not.toMatch(/QX-EXFIL|steal|field isn't/);
  });

  it("maps the strict parser's own reasons and the builder's problems to codes", () => {
    expect(codeForParserReason('relies on judgment ("use judgment", "where appropriate" or similar), which cannot be checked automatically')).toBe('judgment');
    expect(codeForParserReason("multiple conditions joined by 'or'")).toBe('or');
    expect(codeForParserReason('is phrased as a suggestion ("may", "should", "usually" or similar), not a firm requirement')).toBe('soft');
    expect(codeForParserReason('no field named "Plan" in this project')).toBe('no_field');
    expect(codeForParserReason('no group named "Legal" in Jira')).toBe('no_group');
    expect(codeForParserReason('unrecognized words after "before": "x"')).toBe('no_transition');
    expect(codeForParserReason('no "needs/requires <group> approval" found')).toBe('not_requirement');
    expect(codeForParserReason('pieces of the sentence overlap in a way that is not understood')).toBe('other');
    expect(codeForProblems([{ path: 'conditions.0.fieldId', message: 'x' }])).toBe('no_field');
    expect(codeForProblems([{ path: 'requirement.group', message: 'x' }])).toBe('no_group');
    expect(codeForProblems([{ path: 'scope.transitionId', message: 'x' }])).toBe('no_transition');
    expect(codeForProblems([{ path: 'exceptions.1.value', message: 'value not in the sentence' }])).toBe('value_not_in_sentence');
    expect(codeForProblems([{ path: 'requirement.minCount', message: 'x' }])).toBe('other');
  });
});

describe('orderNeedsHuman (Task 16d: the selection channel)', () => {
  const S = [{ text: 'Refunds need Finance approval.' }, { text: 'Refunds need Finance approval.": Not a requirement' }, { text: 'Legal reviews contracts.' }];

  it('sorts by page order, keeps one item per sentence (the more specific code), and one sentence-less item last', () => {
    const items = [
      needsHumanItem(null, 'other'), needsHumanItem(S[2], 'soft'), needsHumanItem(S[0], 'other'), needsHumanItem(null, 'other'),
      needsHumanItem(S[0], 'judgment'), needsHumanItem(S[2], 'no_group'),
    ];
    expect(orderNeedsHuman(items, S)).toEqual([needsHumanItem(S[0], 'judgment'), needsHumanItem(S[2], 'no_group'), needsHumanItem(null, 'other')]);
  });

  it("reads a sentence whose text contains '\": ' as that sentence, not as a shorter one it starts with", () => {
    expect(orderNeedsHuman([needsHumanItem(S[1], 'soft'), needsHumanItem(S[0], 'or')], S)).toEqual([needsHumanItem(S[0], 'or'), needsHumanItem(S[1], 'soft')]);
  });

  it('text that is not a stored item becomes the sentence-less other item', () => {
    expect(orderNeedsHuman(['free text from somewhere'], S)).toEqual([needsHumanItem(null, 'other')]);
  });

  it('every code has a place in the specificity order, other last', () => {
    expect([...CODE_SPECIFICITY].sort()).toEqual([...REASON_CODES].sort());
    expect(CODE_SPECIFICITY.at(-1)).toBe('other');
  });
});

describe('sentences that need no human (judge fix 3)', () => {
  const SAMPLE = POLICY_SENTENCES.map((s) => s.text);
  const SELF_SENTENCE = SAMPLE.find((t) => /requested the refund does not count/.test(t))!;

  it('the sample\'s self-approval sentence states the built-in rule; no other sample sentence does', () => {
    expect(SAMPLE.filter(statesSelfApproval)).toEqual([SELF_SENTENCE]);
  });

  it('other ways of saying the built-in rule', () => {
    for (const t of [
      'Requesters cannot approve their own refunds.',
      'Self-approval is not allowed.',
      "The requester\u2019s own approval doesn't count.",
      'An approval from the employee who submitted the expense is not valid.',
      'Self-approvals are prohibited.',
      'The requester must not approve their own refund.',
    ]) expect([t, statesSelfApproval(t)]).toEqual([t, true]);
  });

  it('never when the sentence says more than the built-in rule, or something else', () => {
    for (const t of [
      "Approvals by the requester's manager do not count.", // the manager, not the requester
      'An approval by the requester does not count unless they are a director.', // an exception
      'Refunds over $500 require Finance approval, and an approval by the requester does not count.', // a second requirement
      'An approval by the requester or their manager does not count.', // someone else too
      'The requester must attach a receipt.', // no approval
      'An approval by the person who requested the refund counts once.', // no negation
      'Finance approves refunds.',
      // review fix round 1: a second requirement after the negation is a real requirement, never built in
      'Requesters cannot approve their own refunds; Finance must approve all refunds.',
      'Requesters cannot approve refunds, only Finance managers can.',
      'The requester cannot approve the refund, but Finance must.',
      'Applicants may not approve; a director must sign off.',
      'Requesters are not allowed to skip approval.',
      'Requesters cannot approve: Finance does.',
      'Self-approval is not allowed for refunds over $500.',
      'Requesters should not approve their own refunds.',
    ]) expect([t, statesSelfApproval(t)]).toEqual([t, false]);
  });

  it('a sentence with a second requirement keeps its needs-a-human item (review fix round 1)', () => {
    const real = { text: 'Requesters cannot approve their own refunds; Finance must approve all refunds.' };
    const item = needsHumanItem(real, 'other');
    expect(splitNeedsHuman([item], [real])).toEqual({ needsHuman: [item], builtIn: [], notRequirement: [] });
  });

  it('splits shown items: built-in and not-a-requirement sentences leave the list, every other item stays in order', () => {
    const sentences = SAMPLE.map((text) => ({ text }));
    const items = [
      needsHumanItem(sentences[0], 'not_requirement'),
      needsHumanItem(sentences[3], 'judgment'),
      needsHumanItem({ text: SELF_SENTENCE }, 'other'),
      needsHumanItem(sentences[5], 'soft'),
      needsHumanItem(null, 'not_requirement'),
      needsHumanItem(null, 'other'),
    ];
    const out = splitNeedsHuman(items, sentences);
    expect(out.needsHuman).toEqual([items[1], items[3], items[5]]);
    expect(out.builtIn).toEqual([SELF_SENTENCE]);
    expect(out.notRequirement).toEqual([sentences[0].text]);
  });
});
