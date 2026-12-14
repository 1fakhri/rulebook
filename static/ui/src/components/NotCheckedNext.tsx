import { notCheckedNext, shortReason } from '../format';
import type { DecisionView } from '../types';

/**
 * A decision's outcome text. A "Not checked" decision was let through (the move already happened), so it says why in
 * plain words and the one next step ("Internal error. Rulebook couldn't run this check, so the move went through
 * unchecked. Review this request by hand; …"); any other decision keeps its short reason.
 */
export function DecisionOutcome({ d }: { d: Pick<DecisionView, 'result' | 'reason'> }) {
  const next = notCheckedNext(d);
  if (!next) return <>{shortReason(d.reason, d.result)}</>;
  return (
    <span className="rb-next">
      <span className="rb-strong">{`${next.category}.`}</span> {next.action}
    </span>
  );
}
