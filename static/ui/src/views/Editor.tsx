import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Button from '@atlaskit/button/new';
import { AutoDismissFlag, FlagGroup } from '@atlaskit/flag';
import Heading from '@atlaskit/heading';
import StatusSuccessIcon from '@atlaskit/icon/core/status-success';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';
import { token } from '@atlaskit/tokens';
import { api, consentSafe } from '../api';
import { NeedsAccess } from '../components/NeedsAccess';
import { CoachMark } from '../components/CoachMark';
import { NeedsHuman } from '../components/NeedsHuman';
import { ProjectPicker } from '../components/ProjectPicker';
import { RuleCard } from '../components/RuleCard';
import { SentenceQuote } from '../components/SentenceQuote';
import { CardSkeleton, SkeletonLine } from '../components/Skeleton';
import { plural, shortDate } from '../format';
import { openPage, openRovo, setEditorView, type Host } from '../host';
import {
  DRAFTING_TTL_MS, clearDrafting, coachDismissed, dismissCoach, draftingActive, markDrafting, readDrafting, type DraftingMarker,
} from '../prefs';
import type { Catalogs, FieldError, PolicyState, Result, RulePatch, RuleView, SentenceView } from '../types';

const POLL_MS = 5000;

type FlagItem = { id: number; title: string; description: string };

function useMediaQuery(query: string): boolean {
  const get = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false);
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    if (!window.matchMedia) return;
    const m = window.matchMedia(query);
    const on = () => setMatches(m.matches);
    m.addEventListener('change', on);
    on();
    return () => m.removeEventListener('change', on);
  }, [query]);
  return matches;
}

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Problems a stored draft has against today's catalogs: "couldn't map" before anyone approves it. */
function mappingProblems(rule: RuleView, cat: Catalogs | null, projectKey?: string): FieldError[] {
  if (!cat) return [];
  const out: FieldError[] = [];
  const where = projectKey ? `project ${projectKey}` : 'this project';
  (['conditions', 'exceptions'] as const).forEach((kind) =>
    rule[kind].forEach((c, i) => {
      if (!cat.fields.some((f) => f.id === c.fieldId)) {
        out.push({ path: `${kind}.${i}.fieldId`, message: `Couldn't map: the ${c.fieldName} field is missing in ${where}. Pick another field.` });
      }
    }),
  );
  if (!cat.transitions.some((t) => t.id === rule.scope.transitionId)) {
    out.push({ path: 'scope.transitionId', message: `Couldn't map: ${rule.scope.transitionName} isn't in ${where}'s workflow any more.` });
  }
  if (!cat.groups.some((g) => g.toLowerCase() === rule.requirement.group.toLowerCase())) {
    out.push({ path: 'requirement.group', message: `Couldn't map: ${rule.requirement.group} isn't a Jira group.` });
  }
  return out;
}

/** Current-page sentence ids a rule points at. */
const ruleSentenceIds = (rule: RuleView, sentences: SentenceView[]) =>
  rule.cites.map((c) => (c.n !== null ? sentences[c.n - 1]?.id : undefined)).filter((id): id is string => !!id);

function versionMeta(s: PolicyState): string {
  const p = s.policy;
  if (!p) return 'Not turned into rules yet';
  const parts: string[] = [];
  if (p.activeVersion) parts.push(`v${p.activeVersion} in force since ${shortDate(p.activeSince)}`);
  if (p.latestVersion && p.latestVersion !== p.activeVersion) parts.push(`v${p.latestVersion} drafted ${shortDate(p.draftedAt)}`);
  if (p.projectKey) parts.push(`Project ${p.projectKey}`);
  return parts.join(' · ');
}

export function Editor({ host }: { host: Host }) {
  const pageId = host.pageId;
  const narrow = useMediaQuery('(max-width: 767px)');
  const [mode, setMode] = useState<'rules' | 'preview'>(host.viewParam === 'preview' ? 'preview' : 'rules');
  const [state, setState] = useState<PolicyState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [coach, setCoach] = useState(() => !coachDismissed());
  const [flags, setFlags] = useState<FlagItem[]>([]);
  const [project, setProject] = useState<string | null>(null);
  const [rovoNote, setRovoNote] = useState<'opened' | 'unavailable' | null>(null);
  const [busy, setBusy] = useState<'rovo' | 'fallback' | 'approve' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [drafting, setDrafting] = useState<DraftingMarker | null>(null);
  const [needsAccess, setNeedsAccess] = useState(false);
  const safe = useMemo(() => consentSafe(() => setNeedsAccess(true)), []);
  const cards = useRef(new Map<string, HTMLDivElement>());
  const flagId = useRef(0);

  const apply = useCallback(
    (s: PolicyState) => {
      setState(s);
      if (!pageId) return;
      const marker = readDrafting(pageId);
      if (draftingActive(marker, s.policy?.latestVersion ?? 0)) setDrafting(marker);
      else {
        if (marker) clearDrafting(pageId);
        setDrafting(null);
      }
    },
    [pageId],
  );

  const load = useCallback(
    async (quiet = false) => {
      if (!pageId) return;
      if (!quiet) {
        setError(null);
        setState(null);
        setNeedsAccess(false);
      }
      const res = await safe(api.getPolicyState(pageId));
      if (res.ok) apply(res.data);
      else if (!quiet) setError(res.error);
    },
    [pageId, apply, safe],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // While Rovo drafts: a cheap status poll (latest version only); one full load when a newer version lands.
  useEffect(() => {
    if (!drafting || !pageId) return;
    const t = window.setInterval(() => {
      if (Date.now() - drafting.at > DRAFTING_TTL_MS) {
        clearDrafting(pageId);
        setDrafting(null);
        return;
      }
      void safe(api.getDraftStatus(pageId)).then((res) => {
        if (res.ok && res.data.latestVersion > drafting.fromVersion) void load(true);
      });
    }, POLL_MS);
    return () => window.clearInterval(t);
  }, [drafting, pageId, load, safe]);

  const pushFlag = (title: string, description: string) => setFlags((f) => [{ id: ++flagId.current, title, description }, ...f]);

  const selectSentence = useCallback(
    (sentenceId: string) => {
      setSelected(sentenceId);
      if (!state) return;
      const all = [...state.rules.draft, ...state.rules.staged, ...state.rules.active];
      const rule = all.find((r) => ruleSentenceIds(r, state.sentences).includes(sentenceId) || r.sentenceIds.includes(sentenceId));
      const el = rule ? cards.current.get(`${rule.id}-${rule.version}`) : undefined;
      if (el) {
        el.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
        el.focus({ preventScroll: true });
      }
    },
    [state],
  );

  const showSentence = (sentenceId: string) => {
    if (!state) return;
    const current = state.sentences.find((s) => s.id === sentenceId)
      ?? state.sentences[(state.rules.draft.concat(state.rules.staged, state.rules.active).flatMap((r) => r.cites).find((c) => c.sentenceId === sentenceId)?.n ?? 0) - 1];
    const id = current?.id ?? sentenceId;
    setSelected(id);
    const el = document.querySelector<HTMLElement>(`[data-sentence-id="${CSS.escape(id)}"]`);
    if (el) {
      el.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
      el.focus({ preventScroll: true });
    }
  };

  const closeCoach = useCallback(() => {
    dismissCoach();
    setCoach(false);
  }, []);

  if (!pageId) {
    return (
      <main className="rb-editor">
        <div className="rb-editor-header">
          <p className="rb-eyebrow">Rulebook</p>
          <Heading size="large" as="h1">
            Rule editor
          </Heading>
        </div>
        <SectionMessage appearance="information" title="Open a policy page first">
          <p style={{ margin: 0 }}>
            The editor works on one Confluence policy page. On the page, open Rulebook from the byline and choose Open in Rulebook.
          </p>
        </SectionMessage>
      </main>
    );
  }

  if (needsAccess && !state) {
    return (
      <main className="rb-editor">
        <div className="rb-editor-header">
          <p className="rb-eyebrow">Rulebook</p>
          <Heading size="large" as="h1">
            Rule editor
          </Heading>
        </div>
        <NeedsAccess onRetry={() => void load()} />
      </main>
    );
  }

  if (error) {
    return (
      <main className="rb-editor">
        <div className="rb-editor-header">
          <p className="rb-eyebrow">Rulebook</p>
          <Heading size="large" as="h1">
            Rule editor
          </Heading>
        </div>
        <SectionMessage
          appearance="error"
          title="Rulebook couldn't load this policy"
          actions={[<SectionMessageAction key="retry" onClick={() => void load()}>Try again</SectionMessageAction>]}
        >
          <p style={{ margin: 0 }}>{error}</p>
        </SectionMessage>
      </main>
    );
  }

  if (!state) return <EditorSkeleton narrow={narrow} />;

  const s = state;
  const projectKey = s.policy?.projectKey;
  const chosenProject = projectKey ?? project;
  const editable = s.canEdit && !!s.catalogs;
  const drafts = s.rules.draft;
  const problemsOf = (r: RuleView) => (r.status === 'draft' ? mappingProblems(r, s.catalogs, projectKey) : []);
  const ready = drafts.filter((r) => problemsOf(r).length === 0);
  // Approvals go live at once when nothing is in force or the version in force is this one (they add to it).
  const firstVersion = s.policy?.activeVersion == null || s.policy.activeVersion === s.policy.latestVersion;
  const ruleCount = drafts.length + s.rules.staged.length + s.rules.active.length;
  const counts = new Map<string, number>();
  for (const r of [...drafts, ...s.rules.staged, ...s.rules.active]) {
    for (const id of new Set(ruleSentenceIds(r, s.sentences))) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const needsHumanFor = (sentence: SentenceView) => s.needsHuman.some((n) => n.startsWith(`"${sentence.text.slice(0, 60)}`));
  const highlightedRule = (r: RuleView) => selected !== null && (ruleSentenceIds(r, s.sentences).includes(selected) || r.sentenceIds.includes(selected));

  const replaceRule = (next: RuleView) =>
    setState((prev) =>
      prev
        ? { ...prev, rules: { ...prev.rules, draft: prev.rules.draft.map((r) => (r.id === next.id ? { ...next, cites: r.cites } : r)) } }
        : prev,
    );

  const onSave = (r: RuleView) => async (patch: RulePatch): Promise<Result<RuleView>> => {
    const res = await safe(api.updateRule(pageId, r.id, patch));
    if (res.ok) replaceRule(res.data);
    return res;
  };

  const approve = async (ids: string[]): Promise<Result<unknown>> => {
    if (!projectKey) return { ok: false, error: 'Link this policy to a project first.' };
    const res = await safe(api.approveRules(pageId, projectKey, ids));
    if (res.ok) {
      const n = res.data.staged;
      if (res.data.activatesOnPublish) {
        pushFlag(`${plural(n, 'rule')} staged`, `${s.title} v${s.policy?.latestVersion} goes live for ${projectKey} the next time this page is published.`);
      } else {
        pushFlag(`${plural(n, 'rule')} approved`, `${s.title} v${s.policy?.latestVersion} is now in force at ${projectKey}'s transitions.`);
      }
      await load(true);
    }
    return res;
  };
  const approveAll = async () => {
    setBusy('approve');
    setActionError(null);
    const res = await approve(ready.map((r) => r.id));
    setBusy(null);
    if (!res.ok) setActionError(res.error);
  };
  const remove = (r: RuleView) => async (): Promise<Result<unknown>> => {
    const res = await safe(api.removeRule(pageId, r.id));
    if (res.ok) await load(true);
    return res;
  };

  const turnIntoRules = async () => {
    if (!chosenProject) return;
    setBusy('rovo');
    setActionError(null);
    const opened = await openRovo(pageId, chosenProject);
    setBusy(null);
    if (opened === 'opened') {
      const fromVersion = s.policy?.latestVersion ?? 0;
      markDrafting(pageId, fromVersion);
      setRovoNote('opened');
      setDrafting({ at: Date.now(), fromVersion });
    } else setRovoNote('unavailable');
  };
  const draftWithoutRovo = async () => {
    if (!chosenProject) return;
    setBusy('fallback');
    setActionError(null);
    const res = await safe(api.draftWithoutRovo(pageId, chosenProject));
    setBusy(null);
    if (!res.ok) return setActionError(res.error);
    setRovoNote(null);
    pushFlag('Drafted without Rovo', res.data.message);
    await load(true);
  };
  const toMode = (m: 'rules' | 'preview') => {
    setMode(m);
    void setEditorView(pageId, m === 'preview' ? 'preview' : undefined);
  };

  const card = (r: RuleView) => (
    <RuleCard
      ref={(el) => {
        const k = `${r.id}-${r.version}`;
        if (el) {
          el.tabIndex = -1;
          cards.current.set(k, el);
        } else cards.current.delete(k);
      }}
      rule={r}
      catalogs={editable ? s.catalogs : null}
      highlighted={highlightedRule(r)}
      mappingProblems={problemsOf(r)}
      onCiteClick={showSentence}
      onSave={onSave(r)}
      onApprove={editable && r.status === 'draft' ? () => approve([r.id]) : undefined}
      onRemove={editable && r.status === 'draft' ? remove(r) : undefined}
    />
  );

  /** Narrow layout: each rule under the sentence it cites. */
  const paired = (r: RuleView) => {
    const ids = ruleSentenceIds(r, s.sentences);
    return (
      <li key={`${r.id}-${r.version}`} className="rb-pair">
        {ids.map((id) => {
          const sentence = s.sentences.find((x) => x.id === id)!;
          return (
            <SentenceQuote
              key={id}
              sentence={sentence}
              ruleCount={counts.get(id) ?? 0}
              needsHuman={false}
              selected={selected === id}
              onSelect={selectSentence}
            />
          );
        })}
        {card(r)}
      </li>
    );
  };

  const ruleGroup = (title: string, meta: string, list: RuleView[]) =>
    list.length > 0 && (
      <section className="rb-stack-100" aria-label={title}>
        <div className="rb-spread">
          <h2 className="rb-section-title">{title}</h2>
          <span className="rb-meta">{meta}</span>
        </div>
        <ul className="rb-cards">{list.map((r) => (narrow ? paired(r) : <li key={`${r.id}-${r.version}`}>{card(r)}</li>))}</ul>
      </section>
    );

  const sentenceList = (list: SentenceView[], withCoach: boolean) => (
    <ul className="rb-sentences" aria-label="Policy sentences">
      {list.map((sentence, i) => (
        <li key={sentence.id}>
          <SentenceQuote
            sentence={sentence}
            ruleCount={counts.get(sentence.id) ?? 0}
            needsHuman={needsHumanFor(sentence)}
            selected={selected === sentence.id}
            onSelect={selectSentence}
          >
            {withCoach && i === 0 && coach && ruleCount > 0 && <CoachMark onDismiss={closeCoach} />}
          </SentenceQuote>
        </li>
      ))}
      {s.removedSentences.map((r) => (
        <li key={`removed-${r.id}`}>
          <div className="rb-quote">
            <div className="rb-sentence rb-sentence--static">
              <span className="rb-chip" aria-hidden="true">
                §–
              </span>
              <span className="rb-sentence-body">
                <del className="rb-del">
                  <span className="rb-visually-hidden">removed: </span>
                  {r.text}
                </del>
                <span className="rb-sentence-note">Removed from the page since the draft</span>
              </span>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );

  // The primary action, sticky while the drafts it approves are on screen.
  const approveBar = editable && drafts.length > 0 && (
    <div className="rb-approve-bar">
      <p className="rb-meta">
        {drafts.length - ready.length === 1 ? '1 rule needs a fix first. ' : ''}
        {drafts.length - ready.length > 1 ? `${drafts.length - ready.length} rules need a fix first. ` : ''}
        {firstVersion ? `Approved rules go live at once for ${projectKey}.` : 'Approved rules go live when the page is published.'}
      </p>
      <Button appearance="primary" isDisabled={ready.length === 0} isLoading={busy === 'approve'} onClick={() => void approveAll()}>
        {`Approve ${plural(ready.length, 'rule')}`}
      </Button>
    </div>
  );

  // ---- right pane content
  let main: ReactNode;
  if (mode === 'preview') {
    main = (
      <SectionMessage
        appearance="information"
        title="Impact preview arrives with the next step"
        actions={[<SectionMessageAction key="back" onClick={() => toMode('rules')}>Review the draft rules</SectionMessageAction>]}
      >
        <p style={{ margin: 0 }}>
          The preview will replay recent requests against the draft and show which would have been blocked. It isn't built yet, so there
          are no numbers to show. The sentence changes on the left are real.
        </p>
      </SectionMessage>
    );
  } else if (drafting && ruleCount === 0) {
    main = (
      <section className="rb-stack-200" aria-live="polite">
        <div role="status">
          <Heading size="small" as="h2">
            Rovo is reading your policy…
          </Heading>
          <p className="rb-meta" style={{ marginTop: 'var(--ds-space-050)' }}>
            Drafts appear here as soon as Rovo saves them. Nothing is enforced until you approve.
          </p>
        </div>
        <ul className="rb-cards">
          {s.sentences.slice(0, 6).map((x) => (
            <li key={x.id}>
              <CardSkeleton chip={`§${x.n}`} label={`Reading sentence ${x.n}`} />
            </li>
          ))}
        </ul>
      </section>
    );
  } else if (ruleCount === 0) {
    main = (
      <section className="rb-empty rb-stack-200" aria-labelledby="rb-empty-title">
        <Heading size="small" as="h2" id="rb-empty-title">
          No rules yet
        </Heading>
        {s.canEdit ? (
          <>
            <p className="rb-p">
              Turn this policy into rules. Rovo reads it sentence by sentence and drafts a rule for each requirement Jira can check. You
              review each one here; nothing is enforced until you approve.
            </p>
            {!projectKey && <ProjectPicker value={project} onChange={setProject} />}
            <div className="rb-row">
              {rovoNote === 'unavailable' ? (
                <Button appearance="primary" isDisabled={!chosenProject} isLoading={busy === 'fallback'} onClick={() => void draftWithoutRovo()}>
                  Draft without Rovo
                </Button>
              ) : (
                <>
                  <Button appearance="primary" isDisabled={!chosenProject} isLoading={busy === 'rovo'} onClick={() => void turnIntoRules()}>
                    Turn into rules
                  </Button>
                  <Button appearance="subtle" isDisabled={!chosenProject} isLoading={busy === 'fallback'} onClick={() => void draftWithoutRovo()}>
                    Draft without Rovo
                  </Button>
                </>
              )}
            </div>
          </>
        ) : (
          <p className="rb-p">
            Someone who can edit this page and administer its Jira project can turn it into rules.
          </p>
        )}
      </section>
    );
  } else {
    main = (
      <div className="rb-stack-300">
        {drafts.length > 0 && (
          <div>
            {ruleGroup(`Draft v${s.policy?.latestVersion}`, `${plural(drafts.length, 'rule')} to review`, drafts)}
            {approveBar}
          </div>
        )}
        {ruleGroup('Staged', 'Goes live when the page is published', s.rules.staged)}
        {ruleGroup(
          `In force${s.policy?.activeVersion ? ` · v${s.policy.activeVersion}` : ''}`,
          s.policy?.activeSince ? `Since ${shortDate(s.policy.activeSince)}` : '',
          s.rules.active,
        )}
        {narrow && (
          <section className="rb-stack-100" aria-label="Other sentences">
            <h2 className="rb-section-title">Other sentences on the page</h2>
            {sentenceList(s.sentences.filter((x) => !counts.has(x.id)), false)}
          </section>
        )}
      </div>
    );
  }

  return (
    <main className="rb-editor">
      <header className="rb-editor-header rb-spread" style={{ alignItems: 'flex-start' }}>
        <div className="rb-stack-100">
          <p className="rb-eyebrow">Rulebook · Policy rules</p>
          <Heading size="large" as="h1">
            {s.title}
          </Heading>
          <div className="rb-row">
            <p className="rb-meta">{versionMeta(s)}</p>
            {s.policy?.source === 'fallback' && <Lozenge>Drafted without Rovo</Lozenge>}
          </div>
          <p className="rb-meta">{s.coverage.text}</p>
        </div>
        <Button appearance="subtle" onClick={() => void openPage(pageId)}>
          View page
        </Button>
      </header>

      <div className="rb-panes">
        {!narrow && (
          <aside className="rb-pane-left" aria-label="Policy text">
            <h2 className="rb-section-title">Policy text · page v{s.pageVersion}</h2>
            {sentenceList(s.sentences, true)}
          </aside>
        )}
        <div className="rb-pane-right rb-stack-200">
          {needsAccess && <NeedsAccess onRetry={() => void load()} />}
          {!s.canEdit && ruleCount > 0 && (
            <SectionMessage appearance="information" title="View only">
              <p style={{ margin: 0 }}>
                To change or approve these rules you need edit access to this page{projectKey ? ` and admin rights on project ${projectKey}` : ''}.
              </p>
            </SectionMessage>
          )}
          {s.pageChanged && ruleCount > 0 && mode === 'rules' && (
            <SectionMessage
              appearance="information"
              title={`The page changed since v${s.policy?.latestVersion} was drafted`}
              actions={s.canEdit ? [<SectionMessageAction key="redraft" onClick={() => void turnIntoRules()}>Turn into rules again</SectionMessageAction>] : undefined}
            >
              <p style={{ margin: 0 }}>Changed sentences are marked on the left. The rules below still follow the drafted text.</p>
            </SectionMessage>
          )}
          {rovoNote === 'unavailable' && (
            <SectionMessage
              appearance="warning"
              title="Rovo unavailable: drafting without Rovo"
              actions={ruleCount === 0 ? undefined : [
                <SectionMessageAction key="draft" onClick={() => void draftWithoutRovo()}>
                  {busy === 'fallback' ? 'Drafting…' : 'Draft without Rovo'}
                </SectionMessageAction>,
              ]}
            >
              <p style={{ margin: 0 }}>
                Rulebook can draft rules itself. Its reader is stricter: it maps sentences like "Refunds over $500 require Finance approval
                before Pay refund." and lists the rest for a human.
              </p>
            </SectionMessage>
          )}
          {drafting && ruleCount > 0 && mode === 'rules' && (
            <SectionMessage appearance="information" title={`Rovo is drafting v${drafting.fromVersion + 1} in the chat`}>
              <p style={{ margin: 0 }}>The new drafts appear here when Rovo saves them. The rules below stay as they are until then.</p>
            </SectionMessage>
          )}
          {actionError && (
            <SectionMessage appearance="error" title="That didn't work">
              <p style={{ margin: 0 }}>{actionError}</p>
            </SectionMessage>
          )}
          {mode === 'rules' && <NeedsHuman items={s.needsHuman} onEditPage={s.canEdit ? () => void openPage(pageId, true) : undefined} />}
          {main}
          {narrow && ruleCount === 0 && (
            <section className="rb-stack-100" aria-label="Policy text">
              <h2 className="rb-section-title">Policy text · page v{s.pageVersion}</h2>
              {sentenceList(s.sentences, false)}
            </section>
          )}
        </div>
      </div>

      <FlagGroup onDismissed={(id) => setFlags((f) => f.filter((x) => x.id !== id))}>
        {flags.map((f) => (
          <AutoDismissFlag
            key={f.id}
            id={f.id}
            icon={<StatusSuccessIcon label="Success" color={token('color.icon.success')} />}
            title={f.title}
            description={f.description}
          />
        ))}
      </FlagGroup>
    </main>
  );
}

function EditorSkeleton({ narrow }: { narrow: boolean }) {
  return (
    <main className="rb-editor" aria-busy="true">
      <div className="rb-editor-header rb-stack-100" role="status" aria-label="Loading the policy">
        <SkeletonLine width={120} height={12} subtle />
        <SkeletonLine width={320} height={28} />
        <SkeletonLine width={260} height={12} subtle />
      </div>
      <div className="rb-panes">
        {!narrow && (
          <div className="rb-pane-left rb-stack-200">
            {[92, 78, 88, 64, 82].map((w, i) => (
              <div key={i} className="rb-quote rb-stack-100" style={{ padding: 'var(--ds-space-075) var(--ds-space-100)' }}>
                <SkeletonLine width={`${w}%`} height={14} />
                <SkeletonLine width={`${w - 30}%`} height={14} subtle />
              </div>
            ))}
          </div>
        )}
        <ul className="rb-cards">
          {[0, 1, 2].map((i) => (
            <li key={i}>
              <CardSkeleton />
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
