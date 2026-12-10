import type { ReactNode } from 'react';
import { wordDiff } from '../textDiff';
import type { SentenceView } from '../types';
import type { QuoteItem } from './PolicyQuote';
import { NOT_DRAFTED } from '../draftDiff';

/** The sentence text, with the change from the drafted version shown as struck-through / underlined words. */
export function SentenceText({ sentence }: { sentence: Pick<SentenceView, 'text' | 'diff' | 'before'> }) {
  if (sentence.diff !== 'changed' || !sentence.before) return <>{sentence.text}</>;
  return (
    <>
      {wordDiff(sentence.before, sentence.text).map((p, i) =>
        p.kind === 'same' ? (
          <span key={i}>{p.text}</span>
        ) : p.kind === 'del' ? (
          <del key={i} className="rb-del">
            <span className="rb-visually-hidden">removed: </span>
            {p.text}
          </del>
        ) : (
          <ins key={i} className="rb-ins">
            <span className="rb-visually-hidden">added: </span>
            {p.text}
          </ins>
        ),
      )}
    </>
  );
}

type Options = {
  /** Rules of the shown version citing this sentence. */
  ruleCount: number;
  needsHuman: boolean;
  /** The policy has drafted rules: a sentence with none says so ("No rule"), so every sentence has a status. */
  drafted: boolean;
  selected?: boolean;
  /** Select the sentence (click or Enter); undefined renders a static quote line. */
  onSelect?: (id: string) => void;
  /** Anchored under the item (the first-run coach mark). */
  after?: ReactNode;
};

/** One editor sentence as a PolicyQuote item: "§N" chip, text, and what it became. */
export function sentenceItem(sentence: SentenceView, o: Options): QuoteItem {
  const status =
    o.ruleCount > 0
      ? `${o.ruleCount} rule${o.ruleCount === 1 ? '' : 's'}`
      : o.needsHuman
        ? 'Needs a human'
        : sentence.diff === 'added'
          ? 'New on the page'
          : o.drafted
            ? NOT_DRAFTED
            : '';
  const change = sentence.diff === 'changed' ? 'Changed since the draft' : sentence.diff === 'moved' ? 'Moved since the draft' : '';
  const note = [status, change].filter(Boolean).join(' · ');
  return {
    key: sentence.id,
    n: sentence.n,
    text: <SentenceText sentence={sentence} />,
    note: note || undefined,
    noteTone: o.needsHuman && o.ruleCount === 0 ? 'warning' : o.ruleCount > 0 ? 'subtle' : undefined,
    sentenceId: sentence.id,
    selected: o.selected,
    onSelect: o.onSelect ? () => o.onSelect!(sentence.id) : undefined,
    label: `Sentence ${sentence.n}${note ? `, ${note}` : ''}`,
    after: o.after,
  };
}
