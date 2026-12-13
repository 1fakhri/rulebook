import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Button from '@atlaskit/button/new';
import ChevronDownIcon from '@atlaskit/icon/core/chevron-down';
import ChevronRightIcon from '@atlaskit/icon/core/chevron-right';
import { Lozenge } from '../../components/Lozenge';
import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';
import { api, consentSafe } from '../../api';
import { LinesSkeleton } from '../../components/Skeleton';
import { LoadError } from '../../components/LoadError';
import { citedItems } from '../../components/PolicyQuote';
import { Enforcement } from '../../components/Enforcement';
import { ActivityLegend, ActivityStrip, activityTotal } from '../../components/ActivityStrip';
import { QuoteToRule } from '../../components/QuoteToRule';
import { enforcementSummary } from '../../enforcementCopy';
import { decisionRules, plural, shortDate } from '../../format';
import { DecisionTable } from '../../components/DecisionTable';
import { AddPolicy } from './AddPolicy';
import { openConfluencePage, openEditorFromJira, openProject, type Host } from '../../host';
import type { DecisionView, PolicyList, PolicyRow, PolicyRules, SampleStatusResult } from '../../types';
import { router } from '@forge/bridge';
import { SAMPLE_GROUP, SAMPLE_PROJECT } from '../../sampleCopy';
import { PageGlyph } from '../../components/NativeObjects';

type RulesState = { loading: true } | { error: string } | { data: PolicyRules };

function RuleList({ host, policy, state, highlight, onRetry }: {
  host: Host;
  policy: PolicyRow;
  state: RulesState | undefined;
  highlight?: string;
  onRetry: () => void;
}) {
  const ref = useRef<HTMLLIElement | null>(null);
  const data = state && 'data' in state ? state.data : null;
  useEffect(() => {
    if (data && highlight && ref.current) ref.current.scrollIntoView({ block: 'center', behavior: 'auto' });
  }, [data, highlight]);

  if (!state || 'loading' in state) return <LinesSkeleton lines={3} label={`Loading the rules of ${policy.title}`} />;
  if ('error' in state) {
    return <LoadError error={state.error} what={`the rules of ${policy.title}`} where="Confluence" onRetry={onRetry} />;
  }
  const rules = state.data.rules;
  return (
    <div className="rb-stack-150">
      {rules.length === 0 ? (
        <p className="rb-meta">No rules in force yet. Review and approve the drafts from the policy page's Rulebook byline.</p>
      ) : (
        <>
        {/* whether Jira runs the check where these rules apply (UI gate 2 J-B1; admins only) */}
        <Enforcement list={policy.enforcement} />
        <ul className="rb-plain-list rb-policy-rules">
          {rules.map((r) => {
            const on = r.id === highlight;
            return (
              <li key={`${r.id}-${r.version}`} ref={on ? ref : undefined} className={`rb-policy-rule${on ? ' is-highlighted' : ''}`} aria-current={on ? 'true' : undefined}>
                {/* plain text, not a lone lozenge over the rule (taste-1 ruling 4) */}
                {on && <p className="rb-linked-note rb-meta">The rule your link points to</p>}
                <QuoteToRule items={citedItems(r.ns, r.sentences, r.id)} rule={r.rule} label="Cited sentences and the rule" />
              </li>
            );
          })}
        </ul>
        </>
      )}
      {/* the row already has "Open page" (UI gate 2 J-m15) */}
      <div className="rb-row">
        <Button onClick={() => void openEditorFromJira(host, policy.pageId)}>Open in the rule editor</Button>
      </div>
    </div>
  );
}

export function Policies({ host, list, sample, onSeeNotChecked, onSeeDecisions, onTry }: {
  host: Host;
  list: PolicyList;
  sample: SampleStatusResult | null;
  onSeeNotChecked: () => void;
  /** "See all decisions" under Recent decisions. */
  onSeeDecisions?: () => void;
  onTry?: () => void;
}) {
  const focus = list.focus && 'policyId' in list.focus ? list.focus : undefined;
  const [open, setOpen] = useState<Set<string>>(() => new Set(focus ? [focus.policyId] : []));
  const [rules, setRules] = useState<Record<string, RulesState>>({});
  const [consent, setConsent] = useState(false);
  const safe = useMemo(() => consentSafe(() => setConsent(true)), []);

  const loadRules = useCallback(async (policyId: string) => {
    setRules((r) => ({ ...r, [policyId]: { loading: true } }));
    const res = await safe(api.getPolicyRules(policyId));
    setRules((r) => ({ ...r, [policyId]: res.ok ? { data: res.data } : { error: res.error } }));
  }, [safe]);

  useEffect(() => {
    if (focus) void loadRules(focus.policyId);
  }, [focus, loadRules]);

  const toggle = (id: string) => {
    const opening = !open.has(id);
    setOpen((s) => {
      const next = new Set(s);
      if (opening) next.add(id);
      else next.delete(id);
      return next;
    });
    const state = rules[id];
    if (opening && (!state || 'error' in state)) void loadRules(id);
  };

  if (list.policies.length === 0 && !list.anyPolicies) {
    // Nothing on the site yet (the first-run screen is skipped because a sample exists or is being set up).
    const samplePage = sample?.view?.links?.page;
    const openSample = () => samplePage && void router.open(host.siteUrl ? `${host.siteUrl}${samplePage}` : samplePage);
    if (sample?.state === 'ready' && samplePage) {
      // UI gate 2 J-M1: the end of a 4-minute setup is a success, with one next step
      const c = sample.view?.counts;
      return (
        <div className="rb-empty rb-empty--start rb-stack-200">
          <SectionMessage appearance="success" title="The sample is ready">
            <p className="rb-p">
              Sample data: the {SAMPLE_PROJECT} project, {c ? `${c.past + c.open} requests` : 'its refund requests'}, the {sample.view?.group ?? SAMPLE_GROUP} group
              and a policy page. Next, open the page, choose Rulebook in its byline, then Turn into rules.
            </p>
          </SectionMessage>
          <div className="rb-row">
            <Button appearance="primary" onClick={openSample}>
              Open the sample policy page
            </Button>
            {onTry && <Button onClick={onTry}>Try your own sentence</Button>}
          </div>
        </div>
      );
    }
    return (
      <div className="rb-empty rb-empty--start rb-stack-200">
        <h2 className="rb-section-title">No policies yet</h2>
        <p className="rb-p">A policy appears here once its Confluence page is turned into rules and you approve them.</p>
        <ol className="rb-steps rb-empty-steps">
          <li>
            <span className="rb-strong">{samplePage ? 'Open the sample policy page' : 'Open a policy page in Confluence'}</span>, choose Rulebook in the
            page byline, then <span className="rb-strong">Turn into rules</span>.
          </li>
          <li>
            Or <span className="rb-strong">use your own page</span>: one requirement per sentence, such as “Refunds over $500 require Finance
            approval before Pay refund.”
          </li>
        </ol>
        <div className="rb-row">
          {samplePage ? (
            <Button appearance="primary" onClick={openSample}>
              Open the sample policy page
            </Button>
          ) : null}
          <AddPolicy appearance={samplePage ? 'default' : 'primary'} />
        </div>
      </div>
    );
  }

  if (list.policies.length === 0) {
    return (
      <div className="rb-empty rb-stack-100">
        <h2 className="rb-section-title">No policies you can view</h2>
        <p className="rb-p">
          Rulebook has policies on this site, but their Confluence pages aren't shared with you. Decisions on requests you can view are
          still listed under Decisions. Ask a policy owner to share the page.
        </p>
      </div>
    );
  }

  const showKey = list.policies.some((p) => p.activity30d && activityTotal(p.activity30d) > 0);
  const rulesInForce = list.policies.reduce((n, p) => n + p.activeRules, 0);
  const inForce = list.policies.filter((p) => p.inForce).length;
  const decided = list.policies.reduce((n, p) => n + p.decisions30d, 0);
  return (
    <div className="rb-stack-200">
      <div className="rb-spread rb-spread--wrap">
        <p className="rb-headline">
          <strong className="rb-figure">{inForce}</strong> of <strong className="rb-figure">{list.policies.length}</strong>{' '}
          {list.policies.length === 1 ? 'policy is' : 'policies are'} in force with{' '}
          <strong className="rb-figure">{rulesInForce}</strong> {rulesInForce === 1 ? 'rule' : 'rules'}, and{' '}
          <strong className="rb-figure">{decided.toLocaleString('en-US')}</strong> {decided === 1 ? 'decision' : 'decisions'} across the site in the
          last 30 days.
        </p>
        <AddPolicy />
      </div>
      {list.notChecked30d > 0 && (
        <SectionMessage
          appearance="warning"
          title={`${plural(list.notChecked30d, 'transition')} in the last 30 days couldn't be checked`}
          actions={[<SectionMessageAction key="see" onClick={onSeeNotChecked}>See Decisions</SectionMessageAction>]}
        >
          <p className="rb-p">
            {list.notChecked30d === 1 ? 'Rulebook let it through.' : 'Rulebook let them through.'} See Decisions for the requests and the reason
            for each.
          </p>
        </SectionMessage>
      )}
      {consent && <p className="rb-meta">Rulebook needs access to load rules. Allow access, then expand the policy again.</p>}

      <div className="rb-table-wrap">
        <table className="rb-table">
          <caption className="rb-visually-hidden">Policies you can view, with their rules in force</caption>
          <thead>
            <tr>
              <th scope="col">Policy</th>
              <th scope="col">Project</th>
              <th scope="col">Version</th>
              <th scope="col" className="rb-num-col">Rules in force</th>
              <th scope="col">Coverage</th>
              <th scope="col">Last change</th>
              <th scope="col" className="rb-th-activity">
                {/* the strip's key sits in its column header (taste-3 ruling 4); each cell says its counts in words */}
                <span className="rb-th-activity-label">Last 30 days</span>
                {showKey && <ActivityLegend inHeader />}
              </th>
              <th scope="col">Policy page</th>
            </tr>
          </thead>
          <tbody>
            {list.policies.map((p) => {
              const isOpen = open.has(p.id);
              const Icon = isOpen ? ChevronDownIcon : ChevronRightIcon;
              return (
                <Fragment key={p.id}>
                  <tr className={isOpen ? 'is-open' : undefined}>
                    <td data-label="Policy" className="rb-cell-primary">
                      <span className="rb-policy-name">
                        <button
                          type="button"
                          className="rb-expand"
                          aria-expanded={isOpen}
                          aria-controls={`rb-rules-${p.id}`}
                          aria-label={`${isOpen ? 'Hide' : 'Show'} the rules of ${p.title}`}
                          onClick={() => toggle(p.id)}
                        >
                          <Icon label="" color="currentColor" size="small" />
                        </button>
                        <a
                          className="rb-link rb-strong"
                          href={`${host.siteUrl ?? ''}/wiki/pages/viewpage.action?pageId=${encodeURIComponent(p.pageId)}`}
                          onClick={(e) => {
                            e.preventDefault();
                            void openEditorFromJira(host, p.pageId);
                          }}
                        >
                          <PageGlyph />
                          {p.title}
                          <span className="rb-visually-hidden"> (opens its rules in the rule editor)</span>
                        </a>
                      </span>
                    </td>
                    <td data-label="Project">
                      {p.projectKey ? (
                        <a
                          className="rb-link"
                          href={`${host.siteUrl ?? ''}/browse/${encodeURIComponent(p.projectKey)}`}
                          onClick={(e) => {
                            e.preventDefault();
                            void openProject(p.projectKey!);
                          }}
                        >
                          {p.projectKey}
                        </a>
                      ) : (
                        <span className="rb-subtlest">Not linked</span>
                      )}
                    </td>
                    <td data-label="Version">
                      <span className="rb-row rb-row--tight">
                        <span className="rb-num">{p.version ? `v${p.version}` : '–'}</span>
                        {p.inForce ? <Lozenge appearance="success">Active</Lozenge> : <Lozenge>Draft</Lozenge>}
                        {enforcementSummary(p.enforcement).missing.length > 0 && <Lozenge appearance="warning">Check not added</Lozenge>}
                      </span>
                    </td>
                    <td data-label="Rules in force" className="rb-num-col rb-num">{p.activeRules}</td>
                    <td data-label="Coverage">
                      {p.coverage.total ? (
                        <span className="rb-coverage">
                          <span className="rb-num">{`${p.coverage.mapped} of ${p.coverage.total}`}</span>
                          <span className="rb-meta-inline"> sentences</span>
                        </span>
                      ) : (
                        <span className="rb-subtlest">–</span>
                      )}
                    </td>
                    <td data-label="Last change">{p.lastChange ? shortDate(p.lastChange) : <span className="rb-subtlest">–</span>}</td>
                    <td data-label="Last 30 days">
                      {/* the governance signal (taste-2 ruling 5): decisions on requests the caller can view */}
                      <ActivityStrip activity={p.activity30d} since={list.activitySince} />
                    </td>
                    <td data-label="Policy page">
                      <a
                        className="rb-link"
                        href={`${host.siteUrl ?? ''}/wiki/pages/viewpage.action?pageId=${encodeURIComponent(p.pageId)}`}
                        onClick={(e) => {
                          e.preventDefault();
                          void openConfluencePage(host, p.pageId);
                        }}
                      >
                        <PageGlyph />
                        Open page<span className="rb-visually-hidden">: {p.title}</span>
                      </a>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="rb-tr-detail">
                      <td colSpan={8} id={`rb-rules-${p.id}`}>
                        <RuleList
                          host={host}
                          policy={p}
                          state={rules[p.id]}
                          highlight={focus?.policyId === p.id ? focus.ruleId : undefined}
                          onRetry={() => void loadRules(p.id)}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {list.activityPartial && (
        <p className="rb-meta">Last 30 days counts the newest decisions only: more were logged than Rulebook reads at once.</p>
      )}
      {list.truncated && <p className="rb-meta">Showing the first 50 policies, by title.</p>}
      {list.recent && list.recent.length > 0 && <RecentDecisions rows={list.recent} onSeeAll={onSeeDecisions} />}
    </div>
  );
}

/** The newest decisions as one-line rows, as in Decisions (taste-3 ruling 4): live signal under the table. */
function RecentDecisions({ rows, onSeeAll }: { rows: DecisionView[]; onSeeAll?: () => void }) {
  const rules = useMemo(() => decisionRules(rows), [rows]);
  return (
    <section className="rb-recent rb-stack-100" aria-labelledby="rb-recent-title">
      <div className="rb-spread">
        <h2 className="rb-section-title" id="rb-recent-title">
          Recent decisions
        </h2>
        {onSeeAll && (
          <button type="button" className="rb-linkish" onClick={onSeeAll}>
            See all decisions
          </button>
        )}
      </div>
      <DecisionTable rows={rows} rules={rules} caption="The newest decisions on requests you can view" />
    </section>
  );
}
