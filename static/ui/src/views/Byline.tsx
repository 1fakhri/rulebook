import { useCallback, useEffect, useMemo, useState } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import { api, consentSafe } from '../api';
import { LoadError } from '../components/LoadError';
import { NeedsAccess } from '../components/NeedsAccess';
import { PolicyQuote } from '../components/PolicyQuote';
import { RuleSentence } from '../components/RuleSentence';
import { LinesSkeleton } from '../components/Skeleton';
import { PUBLISHED_DIFFERS, STAGING_EXPIRED, StagingStatus } from '../components/StagingStatus';
import { STATUS_APPEARANCE, STATUS_LABEL, plural, shortDate } from '../format';
import { openEditor, openRovo, type Host } from '../host';
import { markDrafting } from '../prefs';
import type { PolicyState, RuleView } from '../types';

const MAX_LINES = 5;

type Note =
  | { kind: 'rovo-opened' }
  | { kind: 'rovo-unavailable' }
  | { kind: 'drafted'; message: string }
  | { kind: 'error'; message: string };

function metaLine(s: PolicyState): string {
  const p = s.policy;
  const parts: string[] = [];
  if (p?.activeVersion) parts.push(`v${p.activeVersion}`, `Active since ${shortDate(p.activeSince)}`);
  // A staged change says so on its own line (StagingStatus); a waiting draft is summarised here.
  if (s.staging?.state !== 'staged' && p && p.latestVersion && p.latestVersion !== p.activeVersion && (s.rules.draft.length || s.rules.staged.length)) {
    const waiting = s.rules.draft.length + s.rules.staged.length;
    parts.push(p.activeVersion ? `v${p.latestVersion} draft: ${plural(waiting, 'rule')} to review` : `v${p.latestVersion} draft, not in force yet`);
  }
  if (s.pageDraftDiffers) parts.push('Unpublished edit');
  if (p?.projectKey) parts.push(`Project ${p.projectKey}`);
  return parts.join(' · ');
}

export function Byline({ host }: { host: Host }) {
  const pageId = host.pageId;
  const [state, setState] = useState<PolicyState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState<'primary' | 'fallback' | 'open' | null>(null);
  const [needsAccess, setNeedsAccess] = useState(false);
  const safe = useMemo(() => consentSafe(() => setNeedsAccess(true)), []);

  const load = useCallback(async () => {
    if (!pageId) return;
    setError(null);
    setState(null);
    setNeedsAccess(false);
    const res = await safe(api.getPolicyState(pageId));
    if (res.ok) setState(res.data);
    else setError(res.error);
  }, [pageId, safe]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!pageId) {
    return (
      <div className="rb-byline">
        <SectionMessage appearance="information" title="Open a page to use Rulebook">
          <p className="rb-p">Rulebook reads the policy page this panel is opened from.</p>
        </SectionMessage>
      </div>
    );
  }
  if (needsAccess) {
    return (
      <div className="rb-byline">
        <NeedsAccess onRetry={() => void load()} />
      </div>
    );
  }
  if (error) {
    return (
      <div className="rb-byline">
        <LoadError error={error} what="this policy's rules" where="Confluence" onRetry={() => void load()} />
      </div>
    );
  }
  if (!state) {
    return (
      <div className="rb-byline">
        <LinesSkeleton lines={3} label="Loading the policy's rules" />
      </div>
    );
  }

  // Rules in force (and staged) when there are any; the waiting draft is summarised in the meta line.
  const inForce: RuleView[] = [...state.rules.active, ...state.rules.staged];
  const rules: RuleView[] = inForce.length ? inForce : state.rules.draft;
  const projectKey = state.policy?.projectKey;
  const hasRules = rules.length > 0;
  const toEditor = async (extra?: Record<string, string>) => {
    setBusy('open');
    try {
      await openEditor(host, pageId, extra);
    } catch {
      setNote({ kind: 'error', message: "Rulebook couldn't open the editor from here. Open it from the Apps menu." });
    }
    setBusy(null);
  };
  const turnIntoRules = async () => {
    if (!projectKey) return toEditor(); // pick the project first
    setBusy('primary');
    const opened = await openRovo(pageId, projectKey);
    setBusy(null);
    if (opened === 'opened') {
      markDrafting(pageId, state.policy?.latestVersion ?? 0);
      setNote({ kind: 'rovo-opened' });
    } else setNote({ kind: 'rovo-unavailable' });
  };
  const draftWithoutRovo = async () => {
    if (!projectKey) return;
    setBusy('fallback');
    const res = await safe(api.draftWithoutRovo(pageId, projectKey));
    setBusy(null);
    if (!res.ok) return setNote({ kind: 'error', message: res.error });
    setNote({ kind: 'drafted', message: res.data.message });
    const next = await safe(api.getPolicyState(pageId));
    if (next.ok) setState(next.data);
  };

  const drafts = state.rules.draft.length;
  const staged = state.staging?.state === 'staged' ? state.staging : null;
  const differs = staged?.publishedDiffers !== undefined;
  const expired = !!staged?.expired;
  const primary = staged
    ? (differs || expired) && state.canEdit
      ? { label: 'Preview again', run: () => toEditor({ view: 'preview' }), busy: 'open' as const }
      : null
    : !hasRules || (state.pageChanged && !state.draftPending)
    ? state.canEdit
      ? note?.kind === 'rovo-unavailable' && projectKey
        ? { label: 'Draft without Rovo', run: draftWithoutRovo, busy: 'fallback' as const }
        : { label: 'Turn into rules', run: turnIntoRules, busy: 'primary' as const }
      : null
    : state.draftPending || state.pageDraftDiffers
      ? { label: 'Preview impact', run: () => toEditor({ view: 'preview' }), busy: 'open' as const }
      : drafts > 0 && state.canEdit
        ? { label: `Review ${plural(drafts, 'draft rule')}`, run: () => toEditor(), busy: 'open' as const }
        : null;
  const meta = metaLine(state);

  return (
    <div className="rb-byline rb-stack-200">
      <header className="rb-stack-100">
        <Heading size="small" as="h1">
          {state.title}
        </Heading>
        {(meta || state.policy?.source === 'fallback') && (
          <div className="rb-row">
            {meta && <p className="rb-meta">{meta}</p>}
            {state.policy?.source === 'fallback' && <Lozenge>Drafted without Rovo</Lozenge>}
          </div>
        )}
        {state.staging && <StagingStatus staging={state.staging} />}
      </header>

      {expired && staged ? (
        <SectionMessage appearance="warning" title={`v${staged.version} won't go live`}>
          <p className="rb-p">{STAGING_EXPIRED}</p>
        </SectionMessage>
      ) : differs && staged && (
        <SectionMessage appearance="warning" title={`v${staged.version} didn't go live with page v${staged.publishedDiffers}`}>
          <p className="rb-p">{PUBLISHED_DIFFERS}</p>
        </SectionMessage>
      )}

      {hasRules ? (
        <ul className="rb-byline-rules" aria-label="Rules from this policy">
          {rules.slice(0, MAX_LINES).map((r) => (
            <li key={`${r.id}-${r.version}`} className="rb-byline-rule">
              <div className="rb-byline-rule-head">
                <PolicyQuote compact items={r.cites.map((c) => ({ key: c.sentenceId, n: c.n, text: c.text }))} label="Cited sentences" />
                <span className="rb-lozenge-slot">
                  <Lozenge appearance={STATUS_APPEARANCE[r.status]}>{STATUS_LABEL[r.status]}</Lozenge>
                </span>
              </div>
              <RuleSentence rule={r} />
            </li>
          ))}
          {rules.length > MAX_LINES && (
            <li className="rb-byline-rule">
              <span className="rb-meta">and {plural(rules.length - MAX_LINES, 'more rule')} in Rulebook</span>
            </li>
          )}
        </ul>
      ) : (
        <p className="rb-p">
          No rules yet: turn this policy into rules.{' '}
          <span className="rb-subtlest">Rovo drafts them sentence by sentence; nothing is enforced until you approve.</span>
        </p>
      )}

      <p className="rb-meta">
        {state.policy?.activeVersion && state.coverage.version && state.coverage.version !== state.policy.activeVersion ? `v${state.coverage.version} ${staged ? 'staged' : 'draft'}: ` : ''}
        {state.coverage.text}
        {state.pageChanged && hasRules && !staged ? ` · Page changed since v${state.policy?.latestVersion} was drafted` : ''}
      </p>

      {note?.kind === 'rovo-opened' && (
        <SectionMessage appearance="information" title="Rovo is drafting in the chat">
          <p className="rb-p">When it's done, review the drafts in Rulebook. Nothing is enforced until you approve them.</p>
        </SectionMessage>
      )}
      {note?.kind === 'rovo-unavailable' && (
        <SectionMessage appearance="warning" title="Rovo isn't available here">
          <p className="rb-p">
            Rulebook can draft the rules itself. Its reader is stricter: it maps sentences shaped like “Refunds over $500 require Finance
            approval before Pay refund” and lists the rest for a human.
          </p>
        </SectionMessage>
      )}
      {note?.kind === 'drafted' && (
        <SectionMessage appearance="success" title="Drafted without Rovo">
          <p className="rb-p">{note.message}</p>
        </SectionMessage>
      )}
      {note?.kind === 'error' && (
        <SectionMessage appearance="error" title="That didn't work">
          <p className="rb-p">{note.message}</p>
        </SectionMessage>
      )}

      <div className="rb-row">
        {primary && (
          <Button appearance="primary" isLoading={busy === primary.busy} onClick={() => void primary.run()}>
            {primary.label}
          </Button>
        )}
        <Button isLoading={busy === 'open' && primary?.busy !== 'open'} onClick={() => void toEditor()}>
          Open in Rulebook
        </Button>
      </div>
    </div>
  );
}
