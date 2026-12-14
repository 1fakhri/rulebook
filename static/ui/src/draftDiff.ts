import type { PolicyState, SentenceView } from './types';

/**
 * A page sentence as the editor quotes it: `change` says which waiting edit its struck / underlined words show (the
 * staged change, or the unpublished page draft), and `removed` marks a sentence that edit takes off the page.
 */
export type QuotedSentence = SentenceView & { change?: 'staged' | 'draft'; removed?: true };

/**
 * The page's sentences with the staged or drafted change marked (UI gate 2 C-M6, Task 16q), always in the direction the
 * author made it: the text in force (`before`, struck) to the edit (`text`, underlined).
 *
 * - A staged change waiting for the publish (`stagedChange`): the server's sentence diff runs from the staged version
 *   to the published page, so it is turned round: a changed sentence shows the staged text with the page's words
 *   struck; a page sentence the staged version drops is shown struck, as removed by it.
 * - An unpublished page draft (`pageDraftDiffers`): the draft is the changed text, sentence by sentence (same
 *   position); with a different sentence count the page is shown as it is.
 * - Otherwise the page as it is.
 */
export function sentencesWithEdit(s: Pick<PolicyState, 'sentences' | 'draftSentences' | 'pageDraftDiffers' | 'stagedChange'>): QuotedSentence[] {
  if (s.stagedChange) {
    return s.sentences.map((x): QuotedSentence => {
      if (x.diff === 'changed' && x.before !== undefined) return { ...x, text: x.before, before: x.text, change: 'staged' };
      if (x.diff === 'added') return { ...x, diff: 'changed', text: '', before: x.text, change: 'staged', removed: true };
      if (x.diff === 'moved') return { ...x, change: 'staged' };
      return x;
    });
  }
  const draft = s.draftSentences;
  if (!s.pageDraftDiffers || !draft || draft.length !== s.sentences.length) return s.sentences;
  return s.sentences.map((x, i) => (draft[i] !== x.text && x.diff === 'same' ? { ...x, text: draft[i], diff: 'changed', before: x.text, change: 'draft' } : x));
}

/**
 * The Policy text column's title (Task 16q fix round 1): says which text the quote shows, "staged edit" or "page draft"
 * while it marks one of those edits, else the published page's edit number.
 */
export function policyTextTitle(s: Pick<PolicyState, 'pageVersion' | 'stagedChange'>, quoted: QuotedSentence[]): string {
  const shown = s.stagedChange ? 'staged edit' : quoted.some((x) => x.change === 'draft') ? 'page draft' : `page edit ${s.pageVersion}`;
  return `Policy text · ${shown}`;
}

/** "Not drafted: write this rule in Rovo or by hand" for a sentence with no rule (UI gate 2 C-m: never "nothing Jira can check"). */
export const NOT_DRAFTED = 'Not drafted: write this rule in Rovo or by hand';
