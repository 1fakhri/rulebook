import { Suspense, lazy } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import { router } from '@forge/bridge';
import { QuoteToRule } from '../../components/QuoteToRule';
import { LinesSkeleton } from '../../components/Skeleton';
import { checkStep } from '../../enforcementCopy';
import type { Host } from '../../host';
import type { SampleStatusResult } from '../../types';
import { SAMPLE_GROUP, SAMPLE_MAIN_N, sampleMainSentence } from '../../sampleCopy';

const SampleSetup = lazy(() => import('../../components/SampleSetup').then((m) => ({ default: m.SampleSetup })));

/** The sample's own main sentence and the rule it becomes (the names the sample really creates: UI gate 2 J-m6). */
const GROUP = SAMPLE_GROUP;
const EXAMPLE_SENTENCE = sampleMainSentence(GROUP);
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
        items={[{ key: 'main', n: SAMPLE_MAIN_N, text: EXAMPLE_SENTENCE }]}
        rule={EXAMPLE_RULE}
      />
      <div className="rb-onboarding">
        <section className="rb-path rb-stack-200" aria-labelledby="rb-path-sample">
          <Heading size="xsmall" as="h2" id="rb-path-sample">
            Set up the sample
          </Heading>
          <Suspense fallback={<LinesSkeleton lines={3} label="Loading the sample setup" />}>
            <SampleSetup siteUrl={host.siteUrl} embedded initial={sample} onTry={onTry} />
          </Suspense>
        </section>

        <section className="rb-path rb-stack-200" aria-labelledby="rb-path-own">
          <Heading size="xsmall" as="h2" id="rb-path-own">
            Use my own policy page
          </Heading>
          <ol className="rb-steps">
            <li>
              {/* the page's one requirement, said in its step, not as a caption under the heading (taste-1 ruling 2) */}
              <span className="rb-strong">Open your policy page in Confluence.</span> Any page that says who must approve what works, one
              requirement per sentence.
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
