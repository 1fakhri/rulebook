import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Heading from '@atlaskit/heading';
import SectionMessage from '@atlaskit/section-message';
import { api, consentSafe, type DecisionFilterInput } from '../api';
import { ProductHeader } from '../components/Brand';
import { LoadError } from '../components/LoadError';
import { firstLoadError, firstLoadWithRetry } from '../firstLoad';
import { NeedsAccess } from '../components/NeedsAccess';
import { SkeletonLine } from '../components/Skeleton';
import type { Host } from '../host';
import type { PolicyList, SampleStatusResult } from '../types';
import { Decisions } from './home/Decisions';
import { Onboarding } from './home/Onboarding';
import { Policies } from './home/Policies';
import { Settings } from './home/Settings';
import { TableSkeleton } from './home/TableSkeleton';
import { TryYourOwn } from './TryYourOwn';

/**
 * Rulebook home (Jira global page): left nav Policies · Decisions · Try your own · Settings. First run (no policy the
 * caller can see) is a full-width onboarding with two paths. A `#rule=<id>` deep link (the validator refusal's
 * "View rule") opens Policies with that rule's policy expanded and the rule highlighted, when the caller may see it.
 * Every state opens with the product header ("§ Rulebook", brand layer); the page's one H1 is the view's title (or,
 * on first run, "Put a policy in force").
 */

export type HomeView = 'policies' | 'decisions' | 'try' | 'settings';

const NAV: { id: HomeView; label: string; title: string; line: string }[] = [
  { id: 'policies', label: 'Policies', title: 'Policies', line: 'Confluence policy pages turned into rules, and what each enforces.' },
  { id: 'decisions', label: 'Decisions', title: 'Decisions', line: 'Every transition Rulebook checked: the rule, its version, the result and who tried it.' },
  {
    id: 'try', label: 'Try your own', title: 'Try your own sentence',
    line: "Paste any sentence from your own policy. Rulebook turns it into a rule for your project, against its own fields, groups and transitions.",
  },
  { id: 'settings', label: 'Settings', title: 'Settings', line: 'How Rulebook is set up on this site.' },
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
  const [preset, setPreset] = useState<DecisionFilterInput>({});
  /** First run, "Try one sentence first": the nav and the Try view instead of the onboarding. */
  const [leftOnboarding, setLeftOnboarding] = useState(false);
  const onConsent = useCallback(() => setNeedsAccess(true), []);
  const safe = useMemo(() => consentSafe(onConsent), [onConsent]);
  const focusRuleId = host.ruleParam;

  /** Only the page's first load retries by itself (a fresh install's first calls can race the schema setup). */
  const firstLoad = useRef(true);
  const load = useCallback(async () => {
    setError(null);
    setNeedsAccess(false);
    setList(null);
    const both = () => Promise.all([safe(api.listPolicies(focusRuleId)), safe(api.sampleStatus())]);
    const first = firstLoad.current;
    firstLoad.current = false;
    // retried when either call failed with the generic error, the sample status alone included (Task 16g)
    const [policies, status] = first ? await firstLoadWithRetry(both, firstLoadError) : await both();
    if (status.ok) setSample(status.data);
    if (policies.ok) setList(policies.data);
    else setError(policies.error);
  }, [safe, focusRuleId]);

  useEffect(() => {
    void load();
  }, [load]);

  const current = NAV.find((n) => n.id === view)!;
  // First run only on an empty site: no policy at all (viewable or not) and no sample. Otherwise the nav stays, so a
  // caller who can't view any policy still reaches Decisions.
  const firstRun = !leftOnboarding && list !== null && !list.anyPolicies && !list.truncated && (sample === null || sample.state === 'not_set_up');

  /** The view's title and line, the page's H1: in every state, errors and needs-access included (UI gate 2 J-m2). */
  const viewHeader = (
    <header className="rb-stack-050">
      <Heading size="medium" as="h1">
        {current.title}
      </Heading>
      <p className="rb-meta">{current.line}</p>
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
  else if (!list) body = <HomeSkeleton />;
  else if (firstRun) {
    body = (
      <div className="rb-stack-300">
        <header className="rb-stack-050">
          <Heading size="medium" as="h1">
            Put a policy in force
          </Heading>
          <p className="rb-meta">Rulebook turns a Confluence policy page into rules that Jira checks at the transitions the policy names.</p>
        </header>
        {list.focus && 'hidden' in list.focus && <RuleHidden />}
        <Onboarding
          host={host}
          sample={sample}
          onTry={() => {
            setLeftOnboarding(true);
            setView('try');
          }}
        />
      </div>
    );
  } else {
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
          {viewHeader}
          {view === 'policies' && (
            <>
              {list.focus && 'hidden' in list.focus && <RuleHidden />}
              <Policies
                host={host}
                list={list}
                sample={sample}
                onTry={() => setView('try')}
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
            <TryYourOwn
              host={host}
              sample={sample}
              onConsent={onConsent}
              onBack={leftOnboarding ? () => setLeftOnboarding(false) : undefined}
            />
          )}
          {view === 'settings' && <Settings host={host} sample={sample} onConsent={onConsent} />}
        </div>
      </div>
    );
  }

  return (
    <div className="rb-home">
      {/* the context stays neutral until the first-run check resolves (UI gate 2 J-m4); "Overview", not a view's name, so
          it never repeats the H1 (brand gate minor 2) */}
      <ProductHeader context={list === null && !error && !needsAccess ? undefined : firstRun ? 'Get started' : 'Overview'} />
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
