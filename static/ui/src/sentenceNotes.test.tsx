import { describe, expect, it } from 'vitest';
import { sentenceItem } from './components/SentenceQuote';
import { NOT_DRAFTED } from './draftDiff';
import { ALWAYS_ENFORCED_SELF_APPROVAL, NOT_A_REQUIREMENT } from '../../../src/domain/needsHuman';
import type { SentenceView } from './types';

const s = (o: Partial<SentenceView> = {}): SentenceView => ({ id: 'x', n: 3, text: 'Refunds over $500 require Finance approval.', diff: 'same', ...o });
const base = { ruleCount: 0, needsHuman: false, drafted: true };

// taste-3 ruling 5: a meta line only when the sentence asks for action; screen readers still hear the full status.
describe('editor sentence meta lines', () => {
  it('a mapped sentence has no "1 rule" line; its label still says it', () => {
    const it1 = sentenceItem(s(), { ...base, ruleCount: 1 });
    expect(it1.note).toBeUndefined();
    expect(it1.dim).toBe(false);
    expect(it1.label).toBe('Sentence 3, 1 rule');
  });

  it('a sentence that requires nothing is dimmed, with no label', () => {
    const it2 = sentenceItem(s({ role: 'not_requirement' }), base);
    expect(it2.note).toBeUndefined();
    expect(it2.dim).toBe(true);
    expect(it2.label).toBe(`Sentence 3, ${NOT_A_REQUIREMENT}`);
  });

  it('a built-in sentence keeps its "Always enforced" line (fix round 1) and is not dimmed (it is enforced)', () => {
    const it3 = sentenceItem(s({ role: 'built_in' }), base);
    expect(it3.note).toBe(ALWAYS_ENFORCED_SELF_APPROVAL);
    expect(it3.noteTone).toBe('subtle');
    expect(it3.dim).toBe(false);
    expect(it3.label).toBe(`Sentence 3, ${ALWAYS_ENFORCED_SELF_APPROVAL}`);
  });

  it('actionable lines stay: needs a human (warning), not drafted, new, and changed since the draft', () => {
    expect(sentenceItem(s(), { ...base, needsHuman: true })).toMatchObject({ note: 'Needs a human', noteTone: 'warning', dim: false });
    expect(sentenceItem(s(), base).note).toBe(NOT_DRAFTED);
    expect(sentenceItem(s({ diff: 'added' }), base).note).toBe('New on the page');
    expect(sentenceItem(s({ diff: 'changed', before: 'Refunds over $300 require Finance approval.' }), { ...base, ruleCount: 1 }).note).toBe('Changed since the draft');
    // before anything is drafted, a plain sentence says nothing
    expect(sentenceItem(s(), { ...base, drafted: false }).note).toBeUndefined();
  });
});
