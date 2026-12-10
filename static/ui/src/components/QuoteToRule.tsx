import type { ReactNode } from 'react';
import type { RuleShape } from '../../../../src/domain/ruleWords';
import { PolicyQuote, type QuoteItem } from './PolicyQuote';
import { RuleSentence } from './RuleSentence';

/**
 * THE pairing of a policy quote and its rule (UI gate 2 J-M8): the quote, one connector ("becomes the rule Jira
 * checks"), the rule sentence, with fixed space.100 gaps. Used on first run, Try your own, Add a policy, the Policies
 * rows and the issue panel. The byline keeps its compact one-line variant (gate 1).
 */
export function QuoteToRule({ items, rule, outcome, after, label }: {
  items: QuoteItem[]; rule: RuleShape; outcome?: string; after?: ReactNode; label?: string;
}) {
  return (
    <figure className="rb-q2r" aria-label={label}>
      {items.length > 0 && <PolicyQuote items={items} />}
      <figcaption className="rb-q2r-link rb-meta">becomes the rule Jira checks</figcaption>
      <RuleSentence rule={rule} outcome={outcome} />
      {after}
    </figure>
  );
}
