import type { ReactNode } from 'react';
import type { ReplaySentenceView, SentenceView } from '../types';
import { PolicyQuote, type QuoteItem } from './PolicyQuote';
import { SentenceText } from './SentenceQuote';

/**
 * The impact preview's first block: each sentence that differs from the version in force, in THE policy-quote
 * treatment (deletions struck through, insertions underlined; never colour alone), with what the preview made of it.
 * Sentence numbers come from the current page when the sentence is there; a sentence with no number gets no chip.
 */

const norm = (s = '') => s.toLowerCase().replace(/\s+/g, ' ').trim().replace(/\.$/, '');

const KIND: Record<ReplaySentenceView['kind'], string> = { changed: 'Changed', added: 'Added', removed: 'Removed', moved: 'Moved' };

/** What the preview made of a sentence; none when it was simply previewed (the diff and the results say it: taste-4 ruling 3). */
function previewNote(s: ReplaySentenceView): { text: string; tone?: 'warning' | 'subtle' } | null {
  switch (s.preview) {
    case 'previewed':
      return null;
    case 'kept':
      return { text: 'Its rules stay as they are' };
    case 'dropped':
      return { text: 'Its rules are dropped in the preview', tone: 'subtle' };
    case 'not_previewed':
      return { text: `Not previewed: ${s.reason ?? 'needs a human'}`.replace(/; not previewed$/, ''), tone: 'warning' };
    default:
      return { text: 'No rule: nothing Jira can check' };
  }
}

function textOf(s: ReplaySentenceView): ReactNode {
  if (s.kind === 'changed' && s.before && s.after) return <SentenceText sentence={{ text: s.after, diff: 'changed', before: s.before }} />;
  if (s.kind === 'added') {
    return (
      <ins className="rb-ins">
        <span className="rb-visually-hidden">added: </span>
        {s.after}
      </ins>
    );
  }
  if (s.kind === 'removed') {
    return (
      <del className="rb-del">
        <span className="rb-visually-hidden">removed: </span>
        {s.before}
      </del>
    );
  }
  return s.after ?? s.before ?? '';
}

export function sentenceDiffItems(sentences: ReplaySentenceView[], page: Pick<SentenceView, 'n' | 'text' | 'before'>[]): QuoteItem[] {
  const numberOf = (s: ReplaySentenceView): number | null => {
    const wanted = [s.after, s.before].filter((x): x is string => !!x).map(norm);
    const hit = page.find((p) => wanted.includes(norm(p.text)) || (p.before !== undefined && wanted.includes(norm(p.before))));
    return hit ? hit.n : null;
  };
  return sentences.map((s, i) => {
    const n = numberOf(s);
    const note = previewNote(s);
    return {
      key: `d-${i}`,
      n,
      noChip: n === null,
      struck: s.kind === 'removed' && n !== null,
      text: textOf(s),
      ...(note ? { note: `${KIND[s.kind]} · ${note.text}`, noteTone: note.tone } : {}),
    };
  });
}

export function SentenceDiff({ sentences, page, label }: { sentences: ReplaySentenceView[]; page: Pick<SentenceView, 'n' | 'text' | 'before'>[]; label: string }) {
  if (sentences.length === 0) return null;
  return <PolicyQuote document items={sentenceDiffItems(sentences, page)} label={label} />;
}
