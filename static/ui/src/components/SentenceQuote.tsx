import type { ReactNode } from 'react';
import { wordDiff } from '../textDiff';
import type { SentenceView } from '../types';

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

type Props = {
  sentence: SentenceView;
  /** Number of rules citing this sentence. */
  ruleCount: number;
  needsHuman: boolean;
  selected: boolean;
  /** Select the sentence (click or Enter); undefined renders a static quote. */
  onSelect?: (id: string) => void;
  /** Anchored under the chip (the first-run coach mark). */
  children?: ReactNode;
};

/** One policy sentence in the quote treatment: "§N" chip, text, and what it became. */
export function SentenceQuote({ sentence, ruleCount, needsHuman, selected, onSelect, children }: Props) {
  const note =
    ruleCount > 0 ? `${ruleCount} rule${ruleCount === 1 ? '' : 's'}` : needsHuman ? 'Needs a human' : sentence.diff === 'added' ? 'New on the page' : '';
  const changeNote = sentence.diff === 'changed' ? 'Changed since the draft' : sentence.diff === 'moved' ? 'Moved since the draft' : '';
  const body = (
    <>
      <span className="rb-chip" aria-hidden="true">
        §{sentence.n}
      </span>
      <span className="rb-sentence-body">
        <SentenceText sentence={sentence} />
        {(note || changeNote) && (
          <span className={`rb-sentence-note${needsHuman && ruleCount === 0 ? ' rb-sentence-note--warning' : ''}`}>
            {[note, changeNote].filter(Boolean).join(' · ')}
          </span>
        )}
      </span>
    </>
  );
  const label = `Sentence ${sentence.n}${note ? `, ${note}` : ''}${changeNote ? `, ${changeNote}` : ''}`;
  return (
    <div className="rb-quote">
      {onSelect ? (
        <button
          type="button"
          className="rb-sentence"
          aria-pressed={selected}
          title={ruleCount ? 'Show its rule' : undefined}
          onClick={() => onSelect(sentence.id)}
          data-sentence-id={sentence.id}
        >
          <span className="rb-visually-hidden">{label}: </span>
          {body}
        </button>
      ) : (
        <div className="rb-sentence rb-sentence--static" data-sentence-id={sentence.id}>
          <span className="rb-visually-hidden">{label}: </span>
          {body}
        </div>
      )}
      {children}
    </div>
  );
}
