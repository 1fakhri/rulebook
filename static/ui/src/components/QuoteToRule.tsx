import type { ReactNode } from 'react';
import type { RuleShape } from '../../../../src/domain/ruleWords';
import { PolicyQuote, type QuoteItem } from './PolicyQuote';
import { RuleSentence } from './RuleSentence';

/**
 * THE pairing of a policy quote and its rule: the § chip and the quote, then the rule sentence on the next line at a
 * smaller indent. Layout alone pairs them: no connector and no quote bar (taste-1 rulings 2 and 5, superseding UI gate
 * 2 J-M8's "becomes the rule Jira checks"). Used on first run, Try your own, Add a policy, the Policies rows and the
 * issue panel. The byline keeps its compact one-line variant (gate 1).
 */
export function QuoteToRule({ items, rule, outcome, after, label }: {
  items: QuoteItem[]; rule: RuleShape; outcome?: string; after?: ReactNode; label?: string;
}) {
  return (
    <figure className="rb-q2r" aria-label={label}>
      {items.length > 0 && <PolicyQuote items={items} />}
      <RuleSentence rule={rule} outcome={outcome} />
      {after}
    </figure>
  );
}
