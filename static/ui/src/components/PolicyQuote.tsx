import type { ReactNode } from 'react';

/**
 * THE policy-quote treatment (the signature element): each cited sentence with its "§N" marker (taste-2 ruling 1:
 * `color.text.accent.teal` text, medium weight, body font, tabular figures, no background or box) and its text in `font.body` at a relaxed line
 * height. The 2px `color.border.accent.teal` rule is drawn only where policy text is quoted as a document (`document`:
 * the editor's Policy text and the preview's sentence diff); elsewhere the chip and plain text carry it (taste-1
 * ruling 5). `compact` is the byline's single-line variant (chips, then the first sentence cut to one line).
 */

export type QuoteItem = {
  key: string;
  /** Sentence number; null renders "§–" (no longer on the page). */
  n: number | null;
  /** The number is from the drafted version and the sentence is gone: the chip is struck through. */
  struck?: boolean;
  /** No number to show (a proposed edit's new sentence): an empty chip slot keeps the text aligned. */
  noChip?: boolean;
  text: ReactNode;
  /** A small line under the text, only when it asks for action ("Needs a human"; taste-3 ruling 5). */
  note?: ReactNode;
  noteTone?: 'warning' | 'subtle';
  /** A sentence that requires nothing: quiet, dimmed text with no label (taste-3 ruling 5). */
  dim?: boolean;
  /** Interactive sentence (the editor): a toggle button. */
  onSelect?: () => void;
  selected?: boolean;
  /** Accessible label for the interactive sentence. */
  label?: string;
  /** data-sentence-id, for scrolling to a sentence. */
  sentenceId?: string;
  /** Anchored under the item (the first-run coach mark). */
  after?: ReactNode;
};

export function QuoteChip({ n, onClick, label, struck }: { n: number | null; onClick?: () => void; label?: string; struck?: boolean }) {
  const text = struck ? <s>{`§${n ?? '–'}`}</s> : `§${n ?? '–'}`;
  if (onClick) {
    return (
      <button type="button" className="rb-pq-chip" aria-label={label} onClick={onClick}>
        {text}
      </button>
    );
  }
  return (
    <span className="rb-pq-chip" aria-hidden="true">
      {text}
    </span>
  );
}

/**
 * A citation in running text: "Refund policy v2" then the § chips of its sentences (brand gate suggestion 1). The chips
 * are decorative, so assistive tech reads the same citation as hidden text: "Refund policy v2 §2 §3".
 */
export function CiteLine({ policy, version, ns, className }: { policy: string; version: number; ns: (number | null)[]; className?: string }) {
  const marks = ns.map((n) => `§${n ?? '–'}`).join(' ');
  return (
    <span className={['rb-cite-line', className].filter(Boolean).join(' ')}>
      <span>{`${policy} v${version}`}</span>
      {ns.map((n, i) => (
        <QuoteChip key={i} n={n} />
      ))}
      <span className="rb-visually-hidden">{` ${marks}`}</span>
    </span>
  );
}

function Line({ item }: { item: QuoteItem }) {
  const body = (
    <>
      {item.noChip ? <span className="rb-pq-chip rb-pq-chip--none" aria-hidden="true" /> : <QuoteChip n={item.n} struck={item.struck} />}
      <span className={`rb-pq-text${item.dim ? ' rb-pq-text--dim' : ''}`}>
        {item.text}
        {item.note && <span className={`rb-pq-note${item.noteTone ? ` rb-pq-note--${item.noteTone}` : ''}`}>{item.note}</span>}
      </span>
    </>
  );
  return (
    <div className="rb-pq-row">
      {item.onSelect ? (
        <button
          type="button"
          className="rb-pq-item rb-pq-item--button"
          aria-pressed={!!item.selected}
          onClick={item.onSelect}
          data-sentence-id={item.sentenceId}
        >
          {item.label && <span className="rb-visually-hidden">{item.label}: </span>}
          {body}
        </button>
      ) : (
        <div className="rb-pq-item" data-sentence-id={item.sentenceId}>
          {body}
        </div>
      )}
      {item.after}
    </div>
  );
}

export function PolicyQuote({ items, compact = false, document = false, label }: {
  items: QuoteItem[]; compact?: boolean;
  /** Policy text quoted as a document (the editor's Policy text, the preview's sentence diff): the teal rule. */
  document?: boolean;
  label?: string;
}) {
  if (compact) {
    const first = items.find((i) => i.text);
    return (
      <blockquote className="rb-pq rb-pq--compact" aria-label={label}>
        <span className="rb-pq-chips">
          {items.map((i) => (
            <QuoteChip key={i.key} n={i.n} />
          ))}
        </span>
        {first && <span className="rb-pq-text rb-pq-text--line">{first.text}</span>}
      </blockquote>
    );
  }
  return (
    <blockquote className={`rb-pq${document ? ' rb-pq--document' : ''}`} aria-label={label}>
      {items.map((i) => (
        <Line key={i.key} item={i} />
      ))}
    </blockquote>
  );
}

/** A rule's cited sentences as quote items (numbers and texts in order; hidden or missing text is skipped). */
export function citedItems(ns: (number | null)[], sentences: string[], keyPrefix = 'c'): QuoteItem[] {
  return ns.map((n, i) => ({ key: `${keyPrefix}-${i}-${n ?? 'x'}`, n, text: sentences[i] ?? '' })).filter((i) => i.text !== '');
}
