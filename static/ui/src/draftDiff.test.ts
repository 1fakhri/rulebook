import { describe, expect, it } from 'vitest';
import { sentencesWithEdit } from './draftDiff';
import type { SentenceView } from './types';

const sentences: SentenceView[] = [
  { id: 'a', n: 1, text: 'Refunds over $500 require Finance approval.', diff: 'same' },
  { id: 'b', n: 2, text: 'Questions go to Finance.', diff: 'same' },
];
const draftSentences = ['Refunds over $300 require Finance approval.', 'Questions go to Finance.'];
const base = { sentences, draftSentences, pageDraftDiffers: true, rules: { draft: [], staged: [], active: [] } };

describe('sentencesWithEdit (UI gate 2 C-M6)', () => {
  it('marks the staged edit on the quote', () => {
    const out = sentencesWithEdit({ ...base, staging: { version: 2, state: 'staged', stagedAt: '', notPreviewed: 0, openAffected: 3 } });
    expect(out[0]).toMatchObject({ diff: 'changed', before: sentences[0].text, text: draftSentences[0] });
    expect(out[1]).toBe(sentences[1]);
  });
  it('leaves the page as it is with nothing waiting, or no matching draft', () => {
    expect(sentencesWithEdit(base)).toBe(sentences);
    const staged = { version: 2, state: 'staged' as const, stagedAt: '', notPreviewed: 0, openAffected: 3 };
    expect(sentencesWithEdit({ ...base, staging: staged, draftSentences: draftSentences.slice(0, 1) })).toBe(sentences);
    expect(sentencesWithEdit({ ...base, staging: staged, pageDraftDiffers: false })).toBe(sentences);
  });
});
