import { Suspense, lazy } from 'react';
import Heading from '@atlaskit/heading';
import { LinesSkeleton } from '../../components/Skeleton';
import type { Host } from '../../host';
import type { SampleStatusResult } from '../../types';

const SampleSetup = lazy(() => import('../../components/SampleSetup').then((m) => ({ default: m.SampleSetup })));

/** First run: two paths, side by side on wide screens. The sample path embeds the existing resumable setup. */
export function Onboarding({ host, sample }: { host: Host; sample: SampleStatusResult | null }) {
  return (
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
        <p className="rb-p">Any Confluence page that states who must approve what works, one requirement per sentence.</p>
        <ol className="rb-steps">
          <li>
            <span className="rb-strong">Open your policy page in Confluence.</span>
            <span className="rb-meta"> For example "Refunds over $500 require Finance approval before Pay refund."</span>
          </li>
          <li>
            <span className="rb-strong">Choose Rulebook in the page byline,</span>
            <span className="rb-meta"> under the page title.</span>
          </li>
          <li>
            <span className="rb-strong">Choose Turn into rules.</span>
            <span className="rb-meta"> Pick the Jira project, review each drafted rule beside its sentence, then approve.</span>
          </li>
        </ol>
        <p className="rb-meta">Nothing is enforced until you approve. Approved rules then appear here, with every decision they make.</p>
      </section>
    </div>
  );
}
