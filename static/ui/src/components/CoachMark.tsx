import { useEffect, useRef } from 'react';
import Button from '@atlaskit/button/new';
import Lozenge from '@atlaskit/lozenge';

/** First-run coach mark under the first sentence chip. Escape or "Got it" dismisses it (remembered per viewer). */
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
      <div className="rb-row" style={{ marginBottom: 'var(--ds-space-100)' }}>
        <Lozenge appearance="new">Tip</Lozenge>
        <strong id="rb-coach-title">Every rule cites its sentence</strong>
      </div>
      <p>
        Each sentence of the policy has a number. Select one, or press Enter on it, to see the rule it became. The rule cards cite the
        same numbers.
      </p>
      <Button appearance="default" spacing="compact" onClick={onDismiss} autoFocus={false}>
        Got it
      </Button>
    </div>
  );
}
