import { useCallback, useEffect, useMemo, useState } from 'react';
import Button from '@atlaskit/button/new';
import ChevronDownIcon from '@atlaskit/icon/core/chevron-down';
import ChevronRightIcon from '@atlaskit/icon/core/chevron-right';
import StatusSuccessIcon from '@atlaskit/icon/core/status-success';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';
import { token } from '@atlaskit/tokens';
import { showFlag } from '@forge/bridge';
import { api, consentSafe } from '../api';
import { LoadError } from '../components/LoadError';
import { NeedsAccess } from '../components/NeedsAccess';
import { PolicyQuote, citedItems } from '../components/PolicyQuote';
import { RuleSentence } from '../components/RuleSentence';
import { SkeletonLine } from '../components/Skeleton';
import { RESULT_APPEARANCE, RESULT_LABEL, citation, dateTime, plural } from '../format';
import { openConfluencePage, type Host } from '../host';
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

/** "Refund policy v2 · §2 §3" as a link to the page when visible; "A Rulebook policy v2 · §2" otherwise. */
function PolicyCite({ host, cite }: { host: Host; cite: GovernedRuleView['cite'] }) {
  const label = `${cite.policy} ${citation(cite)}`;
  if (!cite.visible || !cite.pageId) return <span className="rb-panel-policy">{label}</span>;
  const pageId = cite.pageId;
  return (
    <button type="button" className="rb-linkish rb-panel-policy" onClick={() => void openConfluencePage(host, pageId)}>
      {label}
      <span className="rb-visually-hidden"> (opens the policy page in a new tab)</span>
    </button>
  );
}

function Governed({ host, rules, uncertain }: { host: Host; rules: GovernedRuleView[]; uncertain: boolean }) {
  return (
    <section className="rb-stack-100" aria-labelledby="rb-governed">
      <h2 className="rb-section-title" id="rb-governed">
        Governed by
      </h2>
      <ul className="rb-plain-list rb-stack-200">
        {rules.map((g) => (
          <li key={g.ruleId} className="rb-stack-100">
            <PolicyCite host={host} cite={g.cite} />
            {g.cite.visible && <PolicyQuote items={citedItems(g.cite.ns, g.cite.sentences, g.ruleId)} label="Cited sentences" />}
            {g.rule ? (
              <>
                <RuleSentence rule={g.rule} />
                {g.precheck && g.transitionName && <Precheck transitionName={g.transitionName} precheck={g.precheck} />}
              </>
            ) : (
              <p className="rb-meta">The policy page isn't shared with you, so Rulebook shows only its section number. Ask the policy owner to see the rule.</p>
            )}
          </li>
        ))}
      </ul>
      {uncertain && <p className="rb-meta">Jira didn't answer for every rule just now, so this list may include rules that don't apply to this request type.</p>}
    </section>
  );
}

/** "If moved to Pay refund now: would be blocked: no Finance approval yet" (the dry run; nothing is recorded). */
function Precheck({ transitionName, precheck }: { transitionName: string; precheck: NonNullable<GovernedRuleView['precheck']> }) {
  const [verdict, ...rest] = precheck.text.split(': ');
  return (
    <p className="rb-precheck">
      If moved to {transitionName} now: <span className="rb-strong">{verdict}</span>
      {rest.length ? `: ${rest.join(': ')}` : ''}.
    </p>
  );
}

function Evidence({ d }: { d: DecisionView }) {
  // A hidden policy's decision names fields by id only ("customfield_10050"): those aren't shown, the rule stays private.
  const fieldValues = d.fieldValues.filter((f) => f.name !== f.id && !/^customfield_\d+$/.test(f.name));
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
                <span className="rb-meta-inline">
                  {a.group ? ` · ${a.group}` : a.inGroup === false && d.group ? ` · not in ${d.group}` : ''}
                  {a.at ? ` · ${dateTime(a.at)}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </dd>
      {fieldValues.length > 0 && (
        <>
          <dt>Values at check time</dt>
          <dd>
            <ul className="rb-plain-list rb-stack-050">
              {fieldValues.map((f) => (
                <li key={f.id}>
                  <span className="rb-meta-inline">{f.name}: </span>
                  <span className="rb-num">{f.value}</span>
                </li>
              ))}
            </ul>
          </dd>
        </>
      )}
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
      {d.rule && !repeat ? <RuleSentence rule={d.rule} outcome={d.reason} /> : <p className="rb-outcome">{d.reason}</p>}
      {evidence && <Evidence d={d} />}
    </div>
  );
}

function CheckCard({ check, governed }: { check: CheckView; governed: Set<string> }) {
  const actor = check.decisions.find((d) => d.actor)?.actor;
  return (
    <article className="rb-card rb-decision" aria-labelledby="rb-last-decision">
      <div className="rb-card-head">
        <span className="rb-row rb-row--tight">
          <Outcome result={check.result} />
          <span className="rb-meta" id="rb-last-decision">
            {dateTime(check.at)}
            {actor ? ` · moved by ${actor}` : ''}
          </span>
        </span>
      </div>
      <div className="rb-stack-200 rb-decision-list">
        {check.decisions.map((d) => (
          <DecisionBody
            key={d.id}
            d={d}
            governed={check.decisions.length === 1 ? governed : new Set()}
            evidence={check.decisions.length === 1 || d.result === 'block' || d.result === 'indeterminate'}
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
              <div className="rb-row rb-row--tight">
                <Outcome result={c.result} />
                <span className="rb-meta">{dateTime(c.at)}</span>
              </div>
              {c.decisions.map((d) => (
                <p key={d.id} className="rb-history-line">
                  {d.cite ? <span className="rb-meta-inline">{`${d.cite.policy} ${citation(d.cite)} · `}</span> : null}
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
      <div className="rb-card rb-stack-100">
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

  const load = useCallback(async () => {
    if (!issueKey) return;
    setError(null);
    setNeedsAccess(false);
    setData(null);
    const res = await safe(api.getIssueGovernance(issueKey));
    if (res.ok) setData(res.data);
    else setError(res.error);
  }, [issueKey, safe]);

  useEffect(() => {
    void load();
  }, [load]);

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

  return (
    <div className="rb-panel rb-stack-300">
      {data.governedBy.length > 0 ? (
        <Governed host={host} rules={data.governedBy} uncertain={data.scopeUncertain} />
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

      {data.canRequestApproval && (
        <div className="rb-stack-100">
          {requested ? (
            <p className="rb-row rb-row--tight rb-confirm" role="status">
              <StatusSuccessIcon label="" color={token('color.icon.success')} />
              <span>{requested.message}</span>
            </p>
          ) : requestError ? (
            <SectionMessage
              appearance="warning"
              title={group ? `${group} approval not requested` : 'Approval not requested'}
              actions={requestError.final ? undefined : [<SectionMessageAction key="again" onClick={() => void request()}>Try again</SectionMessageAction>]}
            >
              <p className="rb-p">{requestError.message}</p>
            </SectionMessage>
          ) : (
            <div className="rb-row">
              <Button appearance="primary" isLoading={busy} onClick={() => void request()}>
                {group ? `Request ${group} approval` : 'Request approval'}
              </Button>
              <span className="rb-meta">Adds a comment to {issueKey} naming the rule.</span>
            </div>
          )}
        </div>
      )}

      <History checks={data.history} />
    </div>
  );
}
