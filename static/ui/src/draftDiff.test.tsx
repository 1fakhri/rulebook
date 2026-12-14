import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { sentencesWithEdit, type QuotedSentence } from './draftDiff';
import { SentenceText, sentenceItem } from './components/SentenceQuote';
import { wordDiff, type DiffPart } from './textDiff';
import type { SentenceView } from './types';

// Task 16q: v1 in force says $500; the author drafts $300 and stages it as v2. Whatever the source of the edit, the quote
// reads the way the author made it: the text in force struck, the new text underlined.
const IN_FORCE = 'Refunds over $500 require Finance approval before payment.';
const EDIT = IN_FORCE.replace('$500', '$300');
const OTHER = 'Questions go to Finance.';
const DROPPED = 'Refunds are paid within ten days.';

/** What the struck / underlined words must be: the existing diff helper, old text first. */
const expected = (before: string, after: string) => wordDiff(before, after);
/** The words a rendered quote strikes and underlines, in order. */
function marked(s: Pick<SentenceView, 'text' | 'diff' | 'before'>): { del: string[]; ins: string[] } {
  const html = renderToStaticMarkup(<SentenceText sentence={s} />);
  const grab = (tag: string) => [...html.matchAll(new RegExp(`<${tag}[^>]*><span[^>]*>[^<]*</span>([^<]*)</${tag}>`, 'g'))].map((m) => m[1]);
  return { del: grab('del'), ins: grab('ins') };
}
const words = (parts: DiffPart[], kind: DiffPart['kind']) => parts.filter((p) => p.kind === kind).map((p) => p.text);
const note = (x: QuotedSentence) => sentenceItem(x, { ruleCount: 1, needsHuman: false, drafted: true }).note;

describe('task 16q: the editor quote shows a waiting edit in the direction it was made', () => {
  it('staged, not yet published: the server diff (staged -> page) is turned round: page struck, staged underlined', () => {
    // getPolicyState's shape while v2 waits: the page's text, `before` the staged version's (see the e2e test too)
    const sentences: SentenceView[] = [
      { id: 'a', n: 1, text: IN_FORCE, diff: 'changed', before: EDIT },
      { id: 'b', n: 2, text: OTHER, diff: 'same' },
      { id: 'c', n: 3, text: DROPPED, diff: 'added' },
    ];
    const out = sentencesWithEdit({ sentences, stagedChange: true });
    expect(out[0]).toMatchObject({ id: 'a', n: 1, text: EDIT, before: IN_FORCE, diff: 'changed', change: 'staged' });
    const want = expected(IN_FORCE, EDIT);
    expect(wordDiff(out[0].before!, out[0].text)).toEqual(want);
    expect(marked(out[0])).toEqual({ del: words(want, 'del'), ins: words(want, 'ins') });
    expect(words(want, 'del').join('')).toContain('$500');
    expect(words(want, 'ins').join('')).toContain('$300');
    expect(note(out[0])).toBe('Staged change');

    expect(out[1]).toBe(sentences[1]);
    expect(note(out[1])).toBeUndefined();

    // a page sentence the staged version drops is struck as removed by it, asking for nothing
    expect(out[2]).toMatchObject({ text: '', before: DROPPED, removed: true, change: 'staged' });
    expect(marked(out[2])).toEqual({ del: words(expected(DROPPED, ''), 'del'), ins: [] });
    const removed = sentenceItem(out[2], { ruleCount: 0, needsHuman: false, drafted: true });
    expect(removed).toMatchObject({ note: 'Removed in the staged change', struck: true, label: 'Sentence 3, Removed in the staged change' });
  });

  it('an unstaged page draft: page struck, draft underlined, "Changed in the page draft" (nothing else need wait)', () => {
    const sentences: SentenceView[] = [
      { id: 'a', n: 1, text: IN_FORCE, diff: 'same' },
      { id: 'b', n: 2, text: OTHER, diff: 'same' },
    ];
    const out = sentencesWithEdit({ sentences, pageDraftDiffers: true, draftSentences: [EDIT, OTHER] });
    expect(out[0]).toMatchObject({ text: EDIT, before: IN_FORCE, diff: 'changed', change: 'draft' });
    const want = expected(IN_FORCE, EDIT);
    expect(marked(out[0])).toEqual({ del: words(want, 'del'), ins: words(want, 'ins') });
    expect(note(out[0])).toBe('Changed in the page draft');
    expect(out[1]).toBe(sentences[1]);
    // a draft with another sentence count is not paired by position: the page as it is
    expect(sentencesWithEdit({ sentences, pageDraftDiffers: true, draftSentences: [EDIT] })).toBe(sentences);
  });

  it('published and equal: no diff, no change line', () => {
    const sentences: SentenceView[] = [
      { id: 'a', n: 1, text: EDIT, diff: 'same' },
      { id: 'b', n: 2, text: OTHER, diff: 'same' },
    ];
    const out = sentencesWithEdit({ sentences, pageDraftDiffers: false, draftSentences: undefined });
    expect(out).toBe(sentences);
    for (const x of out) {
      expect(marked(x)).toEqual({ del: [], ins: [] });
      expect(note(x)).toBeUndefined();
    }
  });

  it('the page changed after drafting (no staged change): the server direction stands, "Changed since the draft"', () => {
    const sentences: SentenceView[] = [{ id: 'a', n: 1, text: EDIT, diff: 'changed', before: IN_FORCE }];
    const out = sentencesWithEdit({ sentences });
    expect(out).toBe(sentences);
    const want = expected(IN_FORCE, EDIT);
    expect(marked(out[0])).toEqual({ del: words(want, 'del'), ins: words(want, 'ins') });
    expect(note(out[0])).toBe('Changed since the draft');
  });
});
