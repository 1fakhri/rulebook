import { useCallback, useEffect, useMemo, useState } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';
import { api, consentSafe } from '../api';
import { NeedsAccess } from '../components/NeedsAccess';
import { LinesSkeleton } from '../components/Skeleton';
import { STATUS_APPEARANCE, STATUS_LABEL, citeLabel, plural, ruleLine, shortDate } from '../format';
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
  if (p && p.latestVersion && p.latestVersion !== p.activeVersion && (s.rules.draft.length || s.rules.staged.length)) {
    const waiting = s.rules.draft.length + s.rules.staged.length;
    parts.push(p.activeVersion ? `v${p.latestVersion} draft: ${plural(waiting, 'rule')} to review` : `v${p.latestVersion} draft, not in force yet`);
  }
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
          <p style={{ margin: 0 }}>Rulebook reads the policy page this panel is opened from.</p>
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
        <SectionMessage
          appearance="error"
          title="Rulebook couldn't load this policy"
          actions={[<SectionMessageAction key="retry" onClick={() => void load()}>Try again</SectionMessageAction>]}
        >
          <p style={{ margin: 0 }}>{error}</p>
        </SectionMessage>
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

  const primary = !hasRules || (state.pageChanged && !state.draftPending)
    ? state.canEdit
      ? note?.kind === 'rovo-unavailable' && projectKey
        ? { label: 'Draft without Rovo', run: draftWithoutRovo, busy: 'fallback' as const }
        : { label: 'Turn into rules', run: turnIntoRules, busy: 'primary' as const }
      : null
    : state.draftPending
      ? { label: 'Preview impact', run: () => toEditor({ view: 'preview' }), busy: 'open' as const }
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
      </header>

      {hasRules ? (
        <ul className="rb-byline-rules" aria-label="Rules from this policy">
          {rules.slice(0, MAX_LINES).map((r) => (
            <li key={`${r.id}-${r.version}`} className="rb-byline-rule">
              <span className="rb-chip">{citeLabel(r)}</span>
              <span className="rb-byline-rule-text">{ruleLine(r)}</span>
              <span className="rb-lozenge-slot">
                <Lozenge appearance={STATUS_APPEARANCE[r.status]}>{STATUS_LABEL[r.status]}</Lozenge>
              </span>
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
        {state.coverage.text}
        {state.pageChanged && hasRules ? ` · Page changed since v${state.policy?.latestVersion} was drafted` : ''}
      </p>

      {note?.kind === 'rovo-opened' && (
        <SectionMessage appearance="information" title="Rovo is drafting in the chat">
          <p style={{ margin: 0 }}>When it's done, review the drafts in Rulebook. Nothing is enforced until you approve them.</p>
        </SectionMessage>
      )}
      {note?.kind === 'rovo-unavailable' && (
        <SectionMessage appearance="warning" title="Rovo unavailable: drafting without Rovo">
          <p style={{ margin: 0 }}>
            Rulebook can draft rules itself. Its reader is stricter: it maps sentences like "Refunds over $500 require Finance approval
            before Pay refund." and lists the rest for a human.
          </p>
        </SectionMessage>
      )}
      {note?.kind === 'drafted' && (
        <SectionMessage appearance="success" title="Drafted without Rovo">
          <p style={{ margin: 0 }}>{note.message}</p>
        </SectionMessage>
      )}
      {note?.kind === 'error' && (
        <SectionMessage appearance="error" title="That didn't work">
          <p style={{ margin: 0 }}>{note.message}</p>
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
