import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Heading from '@atlaskit/heading';
import SectionMessage from '@atlaskit/section-message';
import { api, consentSafe, type DecisionFilterInput } from '../api';
import { ProductHeader } from '../components/Brand';
import { LoadError } from '../components/LoadError';
import { FirstLoadLatch, firstLoadWithBackoff, retryKindOfAll } from '../firstLoad';
import { NeedsAccess } from '../components/NeedsAccess';
import { SkeletonLine } from '../components/Skeleton';
import { StoreWarming } from '../components/StoreWarming';
import type { Host } from '../host';
import type { PolicyList, SampleStatusResult } from '../types';
import { showsFirstRun } from '../sampleResume';
import { Decisions } from './home/Decisions';
import { Onboarding } from './home/Onboarding';
import { Policies } from './home/Policies';
import { Settings } from './home/Settings';
import { TableSkeleton } from './home/TableSkeleton';
import { TryYourOwn } from './TryYourOwn';

/**
 * Rulebook home (Jira global page): left nav Policies · Decisions · Try your own · Settings. First run (no policy the
 * caller can see) is the onboarding's two paths in the Policies view, inside the same shell (taste-3 ruling 3). A `#rule=<id>` deep link (the validator refusal's
 * "View rule") opens Policies with that rule's policy expanded and the rule highlighted, when the caller may see it.
 * Every state opens with the product header ("§ Rulebook", brand layer); the page's one H1 is the view's title (or,
 * on first run, "Put a policy in force").
 */

export type HomeView = 'policies' | 'decisions' | 'try' | 'settings';

/** Each view's title is its H1, with no subtitle under it (taste-1 ruling 2): the view itself says what it is. */
const NAV: { id: HomeView; label: string; title: string }[] = [
  { id: 'policies', label: 'Policies', title: 'Policies' },
  { id: 'decisions', label: 'Decisions', title: 'Decisions' },
  { id: 'try', label: 'Try your own', title: 'Try your own sentence' },
  { id: 'settings', label: 'Settings', title: 'Settings' },
];

/** The nav is static, so it renders for real while the policies load (UI gate 2 J-m4). */
function HomeSkeleton() {
  return (
    <div className="rb-home-layout" aria-busy="true">
      <nav className="rb-nav" aria-label="Rulebook">
        <ul className="rb-plain-list">
          {NAV.map((n, i) => (
            <li key={n.id}>
              <button type="button" className="rb-nav-item" aria-current={i === 0 ? 'page' : undefined} disabled>
                {n.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="rb-home-main rb-stack-200">
        <SkeletonLine width={240} height={20} />
        <TableSkeleton label="Loading policies" columns={8} />
      </div>
    </div>
  );
}

export function Home({ host }: { host: Host }) {
  const [view, setView] = useState<HomeView>('policies');
  const [list, setList] = useState<PolicyList | null>(null);
  const [sample, setSample] = useState<SampleStatusResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsAccess, setNeedsAccess] = useState(false);
  /** The first load waits for a brand-new database (Task 16n): the calm "Setting up" state instead of the skeleton. */
  const [warming, setWarming] = useState(false);
  const [preset, setPreset] = useState<DecisionFilterInput>({});
  const onConsent = useCallback(() => setNeedsAccess(true), []);
  const safe = useMemo(() => consentSafe(onConsent), [onConsent]);
  const focusRuleId = host.ruleParam;

  /**
   * Only the page's first load retries by itself, with backoff for about a minute (firstLoad.ts): right after install
   * the database may still be provisioning (Task 16n). "Try again" never retries by itself.
   */
  const [latch] = useState(() => new FirstLoadLatch());
  const load = useCallback(async (signal?: AbortSignal) => {
    setError(null);
    setNeedsAccess(false);
    setList(null);
    setWarming(false);
    const both = () => Promise.all([safe(api.listPolicies(focusRuleId)), safe(api.sampleStatus())]);
    const first = latch.take();
    // retried when either call says the store is being set up or failed with the generic error (Task 16g, 16n)
    const [policies, status] = first
      ? await firstLoadWithBackoff(both, retryKindOfAll, { signal, onWaiting: (kind) => setWarming(kind === 'warming') })
      : await both();
    // unmounted mid-wait: the cleanup already gave the latch back
    if (signal?.aborted) return;
    if (first) latch.settle();
    setWarming(false);
    if (status.ok) setSample(status.data);
    if (policies.ok) setList(policies.data);
    else setError(policies.error);
  }, [safe, focusRuleId, latch]);

  useEffect(() => {
    const stop = new AbortController();
    void load(stop.signal);
    return () => {
      stop.abort();
      latch.release(); // synchronously: a remount's load is the first again (fix round 1, minor 1)
    };
  }, [load, latch]);

  const current = NAV.find((n) => n.id === view)!;
  // First run only on an empty site: no policy at all (viewable or not) and no sample ready. A paused, stopped or stale
  // setup keeps the onboarding card, so "Continue setup" is always reachable (task C1). The nav stays, so a caller who
  // can't view any policy still reaches Decisions.
  const firstRun = showsFirstRun(list, sample);

  /** The view's title, the page's H1: in every state, errors and needs-access included (UI gate 2 J-m2). */
  const viewHeader = (
    <header>
      <Heading size="medium" as="h1">
        {current.title}
      </Heading>
    </header>
  );
  /** First run's H1 (the Policies view of an empty site). */
  const firstRunHeader = (
    <header>
      <Heading size="medium" as="h1">
        Put a policy in force
      </Heading>
    </header>
  );
  /** Needs-access and errors keep the page shell: the header and the nav stay, the message takes the main area. */
  const shell = (main: JSX.Element) => (
    <div className="rb-home-layout">
      <nav className="rb-nav" aria-label="Rulebook">
        <ul className="rb-plain-list">
          {NAV.map((n) => (
            <li key={n.id}>
              <button type="button" className="rb-nav-item" aria-current={view === n.id ? 'page' : undefined} disabled>
                {n.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="rb-home-main rb-stack-200">
        {viewHeader}
        {main}
      </div>
    </div>
  );

  let body: JSX.Element;
  if (needsAccess) body = shell(<NeedsAccess onRetry={() => void load()} />);
  else if (error) body = shell(<LoadError error={error} what="your policies" where="Confluence" onRetry={() => void load()} />);
  else if (warming) body = shell(<StoreWarming />);
  else if (!list) body = <HomeSkeleton />;
  else {
    body = (
      <div className="rb-home-layout">
        <nav className="rb-nav" aria-label="Rulebook">
          <ul className="rb-plain-list">
            {NAV.map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  className="rb-nav-item"
                  aria-current={view === n.id ? 'page' : undefined}
                  onClick={() => setView(n.id)}
                >
                  {n.label}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="rb-home-main rb-stack-200">
          {firstRun && view === 'policies' ? firstRunHeader : viewHeader}
          {/* first run sits in the same shell as every other view (taste-3 ruling 3) */}
          {view === 'policies' && firstRun && (
            <>
              {list.focus && 'hidden' in list.focus && <RuleHidden />}
              <Onboarding host={host} sample={sample} onTry={() => setView('try')} />
            </>
          )}
          {view === 'policies' && !firstRun && (
            <>
              {list.focus && 'hidden' in list.focus && <RuleHidden />}
              <Policies
                host={host}
                list={list}
                sample={sample}
                onTry={() => setView('try')}
                onSeeDecisions={() => setView('decisions')}
                onSeeNotChecked={() => {
                  setPreset({ result: 'not_checked', from: new Date(Date.now() - 30 * 86_400_000).toISOString() });
                  setView('decisions');
                }}
              />
            </>
          )}
          {view === 'decisions' && (
            <Decisions key={JSON.stringify(preset)} policies={list.policies} preset={preset} onConsent={onConsent} onOpenPolicies={() => setView('policies')} />
          )}
          {view === 'try' && (
            <TryYourOwn host={host} sample={sample} onConsent={onConsent} />
          )}
          {view === 'settings' && <Settings host={host} sample={sample} onConsent={onConsent} />}
        </div>
      </div>
    );
  }

  return (
    <div className="rb-home">
      {/* the wordmark only: the H1 names the view (taste-2 ruling 4, superseding brand gate minor 2's "Overview") */}
      <ProductHeader />
      {body}
    </div>
  );
}

function RuleHidden() {
  return (
    <SectionMessage appearance="information" title="You can't view the rule from that link">
      <p className="rb-p">Its policy page isn't shared with you, or the rule is no longer in Rulebook. Ask the policy owner to share the page.</p>
    </SectionMessage>
  );
}
