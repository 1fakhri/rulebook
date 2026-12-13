import type { ReactNode } from 'react';
import { ruleParts, type Part, type RuleShape } from '../../../../src/domain/ruleWords';

/**
 * THE rule sentence, everywhere (byline, editor read-only and editable, home, issue panel, decisions):
 * "When Amount is over $500, unless Customer plan is Enterprise, require 1 Finance approval before Pay refund."
 * The words come from src/domain/ruleWords.ts (shared with the validator refusal); copy changes happen there only.
 * Decision rows add only an outcome clause ("No Finance approval found."), emphasised after the sentence.
 *
 * Punctuation after a token is glued to it (no line starts with a comma) and each token never wraps inside itself.
 */

export type TokenPart = Extract<Part, { kind: 'token' }>;

type Props = {
  rule: RuleShape;
  outcome?: ReactNode;
  /** Show the issue-type token when the rule has none ("for any issue type"): the editable card. */
  anyType?: boolean;
  /** Editable cards render each token themselves (an inline editor). */
  renderToken?: (part: TokenPart, key: string) => ReactNode;
  size?: 'body' | 'small';
  as?: 'p' | 'div' | 'span';
  id?: string;
};

const slotKey = (p: TokenPart) => ('index' in p.slot ? `${p.slot.area}.${p.slot.index}.${p.slot.part}` : p.slot.area);

export function RuleSentence({ rule, outcome, anyType, renderToken, size = 'body', as = 'p', id }: Props) {
  const parts = ruleParts(rule, { anyType });
  const nodes: ReactNode[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.kind === 'text') {
      nodes.push(p.text);
      continue;
    }
    const key = slotKey(p);
    const token = renderToken ? (
      renderToken(p, key)
    ) : (
      // Amounts in the body font, medium weight, tabular figures (taste-1 ruling 6); the count tabular too (UI gate 2 J-m16)
      <strong className={`rb-rs-token${p.slot.area === 'count' ? ' rb-rs-token--count' : p.numeric ? ' rb-rs-token--num' : ''}`}>{p.text}</strong>
    );
    const next = parts[i + 1];
    if (next?.kind === 'text' && /^[,.]/.test(next.text)) {
      nodes.push(
        <span key={key} className="rb-rs-glue">
          {token}
          {next.text[0]}
        </span>,
      );
      if (next.text.length > 1) nodes.push(next.text.slice(1));
      i++;
    } else nodes.push(<span key={key} className="rb-rs-glue">{token}</span>);
  }
  const Tag = as;
  return (
    <Tag className={`rb-rs${size === 'small' ? ' rb-rs--small' : ''}${renderToken ? ' rb-rs--edit' : ''}`} id={id}>
      {nodes}
      {outcome ? (
        <>
          {' '}
          <span className="rb-rs-outcome">{outcome}</span>
        </>
      ) : null}
    </Tag>
  );
}
