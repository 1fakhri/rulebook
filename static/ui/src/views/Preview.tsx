import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';
import Tabs, { Tab, TabList, TabPanel } from '@atlaskit/tabs';
import TextArea from '@atlaskit/textarea';
import { router } from '@forge/bridge';
import { valueWords } from '../../../../src/domain/ruleWords';
import { api } from '../api';
import { FeedbackPrompt } from '../components/FeedbackPrompt';
import { OutcomeStrip } from '../components/OutcomeStrip';
import { SentenceDiff } from '../components/SentenceDiff';
import { SkeletonLine } from '../components/Skeleton';
import { PUBLISHED_DIFFERS, STAGING_EXPIRED, StagingStatus } from '../components/StagingStatus';
import { RESULT_APPEARANCE, RESULT_LABEL, plural, shortDate } from '../format';
import { openPage, type Host } from '../host';
import {
  editGroup, groupRows, headlineFigures, headlineParts, headlineText, outcomeOf, progressText, readableReason, runKey, windowChange,
  type HeadlinePart, type PreviewSource,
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
const PAGE_ROWS = 10;

type Safe = <T>(p: Promise<Result<T>>) => Promise<Result<T>>;
type Source = PreviewSource;
type StartError = { error: string; code?: string };

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Counts a figure up once (≤ 600 ms, ease-out); reduced motion shows the final value at once. */
function useCountUp(target: number, run: boolean): number {
  const [value, setValue] = useState(run && !reducedMotion() ? 0 : target);
  useEffect(() => {
    if (!run || reducedMotion()) {
      setValue(target);
      return;
    }
    let frame = 0;
    const t0 = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / 600);
      setValue(Math.round(target * (1 - Math.pow(1 - p, 3))));
      if (p < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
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

function Rows({ rows, host, open, planField }: { rows: ReplayRowView[]; host: Host; open: boolean; planField?: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, PAGE_ROWS);
  if (rows.length === 0) return <p className="rb-meta rb-tab-empty">None in this window.</p>;
  return (
    <div className="rb-stack-150">
      <div className="rb-table-wrap">
        <table className="rb-table rb-preview-table">
          <thead>
            <tr>
              <th scope="col">Request</th>
              <th scope="col" className="rb-num-col">Amount</th>
              <th scope="col">{planField ?? 'Details'}</th>
              <th scope="col">{open ? 'Approvals so far' : 'Approver at the time'}</th>
              <th scope="col" className="rb-cell-wide">Outcome and reason</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const url = issueUrl(host, r.key);
              const plan = planField ? r.values.find((v) => v.field === planField) : r.values[0];
              const approvers = r.approvers.filter((a) => a.decision === 'approved');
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
                      {r.key}
                    </a>
                    <span className="rb-meta">{open ? `Requested ${dayText(r.date)}` : dayText(r.date)}</span>
                  </td>
                  <td className="rb-num rb-num-col" data-label="Amount">
                    {r.amount !== undefined ? valueWords(r.amount, r.amountField ?? 'Amount') : <span className="rb-subtlest">–</span>}
                  </td>
                  <td data-label={planField ?? 'Details'}>{plan ? plan.value : <span className="rb-subtlest">–</span>}</td>
                  <td data-label={open ? 'Approvals so far' : 'Approver at the time'}>
                    {approvers.length ? (
                      <span className="rb-stack-025">
                        {approvers.map((a, i) => (
                          <span key={i} className="rb-block">
                            {a.name}
                            {a.late && <span className="rb-meta-inline"> · after the transition, so it didn't count</span>}
                          </span>
                        ))}
                      </span>
                    ) : (
                      <span className="rb-subtle">None</span>
                    )}
                  </td>
                  <td data-label="Outcome and reason">
                    <span className="rb-stack-050">
                      {!open && outcomeOf(r) === 'blocked' ? (
                        <span className="rb-row rb-row--tight">
                          <Lozenge appearance="danger">Blocked now</Lozenge>
                          <span className="rb-meta-inline">and under the edit</span>
                        </span>
                      ) : (
                        <span className="rb-row rb-row--tight">
                          <span className="rb-visually-hidden">{open ? 'Now: ' : 'Under the rules in force: '}</span>
                          <Lozenge appearance={RESULT_APPEARANCE[r.before]}>{RESULT_LABEL[r.before]}</Lozenge>
                          <span aria-hidden="true" className="rb-subtle">→</span>
                          <span className="rb-visually-hidden">under the edit: </span>
                          <Lozenge appearance={RESULT_APPEARANCE[r.after]}>{RESULT_LABEL[r.after]}</Lozenge>
                        </span>
                      )}
                      <span className="rb-reason-text">{readableReason(r.reason)}</span>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > PAGE_ROWS && !all && (
        <Button onClick={() => setAll(true)}>{`Show all ${rows.length.toLocaleString('en-US')}`}</Button>
      )}
    </div>
  );
}

function ProgressBlock({ start, view }: { start: StartReplayResult | null; view: ReplayView | null }) {
  const expected = view?.expected ?? start?.expected ?? 0;
  const status = view?.status ?? 'queued';
  const progress = view?.progress ?? 0;
  const text = start ? progressText(progress, expected, status) : 'Starting the preview…';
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
        <p className="rb-meta">Each request is judged as it was at the time it was paid, with the approvals it had then.</p>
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
    <header className="rb-editor-header rb-spread rb-spread--top">
      <div className="rb-stack-100">
        <p className="rb-eyebrow">Rulebook · Impact preview</p>
        <Heading size="large" as="h1">
          {s.title}
        </Heading>
        <p className="rb-meta">
          {activeVersion ? `Compared with v${activeVersion} in force since ${shortDate(s.policy?.activeSince)}` : 'No rules in force yet: compared with no rules'}
          {s.policy?.projectKey ? ` · Project ${s.policy.projectKey}` : ''}
        </p>
      </div>
      <Button appearance="subtle" onClick={onBack}>
        Back to rules
      </Button>
    </header>
  );

  if (!canPreview) {
    return (
      <main className="rb-editor rb-impact">
        {header}
        <div className="rb-shell-body">
          <SectionMessage
            appearance="information"
            title={!s.canEdit ? 'Previewing takes edit access' : 'Nothing to preview yet'}
            actions={[<SectionMessageAction key="back" onClick={onBack}>Back to rules</SectionMessageAction>]}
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

  // ---- 1. the edit
  const diffLabel = source?.kind === 'draft' ? 'The page draft' : 'Your edit';
  const editBox = (
    <section className="rb-stack-150 rb-preview-edit" aria-labelledby="rb-edit-title">
      <div className="rb-stack-050">
        <h2 className="rb-section-title" id="rb-edit-title">
          {differs ? 'Try a different edit' : 'Edit a sentence, then preview it'}
        </h2>
        <p className="rb-meta">
          {differs
            ? `The page ${s.pageDraftDiffers ? 'draft' : 'text'} is below. Change a sentence to see what that edit would do instead. Nothing is saved to the page.`
            : `This page matches ${activeVersion ? `v${activeVersion} in force` : 'its rules'}. Change a sentence below (for example an amount) to see what the edit would have done. One sentence per line; nothing is saved to the page.`}
        </p>
      </div>
      <TextArea
        aria-labelledby="rb-edit-title"
        value={draftText}
        minimumRows={Math.min(14, Math.max(4, s.sentences.length + 1))}
        resize="vertical"
        onChange={(e) => setDraftText(e.currentTarget.value)}
      />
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

  const diffBlock = start && (
    <section className="rb-stack-100" aria-labelledby="rb-diff-title">
      <h2 className="rb-section-title" id="rb-diff-title">
        {`${diffLabel} against ${activeVersion ? `v${activeVersion} in force` : 'no rules'}`}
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
  const notPreviewed = view?.notPreviewed ?? start?.notPreviewed ?? [];
  const notesBlock = (notes.length > 0 || notPreviewed.length > 0) && (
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

  // ---- window control (one row above the strip); off while a replay is starting, queued or running
  const replaying = busy || (!!start && !view?.result && view?.status !== 'failed' && !expired && !pollError);
  const windowRow = (
    <div className="rb-spread rb-spread--wrap rb-window-row">
      <div className="rb-row" role="group" aria-label="Requests from">
        <span className="rb-meta-inline">Requests from</span>
        {WINDOWS.map((d) => (
          <Button key={d} spacing="compact" isSelected={windowDays === d} aria-pressed={windowDays === d} isDisabled={replaying} onClick={() => changeWindow(d)}>
            {`Last ${d} days`}
          </Button>
        ))}
      </div>
      {windowStart && windowEnd && (
        <p className="rb-meta">
          {dayText(windowStart)} to {dayText(windowEnd)} · past requests judged as they were when paid
        </p>
      )}
    </div>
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
        ...(stagedHere.result.activated ? { flagged: 0, unchecked: stagedHere.result.activated.checking } : {}),
      }
    : null;
  const nextVersion = Math.max(s.policy?.latestVersion ?? 0, activeVersion ?? 0) + 1;
  const proposed = source?.kind === 'proposed';
  const stageBar = (openCount: number) => {
    if (stagedView) {
      const differs = stagedView.state === 'staged' && stagedView.publishedDiffers !== undefined;
      return (
        <div className="rb-stack-150">
          <div className="rb-stage-bar rb-stage-bar--done">
            <div className="rb-stack-050">
              <StagingStatus staging={stagedView} />
              <p className="rb-meta">
                {stagedView.state === 'active'
                  ? `v${stagedView.version} is in force in ${s.policy?.projectKey ?? 'the project'} now.`
                  : stagedView.expired
                    ? STAGING_EXPIRED
                    : differs
                    ? PUBLISHED_DIFFERS
                    : proposed
                      ? 'Make the same edit on the page and publish it. The published text must match what you previewed.'
                      : `Publish the page with this text to make it live.${openCount ? ` Rulebook then comments on the ${plural(openCount, 'open request')} it affects.` : ''}`}
              </p>
            </div>
            <div className="rb-row">
              {stagedView.state === 'active' ? (
                <Button appearance="primary" onClick={onBack}>
                  Back to rules
                </Button>
              ) : (
                <>
                  <Button appearance="subtle" onClick={onBack}>
                    Back to rules
                  </Button>
                  {onUnstage && (
                    <Button isLoading={stageBusy} onClick={() => void unstageIt()}>
                      Unstage
                    </Button>
                  )}
                  {differs || stagedView.expired ? (
                    <Button appearance="primary" onClick={() => rerun()}>
                      Preview again
                    </Button>
                  ) : (
                    <Button appearance="primary" onClick={() => void openPage(pageId, true)}>
                      Open page to publish
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      );
    }
    const notPreviewedCount = (view?.notPreviewed ?? start?.notPreviewed ?? []).length;
    const replaces = s.staging?.state === 'staged' ? ` It replaces v${s.staging.version}, staged ${shortDate(s.staging.stagedAt)}.` : '';
    return (
      <div className="rb-stack-150">
        <div className="rb-stage-bar">
          <div className="rb-stack-025">
            <p className="rb-p rb-strong">Stage this change</p>
            <p className="rb-meta" id="rb-stage-help">
              {`It goes live as v${nextVersion} when the page is published with this text.`}
              {openCount ? ` The ${plural(openCount, 'open request')} it affects then ${openCount === 1 ? 'gets' : 'get'} a comment.` : ''}
              {notPreviewedCount ? ` ${plural(notPreviewedCount, 'sentence')} ${notPreviewedCount === 1 ? "wasn't" : "weren't"} previewed: ${notPreviewedCount === 1 ? 'its rule stays' : 'their rules stay'} as before.` : ''}
              {replaces}
            </p>
          </div>
          <div className="rb-row">
            <Button appearance="subtle" onClick={onBack}>
              Back to rules
            </Button>
            <Button appearance="primary" isLoading={stageBusy} aria-describedby="rb-stage-help" onClick={() => void stageIt()}>
              Stage change
            </Button>
          </div>
        </div>
        {stageError && (
          <SectionMessage
            appearance="error"
            title="The change wasn't staged"
            actions={
              stageError.code === 'PREVIEW_AGAIN' || stageError.code === 'PREVIEW_EXPIRED'
                ? [<SectionMessageAction key="again" onClick={() => rerun()}>Preview again</SectionMessageAction>]
                : undefined
            }
          >
            <p className="rb-p">{stageError.error}</p>
          </SectionMessage>
        )}
      </div>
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
  } else if (result && groups && figures && windowStart && windowEnd) {
    const empty = groups.past.length === 0;
    const failed = result.failed;
    const failedKeys = failed.flatMap((f) => f.keys);
    const tabs = [
      { key: 'blocked', title: 'Would have been blocked', rows: groups.newlyBlocked, open: false },
      { key: 'open', title: 'Open requests affected', rows: groups.openAffected, open: true },
      { key: 'unchanged', title: 'Unchanged', rows: groups.unchanged, open: false },
      ...(groups.newlyAllowed.length > 0 ? [{ key: 'allowed', title: 'Would no longer be blocked', rows: groups.newlyAllowed, open: false }] : []),
    ];
    resultsShown = true;
    results = (
      <div className="rb-stack-300">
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
          {result.hidden > 0 && (
            <p className="rb-meta">{plural(result.hidden, 'request')} you can't view in Jira {result.hidden === 1 ? 'is' : 'are'} left out of these figures.</p>
          )}
        </div>
        <div className="rb-stack-150">
          {windowRow}
          {empty ? (
            <section className="rb-empty rb-stack-150" aria-labelledby="rb-preview-empty">
              <Heading size="small" as="h2" id="rb-preview-empty">
                No past requests in this window
              </Heading>
              <p className="rb-p">Nothing went through {s.rules.active[0]?.scope.transitionName ?? 'the governed transition'} in the last {figures.windowDays} days, so there is nothing to replay.</p>
              {nextWider && (
                <div className="rb-row">
                  <Button onClick={() => changeWindow(nextWider)}>{`Pick a wider window: last ${nextWider} days`}</Button>
                </div>
              )}
            </section>
          ) : (
            <OutcomeStrip rows={result.rows} windowStart={windowStart} windowEnd={windowEnd} label={headline} />
          )}
        </div>
        {stageBar(groups.openAffected.length)}
        <Tabs id="rb-preview-tabs">
          <TabList>
            {tabs.map((t) => (
              <Tab key={t.key}>{`${t.title} (${t.rows.length.toLocaleString('en-US')})`}</Tab>
            ))}
          </TabList>
          {tabs.map((t) => (
            <TabPanel key={t.key}>
              <div className="rb-tab-body">
                <Rows rows={t.rows} host={host} open={t.open} planField={planField} />
              </div>
            </TabPanel>
          ))}
        </Tabs>
        {feedback && <FeedbackPrompt onSave={(input) => safe(api.saveFeedback(input))} />}
      </div>
    );
  }

  return (
    <main className="rb-editor rb-impact">
      {header}
      <div className="rb-preview-body rb-stack-300">
        {editing && editBox}
        {diffBlock}
        {notesBlock}
        {!resultsShown && windowRow}
        {results}
      </div>
    </main>
  );
}
