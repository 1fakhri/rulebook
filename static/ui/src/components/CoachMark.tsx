import { useEffect, useRef } from 'react';
import Button from '@atlaskit/button/new';
import { Lozenge } from './Lozenge';

/** First-run coach mark in the flow under the first sentence that became a rule (never over the policy text or the rules). Escape or "Got it" dismisses it (remembered per viewer). */
export function CoachMark({ onDismiss }: { onDismiss: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDismiss]);
  return (
    <div ref={ref} className="rb-coach" role="dialog" aria-modal="false" aria-labelledby="rb-coach-title">
      <div className="rb-row rb-coach-head">
        <Lozenge appearance="discovery">Tip</Lozenge>
        <strong id="rb-coach-title">Every rule cites its sentence</strong>
      </div>
      <p>
        Each sentence has a § number, and each rule cites the sentences it came from. Select this sentence, or press Enter on it, to see
        its rule.
      </p>
      <Button appearance="default" spacing="compact" onClick={onDismiss} autoFocus={false}>
        Got it
      </Button>
    </div>
  );
}
