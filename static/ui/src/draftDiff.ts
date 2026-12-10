import type { PolicyState, SentenceView } from './types';

/**
 * The page's sentences with the staged or drafted change marked (UI gate 2 C-M6): while a change waits for publish,
 * the published page still says "$500" and the staged rule "$300", so the quote shows the edit (struck / underlined)
 * instead of the old text alone. The unpublished page draft is the changed text, sentence by sentence (same position);
 * with no draft, or a different sentence count, the page is shown as it is.
 */
export function sentencesWithEdit(s: Pick<PolicyState, 'sentences' | 'draftSentences' | 'pageDraftDiffers' | 'staging' | 'rules'>): SentenceView[] {
  const waiting = (s.staging?.state === 'staged') || s.rules.draft.length > 0 || s.rules.staged.length > 0;
  const draft = s.draftSentences;
  if (!waiting || !s.pageDraftDiffers || !draft || draft.length !== s.sentences.length) return s.sentences;
  return s.sentences.map((x, i) => (draft[i] !== x.text && x.diff === 'same' ? { ...x, text: draft[i], diff: 'changed', before: x.text } : x));
}

/** "Not drafted: write this rule in Rovo or by hand" for a sentence with no rule (UI gate 2 C-m: never "nothing Jira can check"). */
export const NOT_DRAFTED = 'Not drafted: write this rule in Rovo or by hand';
