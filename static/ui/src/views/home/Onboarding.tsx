import { Suspense, lazy, useState } from 'react';
import ChevronDownIcon from '@atlaskit/icon/core/chevron-down';
import ChevronRightIcon from '@atlaskit/icon/core/chevron-right';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import { router } from '@forge/bridge';
import { LinesSkeleton } from '../../components/Skeleton';
import { checkStep } from '../../enforcementCopy';
import type { Host } from '../../host';
import type { SampleStatusResult } from '../../types';

const SampleSetup = lazy(() => import('../../components/SampleSetup').then((m) => ({ default: m.SampleSetup })));
// the example computes the sample's requests in code: its own chunk, so the home's first paint doesn't wait for it
const ImpactExample = lazy(() => import('../../components/ImpactExample').then((m) => ({ default: m.ImpactExample })));

/**
 * First run, inside the home's own shell (taste-3 ruling 3). Top to bottom, one column at every width (taste-5 ruling 1):
 * "What you'll see", the impact preview's headline and one full-width strip on the sample's own requests, labelled
 * Example (taste-4 ruling 1), as the focal point; "Set up the sample" right under it with the screen's one primary
 * button; then the own-page path as a secondary section, its manual steps behind one disclosure.
 */
export function Onboarding({ host, sample, onTry }: { host: Host; sample: SampleStatusResult | null; onTry?: () => void }) {
  const confluence = host.siteUrl ? `${host.siteUrl}/wiki` : '/wiki';
  const [steps, setSteps] = useState(false);
  const Chevron = steps ? ChevronDownIcon : ChevronRightIcon;
  return (
    <div className="rb-first-run">
      <Suspense fallback={<LinesSkeleton lines={4} label="Loading the example" />}>
        <ImpactExample />
      </Suspense>
      <div className="rb-onboarding">
        <section className="rb-path rb-stack-200" aria-labelledby="rb-path-sample">
          <Heading size="xsmall" as="h2" id="rb-path-sample">
            Set up the sample
          </Heading>
          <Suspense fallback={<LinesSkeleton lines={3} label="Loading the sample setup" />}>
            <SampleSetup siteUrl={host.siteUrl} embedded initial={sample} onTry={onTry} />
          </Suspense>
        </section>

        <section className="rb-path rb-path--secondary rb-stack-200" aria-labelledby="rb-path-own">
          <Heading size="xsmall" as="h2" id="rb-path-own">
            Use my own policy page
          </Heading>
          <p className="rb-p">
            Open your policy page in Confluence, choose <span className="rb-strong">Rulebook</span> in its byline, then{' '}
            <span className="rb-strong">Turn into rules</span>.
          </p>
          <div className="rb-row">
            <Button onClick={() => void router.open(confluence)}>Open Confluence</Button>
            {onTry && (
              <button type="button" className="rb-linkish" onClick={onTry}>
                Try one sentence from your policy first
              </button>
            )}
          </div>
          <div>
            <button type="button" className="rb-disclosure" aria-expanded={steps} aria-controls="rb-own-steps" onClick={() => setSteps((o) => !o)}>
              <Chevron label="" color="currentColor" />
              How to switch it on for your own project
            </button>
            {steps && (
              <ol className="rb-steps rb-own-steps" id="rb-own-steps">
                <li>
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
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
