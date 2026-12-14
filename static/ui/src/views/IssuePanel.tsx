import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import Button from '@atlaskit/button/new';
import ChevronDownIcon from '@atlaskit/icon/core/chevron-down';
import ChevronRightIcon from '@atlaskit/icon/core/chevron-right';
import StatusSuccessIcon from '@atlaskit/icon/core/status-success';
import { Lozenge } from '../components/Lozenge';
import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';
import { token } from '@atlaskit/tokens';
import { showFlag } from '@forge/bridge';
import { api, consentSafe } from '../api';
import { LoadError } from '../components/LoadError';
import { NeedsAccess } from '../components/NeedsAccess';
import { citedItems } from '../components/PolicyQuote';
import { QuoteToRule } from '../components/QuoteToRule';
import { RuleSentence } from '../components/RuleSentence';
import { SkeletonLine } from '../components/Skeleton';
import { StoreWarming } from '../components/StoreWarming';
import { FirstLoadLatch, firstLoadWithBackoff, retryKindOf } from '../firstLoad';
import { RESULT_APPEARANCE, RESULT_LABEL, citation, dateTime, notCheckedNext, plural, policyCiteLabel } from '../format';
import { DecisionOutcome } from '../components/NotCheckedNext';
import { openConfluencePage, type Host } from '../host';
import { PageGlyph, PersonAvatar } from '../components/NativeObjects';
import type { CheckView, DecisionView, GovernedRuleView, IssueGovernance } from '../types';

/**
 * Jira issue panel: which policy version governs this request, and what Rulebook decided, on what evidence.
 * One primary action, only when the last check was blocked: "Request <group> approval" (one comment, as the user).
 */

type Requested = { group: string; message: string };

/** Refusals of "Request approval" that trying again can't change (src/resolvers/home.ts messages). */
const FINAL_REFUSAL = /already requested|can't comment|no longer in force|hasn't refused|can't view/i;

function Outcome({ result }: { result: CheckView['result'] }) {
  return <Lozenge appearance={RESULT_APPEARANCE[result]}>{RESULT_LABEL[result]}</Lozenge>;
}

function PolicyCite({ host, cite, chips }: { host: Host; cite: GovernedRuleView['cite']; chips: boolean }) {
  const label = policyCiteLabel(cite, chips);
  if (!cite.visible || !cite.pageId) return <span className="rb-panel-policy">{label}</span>;
  const pageId = cite.pageId;
  return (
    <button type="button" className="rb-linkish rb-panel-policy" onClick={() => void openConfluencePage(host, pageId)}>
      <PageGlyph />
      {label}
      <span className="rb-visually-hidden"> (opens the policy page in a new tab)</span>
    </button>
  );
}

/** The cited sentences shown as § chips over the rule: only when the page is visible. */
const chipItems = (g: GovernedRuleView) => (g.cite.visible ? citedItems(g.cite.ns, g.cite.sentences, g.ruleId) : []);

function Governed({ host, rules, uncertain, action }: {
  host: Host; rules: GovernedRuleView[]; uncertain: boolean;
  /** "Request Finance approval", directly under the first forecast that would block (UI gate 2 J-M9). */
  action?: JSX.Element | null;
}) {
  const actionAt = action ? rules.findIndex((g) => g.rule && g.precheck?.verdict === 'block' && g.transitionName) : -1;
  return (
    <section className="rb-stack-100" aria-labelledby="rb-governed">
      <h2 className="rb-section-title" id="rb-governed">
        Governed by
      </h2>
      <ul className="rb-plain-list rb-stack-200">
        {rules.map((g, i) => (
          <li key={g.ruleId} className="rb-stack-150">
            <PolicyCite host={host} cite={g.cite} chips={!!g.rule && chipItems(g).length > 0} />
            {g.rule ? (
              <>
                <QuoteToRule items={chipItems(g)} rule={g.rule} label="Cited sentences and the rule" />
                {g.precheck && g.transitionName && <Precheck transitionName={g.transitionName} precheck={g.precheck} />}
                {i === actionAt && action}
              </>
            ) : (
              <p className="rb-meta">The policy page isn't shared with you, so Rulebook shows only its section numbers. Ask the policy owner to share the page.</p>
            )}
          </li>
        ))}
      </ul>
      {uncertain && <p className="rb-meta">Jira didn't answer for every rule just now, so this list may include rules that don't apply to this request type.</p>}
    </section>
  );
}

/**
 * The forecast as a status row (UI gate 2 J-M9): "If moved to Pay refund now", then a "Would be blocked" lozenge and
 * the reason ("No Finance approval yet."). A dry run; nothing is recorded.
 */
function Precheck({ transitionName, precheck }: { transitionName: string; precheck: NonNullable<GovernedRuleView['precheck']> }) {
  const [, ...rest] = precheck.text.split(': ');
  const reason = rest.join(': ').trim();
  const block = precheck.verdict === 'block';
  return (
    <div className="rb-precheck rb-stack-050">
      <p className="rb-meta">If moved to {transitionName} now</p>
      <p className="rb-row rb-row--tight rb-precheck-row">
        <Lozenge appearance={block ? 'danger' : 'success'}>{block ? 'Would be blocked' : 'Would pass'}</Lozenge>
        {reason && <span>{`${reason.charAt(0).toUpperCase()}${reason.slice(1).replace(/\.$/, '')}.`}</span>}
      </p>
    </div>
  );
}

function Evidence({ d }: { d: DecisionView }) {
  // A hidden policy's decision names fields by id only ("customfield_10050"): those aren't shown, the rule stays private.
  const fieldValues = d.fieldValues.filter((f) => f.name !== f.id && !/^customfield_\d+$/.test(f.name));
  // one label/value style for approvals and every field value (UI gate 2 J-m11)
  return (
    <dl className="rb-evidence">
      <dt>Approvals</dt>
      <dd>
        {d.approvals.length === 0 ? (
          <span className="rb-subtle">None found before {d.transitionName ?? 'the transition'}</span>
        ) : (
          <ul className="rb-plain-list rb-stack-050">
            {d.approvals.map((a, i) => (
              <li key={i}>
                <span className="rb-strong">{a.displayName}</span>
                {/* "not in Finance" is the reason the approval didn't count: body size, danger text (UI gate 2 J-M9) */}
                {a.group ? <span className="rb-meta-inline">{` · ${a.group}`}</span> : a.inGroup === false && d.group ? <span className="rb-not-in">{` · not in ${d.group}`}</span> : null}
                <span className="rb-meta-inline">{a.at ? ` · ${dateTime(a.at)}` : ''}</span>
              </li>
            ))}
          </ul>
        )}
      </dd>
      {fieldValues.map((f) => (
        <Fragment key={f.id}>
          <dt>{f.name}</dt>
          <dd>
            <span className="rb-num">{f.value}</span>
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}

/**
 * One decision of the last check. A rule already shown under "Governed by" isn't repeated: only its outcome clause,
 * emphasised. A rule no longer governing (or several decisions) shows its citation and sentence once.
 */
function DecisionBody({ d, evidence, governed }: { d: DecisionView; evidence: boolean; governed: Set<string> }) {
  const repeat = !!d.ruleId && governed.has(d.ruleId);
  return (
    <div className="rb-stack-100">
      {d.cite?.visible && !repeat && <p className="rb-meta">{`${d.cite.policy} ${citation(d.cite)}`}</p>}
      {/* a "Not checked" decision says why and the one next step (round-2 fix 2) */}
      {d.rule && !repeat ? (
        <RuleSentence rule={d.rule} outcome={notCheckedNext(d) ? <DecisionOutcome d={d} /> : d.reason} />
      ) : (
        <p className="rb-outcome">{notCheckedNext(d) ? <DecisionOutcome d={d} /> : d.reason}</p>
      )}
      {evidence && <Evidence d={d} />}
    </div>
  );
}

/** "Sam Okafor tried Pay refund · Dec 10, 5:12 PM": a refused attempt wasn't a move (UI gate 2 J-M9). */
function whoLine(check: CheckView): string {
  const actor = check.decisions.find((d) => d.actor)?.actor;
  const transition = check.decisions.find((d) => d.transitionName)?.transitionName;
  const refused = check.result === 'block' || check.result === 'indeterminate';
  const what = actor ? (transition ? `${actor} ${refused ? 'tried' : 'moved it through'} ${transition}` : actor) : '';
  return [what, dateTime(check.at)].filter(Boolean).join(' · ');
}

/** The last check: the decision line (outcome, who, when), then each decision with its evidence; no card (taste-1 ruling 3). */
function CheckCard({ check, governed }: { check: CheckView; governed: Set<string> }) {
  // the person who moved it, as an ADS Avatar beside their name (taste-3 ruling 2)
  const who = check.decisions.find((d) => d.actor);
  return (
    <article className="rb-decision rb-stack-100" aria-labelledby="rb-last-decision">
      <p className="rb-row rb-row--tight rb-decision-line">
        <Outcome result={check.result} />
        {who?.actor && <PersonAvatar name={who.actor} src={who.actorAvatar} />}
        <span className="rb-meta-inline" id="rb-last-decision">
          {whoLine(check)}
        </span>
      </p>
      <div className="rb-stack-200 rb-decision-list">
        {check.decisions.map((d) => (
          <DecisionBody
            key={d.id}
            d={d}
            governed={check.decisions.length === 1 ? governed : new Set()}
            // a check that didn't run gathered no evidence: no "None found" approvals under it (round-2 fix 2)
            evidence={d.result !== 'not_checked' && (check.decisions.length === 1 || d.result === 'block' || d.result === 'indeterminate')}
          />
        ))}
      </div>
    </article>
  );
}

function History({ checks }: { checks: CheckView[] }) {
  const [open, setOpen] = useState(false);
  if (checks.length === 0) return null;
  const Icon = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <section>
      <button type="button" className="rb-disclosure" aria-expanded={open} aria-controls="rb-history" onClick={() => setOpen((o) => !o)}>
        <Icon label="" color="currentColor" />
        History <span className="rb-subtlest">({plural(checks.length, 'earlier check')})</span>
      </button>
      {open && (
        <ol id="rb-history" className="rb-history">
          {checks.map((c) => (
            <li key={c.at} className="rb-history-item">
              {/* outcome · who · when; the citation is already above (UI gate 2 J-m11) */}
              <div className="rb-row rb-row--tight">
                <Outcome result={c.result} />
                <span className="rb-meta">{whoLine(c)}</span>
              </div>
              {c.decisions.map((d) => (
                <p key={d.id} className="rb-history-line">
                  {d.reason}
                </p>
              ))}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function PanelSkeleton() {
  return (
    <div className="rb-panel rb-stack-200" role="status" aria-label="Loading Rulebook for this request">
      <SkeletonLine width={96} height={12} subtle />
      <SkeletonLine width="70%" height={16} />
      <SkeletonLine width="92%" height={12} subtle />
      <div className="rb-stack-100">
        <SkeletonLine width={72} height={16} />
        <SkeletonLine width="88%" height={12} />
        <SkeletonLine width="60%" height={12} subtle />
      </div>
    </div>
  );
}

export function IssuePanel({ host }: { host: Host }) {
  const issueKey = host.issueKey;
  const [data, setData] = useState<IssueGovernance | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsAccess, setNeedsAccess] = useState(false);
  const [busy, setBusy] = useState(false);
  const [requestError, setRequestError] = useState<{ message: string; final: boolean } | null>(null);
  const [requested, setRequested] = useState<Requested | null>(null);
  const safe = useMemo(() => consentSafe(() => setNeedsAccess(true)), []);

  /** The first load waits for a brand-new database (Task 16n): the calm "Setting up" state instead of the skeleton. */
  const [warming, setWarming] = useState(false);
  /** Only the panel's first load retries by itself, with backoff for about a minute (firstLoad.ts); "Try again" doesn't. */
  const [latch] = useState(() => new FirstLoadLatch());
  const load = useCallback(async (signal?: AbortSignal) => {
    if (!issueKey) return;
    setError(null);
    setNeedsAccess(false);
    setData(null);
    setWarming(false);
    const once = () => safe(api.getIssueGovernance(issueKey));
    const first = latch.take();
    const res = first ? await firstLoadWithBackoff(once, retryKindOf, { signal, onWaiting: (kind) => setWarming(kind === 'warming') }) : await once();
    // unmounted mid-wait: the cleanup already gave the latch back
    if (signal?.aborted) return;
    if (first) latch.settle();
    setWarming(false);
    if (res.ok) setData(res.data);
    else setError(res.error);
  }, [issueKey, safe, latch]);

  useEffect(() => {
    const stop = new AbortController();
    void load(stop.signal);
    return () => {
      stop.abort();
      latch.release(); // synchronously: a remount's load is the first again (fix round 1, minor 1)
    };
  }, [load, latch]);

  if (!issueKey) {
    return (
      <div className="rb-panel">
        <p className="rb-meta">Rulebook couldn't tell which request this is. Reload the issue.</p>
      </div>
    );
  }
  if (needsAccess) {
    return (
      <div className="rb-panel">
        <NeedsAccess onRetry={() => void load()} />
      </div>
    );
  }
  if (error) {
    return (
      <div className="rb-panel">
        <LoadError error={error} what="Rulebook for this request" where="Jira" onRetry={() => void load()} />
      </div>
    );
  }
  if (warming) {
    return (
      <div className="rb-panel">
        <StoreWarming compact />
      </div>
    );
  }
  if (!data) return <PanelSkeleton />;
  const governed = new Set(data.governedBy.filter((g) => g.rule).map((g) => g.ruleId));

  if (data.governedBy.length === 0 && !data.lastCheck) {
    return (
      <div className="rb-panel">
        <p className="rb-p rb-subtle">Not governed by any Rulebook policy</p>
        <p className="rb-meta">No policy in force covers this request's project or type, so Rulebook doesn't check its transitions.</p>
      </div>
    );
  }

  const group = data.request?.group;
  const request = async () => {
    setBusy(true);
    setRequestError(null);
    const res = await safe(api.requestApproval(issueKey));
    setBusy(false);
    if (!res.ok) {
      // A refusal that retrying can't change (already asked, no comment permission, nothing to ask for) ends the action.
      setRequestError({ message: res.error, final: FINAL_REFUSAL.test(res.error) });
      return;
    }
    setRequested({ group: group ?? '', message: res.data.message });
    try {
      showFlag({ id: `rulebook-request-${Date.now()}`, type: 'success', title: group ? `${group} approval requested` : 'Approval requested', description: res.data.message, isAutoDismiss: true });
    } catch {
      // the inline confirmation below still shows
    }
  };

  const already = requestError && /already requested/i.test(requestError.message);
  const requestBlock = data.canRequestApproval ? (
    <div className="rb-stack-100">
      {requested ? (
        <p className="rb-row rb-row--tight rb-confirm" role="status">
          <StatusSuccessIcon label="" color={token('color.icon.success')} />
          <span>{requested.message}</span>
        </p>
      ) : requestError ? (
        // asked already is information, not a warning (UI gate 2 J-m7)
        <SectionMessage
          appearance={already ? 'information' : 'warning'}
          title={already ? `${group ?? 'Approval'} already asked` : group ? `${group} approval not requested` : 'Approval not requested'}
          actions={requestError.final ? undefined : [<SectionMessageAction key="again" onClick={() => void request()}>Try again</SectionMessageAction>]}
        >
          <p className="rb-p">{already ? `${requestError.message} The comment is in ${issueKey}'s activity.` : requestError.message}</p>
        </SectionMessage>
      ) : (
        <div className="rb-row">
          {/* how it asks is the button's own text, not a caption beside it (taste-1 ruling 2) */}
          <Button appearance="primary" isLoading={busy} onClick={() => void request()}>
            {group ? `Request ${group} approval by comment` : 'Request approval by comment'}
          </Button>
        </div>
      )}
    </div>
  ) : null;
  const underForecast = data.governedBy.some((g) => g.rule && g.precheck?.verdict === 'block' && g.transitionName);

  return (
    <div className="rb-panel rb-stack-300">
      {data.governedBy.length > 0 ? (
        <Governed host={host} rules={data.governedBy} uncertain={data.scopeUncertain} action={underForecast ? requestBlock : null} />
      ) : (
        <p className="rb-meta">No policy in force covers this request now. Its earlier checks are below.</p>
      )}

      <section className="rb-stack-100" aria-labelledby="rb-last">
        <h2 className="rb-section-title" id="rb-last">
          Last decision
        </h2>
        {data.lastCheck ? (
          <CheckCard check={data.lastCheck} governed={governed} />
        ) : (
          <p className="rb-p rb-subtle">
            No decision yet. Rulebook checks this request when someone moves it
            {data.governedBy[0]?.transitionName ? ` through ${data.governedBy[0].transitionName}` : ''}.
          </p>
        )}
      </section>

      {!underForecast && requestBlock}

      <History checks={data.history} />
    </div>
  );
}
