import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import { Lozenge } from '../components/Lozenge';
import SectionMessage from '@atlaskit/section-message';
import { api, consentSafe } from '../api';
import { Wordmark } from '../components/Brand';
import { LoadError } from '../components/LoadError';
import { NeedsAccess } from '../components/NeedsAccess';
import { PolicyQuote } from '../components/PolicyQuote';
import { RuleSentence } from '../components/RuleSentence';
import { SentenceText } from '../components/SentenceQuote';
import { sentencesWithEdit } from '../draftDiff';
import { ruleSentence } from '../../../../src/domain/ruleWords';
import { LinesSkeleton } from '../components/Skeleton';
import { StoreWarming } from '../components/StoreWarming';
import { FirstLoadLatch, firstLoadWithBackoff, retryKindOf } from '../firstLoad';
import { StagingStatus } from '../components/StagingStatus';
import { STATUS_APPEARANCE, STATUS_LABEL, plural } from '../format';
import { UNPUBLISHED_EDIT_LINE, bylineMeta } from '../bylineCopy';
import { openEditor, openRovo, type Host } from '../host';
import { markDrafting } from '../prefs';
import { NO_ROVO_NOTE, turnIntoRulesFlow } from '../rovoFallback';
import { bylineWatches, newWatchBudget, perStaging, stagingKey, watchStaging, type WatchBudget } from '../stagingWatch';
import type { PolicyState, RuleView } from '../types';

const MAX_LINES = 5;

/** The popup header's compact wordmark (brand layer), in every state. */
const brand = (
  <div className="rb-byline-brand">
    <Wordmark compact />
  </div>
);

type Note =
  | { kind: 'rovo-opened' }
  | { kind: 'rovo-unavailable' }
  /** noRovo: drafted at once because Rovo isn't on this site (the quiet note, post-submit fix A1). */
  | { kind: 'drafted'; message: string; noRovo?: boolean }
  | { kind: 'error'; message: string };

export function Byline({ host }: { host: Host }) {
  const pageId = host.pageId;
  const [state, setState] = useState<PolicyState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState<'primary' | 'fallback' | 'open' | null>(null);
  const [needsAccess, setNeedsAccess] = useState(false);
  const safe = useMemo(() => consentSafe(() => setNeedsAccess(true)), []);
  /** The first load waits for a brand-new database (Task 16n): the calm "Setting up" state instead of the skeleton. */
  const [warming, setWarming] = useState(false);

  /** Only the popup's first load retries by itself, with backoff for about a minute (firstLoad.ts); "Try again" doesn't. */
  const [latch] = useState(() => new FirstLoadLatch());
  const load = useCallback(async (signal?: AbortSignal) => {
    if (!pageId) return;
    setError(null);
    setState(null);
    setNeedsAccess(false);
    setWarming(false);
    const once = () => safe(api.getPolicyState(pageId));
    const first = latch.take();
    const res = first ? await firstLoadWithBackoff(once, retryKindOf, { signal, onWaiting: (kind) => setWarming(kind === 'warming') }) : await once();
    // unmounted mid-wait: the cleanup already gave the latch back
    if (signal?.aborted) return;
    if (first) latch.settle();
    setWarming(false);
    if (res.ok) setState(res.data);
    else setError(res.error);
  }, [pageId, safe, latch]);

  useEffect(() => {
    const stop = new AbortController();
    void load(stop.signal);
    return () => {
      stop.abort();
      latch.release(); // synchronously: a remount's load is the first again (fix round 1, minor 1)
    };
  }, [load, latch]);

  // While a change is staged (judge fix 8), for a caller who can edit the page (security S4): the cheap status poll
  // (10 s, then 30 s; paused while the tab is hidden; stagingWatch.ts); when the staging changes (published: Active; or
  // other text), one quiet reload, retried once if it fails, so "Staged" moves to "Active" without a reload.
  // After the flip it watches on while the flag pass runs (task 16p), on the same budget as the staged watch.
  const staging = state?.staging ?? null;
  const watchKey = bylineWatches(state) ? stagingKey(staging) : '';
  const budget = useRef<{ id: string; value: WatchBudget } | null>(null);
  useEffect(() => {
    if (!pageId || !bylineWatches(state) || !staging) return;
    budget.current = perStaging(budget.current, staging, () => newWatchBudget());
    return watchStaging(
      staging,
      async () => {
        const res = await safe(api.getDraftStatus(pageId));
        return res.ok ? res.data.staging : undefined;
      },
      async () => {
        const res = await safe(api.getPolicyState(pageId));
        if (res.ok) setState(res.data);
        return res.ok;
      },
      undefined,
      budget.current.value,
    );
    // restart only when the watched staging itself changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId, watchKey]);

  if (!pageId) {
    return (
      <div className="rb-byline rb-stack-200">
        {brand}
        <SectionMessage appearance="information" title="Open a page to use Rulebook">
          <p className="rb-p">Rulebook reads the policy page this panel is opened from.</p>
        </SectionMessage>
      </div>
    );
  }
  // the header stays in every state (UI gate 2 C-m); the page title isn't known until the state loads
  const shellHeader = (
    <header className="rb-stack-100">
      {brand}
      <Heading size="small" as="h1">
        This page's policy rules
      </Heading>
    </header>
  );
  if (needsAccess) {
    return (
      <div className="rb-byline rb-stack-200">
        {shellHeader}
        <NeedsAccess onRetry={() => void load()} />
      </div>
    );
  }
  if (error) {
    return (
      <div className="rb-byline rb-stack-200">
        {shellHeader}
        <LoadError error={error} what="this policy's rules" where="Confluence" onRetry={() => void load()} />
      </div>
    );
  }
  if (warming) {
    return (
      <div className="rb-byline rb-stack-200">
        {shellHeader}
        <StoreWarming compact />
      </div>
    );
  }
  if (!state) {
    return (
      <div className="rb-byline rb-stack-200">
        {brand}
        <LinesSkeleton lines={3} label="Loading the policy's rules" />
      </div>
    );
  }

  // Rules in force (and staged) when there are any; the waiting draft is summarised in the meta line. A staged rule
  // worded exactly like one in force adds nothing, so only the staged rules that change something are listed.
  const activeWords = new Set(state.rules.active.map((r) => ruleSentence(r)));
  const inForce: RuleView[] = [...state.rules.active, ...state.rules.staged.filter((r) => !activeWords.has(ruleSentence(r)))];
  // quotes show a waiting edit as an edit (UI gate 2 C-M6)
  const quoted = sentencesWithEdit(state);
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
    setNote(null);
    // no Rovo on this site: the no-Rovo draft runs at once (post-submit fix A1); a real bridge error keeps the warning
    const out = await turnIntoRulesFlow(
      () => openRovo(pageId, projectKey, state.title),
      () => safe(api.draftWithoutRovo(pageId, projectKey)),
    );
    setBusy(null);
    if (out.kind === 'opened') {
      markDrafting(pageId, state.policy?.latestVersion ?? 0);
      setNote({ kind: 'rovo-opened' });
    } else if (out.kind === 'rovo-error') setNote({ kind: 'rovo-unavailable' });
    else if (out.kind === 'draft-failed') setNote({ kind: 'error', message: out.error });
    else {
      setNote({ kind: 'drafted', message: out.data.message, noRovo: true });
      const next = await safe(api.getPolicyState(pageId));
      if (next.ok) setState(next.data);
    }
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
      ? !projectKey
        // no project yet: the editor's project picker first, as in the editor (UI gate 2 C-m)
        ? { label: 'Pick a project in Rulebook', run: () => toEditor(), busy: 'open' as const }
        : note?.kind === 'rovo-unavailable'
          ? { label: 'Draft without Rovo', run: draftWithoutRovo, busy: 'fallback' as const }
          : { label: 'Turn into rules', run: turnIntoRules, busy: 'primary' as const }
      : null
    : state.draftPending || state.pageDraftDiffers
      ? { label: 'Preview impact', run: () => toEditor({ view: 'preview' }), busy: 'open' as const }
      : drafts > 0 && state.canEdit
        ? { label: `Review ${plural(drafts, 'draft rule')}`, run: () => toEditor(), busy: 'open' as const }
        : null;
  const meta = bylineMeta(state);
  const unpublishedEdit = !!state.pageDraftDiffers && !staged;
  // the list's status, said once on the status line; a row in another state (a staged change) says so under its rule
  const listStatus: RuleView['status'] | null = hasRules ? (state.rules.active.length ? 'active' : rules[0].status) : null;

  return (
    <div className="rb-byline rb-stack-200">
      <header className="rb-stack-100">
        {brand}
        <Heading size="small" as="h1">
          {state.title}
        </Heading>
        {(meta || listStatus || state.policy?.source === 'fallback') && (
          <div className="rb-row rb-row--tight rb-status-line">
            {listStatus && <Lozenge appearance={STATUS_APPEARANCE[listStatus]}>{STATUS_LABEL[listStatus]}</Lozenge>}
            {meta && <p className="rb-meta">{meta}</p>}
            {state.policy?.source === 'fallback' && <Lozenge>Drafted without Rovo</Lozenge>}
          </div>
        )}
        {state.staging && <StagingStatus staging={state.staging} />}
      </header>

      {/* expired or differs: the lozenge line says why and "Preview again" is the primary (UI gate 2 C-M5: said once) */}

      {hasRules ? (
        <ul className="rb-byline-rules" aria-label="Rules from this policy">
          {rules.slice(0, MAX_LINES).map((r) => (
            <li key={`${r.id}-${r.version}`} className="rb-byline-rule">
              <PolicyQuote
                compact
                items={r.cites.map((c) => {
                  const now = c.n !== null ? quoted[c.n - 1] : undefined;
                  return { key: c.sentenceId, n: c.n, text: now && r.status !== 'active' ? <SentenceText sentence={now} /> : c.text };
                })}
                label="Cited sentences"
              />
              <RuleSentence rule={r} />
              {r.status !== listStatus && <p className="rb-meta">{`${STATUS_LABEL[r.status]} in v${r.version}`}</p>}
            </li>
          ))}
          {rules.length > MAX_LINES && (
            <li className="rb-byline-rule">
              <span className="rb-meta">and {plural(rules.length - MAX_LINES, 'more rule')} in Rulebook</span>
            </li>
          )}
        </ul>
      ) : (
        <p className="rb-p">No rules yet: turn this policy into rules.</p>
      )}

      <p className="rb-meta">
        {state.policy?.activeVersion && state.coverage.version && state.coverage.version !== state.policy.activeVersion ? `v${state.coverage.version}: ` : ''}
        {state.coverage.text}
        {state.pageChanged && hasRules && !staged ? ` · Page edited since v${state.policy?.latestVersion} was drafted` : ''}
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
        <SectionMessage appearance={note.noRovo ? 'information' : 'success'} title="Drafted without Rovo">
          <p className="rb-p">{note.noRovo ? `${NO_ROVO_NOTE} ${note.message}` : note.message}</p>
        </SectionMessage>
      )}
      {note?.kind === 'error' && (
        <SectionMessage appearance="error" title="That didn't work">
          <p className="rb-p">{note.message}</p>
        </SectionMessage>
      )}

      {/* the edit is said apart from what is in force, next to the action that previews it (post-submit fix A3) */}
      {unpublishedEdit && <p className="rb-p">{UNPUBLISHED_EDIT_LINE}</p>}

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
