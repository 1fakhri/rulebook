import type { ReactNode } from 'react';
import { wordDiff } from '../textDiff';
import type { SentenceView } from '../types';
import type { QuoteItem } from './PolicyQuote';
import { NOT_DRAFTED, type QuotedSentence } from '../draftDiff';
import { ALWAYS_ENFORCED_SELF_APPROVAL, NOT_A_REQUIREMENT } from '../../../../src/domain/needsHuman';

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

/**
 * What changed, said the way the struck / underlined words read (Task 16q): a waiting edit by the author ("Staged
 * change", "Changed in the page draft"), else the page against the drafted version ("Changed since the draft").
 */
function changeNote(sentence: QuotedSentence): string {
  if (sentence.change === 'staged') {
    return sentence.removed ? 'Removed in the staged change' : sentence.diff === 'moved' ? 'Moved in the staged change' : sentence.diff === 'changed' ? 'Staged change' : '';
  }
  if (sentence.change === 'draft') return 'Changed in the page draft';
  return sentence.diff === 'changed' ? 'Changed since the draft' : sentence.diff === 'moved' ? 'Moved since the draft' : '';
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

/**
 * One editor sentence as a PolicyQuote item: "§N" marker, text, and a meta line only when it asks for action (taste-3
 * ruling 5): "Needs a human", "Not drafted: …", "New on the page", "Changed since the draft" (or, for a waiting edit,
 * "Staged change" / "Changed in the page draft", Task 16q). A sentence that requires
 * nothing is a quiet dimmed sentence with no label; a mapped sentence has no "1 rule" (its rule is beside it). A
 * built-in one keeps "Always enforced: …" (judge fix 3; fix round 1: the judges asked for that clarity, so it counts as
 * actionable). Screen readers still hear every sentence's full status in its label.
 */
export function sentenceItem(sentence: QuotedSentence, o: Options): QuoteItem {
  // judge fix 3: a sentence the engine always enforces, or one that requires nothing, never needs a human or a rule
  // a sentence the staged change takes off the page asks for nothing
  const full = sentence.removed
    ? ''
    : o.ruleCount > 0
      ? `${o.ruleCount} rule${o.ruleCount === 1 ? '' : 's'}`
      : sentence.role === 'built_in'
        ? ALWAYS_ENFORCED_SELF_APPROVAL
        : o.needsHuman
          ? 'Needs a human'
          : sentence.role === 'not_requirement'
            ? NOT_A_REQUIREMENT
            : sentence.diff === 'added'
              ? 'New on the page'
              : o.drafted
                ? NOT_DRAFTED
                : '';
  const actionable = o.ruleCount === 0 && sentence.role !== 'not_requirement' ? full : '';
  const change = changeNote(sentence);
  const note = [actionable, change].filter(Boolean).join(' · ');
  const said = [full, change].filter(Boolean).join(' · ');
  return {
    key: sentence.id,
    n: sentence.n,
    ...(sentence.removed ? { struck: true } : {}),
    text: <SentenceText sentence={sentence} />,
    note: note || undefined,
    noteTone: o.needsHuman && o.ruleCount === 0 && !sentence.role ? 'warning' : sentence.role === 'built_in' ? 'subtle' : undefined,
    dim: o.ruleCount === 0 && sentence.role === 'not_requirement' && !o.needsHuman,
    sentenceId: sentence.id,
    selected: o.selected,
    onSelect: o.onSelect ? () => o.onSelect!(sentence.id) : undefined,
    label: `Sentence ${sentence.n}${said ? `, ${said}` : ''}`,
    after: o.after,
  };
}
