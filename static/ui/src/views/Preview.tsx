import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import PageIcon from '@atlaskit/icon/core/page';
import { Lozenge } from '../components/Lozenge';
import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';
import Tabs, { Tab, TabList, TabPanel } from '@atlaskit/tabs';
import TextArea from '@atlaskit/textarea';
import { router } from '@forge/bridge';
import { valueWords } from '../../../../src/domain/ruleWords';
import { api } from '../api';
import { ProductHeader } from '../components/Brand';
import { FeedbackPrompt } from '../components/FeedbackPrompt';
import { OutcomeStrip } from '../components/OutcomeStrip';
import { browserEnv, startCountUp } from '../countUp';
import { RuleSentence } from '../components/RuleSentence';
import { SentenceDiff } from '../components/SentenceDiff';
import { SkeletonLine } from '../components/Skeleton';
import { PUBLISHED_DIFFERS, STAGING_EXPIRED, StagingStatus } from '../components/StagingStatus';
import { plural, shortDate } from '../format';
import { stageCard } from '../stageCopy';
import { openPage, type Host } from '../host';
import { IssueKey } from '../components/NativeObjects';
import { useMediaQuery } from '../useMediaQuery';
import {
  editGroup, groupRows, headlineFigures, headlineParts, headlineText, openAffectedOf, outcomeOf, progressText, runKey, stripDate, windowChange,
  rowOutcome, type HeadlinePart, type PreviewSource,
} from '../previewModel';
import type { PolicyState, ReplayRowView, ReplayView, Result, StageResult, StagingView, StartReplayResult } from '../types';

/**
 * The impact preview (design direction, screen 3), the editor global page with `?view=preview`. Top to bottom: the
 * sentence diff, a headline sentence with figures, the window control, the 30-day outcome strip, the tabs (its table),
 * then the primary "Stage change". Entry: when the page differs from the rules in force (an unpublished draft, or a
 * published change not yet drafted), the page draft is previewed at once (`draft: true`); otherwise the user edits a
 * sentence in a box prefilled with the page text and previews that (`proposedText`). Both run startReplay, then
 * getReplay every 2 s while the replay is queued or running.
 */

const POLL_MS = 2000;
const FIRST_POLL_MS = 1000;
const WINDOWS = [7, 30, 90] as const;
const PAGE_ROWS = 5;

type Safe = <T>(p: Promise<Result<T>>) => Promise<Result<T>>;
type Source = PreviewSource;
type StartError = { error: string; code?: string };

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Counts a figure up once (≤ 600 ms, ease-out); reduced motion or a hidden page shows the final value at once, and the
 * count always ends on the value, also when frames stop mid-way (countUp.ts, task 16e).
 */
function useCountUp(target: number, run: boolean): number {
  const [value, setValue] = useState(() => (run && !reducedMotion() && !browserEnv().hidden() ? 0 : target));
  useEffect(() => {
    if (!run || reducedMotion()) {
      setValue(target);
      return;
    }
    return startCountUp(target, setValue, browserEnv());
  }, [target, run]);
  return value;
}

function Figure({ n }: { n: number }) {
  const v = useCountUp(n, true);
  return <strong className="rb-figure">{v.toLocaleString('en-US')}</strong>;
}

function Headline({ parts, text }: { parts: HeadlinePart[]; text: string }) {
  return (
    <p className="rb-headline rb-preview-headline">
      <span aria-hidden="true">
        {parts.map((p, i) => (typeof p === 'string' ? <span key={i}>{p}</span> : <Figure key={i} n={p.figure} />))}
      </span>
      <span className="rb-visually-hidden">{text}</span>
    </p>
  );
}

const dayText = (iso: string) => shortDate(iso.length <= 10 ? `${iso}T12:00:00Z` : iso);

function issueUrl(host: Host, key: string) {
  return `${host.siteUrl ?? ''}/browse/${encodeURIComponent(key)}`;
}

type TabKind = 'blocked' | 'open' | 'unchanged' | 'allowed';
/** The tabs' short labels at 390, so they fit one row: "Blocked 12 · Open 3 · Unchanged 128" (taste-1 ruling 8). */
const TAB_SHORT: Record<TabKind, string> = { blocked: 'Blocked', open: 'Open', unchanged: 'Unchanged', allowed: 'Allowed' };
type RuleWords = NonNullable<ReplayView['result']>['rules'][number];

/** A late approval doesn't count: said on its row, because it is why that row differs. */
function rowNote(r: ReplayRowView, shared: string | null, rules: RuleWords[]): string | null {
  const late = r.approvers.filter((a) => a.decision === 'approved' && a.late).map((a) => a.name);
  const clause = rowOutcome(r, rules);
  if (late.length) return `${clause} ${late.join(', ')} approved after it was paid, so it didn't count.`;
  return clause === shared ? null : clause;
}

/** The clause most rows of a list share (the one stated once above the table), and how many share it. */
function sharedClause(rows: ReplayRowView[], rules: RuleWords[]): { text: string; count: number } | null {
  const tally = new Map<string, number>();
  for (const r of rows) {
    const c = rowOutcome(r, rules);
    tally.set(c, (tally.get(c) ?? 0) + 1);
  }
  const [text, count] = [...tally.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
  return text ? { text, count: count! } : null;
}

const STATUS_LOZENGE: Record<TabKind, (r: ReplayRowView) => ReactNode> = {
  blocked: () => null,
  open: () => <Lozenge appearance="warning">Needs approval</Lozenge>,
  unchanged: (r) => (outcomeOf(r) === 'blocked' ? <Lozenge appearance="danger">Already blocked</Lozenge> : <Lozenge appearance="success">Still passes</Lozenge>),
  allowed: () => <Lozenge appearance="information">No longer blocked</Lozenge>,
};

/**
 * One tab's table (UI gate 2 C-B2, C-M1): THE rule once, the reason the rows share once ("All 12: No Finance
 * approval found."), then rows of key, date, amount and plan, with a reason only where it differs. 5 rows, then "Show
 * all N". Fixed column widths, the same in every tab.
 */
function Rows({ rows, host, kind, planField, rules }: { rows: ReplayRowView[]; host: Host; kind: TabKind; planField?: string; rules: RuleWords[] }) {
  const [all, setAll] = useState(false);
  if (rows.length === 0) return <p className="rb-meta rb-tab-empty">None in this window.</p>;
  const shown = all ? rows : rows.slice(0, PAGE_ROWS);
  const shared = kind === 'unchanged' ? null : sharedClause(rows, rules);
  const notes = rows.map((r) => rowNote(r, shared?.text ?? null, rules));
  const anyNote = notes.some(Boolean);
  const ruleIds = [...new Set(rows.map((r) => r.ruleId).filter((x): x is string => !!x))];
  const used = rules.filter((r) => ruleIds.includes(r.id));
  const open = kind === 'open';
  const outcomeCol = kind !== 'blocked';
  return (
    <div className="rb-stack-150">
      {(used.length > 0 || shared) && (
        <div className="rb-stack-050 rb-tab-lead">
          {used.map((r) => (
            <RuleSentence key={r.id} rule={r.rule} size="small" />
          ))}
          {shared && (
            <p className="rb-p">
              <strong>{shared.count === rows.length ? `All ${rows.length.toLocaleString('en-US')}` : `${shared.count} of ${rows.length}`}:</strong>{' '}
              {shared.text}
            </p>
          )}
        </div>
      )}
      <div className="rb-table-wrap">
        {/* set column widths, the same in every tab (taste-4 ruling 5): nothing floats at 1440 */}
        <table className={`rb-table rb-preview-table${open ? ' rb-preview-table--open' : ''}`}>
          <colgroup>
            <col className="rb-col-request" />
            <col className="rb-col-date" />
            <col className="rb-col-amount" />
            <col className="rb-col-plan" />
            {open && <col className="rb-col-approvals" />}
            <col />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Request</th>
              <th scope="col" className="rb-cell-date">{open ? 'Requested' : 'Date'}</th>
              <th scope="col" className="rb-num-col">Amount</th>
              <th scope="col">{planField ?? 'Details'}</th>
              {open && <th scope="col">Approvals so far</th>}
              {/* always the same columns, so widths don't jump between tabs (UI gate 2 C-m) */}
              <th scope="col">{outcomeCol ? 'Outcome' : anyNote ? 'Note' : <span className="rb-visually-hidden">Note</span>}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const url = issueUrl(host, r.key);
              const plan = planField ? r.values.find((v) => v.field === planField) : r.values[0];
              const approvers = r.approvers.filter((a) => a.decision === 'approved' && !a.late);
              const note = notes[rows.indexOf(r)];
              return (
                <tr key={r.key}>
                  <td className="rb-cell-primary" data-label="Request">
                    <a
                      className="rb-link rb-strong"
                      href={url}
                      onClick={(e) => {
                        e.preventDefault();
                        void router.open(url);
                      }}
                    >
                      {/* the issue-type icon beside the key (taste-3 ruling 2) */}
                      <IssueKey issueKey={r.key} type={r.issueType} />
                    </a>
                    {/* at 390 the card shows the date beside the key; wider, it has its own column */}
                    <span className="rb-meta rb-date-inline">{open ? `Requested ${dayText(r.date)}` : dayText(stripDate(r))}</span>
                  </td>
                  <td className="rb-cell-date" data-label={open ? 'Requested' : 'Date'}>
                    {open ? dayText(r.date) : dayText(stripDate(r))}
                  </td>
                  <td className="rb-num rb-num-col" data-label="Amount">
                    {r.amount !== undefined ? valueWords(r.amount, r.amountField ?? 'Amount') : <span className="rb-subtlest">–</span>}
                  </td>
                  <td data-label={planField ?? 'Details'}>{plan ? plan.value : <span className="rb-subtlest">–</span>}</td>
                  {open && <td data-label="Approvals so far">{approvers.length ? approvers.map((a) => a.name).join(', ') : <span className="rb-subtle">None yet</span>}</td>}
                  <td data-label={outcomeCol ? 'Outcome' : 'Note'} className={!outcomeCol && !note ? 'rb-cell-empty' : undefined}>
                    <span className="rb-stack-050">
                      {STATUS_LOZENGE[kind](r)}
                      {kind === 'unchanged' ? <span className="rb-reason-text">{rowOutcome(r, rules)}</span> : note && <span className="rb-reason-text">{note}</span>}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > PAGE_ROWS && !all && (
        <div className="rb-row">
          <Button onClick={() => setAll(true)}>{`Show all ${rows.length.toLocaleString('en-US')}`}</Button>
        </div>
      )}
    </div>
  );
}

function ProgressBlock({ start, view }: { start: StartReplayResult | null; view: ReplayView | null }) {
  const status = view?.status ?? 'queued';
  const progress = view?.progress ?? 0;
  const text = start ? progressText(progress, status) : 'Starting the preview…';
  return (
    <section className="rb-stack-200" aria-busy="true">
      <div className="rb-stack-100" role="status" aria-live="polite">
        <p className="rb-p rb-strong">{text}</p>
        <div
          className="rb-progress"
          role="progressbar"
          aria-label="Preview progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={status === 'queued' ? 0 : progress}
        >
          <div className="rb-progress-fill" style={{ width: `${status === 'queued' ? 2 : Math.max(2, progress)}%` }} />
        </div>
      </div>
      <div className="rb-stack-100" aria-hidden="true">
        <SkeletonLine width="72%" height={18} />
        <SkeletonLine width="48%" height={18} subtle />
      </div>
      <div className="rb-strip-skel" aria-hidden="true">
        {Array.from({ length: 48 }, (_, i) => (
          <span key={i} className="rb-skel rb-skel--subtle" style={{ height: [12, 18, 12, 12, 24, 12][i % 6] }} />
        ))}
      </div>
    </section>
  );
}

type PreviewProps = {
  host: Host; state: PolicyState; safe: Safe; onBack: () => void; onStaged?: (r: StageResult) => void; onUnstage?: () => Promise<boolean>;
};

export function Preview({ host, state, safe, onBack, onStaged, onUnstage }: PreviewProps) {
  const s = state;
  const pageId = s.pageId;
  // An unpublished Confluence draft that differs from the version in force counts too (the server reads it as the user).
  const differs = s.pageChanged || s.draftPending || !!s.pageDraftDiffers;
  const allRules = useMemo(() => [...s.rules.draft, ...s.rules.staged, ...s.rules.active], [s]);
  const pageText = useMemo(() => (s.draftSentences ?? s.sentences.map((x) => x.text)).join('\n'), [s]);
  const canPreview = s.canEdit && !!s.policy?.projectKey && allRules.length > 0;

  const [windowDays, setWindowDays] = useState<number>(30);
  const [source, setSource] = useState<Source | null>(differs ? { kind: 'draft' } : null);
  const [draftText, setDraftText] = useState(pageText);
  const [editing, setEditing] = useState(!differs);
  const [start, setStart] = useState<StartReplayResult | null>(null);
  const [view, setView] = useState<ReplayView | null>(null);
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState<StartError | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [expired, setExpired] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<boolean>(false);
  const narrow = useMediaQuery('(max-width: 599px)');
  /** The change staged from a replay of this visit (the bar shows it while that replay is on screen). */
  const [staged, setStaged] = useState<{ replayId: string; result: StageResult; at: string } | null>(null);
  const [stageBusy, setStageBusy] = useState(false);
  const [stageError, setStageError] = useState<StartError | null>(null);
  const runId = useRef(0);
  const asked = useRef(false);
  /** Started replays per source and window: switching back to a window shows its replay without starting another. */
  const cache = useRef(new Map<string, StartReplayResult>());

  const run = useCallback(
    async (src: Source, days: number, fresh = false) => {
      const id = ++runId.current;
      const key = runKey(src, days);
      setSource(src);
      setWindowDays(days);
      setStart(null);
      setView(null);
      setStartError(null);
      setPollError(null);
      setExpired(null);
      setStageError(null);
      if (fresh) cache.current.delete(key);
      const cached = cache.current.get(key);
      if (cached) {
        setStart(cached);
        setEditing(false);
        return;
      }
      setBusy(true);
      const res = await safe(api.startReplay(windowChange(pageId, src, days).payload!));
      if (id !== runId.current) return;
      setBusy(false);
      if (res.ok) {
        cache.current.set(key, res.data);
        setStart(res.data);
        setEditing(false);
      } else setStartError({ error: res.error, code: res.code });
    },
    [pageId, safe],
  );

  // Entry: preview the page draft at once when the page differs from the rules in force.
  useEffect(() => {
    if (canPreview && differs) void run({ kind: 'draft' }, 30);
    // once per mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll while queued or running; stop on done, failed, a refusal, or unmount.
  useEffect(() => {
    if (!start) return;
    if (view && (view.status === 'done' || view.status === 'failed')) return;
    if (expired || pollError) return;
    let stopped = false;
    let errors = 0;
    let timer = 0;
    const id = runId.current;
    const tick = async () => {
      const res = await safe(api.getReplay(start.replayId));
      if (stopped || id !== runId.current) return;
      if (res.ok) {
        errors = 0;
        setPollError(null);
        setView(res.data);
        if (res.data.status === 'done' || res.data.status === 'failed') return;
      } else if (res.code === 'PREVIEW_EXPIRED') {
        cache.current.delete(runKey(source ?? { kind: 'draft' }, start.windowDays));
        setExpired(res.error);
        return;
      } else if (++errors >= 3) {
        setPollError(res.error);
        return;
      }
      timer = window.setTimeout(() => void tick(), POLL_MS);
    };
    timer = window.setTimeout(() => void tick(), view ? POLL_MS : FIRST_POLL_MS);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
    // the loop owns its own cadence; it restarts only for a new replay or after a poll failure retry
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, expired, pollError === null]);

  // The one-question prompt, after the first completed preview (the server says whether this user still gets it).
  useEffect(() => {
    if (view?.status !== 'done' || asked.current) return;
    asked.current = true;
    void safe(api.feedbackPrompt()).then((r) => {
      if (r.ok && r.data.show) setFeedback(true);
    });
  }, [view?.status, safe]);

  /** "Stage change": the finished preview becomes the next version, live when the page is published with this text. */
  const stageIt = async () => {
    if (!start) return;
    const replayId = start.replayId;
    setStageBusy(true);
    setStageError(null);
    const res = await safe(api.stageChange(replayId));
    setStageBusy(false);
    if (!res.ok) return setStageError({ error: res.error, code: res.code });
    setStaged({ replayId, result: res.data, at: new Date().toISOString() });
    onStaged?.(res.data);
  };

  /** "Unstage" (the editor withdraws it and reloads); the bar returns to "Stage change" for this preview. */
  const unstageIt = async () => {
    if (!onUnstage) return;
    setStageBusy(true);
    const ok = await onUnstage();
    setStageBusy(false);
    if (ok) setStaged(null);
  };

  /** "Run it again" after a failure or expiry: always a new start (the server may still reuse a running one). */
  const rerun = (days = windowDays) => {
    if (source) void run(source, days, true);
  };
  /** A window change re-runs the last source (also while the edit box is open); with nothing run yet it only selects. */
  const changeWindow = (days: number) => {
    const next = windowChange(pageId, source, days);
    if (next.rerun && source) void run(source, days);
    else setWindowDays(days);
  };

  const activeVersion = s.policy?.activeVersion ?? null;
  const result = view?.status === 'done' || (view?.status === 'failed' && view.result) ? view.result : undefined;
  const groups = useMemo(() => (result ? groupRows(result.rows) : null), [result]);
  const changedTexts = (start?.sentences ?? []).filter((x) => x.kind === 'changed' || x.kind === 'removed').map((x) => x.before ?? '');
  const group = editGroup(allRules, changedTexts);
  const figures = view && result ? headlineFigures(view, start?.windowDays ?? windowDays, group) : null;
  const headline = figures ? headlineText(figures) : '';
  const planField = result?.rows.find((r) => r.values.length)?.values[0]?.field;
  const windowStart = view?.windowStart ?? start?.windowStart;
  const windowEnd = view?.windowEnd ?? start?.windowEnd;

  // ---- header
  const header = (
    <>
      {/* the breadcrumb is the way back to the rules, and "View page" sits in the header's right slot (brand gate minor 3) */}
      <ProductHeader
        context="Impact preview"
        trail={[{ label: 'Policy rules', onClick: onBack }]}
        actions={
          // at 390 an icon button, so it stays on the breadcrumb row (taste-1 ruling 8)
          narrow ? (
            <button type="button" className="rb-icon-btn" aria-label="View page" title="View page" onClick={() => void openPage(pageId)}>
              <PageIcon label="" color="currentColor" />
            </button>
          ) : (
            <Button appearance="subtle" iconBefore={PageIcon} onClick={() => void openPage(pageId)}>
              View page
            </Button>
          )
        }
      />
      <header className="rb-editor-header rb-preview-header">
        <div className="rb-stack-100">
          <Heading size="medium" as="h1">
            {s.title}
          </Heading>
          {/* one meta line (taste-4 ruling 3); the diff's heading no longer repeats the version in force */}
          <p className="rb-meta">
            {activeVersion ? `Compared with v${activeVersion}, in force since ${shortDate(s.policy?.activeSince)}` : 'Compared with no rules: none in force yet'}
            {s.policy?.projectKey ? ` · ${s.policy.projectKey}` : ''}
          </p>
        </div>
      </header>
    </>
  );

  if (!canPreview) {
    return (
      <main className="rb-editor rb-impact">
        {header}
        <div className="rb-preview-body">
          <SectionMessage
            appearance="information"
            title={!s.canEdit ? 'Previewing takes edit access' : 'Nothing to preview yet'}
          >
            <p className="rb-p">
              {!s.canEdit
                ? `The preview replays real requests, so it takes edit access to this page${s.policy?.projectKey ? ` and admin rights on Jira project ${s.policy.projectKey}` : ''}. Ask the policy owner.`
                : 'Turn this policy into rules and link it to a Jira project first. Then edit a sentence and preview what it would have changed.'}
            </p>
          </SectionMessage>
        </div>
      </main>
    );
  }

  // ---- window control (one row above the strip); off while a replay is starting, queued or running
  const replaying = busy || (!!start && !view?.result && view?.status !== 'failed' && !expired && !pollError);
  // the window as a segmented control on one row (taste-1 ruling 8): one group of toggle buttons, one pressed
  const windowRow = (
    <div className="rb-spread rb-spread--wrap rb-window-row">
      <div className="rb-window-control">
        <span className="rb-meta-inline rb-window-label" aria-hidden="true">
          Requests from
        </span>
        <div className="rb-seg" role="group" aria-label="Requests from">
          {WINDOWS.map((d) => (
            <button
              key={d}
              type="button"
              className="rb-seg-item"
              aria-pressed={windowDays === d}
              disabled={replaying && windowDays !== d}
              onClick={() => !(replaying || windowDays === d) && changeWindow(d)}
            >
              {`Last ${d} days`}
            </button>
          ))}
        </div>
      </div>
      {/* the dates are on the strip's axis (taste-4 ruling 3) */}
      {windowStart && windowEnd && <p className="rb-meta">Past requests judged as they were when paid</p>}
    </div>
  );

  // ---- 1. the edit
  const diffLabel = source?.kind === 'draft' ? 'The page draft' : 'Your edit';
  const editBox = (
    <section className="rb-stack-150 rb-preview-edit" aria-labelledby="rb-edit-title">
      <div className="rb-stack-050">
        <h2 className="rb-section-title" id="rb-edit-title">
          {differs ? 'Try a different edit' : 'Edit a sentence, then preview it'}
        </h2>
        {/* a status line, not an explanation (taste-1 ruling 2) */}
        <p className="rb-meta">
          {differs
            ? `The page ${s.pageDraftDiffers ? 'draft' : 'text'} · one sentence per line · nothing is saved to the page`
            : `Matches ${activeVersion ? `v${activeVersion} in force` : 'its rules'} · one sentence per line · nothing is saved to the page`}
        </p>
      </div>
      {/* grows with its text (UI gate 2 C-M10): every line visible at 390 too */}
      <TextArea
        aria-labelledby="rb-edit-title"
        value={draftText}
        minimumRows={Math.max(3, draftText.split('\n').length)}
        resize="smart"
        onChange={(e) => setDraftText(e.currentTarget.value)}
      />
      {windowRow}
      <div className="rb-row">
        <Button
          appearance="primary"
          isDisabled={draftText.trim() === '' || draftText === pageText}
          isLoading={busy && source?.kind === 'proposed'}
          onClick={() => void run({ kind: 'proposed', text: draftText }, windowDays)}
        >
          Preview this edit
        </Button>
        {start && (
          <Button appearance="subtle" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        )}
        {draftText === pageText && <span className="rb-meta-inline">Change a sentence first.</span>}
      </div>
    </section>
  );

  // every error state shows the same context: the header and the message, no stale diff (UI gate 2 C-m)
  const errorState = !!startError || !!expired || !!pollError || (view?.status === 'failed' && !view.result);
  const live = !!staged && !!start && staged.replayId === start.replayId && (s.staging?.version === staged.result.version ? s.staging.state === 'active' : !!staged.result.activated);
  const diffBlock = start && !errorState && !live && (
    <section className="rb-stack-100" aria-labelledby="rb-diff-title">
      <h2 className="rb-section-title" id="rb-diff-title">
        {diffLabel}
      </h2>
      {start.sentences.length ? (
        <SentenceDiff sentences={start.sentences} page={s.sentences} label={diffLabel} />
      ) : (
        <p className="rb-p rb-subtle">
          No sentence differs from the version in force, so every request keeps its outcome. Try a different edit to see one.
        </p>
      )}
      {!editing && (
        <button type="button" className="rb-linkish" onClick={() => setEditing(true)}>
          {source?.kind === 'draft' ? 'Try a different edit' : 'Change the edit'}
        </button>
      )}
    </section>
  );

  // ---- notes (not previewed, older open requests)
  const notes = [...(view?.notes ?? start?.notes ?? [])];
  // A sentence not previewed is said once, on its line in the diff (UI gate 2 C-m); here only the other notes.
  const diffShowsNotPreviewed = (start?.sentences ?? []).some((x) => x.preview === 'not_previewed' || x.preview === 'no_rule');
  const notPreviewed = diffShowsNotPreviewed ? [] : (view?.notPreviewed ?? start?.notPreviewed ?? []);
  const notesBlock = !errorState && (notes.length > 0 || notPreviewed.length > 0) && (
    <SectionMessage appearance="information" title="Not in this preview">
      <ul className="rb-plain-list rb-stack-050">
        {notPreviewed.map((n, i) => (
          <li key={`np-${i}`}>
            {n.text}: {n.reason.replace(/; not previewed$/, '')}.
          </li>
        ))}
        {notes.map((n, i) => (
          <li key={`n-${i}`}>{n}</li>
        ))}
      </ul>
    </SectionMessage>
  );

  // ---- the stage bar: "Stage change", then the staged change's status (live from the editor's state while it waits)
  const stagedHere = staged && start && staged.replayId === start.replayId ? staged : null;
  const stagedView: StagingView | null = stagedHere
    ? s.staging && s.staging.version === stagedHere.result.version
      ? s.staging
      : {
        version: stagedHere.result.version,
        state: stagedHere.result.activated ? 'active' : 'staged',
        stagedAt: stagedHere.at,
        notPreviewed: stagedHere.result.notPreviewed,
        openAffected: stagedHere.result.openAffected,
        // live at once: the flag consumer is still working (task 16p: never "not checked" for that)
        ...(stagedHere.result.activated ? { flagged: 0, flagging: true as const } : {}),
      }
    : null;
  // THE target version: the server's (latest + 1), the same one stageChange stages (UI gate 2 C-B1a)
  const nextVersion = s.policy?.nextVersion ?? Math.max(s.policy?.latestVersion ?? 0, activeVersion ?? 0) + 1;
  const proposed = source?.kind === 'proposed';
  const stageBar = (openCount: number) => {
    if (stagedView) {
      const differs = stagedView.state === 'staged' && stagedView.publishedDiffers !== undefined;
      if (stagedView.state === 'staged' && (differs || stagedView.expired)) {
        // UI gate 2 C-M4: a warning, with the way out; the results below are dimmed as the earlier text's
        return (
          <SectionMessage
            appearance="warning"
            title={stagedView.expired ? `v${stagedView.version} expired before it went live` : `v${stagedView.version} didn't go live`}
            actions={[
              <SectionMessageAction key="again" onClick={() => rerun()}>Preview again</SectionMessageAction>,
              ...(onUnstage ? [<SectionMessageAction key="unstage" onClick={() => void unstageIt()}>Unstage</SectionMessageAction>] : []),
            ]}
          >
            <p className="rb-p">{stagedView.expired ? STAGING_EXPIRED : PUBLISHED_DIFFERS}</p>
          </SectionMessage>
        );
      }
      // at most one meta line: what to do (a proposed edit) or who then hears about it; the waiting line says the rest
      const stagedLine = stagedView.state === 'active'
        ? `v${stagedView.version} is in force in ${s.policy?.projectKey ?? 'the project'} now.`
        : proposed
          ? 'Make the same edit on the page and publish it. The published text must match what you previewed.'
          : openCount ? `Rulebook then comments on the ${plural(openCount, 'open request')} it affects.` : null;
      return (
        <div className="rb-stage-bar">
          <div className="rb-stack-050">
            {/* staged: the explicit waiting state (round-2 fix 7); the editor's status poll moves it to Active */}
            <StagingStatus staging={stagedView} waiting />
            {stagedLine && <p className="rb-meta">{stagedLine}</p>}
          </div>
          {stagedView.state !== 'active' && (
            <div className="rb-row">
              {onUnstage && (
                <Button isLoading={stageBusy} onClick={() => void unstageIt()}>
                  Unstage
                </Button>
              )}
              <Button appearance="primary" onClick={() => void openPage(pageId, true)}>
                Open page to publish
              </Button>
            </div>
          )}
        </div>
      );
    }
    const replaces = s.staging?.state === 'staged' ? ` · replaces v${s.staging.version}, staged ${shortDate(s.staging.stagedAt)}` : '';
    // After a refusal, staging this preview can't work: "Preview again" first (UI gate 2 C-m)
    const blocked = !!stageError;
    // a fragment: the bar must be a direct child of the results column for its sticky footer to follow the scroll
    return (
      <>
        {stageError && (
          <SectionMessage
            appearance="error"
            title="The change wasn't staged"
            actions={
              stageError.code === 'PREVIEW_AGAIN' || stageError.code === 'PREVIEW_EXPIRED'
                ? [<SectionMessageAction key="again" onClick={() => rerun()}>Preview again</SectionMessageAction>]
                : [<SectionMessageAction key="retry" onClick={() => setStageError(null)}>Try again</SectionMessageAction>]
            }
          >
            <p className="rb-p">{stageError.error}</p>
          </SectionMessage>
        )}
        <div className="rb-stage-bar">
          <div className="rb-stack-025">
            <p className="rb-p rb-strong">{stageCard(nextVersion, openCount).title}</p>
            <p className="rb-meta" id="rb-stage-help">
              {stageCard(nextVersion, openCount).help}
              {replaces}
            </p>
          </div>
          <div className="rb-row">
            <Button appearance="primary" isLoading={stageBusy} isDisabled={blocked} aria-describedby="rb-stage-help" onClick={() => void stageIt()}>
              Stage change
            </Button>
          </div>
        </div>
      </>
    );
  };

  // ---- results
  let results: ReactNode = null;
  let resultsShown = false;
  const nextWider = WINDOWS.find((d) => d > (start?.windowDays ?? windowDays));
  if (startError) {
    const narrow = startError.code === 'NARROW_WINDOW';
    const tooManyOpen = startError.code === 'TOO_MANY_OPEN';
    const src = source;
    results = (
      <SectionMessage
        appearance="warning"
        title={narrow ? 'Too many requests in this window' : tooManyOpen ? 'Too many open requests to preview' : "The preview didn't start"}
        actions={
          narrow && src
            ? WINDOWS.filter((d) => d < windowDays).map((d) => (
              <SectionMessageAction key={d} onClick={() => void run(src, d)}>{`Try the last ${d} days`}</SectionMessageAction>
            ))
            : src && !tooManyOpen
              ? [<SectionMessageAction key="again" onClick={() => void run(src, windowDays, true)}>Try again</SectionMessageAction>]
              : undefined
        }
      >
        <p className="rb-p">
          {narrow
            ? 'The preview replays every request in the window, up to 1,000. Pick a shorter window.'
            : tooManyOpen
              ? `${startError.error} Close or resolve older open requests in the project, then try again.`
              : startError.error}
        </p>
      </SectionMessage>
    );
  } else if (expired) {
    results = (
      <SectionMessage
        appearance="warning"
        title="This preview has expired"
        actions={[<SectionMessageAction key="again" onClick={() => rerun()}>Run it again</SectionMessageAction>]}
      >
        <p className="rb-p">Previews are kept for 14 days. Run it again to replay the requests as they are now.</p>
      </SectionMessage>
    );
  } else if (pollError) {
    results = (
      <SectionMessage
        appearance="error"
        title="Rulebook lost track of the preview"
        actions={[<SectionMessageAction key="again" onClick={() => setPollError(null)}>Check again</SectionMessageAction>]}
      >
        <p className="rb-p">{pollError}</p>
      </SectionMessage>
    );
  } else if (view?.status === 'failed' && !result) {
    results = (
      <SectionMessage
        appearance="error"
        title="The preview stopped"
        actions={[
          <SectionMessageAction key="again" onClick={() => rerun()}>Run it again</SectionMessageAction>,
          ...(windowDays > 7 ? [<SectionMessageAction key="short" onClick={() => changeWindow(7)}>Try the last 7 days</SectionMessageAction>] : []),
        ]}
      >
        <p className="rb-p">{view.error ?? "Rulebook couldn't finish reading the requests."} Nothing was changed.</p>
      </SectionMessage>
    );
  } else if (busy || (start && !result)) {
    results = <ProgressBlock start={start} view={view} />;
  } else if (result && groups && figures && windowStart && windowEnd && stagedView?.state === 'active') {
    // UI gate 2 C-M4: once live, the edit's what-if gives way to what is in force now
    resultsShown = true;
    results = (
      <div className="rb-stack-200">
        <section className="rb-stack-100" aria-labelledby="rb-live-title">
          <Heading size="xsmall" as="h2" id="rb-live-title">
            {`v${stagedView.version} is in force`}
          </Heading>
          <p className="rb-p">
            {`Jira checks ${s.policy?.projectKey ?? 'the project'} against v${stagedView.version} from now on.`}
            {!stagedView.flagging && (stagedView.flagged || stagedView.unchecked)
              ? ` Rulebook commented on ${plural(stagedView.flagged ?? 0, 'open request')} the change affects${stagedView.unchecked ? `; ${stagedView.unchecked} couldn't be checked` : ''}.`
              : openAffectedOf(result)
                ? ` Rulebook is commenting on the ${plural(openAffectedOf(result), 'open request')} the change affects.`
                : ''}
          </p>
        </section>
        {stageBar(openAffectedOf(result))}
      </div>
    );
  } else if (result && groups && figures && windowStart && windowEnd) {
    const empty = groups.past.length === 0;
    const failed = result.failed;
    const failedKeys = failed.flatMap((f) => f.keys);
    const openCount = openAffectedOf(result);
    const tabs: { key: TabKind; title: string; rows: ReplayRowView[] }[] = [
      { key: 'blocked', title: 'Newly blocked', rows: groups.newlyBlocked },
      { key: 'open', title: 'Open requests', rows: groups.openAffected },
      { key: 'unchanged', title: 'Unchanged', rows: groups.unchanged },
      ...(groups.newlyAllowed.length > 0 ? [{ key: 'allowed' as const, title: 'No longer blocked', rows: groups.newlyAllowed }] : []),
    ];
    // a loosening edit opens on what it lets through (UI gate 2 C-M12), not on an empty "Newly blocked"
    if (groups.newlyBlocked.length === 0 && groups.newlyAllowed.length > 0) tabs.unshift(tabs.pop()!);
    const stale = !!stagedView && stagedView.state === 'staged' && (stagedView.publishedDiffers !== undefined || !!stagedView.expired);
    resultsShown = true;
    const body = (
      <div className="rb-stack-300">
        {!empty && (
          <div className="rb-stack-200">
            <Headline parts={headlineParts(figures)} text={headline} />
            {result.partial && (
              <SectionMessage appearance="warning" title="Some requests couldn't be read">
                <p className="rb-p">The figures cover the requests Rulebook could read. These were left out:</p>
                <ul className="rb-plain-list rb-stack-050 rb-gap-050">
                  {failed.map((f, i) => (
                    <li key={i}>
                      {f.keys.length ? (
                        <>
                          <span className="rb-num">{f.keys.slice(0, 8).join(', ')}</span>
                          {f.keys.length > 8 ? ` and ${f.keys.length - 8} more` : ''}: {f.reason}
                        </>
                      ) : (
                        f.reason
                      )}
                    </li>
                  ))}
                </ul>
                {failedKeys.length > 0 && <p className="rb-meta rb-gap-050">{plural(failedKeys.length, 'request')} not previewed.</p>}
              </SectionMessage>
            )}
            {result.someHidden && (
              <p className="rb-meta">Requests you can't view in Jira are left out of these figures.</p>
            )}
          </div>
        )}
        <div className="rb-stack-150">
          {!editing && windowRow}
          {empty ? (
            <section className="rb-empty rb-stack-150" aria-labelledby="rb-preview-empty">
              <Heading size="small" as="h2" id="rb-preview-empty">
                {`No past requests in the last ${figures.windowDays} days`}
              </Heading>
              <p className="rb-p">{`Nothing went through ${s.rules.active[0]?.scope.transitionName ?? 'the governed transition'} in this window, so there is nothing to replay.`}</p>
              {nextWider && (
                <div className="rb-row">
                  <Button onClick={() => changeWindow(nextWider)}>{`Pick a wider window: last ${nextWider} days`}</Button>
                </div>
              )}
            </section>
          ) : (
            <OutcomeStrip rows={result.rows} windowStart={windowStart} windowEnd={windowEnd} label={headline} notRead={figures.notRead ?? 0} rules={result.rules ?? []} />
          )}
        </div>
        {!empty && (
          <Tabs id="rb-preview-tabs">
            {/* one row: short labels at 390 ("Blocked 12"), scrolling rather than wrapping if ever too long (C-M9, ruling 8) */}
            <div className="rb-tabs-scroll">
              <TabList>
                {tabs.map((t) => (
                  <Tab key={t.key}>
                    {narrow ? `${TAB_SHORT[t.key]} ${t.rows.length.toLocaleString('en-US')}` : `${t.title} (${t.rows.length.toLocaleString('en-US')})`}
                  </Tab>
                ))}
              </TabList>
            </div>
            {tabs.map((t) => (
              <TabPanel key={t.key}>
                <div className="rb-tab-body rb-stack-100">
                  <Rows rows={t.rows} host={host} kind={t.key} planField={planField} rules={result.rules ?? []} />
                </div>
              </TabPanel>
            ))}
          </Tabs>
        )}
        {feedback && <FeedbackPrompt onSave={(input) => safe(api.saveFeedback(input))} />}
        {/* the stage action last: a sticky footer bar that stays in reach while the results scroll (taste-1 ruling 3) */}
        {!stale && stageBar(openCount)}
      </div>
    );
    results = stale ? (
      <div className="rb-stack-200">
        {stageBar(openCount)}
        <div className="rb-stale">
          <p className="rb-meta rb-stale-note">These results are for the earlier text.</p>
          <div className="rb-stale-body">{body}</div>
        </div>
      </div>
    ) : (
      body
    );
  }

  return (
    <main className="rb-editor rb-impact">
      {header}
      <div className="rb-preview-body rb-stack-300">
        {editing && editBox}
        {diffBlock}
        {notesBlock}
        {!resultsShown && !editing && windowRow}
        {results}
      </div>
    </main>
  );
}
