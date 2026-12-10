import SectionMessage from '@atlaskit/section-message';
import { enforcementSummary, missingText, missingTitle, runsText, unknownText, unknownTitle } from '../enforcementCopy';
import type { EnforcementView } from '../types';

/**
 * Whether Jira will enforce the rules (UI gate 2 J-B1): "Pay refund already runs Rulebook", or a warning with the exact
 * path to add the validator. 'unknown' (Rulebook couldn't read the workflow) always shows the step.
 */
export function Enforcement({ list }: { list: EnforcementView[] | undefined }) {
  const { runs, missing, unknown } = enforcementSummary(list);
  if (!runs.length && !missing.length && !unknown.length) return null;
  return (
    <div className="rb-stack-100">
      {missing.map((e) => (
        <SectionMessage key={e.transitionId} appearance="warning" title={missingTitle(e.transitionName)}>
          <p className="rb-p">{missingText(e.transitionName)}</p>
        </SectionMessage>
      ))}
      {unknown.map((e) => (
        <SectionMessage key={e.transitionId} appearance="information" title={unknownTitle(e.transitionName)}>
          <p className="rb-p">{unknownText(e.transitionName)}</p>
        </SectionMessage>
      ))}
      {runs.length > 0 && !missing.length && !unknown.length && (
        <p className="rb-meta rb-enforced">{runs.map((e) => runsText(e.transitionName)).join(' ')}</p>
      )}
    </div>
  );
}
