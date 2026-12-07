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
import { NeedsAccess } from '../components/NeedsAccess';
import { SkeletonLine } from '../components/Skeleton';
import { RESULT_APPEARANCE, RESULT_LABEL, citation, dateTime, plural } from '../format';
import { openConfluencePage, type Host } from '../host';
import type { CheckView, DecisionView, GovernedRuleView, IssueGovernance } from '../types';

/**
 * Jira issue panel: which policy version governs this request, and what Rulebook decided, on what evidence.
 * One primary action, only when the last check was blocked: "Request <group> approval" (one comment, as the user).
 */

type Requested = { group: string; message: string };

function Outcome({ result }: { result: CheckView['result'] }) {
  return <Lozenge appearance={RESULT_APPEARANCE[result]}>{RESULT_LABEL[result]}</Lozenge>;
}

/** "Refund policy v1 · §2" as a link to the page when visible; "A Rulebook policy v1 · §2" otherwise. */
function PolicyCite({ host, cite }: { host: Host; cite: GovernedRuleView['cite'] }) {
  const label = `${cite.policy} v${cite.version} · §${cite.n ?? '?'}`;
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
      <ul className="rb-plain-list rb-stack-150">
        {rules.map((g) => (
          <li key={g.ruleId} className="rb-stack-075">
            <PolicyCite host={host} cite={g.cite} />
            {g.cite.sentence && (
              <blockquote className="rb-quote rb-panel-quote">
                <span className="rb-chip" aria-hidden="true">
                  §{g.cite.n ?? '?'}
                </span>
                <span>{g.cite.sentence}</span>
              </blockquote>
            )}
            {g.group && g.transitionName ? (
              <p className="rb-meta">
                {g.minCount > 1 ? `${g.minCount} ` : ''}
                {g.group} approval{g.minCount > 1 ? 's' : ''} before {g.transitionName}
                {g.appliesTo ? ` for ${g.appliesTo}` : ''}
              </p>
            ) : (
              <p className="rb-meta">The rule's details are on a policy page you can't view.</p>
            )}
          </li>
        ))}
      </ul>
      {uncertain && <p className="rb-meta">Jira didn't answer for every rule just now, so this list may include rules that don't apply to this request type.</p>}
    </section>
  );
}

function Evidence({ d }: { d: DecisionView }) {
  return (
    <dl className="rb-evidence">
      <dt>Approvals</dt>
      <dd>
        {d.approvals.length === 0 ? (
          <span className="rb-subtlest">None found before {d.transitionName ?? 'the transition'}</span>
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
      {d.fieldValues.length > 0 && (
        <>
          <dt>Values at check time</dt>
          <dd>
            <ul className="rb-plain-list rb-stack-050">
              {d.fieldValues.map((f) => (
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

function DecisionBody({ d, evidence }: { d: DecisionView; evidence: boolean }) {
  return (
    <div className="rb-stack-100">
      <div className="rb-row">
        {d.cite && <span className="rb-chip">{citation(d.cite)}</span>}
        <span className="rb-meta">
          {d.cite ? d.cite.policy : 'Rulebook'}
          {d.transitionName ? ` · ${d.transitionName}` : ''}
        </span>
      </div>
      <p className="rb-p rb-reason">{d.reason}</p>
      {evidence && <Evidence d={d} />}
    </div>
  );
}

function CheckCard({ check }: { check: CheckView }) {
  const actor = check.decisions.find((d) => d.actor)?.actor;
  return (
    <article className="rb-card rb-decision" aria-labelledby="rb-last-decision">
      <div className="rb-card-head">
        <span className="rb-row">
          <Outcome result={check.result} />
          <span className="rb-meta" id="rb-last-decision">
            {dateTime(check.at)}
            {actor ? ` · moved by ${actor}` : ''}
          </span>
        </span>
      </div>
      <div className="rb-stack-200">
        {check.decisions.map((d) => (
          <DecisionBody key={d.id} d={d} evidence={check.decisions.length === 1 || d.result === 'block' || d.result === 'indeterminate'} />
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
              <div className="rb-row">
                <Outcome result={c.result} />
                <span className="rb-meta">{dateTime(c.at)}</span>
              </div>
              {c.decisions.map((d) => (
                <p key={d.id} className="rb-meta rb-history-line">
                  {d.cite ? `${d.cite.policy} ${citation(d.cite)}: ` : ''}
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
  const [requestError, setRequestError] = useState<string | null>(null);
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
        <SectionMessage
          appearance="error"
          title="Rulebook couldn't load this request"
          actions={[<SectionMessageAction key="retry" onClick={() => void load()}>Try again</SectionMessageAction>]}
        >
          <p className="rb-p">{error}</p>
        </SectionMessage>
      </div>
    );
  }
  if (!data) return <PanelSkeleton />;

  if (data.governedBy.length === 0 && !data.lastCheck) {
    return (
      <div className="rb-panel">
        <p className="rb-p rb-subtle">Not governed by any Rulebook policy</p>
        <p className="rb-meta rb-subtlest">No policy in force covers this request's project or type, so Rulebook doesn't check its transitions.</p>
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
      setRequestError(res.error);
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
          <CheckCard check={data.lastCheck} />
        ) : (
          <p className="rb-meta">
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
          ) : (
            <div className="rb-row">
              <Button appearance="primary" isLoading={busy} onClick={() => void request()}>
                {group ? `Request ${group} approval` : 'Request approval'}
              </Button>
              <span className="rb-meta">Adds a comment to {issueKey} naming the rule.</span>
            </div>
          )}
          {requestError && (
            <SectionMessage appearance="warning" title="Not requested">
              <p className="rb-p">{requestError}</p>
            </SectionMessage>
          )}
        </div>
      )}

      <History checks={data.history} />
    </div>
  );
}
