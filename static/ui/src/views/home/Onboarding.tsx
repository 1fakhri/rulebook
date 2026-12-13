import { Suspense, lazy } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import { router } from '@forge/bridge';
import { QuoteToRule } from '../../components/QuoteToRule';
import { LinesSkeleton } from '../../components/Skeleton';
import { checkStep } from '../../enforcementCopy';
import type { Host } from '../../host';
import type { SampleStatusResult } from '../../types';

const SampleSetup = lazy(() => import('../../components/SampleSetup').then((m) => ({ default: m.SampleSetup })));

/** The sample's own §2 and the rule it becomes (the names the sample really creates: UI gate 2 J-m6). */
const GROUP = 'Finance (sample)';
const EXAMPLE_SENTENCE = `Refunds over $500 require ${GROUP} approval before payment unless the customer is on an Enterprise plan.`;
const EXAMPLE_RULE = {
  conditions: [{ fieldId: 'amount', fieldName: 'Amount', op: '>' as const, value: 500 }],
  exceptions: [{ fieldId: 'plan', fieldName: 'Customer plan', op: '=' as const, value: 'Enterprise' }],
  requirement: { group: GROUP, minCount: 1 },
  scope: { transitionName: 'Pay refund' },
};

/** First run: the example across both columns, then two paths top-aligned and sized to their content; one column at 390. */
export function Onboarding({ host, sample, onTry }: { host: Host; sample: SampleStatusResult | null; onTry?: () => void }) {
  const confluence = host.siteUrl ? `${host.siteUrl}/wiki` : '/wiki';
  return (
    <div className="rb-stack-300">
      <QuoteToRule
        label="Example: a policy sentence and the rule Rulebook makes from it"
        items={[{ key: 's2', n: 2, text: EXAMPLE_SENTENCE }]}
        rule={EXAMPLE_RULE}
      />
      <div className="rb-onboarding">
        <section className="rb-path rb-stack-200" aria-labelledby="rb-path-sample">
          <div className="rb-stack-050">
            <p className="rb-eyebrow">Path 1 · sample data</p>
            <Heading size="xsmall" as="h2" id="rb-path-sample">
              Set up the sample
            </Heading>
          </div>
          <Suspense fallback={<LinesSkeleton lines={3} label="Loading the sample setup" />}>
            <SampleSetup siteUrl={host.siteUrl} embedded initial={sample} onTry={onTry} />
          </Suspense>
        </section>

        <section className="rb-path rb-stack-200" aria-labelledby="rb-path-own">
          <div className="rb-stack-050">
            <p className="rb-eyebrow">Path 2 · your own policy</p>
            <Heading size="xsmall" as="h2" id="rb-path-own">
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
            <li>
              {/* UI gate 2 J-B1: without the validator nothing is enforced; the same words everywhere */}
              <span className="rb-strong">Turn on the check.</span> {checkStep()}
            </li>
          </ol>
          <p className="rb-meta">Nothing is enforced until you approve. Approved rules then appear here, with every decision they make.</p>
          <div className="rb-row">
            <Button onClick={() => void router.open(confluence)}>Open Confluence</Button>
            {onTry && (
              <button type="button" className="rb-linkish" onClick={onTry}>
                Try one sentence from your policy first
              </button>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
