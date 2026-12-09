import { Suspense, lazy } from 'react';
import Heading from '@atlaskit/heading';
import { PolicyQuote } from '../../components/PolicyQuote';
import { RuleSentence } from '../../components/RuleSentence';
import { LinesSkeleton } from '../../components/Skeleton';
import type { Host } from '../../host';
import type { SampleStatusResult } from '../../types';

const SampleSetup = lazy(() => import('../../components/SampleSetup').then((m) => ({ default: m.SampleSetup })));

const EXAMPLE_RULE = {
  conditions: [{ fieldId: 'amount', fieldName: 'Amount', op: '>' as const, value: 500 }],
  exceptions: [{ fieldId: 'plan', fieldName: 'Customer plan', op: '=' as const, value: 'Enterprise' }],
  requirement: { group: 'Finance', minCount: 1 },
  scope: { transitionName: 'Pay refund' },
};

/** What either path ends with: a sentence on the page, the rule it becomes. The same components the product uses. */
function Preview() {
  return (
    <figure className="rb-preview" aria-label="Example: a policy sentence and the rule Rulebook makes from it">
      <PolicyQuote
        items={[
          { key: 's2', n: 2, text: 'Refunds over $500 require Finance approval before Pay refund.' },
          { key: 's3', n: 3, text: 'Enterprise customers are exempt from the Finance approval step.' },
        ]}
      />
      <figcaption className="rb-preview-arrow rb-meta">becomes the rule Jira checks</figcaption>
      <RuleSentence rule={EXAMPLE_RULE} />
    </figure>
  );
}

/** First run: two equal paths side by side on wide screens, one under the other at 390. Flat cards (no elevation). */
export function Onboarding({ host, sample, onTry }: { host: Host; sample: SampleStatusResult | null; onTry?: () => void }) {
  return (
    <div className="rb-stack-300">
      <Preview />
      <div className="rb-onboarding">
        <section className="rb-path rb-stack-200" aria-labelledby="rb-path-sample">
          <div className="rb-stack-050">
            <p className="rb-eyebrow">Path 1 · about 4 minutes</p>
            <Heading size="small" as="h2" id="rb-path-sample">
              Set up the sample
            </Heading>
          </div>
          <Suspense fallback={<LinesSkeleton lines={3} label="Loading the sample setup" />}>
            <SampleSetup siteUrl={host.siteUrl} embedded initial={sample} />
          </Suspense>
        </section>

        <section className="rb-path rb-stack-200" aria-labelledby="rb-path-own">
          <div className="rb-stack-050">
            <p className="rb-eyebrow">Path 2 · your own policy</p>
            <Heading size="small" as="h2" id="rb-path-own">
              Use my own policy page
            </Heading>
          </div>
          <p className="rb-p">Any Confluence page that says who must approve what works, one requirement per sentence.</p>
          <ol className="rb-steps">
            <li>
              <span className="rb-strong">Open your policy page in Confluence.</span>
            </li>
            <li>
              <span className="rb-strong">Choose Rulebook in the page byline,</span> under the page title.
            </li>
            <li>
              <span className="rb-strong">Choose Turn into rules,</span> pick the Jira project, review each rule beside its sentence, then approve.
            </li>
          </ol>
          <p className="rb-meta">Nothing is enforced until you approve. Approved rules then appear here, with every decision they make.</p>
          {onTry && (
            <p className="rb-p">
              <button type="button" className="rb-linkish" onClick={onTry}>
                Try one sentence from your policy first
              </button>
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
