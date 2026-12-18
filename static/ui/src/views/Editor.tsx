import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Button from '@atlaskit/button/new';
import { AutoDismissFlag, FlagGroup } from '@atlaskit/flag';
import Heading from '@atlaskit/heading';
import StatusSuccessIcon from '@atlaskit/icon/core/status-success';
import PageIcon from '@atlaskit/icon/core/page';
import { Lozenge } from '../components/Lozenge';
import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';
import { token } from '@atlaskit/tokens';
import { api, consentSafe } from '../api';
import { ProductHeader } from '../components/Brand';
import { NeedsAccess } from '../components/NeedsAccess';
import { CoachMark } from '../components/CoachMark';
import { NeedsHuman } from '../components/NeedsHuman';
import { ProjectPicker } from '../components/ProjectPicker';
import { RuleCard } from '../components/RuleCard';
import { LoadError } from '../components/LoadError';
import { PolicyQuote, QuoteChip, type QuoteItem } from '../components/PolicyQuote';
import { ruleSentence } from '../../../../src/domain/ruleWords';
import { sentenceItem } from '../components/SentenceQuote';
import { CardSkeleton, SkeletonLine } from '../components/Skeleton';
import { StoreWarming } from '../components/StoreWarming';
import { FirstLoadLatch, firstLoadWithBackoff, retryKindOf } from '../firstLoad';
import { StagingStatus } from '../components/StagingStatus';
import { Enforcement } from '../components/Enforcement';
import { enforcementSummary, runsText } from '../enforcementCopy';
import { Preview } from './Preview';
import { plural, shortDate } from '../format';
import { editorLink, openPage, openRovo, setEditorView, type Host } from '../host';
import { NO_ROVO_NOTE, turnIntoRulesFlow } from '../rovoFallback';
import { HAND_OFF_ACTION, copyText, handOffText, handsOffApproval } from '../handOff';
import TextField from '@atlaskit/textfield';
import {
  DRAFTING_TTL_MS, clearDrafting, coachDismissed, dismissCoach, draftingActive, markDrafting, readDrafting, type DraftingMarker,
} from '../prefs';
import type { Catalogs, EnforcementView, FieldError, PolicyState, Result, RulePatch, RuleView, SentenceView, StageResult } from '../types';
import { policyTextTitle, sentencesWithEdit, type QuotedSentence } from '../draftDiff';
import { useMediaQuery } from '../useMediaQuery';
import { stagedFlag, stagedMessage } from '../stageCopy';
import { coverageLead, versionMeta } from '../editorCopy';

// A staged change is watched STAGED_WATCH_MS for its publish (the page event can take a few minutes to arrive). Polls
// slow down after the first 2 minutes (pollSchedule.ts): they share the browse limiter with page loads.
import { POLL_MS, STAGED_WATCH_MS, pollDue } from '../pollSchedule';
import { perStaging, stagingKey as watchedKey, watchable } from '../stagingWatch';

type FlagItem = { id: number; title: string; description: string };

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

/**
 * The status line under the title: "v1 in force since Nov 24 · v2 drafted Dec 12, live on the next publish once
 * approved · Project RFS". When drafts wait for approval it says when approved rules go live: that fact was the approve
 * bar's caption (taste-1 ruling 2: a caption that is the only place of a fact becomes the status line's text).
 */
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
  /** The one-click no-Rovo draft's result message (Rovo isn't on this site: post-submit fix A1). */
  const [noRovoDrafted, setNoRovoDrafted] = useState<string | null>(null);
  const [busy, setBusy] = useState<'rovo' | 'fallback' | 'approve' | null>(null);
  /** The hand-off link couldn't be copied (no clipboard in this frame): it is shown to copy by hand. */
  const [copyFailed, setCopyFailed] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [drafting, setDrafting] = useState<DraftingMarker | null>(null);
  const [needsAccess, setNeedsAccess] = useState(false);
  /** The in-force rules, folded to one line while a draft or staged version is shown (taste-1 ruling 1). */
  const [showInForce, setShowInForce] = useState(false);
  const safe = useMemo(() => consentSafe(() => setNeedsAccess(true)), []);
  /** Draft cards holding an edit that failed: neither counted nor approved by "Approve N rules". */
  const [invalidIds, setInvalidIds] = useState<Set<string>>(() => new Set());
  const markInvalid = useCallback((id: string, bad: boolean) => {
    setInvalidIds((prev) => {
      if (prev.has(id) === bad) return prev;
      const next = new Set(prev);
      if (bad) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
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

  /** The first load waits for a brand-new database (Task 16n): the calm "Setting up" state instead of the skeleton. */
  const [warming, setWarming] = useState(false);
  /** Only the page's first load retries by itself, with backoff for about a minute (firstLoad.ts); reloads don't. */
  const [latch] = useState(() => new FirstLoadLatch());
  const load = useCallback(
    async (quiet = false, signal?: AbortSignal) => {
      if (!pageId) return;
      if (!quiet) {
        setError(null);
        setState(null);
        setNeedsAccess(false);
        setWarming(false);
      }
      const once = () => safe(api.getPolicyState(pageId));
      const first = !quiet && latch.take();
      const res = first ? await firstLoadWithBackoff(once, retryKindOf, { signal, onWaiting: (kind) => setWarming(kind === 'warming') }) : await once();
      // unmounted mid-wait: the cleanup already gave the latch back
      if (signal?.aborted) return;
      if (first) latch.settle();
      if (first) setWarming(false);
      if (res.ok) apply(res.data);
      else if (!quiet) setError(res.error);
    },
    [pageId, apply, safe, latch],
  );

  useEffect(() => {
    const stop = new AbortController();
    void load(false, stop.signal);
    return () => {
      stop.abort();
      latch.release(); // synchronously: a remount's load is the first again (fix round 1, minor 1)
    };
  }, [load, latch]);

  // While Rovo drafts: a cheap status poll (latest version only); one full load when a newer version lands.
  useEffect(() => {
    if (!drafting || !pageId) return;
    let tick = 0;
    const t = window.setInterval(() => {
      if (Date.now() - drafting.at > DRAFTING_TTL_MS) {
        clearDrafting(pageId);
        setDrafting(null);
        return;
      }
      if (!pollDue(++tick, Date.now() - drafting.at)) return;
      void safe(api.getDraftStatus(pageId)).then((res) => {
        if (res.ok && res.data.latestVersion > drafting.fromVersion) void load(true);
      });
    }, POLL_MS);
    return () => window.clearInterval(t);
  }, [drafting, pageId, load, safe]);

  // While a change is staged, and after it goes live while its flag pass runs (task 16p): the cheap status poll; one
  // quiet reload when it goes live, the publish differs, or the flag count is final. One watch per staging (version
  // and stagedAt: numbers are reused): the reload restarts this effect, but the schedule and the STAGED_WATCH_MS budget
  // run on from when the watch began. Only for a caller who can edit the page (security S4), and never while the tab
  // is hidden (review fix S7).
  const staging = state?.staging ?? null;
  const stagingKey = watchedKey(staging);
  const canWatch = !!state?.canEdit;
  const watchFrom = useRef<{ id: string; value: number } | null>(null);
  useEffect(() => {
    if (!pageId || !canWatch || !watchable(staging)) return;
    watchFrom.current = perStaging(watchFrom.current, staging, () => Date.now());
    const since = watchFrom.current.value;
    let tick = Math.floor((Date.now() - since) / POLL_MS);
    const t = window.setInterval(() => {
      if (Date.now() - since > STAGED_WATCH_MS) return window.clearInterval(t);
      if (!pollDue(++tick, Date.now() - since) || document.hidden) return;
      void safe(api.getDraftStatus(pageId)).then((res) => {
        const next = res.ok ? res.data.staging : undefined;
        if (next === undefined) return;
        if (watchedKey(next) !== stagingKey) void load(true);
      });
    }, POLL_MS);
    return () => window.clearInterval(t);
    // restart only when the staging itself changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId, stagingKey, canWatch]);

  // One Flag at a time: a new one replaces the last (UI gate 2 C-M4: never "Unstaged v2" over "Staged v2").
  const pushFlag = (title: string, description: string) => setFlags([{ id: ++flagId.current, title, description }]);
  // A staged change that can no longer go live dismisses its success Flag (the warning says what to do).
  useEffect(() => {
    if (staging?.state === 'staged' && (staging.expired || staging.publishedDiffers !== undefined)) setFlags([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stagingKey, staging?.expired]);
  /** Whether Jira runs the check on the rules just approved (UI gate 2 J-B1). */
  const [enforcement, setEnforcement] = useState<EnforcementView[] | null>(null);

  const selectSentence = useCallback(
    (sentenceId: string) => {
      setSelected(sentenceId);
      if (!state) return;
      const all = [...state.rules.draft, ...state.rules.staged, ...state.rules.active];
      const rule = all.find((r) => ruleSentenceIds(r, state.sentences).includes(sentenceId) || r.sentenceIds.includes(sentenceId));
      if (!rule) return;
      const go = () => {
        const el = cards.current.get(`${rule.id}-${rule.version}`);
        if (el) {
          el.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
          el.focus({ preventScroll: true });
        }
      };
      // a rule only in the folded in-force line: unfold it, then go to its card once it renders
      if (!cards.current.has(`${rule.id}-${rule.version}`) && rule.status === 'active') {
        setShowInForce(true);
        window.setTimeout(go, 0);
      } else go();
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
      <EditorShell>
        <SectionMessage appearance="information" title="Open a policy page first">
          <p className="rb-p">The editor works on one Confluence policy page. On the page, open Rulebook from the byline and choose Open in Rulebook.</p>
        </SectionMessage>
      </EditorShell>
    );
  }

  if (needsAccess && !state) {
    return (
      <EditorShell>
        <NeedsAccess onRetry={() => void load()} />
      </EditorShell>
    );
  }

  if (error) {
    return (
      <EditorShell>
        <LoadError error={error} what="this policy" where="Confluence" onRetry={() => void load()} />
      </EditorShell>
    );
  }

  if (warming && !state) {
    return (
      <EditorShell>
        <StoreWarming />
      </EditorShell>
    );
  }

  if (!state) return <EditorSkeleton narrow={narrow} />;

  const s = state;
  // the quote shows a waiting edit as an edit (UI gate 2 C-M6), never the old text beside a changed rule
  const quoted = sentencesWithEdit(s);
  const projectKey = s.policy?.projectKey;
  const chosenProject = projectKey ?? project;
  const editable = s.canEdit && !!s.catalogs;
  const drafts = s.rules.draft;
  const problemsOf = (r: RuleView) => (r.status === 'draft' ? mappingProblems(r, s.catalogs, projectKey) : []);
  const ready = drafts.filter((r) => problemsOf(r).length === 0 && !invalidIds.has(r.id));
  // Approvals go live at once when nothing is in force or the version in force is this one (they add to it).
  const firstVersion = s.policy?.activeVersion == null || s.policy.activeVersion === s.policy.latestVersion;
  const ruleCount = drafts.length + s.rules.staged.length + s.rules.active.length;
  // Sentence counts follow the version being shown (the waiting draft, else the version in force), like the coverage line.
  const shownVersion = s.coverage.version;
  const shownRules = [...drafts, ...s.rules.staged, ...s.rules.active].filter((r) => shownVersion === null || r.version === shownVersion);
  const counts = new Map<string, number>();
  for (const r of shownRules) {
    for (const id of new Set(ruleSentenceIds(r, s.sentences))) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const needsHumanFor = (sentence: SentenceView) => {
    const head = sentence.text.trim().replace(/[.!?]+$/, '').slice(0, 60);
    if (!head) return false; // a sentence the staged change removes (its text is empty)
    return s.needsHuman.some((n) => n.startsWith(`"${head}`));
  };
  // The rule in force a waiting draft replaces (they share a sentence): its card shows what changed.
  const previousOf = (r: RuleView) =>
    r.status === 'active'
      ? undefined
      : s.rules.active.find((a) => a.sentenceIds.some((id) => r.sentenceIds.includes(id)) || a.cites.some((c) => c.n !== null && r.cites.some((x) => x.n === c.n)));
  // The coach mark sits on the chip of the first sentence that became a rule (not the page title).
  const coachTarget = coach && ruleCount > 0 ? s.sentences.find((x) => counts.has(x.id))?.id : undefined;
  const coachMark = <CoachMark onDismiss={closeCoach} />;
  const latest = s.policy?.latestVersion ?? 0;
  const activeVersion = s.policy?.activeVersion ?? null;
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
      const { runs, missing, unknown } = enforcementSummary(res.data.enforcement);
      const covered = runs.length > 0 && !missing.length && !unknown.length ? ` ${runs.map((e) => runsText(e.transitionName)).join(' ')}` : '';
      if (res.data.activatesOnPublish) {
        pushFlag(`${plural(n, 'rule')} staged for v${latest}`, `They go live in ${projectKey} the next time this page is published.${covered}`);
      } else {
        pushFlag(`${plural(n, 'rule')} in force`, `Jira checks them from now on (${s.title} v${latest}).${covered}`);
      }
      // a missing (or unreadable) check stays on screen with the exact path, not in a Flag that goes away
      setEnforcement(missing.length || unknown.length ? [...missing, ...unknown] : null);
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
    setNoRovoDrafted(null);
    // no title from here (review fix S2): the editor is a global page, so Rovo has no page context to check it against.
    // No Rovo on this site: the no-Rovo draft runs at once (post-submit fix A1); a real bridge error keeps the warning.
    const out = await turnIntoRulesFlow(
      () => openRovo(pageId, chosenProject),
      () => safe(api.draftWithoutRovo(pageId, chosenProject)),
    );
    setBusy(null);
    if (out.kind === 'opened') {
      const fromVersion = s.policy?.latestVersion ?? 0;
      markDrafting(pageId, fromVersion);
      setRovoNote('opened');
      setDrafting({ at: Date.now(), fromVersion });
    } else if (out.kind === 'rovo-error') setRovoNote('unavailable');
    else if (out.kind === 'draft-failed') setActionError(out.error);
    else {
      setRovoNote(null);
      setNoRovoDrafted(out.data.message);
      await load(true);
    }
  };
  const draftWithoutRovo = async () => {
    if (!chosenProject) return;
    setBusy('fallback');
    setActionError(null);
    const res = await safe(api.draftWithoutRovo(pageId, chosenProject));
    setBusy(null);
    if (!res.ok) return setActionError(res.error);
    setRovoNote(null);
    setNoRovoDrafted(null);
    pushFlag('Drafted without Rovo', res.data.message);
    await load(true);
  };
  const toMode = (m: 'rules' | 'preview') => {
    setMode(m);
    void setEditorView(pageId, m === 'preview' ? 'preview' : undefined);
  };

  /** A staged rule worded exactly like the rule in force it replaces: it changes nothing, so it isn't shown in full. */
  const unchanged = (r: RuleView) => {
    const prev = previousOf(r);
    return !!prev && ruleSentence(prev) === ruleSentence(r);
  };
  const stagedChanged = s.rules.staged.filter((r) => !unchanged(r));
  const stagedSame = s.rules.staged.filter(unchanged);
  // ruling 1: while a draft or staged version is shown, the rules in force fold into one line
  const foldable = (drafts.length > 0 || s.rules.staged.length > 0) && s.rules.active.length > 0;
  const inForceFolded = foldable && !showInForce;
  const registerCard = (keys: string[]) => (el: HTMLElement | null) => {
    for (const k of keys) {
      if (el) {
        el.tabIndex = -1;
        cards.current.set(k, el as HTMLDivElement);
      } else cards.current.delete(k);
    }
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
      previous={previousOf(r)}
      onInvalidChange={(bad) => markInvalid(r.id, bad)}
      onCiteClick={showSentence}
      onSave={onSave(r)}
      onApprove={editable && r.status === 'draft' ? () => approve([r.id]) : undefined}
      onRemove={editable && r.status === 'draft' ? remove(r) : undefined}
    />
  );

  const itemOf = (sentence: QuotedSentence, withCoach: boolean) =>
    sentenceItem(sentence, {
      ruleCount: counts.get(sentence.id) ?? 0,
      needsHuman: needsHumanFor(sentence),
      drafted: ruleCount > 0,
      selected: selected === sentence.id,
      onSelect: selectSentence,
      after: withCoach && coachTarget === sentence.id ? coachMark : undefined,
    });

  /** Narrow layout: each rule of the reviewed version under the sentences it cites (quotes shown once, not per group). */
  const paired = (r: RuleView, withQuote: boolean) => {
    const ids = withQuote ? ruleSentenceIds(r, s.sentences) : [];
    const items = ids.map((id) => quoted.find((x) => x.id === id)).filter((x): x is QuotedSentence => !!x).map((x) => itemOf(x, false));
    // narrow: the first-run coach mark sits above the quote, never over the rule card and its Approve (UI gate 2 C-m)
    const coachHere = coachTarget !== undefined && ids.includes(coachTarget);
    return (
      <li key={`${r.id}-${r.version}`} className="rb-pair">
        {coachHere && coachMark}
        {items.length > 0 && <PolicyQuote document items={items} label={`Sentences of this rule`} />}
        {card(r)}
      </li>
    );
  };

  const ruleGroup = (title: string, meta: ReactNode, list: RuleView[], withQuotes: boolean, same: RuleView[] = []) =>
    (list.length > 0 || same.length > 0) && (
      <section className="rb-stack-100" aria-label={title}>
        <div className="rb-spread">
          <h2 className="rb-section-title">{title}</h2>
          <span className="rb-meta">{meta}</span>
        </div>
        {list.length > 0 && (
          <ul className="rb-cards">{list.map((r) => (narrow ? paired(r, withQuotes) : <li key={`${r.id}-${r.version}`}>{card(r)}</li>))}</ul>
        )}
        {/* only the rules that change are shown in full (taste-1 ruling 1); the rest is one line of § chips */}
        {same.length > 0 && (
          <p className="rb-fold-line" ref={registerCard(same.map((r) => `${r.id}-${r.version}`))}>
            <span className="rb-meta-inline">{`Unchanged from v${activeVersion ?? ''}:`}</span>
            {same.flatMap((r) =>
              r.cites.map((c) => (
                <QuoteChip
                  key={`${r.id}-${c.sentenceId}`}
                  n={c.n}
                  label={c.n ? `Show sentence ${c.n}, unchanged from v${activeVersion ?? ''}` : 'Cited sentence is no longer on the page'}
                  onClick={() => showSentence(c.sentenceId)}
                />
              )),
            )}
          </p>
        )}
      </section>
    );
  const inForceToggle = (open: boolean) => (
    <button type="button" className="rb-linkish rb-fold-toggle" aria-expanded={open} onClick={() => setShowInForce(!open)}>
      {open ? 'Hide' : 'Show'}
      <span className="rb-visually-hidden"> the rules in force</span>
    </button>
  );

  const sentenceList = (list: QuotedSentence[], withCoach: boolean, withRemoved = true) => {
    const items: QuoteItem[] = list.map((x) => itemOf(x, withCoach));
    if (withRemoved && s.stagedChange) {
      // Task 16q: while a staged change waits, a sentence of the staged version missing from the page is one it adds
      for (const r of s.removedSentences) {
        items.push({
          key: `added-${r.id}`,
          n: null,
          text: (
            <ins className="rb-ins">
              <span className="rb-visually-hidden">added: </span>
              {r.text}
            </ins>
          ),
          note: r.n !== undefined ? `Added in the staged change (§${r.n} in v${s.policy?.latestVersion ?? ''})` : 'Added in the staged change',
        });
      }
    } else if (withRemoved) {
      for (const r of s.removedSentences) {
        items.push({
          key: `removed-${r.id}`,
          // its old number is said in the note, so it never repeats a current sentence's number (UI gate 2 C-m)
          n: null,
          struck: true,
          text: (
            <del className="rb-del">
              <span className="rb-visually-hidden">removed: </span>
              {r.text}
            </del>
          ),
          note: r.n !== undefined ? `Removed from the page since the draft (was §${r.n})` : 'Removed from the page since the draft',
        });
      }
    }
    return <PolicyQuote document items={items} label="Policy sentences" />;
  };

  // The primary action, sticky while the drafts it approves are on screen. When approved rules go live is said in the
  // status line under the title (taste-1 ruling 2); the bar says only what blocks approval.
  const approveBar = editable && drafts.length > 0 && (
    <div className="rb-approve-bar">
      <p className="rb-meta">
        {drafts.length - ready.length > 0 ? `${plural(drafts.length - ready.length, 'rule')} ${drafts.length - ready.length === 1 ? 'needs' : 'need'} a fix first.` : ''}
      </p>
      <Button appearance="primary" isDisabled={ready.length === 0} isLoading={busy === 'approve'} onClick={() => void approveAll()}>
        {`Approve ${plural(ready.length, 'rule')}`}
      </Button>
    </div>
  );

  // A page editor who isn't a project admin can't approve (round-2 fix 6): the approve area names who can and offers
  // the editor's link to send them. Nothing is written and nobody is notified; approveRules' checks are unchanged.
  const handOff = handsOffApproval(s, projectKey) ? projectKey : null;
  const adminLink = handOff ? editorLink(host, pageId) : null;
  const copyAdminLink = async (link: string) => {
    if (await copyText(link)) {
      setCopyFailed(false);
      pushFlag('Link copied', `Send it to a project admin for ${handOff}. It opens these rules in Rulebook.`);
    } else setCopyFailed(true);
  };
  const handOffBar = handOff && drafts.length > 0 && (
    <div className="rb-approve-bar rb-handoff">
      <p className="rb-p">{handOffText(handOff)}</p>
      {adminLink && (
        <Button onClick={() => void copyAdminLink(adminLink)}>{HAND_OFF_ACTION}</Button>
      )}
      {adminLink && copyFailed && (
        <div className="rb-handoff-link">
          <TextField
            isReadOnly
            isCompact
            value={adminLink}
            aria-label="Link for a project admin (copy it by hand)"
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      )}
    </div>
  );

  // ---- right pane content
  let main: ReactNode;
  if (drafting && ruleCount === 0) {
    main = (
      <section className="rb-stack-200" aria-live="polite">
        <div role="status">
          <Heading size="xsmall" as="h2">
            Rovo is reading your policy…
          </Heading>
          <p className="rb-meta rb-gap-050">Drafts appear here as soon as Rovo saves them.</p>
        </div>
        <ul className="rb-cards">
          {[0, 1, 2].map((i) => (
            <li key={i}>
              <CardSkeleton label="Waiting for a drafted rule" />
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
              {rovoNote === 'unavailable'
                ? 'Rulebook drafts the rules itself, sentence by sentence. You review each one here; nothing is enforced until you approve.'
                : 'Turn this policy into rules. Rovo reads it sentence by sentence and drafts a rule for each requirement Jira can check. You review each one here; nothing is enforced until you approve.'}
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
              {!chosenProject && <span className="rb-meta-inline">Pick a project first.</span>}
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
    // narrow: the sentences already quoted above a rule shown in full; the others are listed once at the end
    const quotedGroup = drafts.length > 0 ? drafts : s.rules.staged.length > 0 ? stagedChanged : s.rules.active;
    const quotedAbove = new Set(quotedGroup.flatMap((r) => ruleSentenceIds(r, s.sentences)));
    main = (
      <div className="rb-stack-300">
        {drafts.length > 0 && (
          <div>
            {ruleGroup(
              activeVersion === latest ? `More rules for v${latest}, in force` : `Draft v${latest}`,
              editable ? `${plural(drafts.length, 'rule')} to review` : plural(drafts.length, 'draft rule'),
              drafts,
              true,
            )}
            {approveBar}
            {handOffBar}
          </div>
        )}
        {ruleGroup(
          `Staged · v${s.staging?.version ?? latest}`,
          stagedSame.length ? `${plural(stagedChanged.length, 'rule')} ${stagedChanged.length === 1 ? 'changes' : 'change'}` : plural(s.rules.staged.length, 'rule'),
          stagedChanged,
          drafts.length === 0,
          stagedSame,
        )}
        {inForceFolded ? (
          // "In force · v1 · 2 rules (show)": one line while a draft or staged version is the subject (taste-1 ruling 1)
          <section className="rb-fold" aria-label="In force">
            <h2 className="rb-section-title">{`In force${activeVersion ? ` · v${activeVersion}` : ''}`}</h2>
            <span className="rb-meta-inline">
              {plural(s.rules.active.length, 'rule')}
              {s.policy?.activeSince ? ` · since ${shortDate(s.policy.activeSince)}` : ''}
            </span>
            {inForceToggle(false)}
          </section>
        ) : (
          ruleGroup(
            `In force${activeVersion ? ` · v${activeVersion}` : ''}`,
            <>
              {s.policy?.activeSince ? `Since ${shortDate(s.policy.activeSince)}` : ''}
              {foldable && <> · {inForceToggle(true)}</>}
            </>,
            s.rules.active,
            drafts.length === 0 && s.rules.staged.length === 0,
          )
        )}
        {narrow && (
          <section className="rb-stack-100" aria-label="Other sentences">
            <h2 className="rb-section-title">Other sentences on the page</h2>
            {sentenceList(quoted.filter((x) => !quotedAbove.has(x.id)), false)}
          </section>
        )}
      </div>
    );
  }

  const flagGroup = (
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
  );
  const onStaged = (r: StageResult) => {
    const f = stagedFlag(r);
    pushFlag(f.title, f.description);
    void load(true);
  };
  const unstage = async (): Promise<boolean> => {
    setActionError(null);
    const res = await safe(api.unstageChange(pageId));
    if (!res.ok) {
      setActionError(res.error);
      return false;
    }
    pushFlag(`Unstaged v${res.data.version}`, activeVersion ? `v${activeVersion} stays in force.` : 'Nothing is in force for this policy.');
    await load(true);
    return true;
  };

  if (mode === 'preview') {
    return (
      <>
        <Preview host={host} state={s} safe={safe} onBack={() => toMode('rules')} onStaged={onStaged} onUnstage={unstage} />
        {flagGroup}
      </>
    );
  }
  const stagedNow = s.staging?.state === 'staged' ? s.staging : null;

  return (
    <main className="rb-editor">
      <ProductHeader
        context="Policy rules"
        actions={
          <>
            {s.canEdit && projectKey && ruleCount > 0 && <Button onClick={() => toMode('preview')}>Preview impact</Button>}
            <Button appearance="subtle" iconBefore={PageIcon} onClick={() => void openPage(pageId)}>
              View page
            </Button>
          </>
        }
      />
      <header className="rb-editor-header">
        <div className="rb-stack-100">
          {/* the rules page's focal element: its title, one step up (taste-5 ruling 3) */}
          <Heading size="large" as="h1">
            {s.title}
          </Heading>
          <div className="rb-row">
            <p className="rb-meta">{versionMeta(s.policy, editable && drafts.length > 0)}</p>
            {s.policy?.source === 'fallback' && <Lozenge>Drafted without Rovo</Lozenge>}
          </div>
          {/* a waiting change is said once, by its SectionMessage below (UI gate 2 C-M7); live or won't-go-live shows here */}
          {s.staging && s.staging.state === 'active' && <StagingStatus staging={s.staging} inRulebook />}
        </div>
      </header>

      <div className="rb-panes">
        {!narrow && (
          <aside className="rb-pane-left" aria-label="Policy text">
            <h2 className="rb-section-title">{policyTextTitle(s, quoted)}</h2>
            {sentenceList(quoted, true)}
          </aside>
        )}
        <div className="rb-pane-right rb-stack-200">
          {needsAccess && <NeedsAccess onRetry={() => void load()} />}
          {/* a page editor with drafts to approve gets the hand-off in the approve area instead (round-2 fix 6) */}
          {!s.canEdit && ruleCount > 0 && !(handOff && drafts.length > 0) && (
            <SectionMessage appearance="information" title="You can read these rules">
              <p className="rb-p">
                {handOff
                  ? `Changing or approving them takes admin rights on Jira project ${handOff}.`
                  : `Changing or approving them takes edit access to this page${projectKey ? ` and admin rights on Jira project ${projectKey}` : ''}. Ask the policy owner.`}
              </p>
            </SectionMessage>
          )}
          {stagedNow && (
            <SectionMessage
              appearance={stagedNow.publishedDiffers !== undefined || stagedNow.expired ? 'warning' : 'information'}
              title={stagedNow.expired
                ? `v${stagedNow.version} expired before it went live`
                : stagedNow.publishedDiffers !== undefined ? `v${stagedNow.version} didn't go live` : stagedMessage(stagedNow).title}
              actions={s.canEdit
                ? [
                  ...(stagedNow.publishedDiffers !== undefined || stagedNow.expired
                    ? [<SectionMessageAction key="again" onClick={() => toMode('preview')}>Preview again</SectionMessageAction>]
                    : []),
                  <SectionMessageAction key="unstage" onClick={() => void unstage()}>Unstage</SectionMessageAction>,
                ]
                : undefined}
            >
              <p className="rb-p">
                {/* one short sentence (taste-4 ruling 3): the action says what to do next */}
                {stagedNow.expired
                  ? `v${stagedNow.version} was staged more than 14 days ago, so it won't go live on publish.`
                  : stagedNow.publishedDiffers !== undefined
                  ? `Page edit ${stagedNow.publishedDiffers} was published with different text, so v${stagedNow.version} won't go live.`
                  : stagedMessage(stagedNow).body}
              </p>
            </SectionMessage>
          )}
          {!stagedNow && s.pageChanged && ruleCount > 0 && mode === 'rules' && (
            <SectionMessage
              appearance="information"
              title={`The page changed since v${s.policy?.latestVersion} was drafted`}
              actions={s.canEdit ? [<SectionMessageAction key="redraft" onClick={() => void turnIntoRules()}>Turn into rules again</SectionMessageAction>] : undefined}
            >
              <p className="rb-p">Changed sentences are marked {narrow ? 'below' : 'on the left'}. The rules still follow the drafted text.</p>
            </SectionMessage>
          )}
          {rovoNote === 'unavailable' && (
            <SectionMessage
              appearance="warning"
              title="Rovo isn't available here"
              actions={ruleCount === 0 ? undefined : [
                <SectionMessageAction key="draft" onClick={() => void draftWithoutRovo()}>
                  {busy === 'fallback' ? 'Drafting…' : 'Draft without Rovo'}
                </SectionMessageAction>,
              ]}
            >
              <p className="rb-p">
                Rulebook can draft the rules itself. Its reader is stricter: it maps sentences shaped like “Refunds over $500 require Finance
                approval before Pay refund” and lists the rest for a human.
              </p>
            </SectionMessage>
          )}
          {noRovoDrafted !== null && (
            <SectionMessage appearance="information" title="Drafted without Rovo">
              <p className="rb-p">{`${NO_ROVO_NOTE} ${noRovoDrafted}`}</p>
            </SectionMessage>
          )}
          {drafting && ruleCount > 0 && mode === 'rules' && (
            <SectionMessage appearance="information" title={`Rovo is drafting v${latest + 1} in the chat`}>
              <p className="rb-p">The new drafts appear here when Rovo saves them. The rules below stay as they are until then.</p>
            </SectionMessage>
          )}
          {enforcement && <Enforcement list={enforcement} />}
          {actionError && (
            <SectionMessage appearance="error" title="That didn't work">
              <p className="rb-p">{actionError}</p>
            </SectionMessage>
          )}
          {mode === 'rules' && (
            <NeedsHuman items={s.needsHuman} collapsed={ruleCount > 0} coverage={ruleCount > 0 ? coverageLead(s.coverage, activeVersion) : undefined} onEditPage={s.canEdit ? () => void openPage(pageId, true) : undefined} />
          )}
          {main}
          {narrow && ruleCount === 0 && (
            <section className="rb-stack-100" aria-label="Policy text">
              <h2 className="rb-section-title">{policyTextTitle(s, quoted)}</h2>
              {sentenceList(quoted, false)}
            </section>
          )}
        </div>
      </div>

      {flagGroup}
    </main>
  );
}

/** The page shell for states without a policy (no page, needs access, load error): same header, same width. */
function EditorShell({ children }: { children: ReactNode }) {
  return (
    <main className="rb-editor">
      <ProductHeader context="Policy rules" />
      <header className="rb-editor-header rb-stack-050">
        <Heading size="large" as="h1">
          Policy rules
        </Heading>
      </header>
      <div className="rb-shell-body">{children}</div>
    </main>
  );
}

function EditorSkeleton({ narrow }: { narrow: boolean }) {
  return (
    <main className="rb-editor" aria-busy="true">
      {/* the product header is static, so it renders for real while the policy loads */}
      <ProductHeader context="Policy rules" />
      <div className="rb-editor-header rb-stack-100" role="status" aria-label="Loading the policy">
        <SkeletonLine width={320} height={28} />
        <SkeletonLine width={260} height={12} subtle />
      </div>
      <div className="rb-panes">
        {!narrow && (
          <div className="rb-pane-left rb-stack-200">
            {[92, 78, 88, 64, 82].map((w, i) => (
              <div key={i} className="rb-pq rb-pq--document rb-stack-100 rb-skel-quote">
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
