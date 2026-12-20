import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import Button from '@atlaskit/button/new';
import AddIcon from '@atlaskit/icon/core/add';
import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';
import Select from '@atlaskit/select';
import TextArea from '@atlaskit/textarea';
import { router } from '@forge/bridge';
import { TRY_EXAMPLE, TRY_TIP, plainSentence } from '../../../../src/domain/trySentence';
import { api, consentSafe } from '../api';
import { LoadError } from '../components/LoadError';
import { NeedsAccess } from '../components/NeedsAccess';
import { Enforcement } from '../components/Enforcement';
import { QuoteToRule } from '../components/QuoteToRule';
import { CardSkeleton, SkeletonLine } from '../components/Skeleton';
import { openEditorFromJira, openRovoSentence, type Host } from '../host';
import { TRY_SENTENCES, addedStep, canDraft, counterState, draftHint, exampleTransition, failedReadText, namedTransition, needsHumanText, tryErrorCopy, type FailedRead, type TrySentence } from '../tryModel';
import type { AdminProject, SampleStatusResult, TryCreated, TryDraft, TrySpaces, TryTransitions } from '../types';

/**
 * Try your own sentence (Rulebook home, Jira). Paste one sentence from your own policy, pick a project you administer
 * and one of its transitions, and see the rule Rulebook drafts from it against that project's own fields, groups and
 * transitions (the answer to apps with hard-coded rules). "Create policy page" puts the sentence on a Confluence page,
 * links it to the project and saves the rule as a draft; the editor then opens on it to approve. Nothing is enforced
 * from here.
 *
 * At most 500 characters: the live counter turns to an error past it and Draft is disabled. The text is never cut.
 */

type Option = { label: string; value: string };
type Load<T> = { state: 'loading' } | { state: 'error'; error: string; failed?: FailedRead } | { state: 'ready'; data: T };
type Result = { state: 'idle' } | { state: 'loading' } | { state: 'error'; error: string; failed?: FailedRead } | { state: 'done'; draft: TryDraft };
type Created = { state: 'idle' } | { state: 'busy' } | { state: 'error'; error: string; failed?: FailedRead } | { state: 'done'; page: TryCreated };
type RovoNote = 'opened' | 'unavailable' | null;

const EXAMPLE_RULE = {
  conditions: [{ fieldId: 'amount', fieldName: 'Amount', op: '>' as const, value: 500 }],
  exceptions: [],
  requirement: { group: 'Finance', minCount: 1 },
  scope: { transitionName: 'Pay refund' },
};

/** Every state of the view at one width, with space.200 between blocks (UI gate 2 J-m1). */
const Frame = ({ children }: { children: ReactNode }) => <div className="rb-try rb-stack-200">{children}</div>;

export function TryYourOwn({ host, sample, onConsent, onBack }: {
  host: Host; sample: SampleStatusResult | null; onConsent?: () => void;
  /** Arrived from the first-run screen: a way back to it (UI gate 2 J-M4). */
  onBack?: () => void;
}) {
  const [needsAccess, setNeedsAccess] = useState(false);
  const safe = useMemo(
    () =>
      consentSafe(() => {
        setNeedsAccess(true);
        onConsent?.();
      }),
    [onConsent],
  );
  const [projects, setProjects] = useState<Load<AdminProject[]>>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [text, setText] = useState('');
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const [transitions, setTransitions] = useState<Load<TryTransitions> | null>(null);
  const [transitionId, setTransitionId] = useState<string | null>(null);
  const [pickedByHand, setPickedByHand] = useState(false);
  /** The example last clicked in ("Sentences to try"), while the box still holds its text. */
  const [example, setExample] = useState<TrySentence | null>(null);
  const [result, setResult] = useState<Result>({ state: 'idle' });
  const [rovoNote, setRovoNote] = useState<RovoNote>(null);
  /** Rovo isn't on this site: Draft with Rovo stays off for this visit, with the reason beside it (UI gate 2 J-M6). */
  const [rovoOff, setRovoOff] = useState(false);
  /** Creatable spaces per project, for this visit: listing them asks Confluence once per space, so once is enough. */
  const spacesCache = useRef(new Map<string, TrySpaces>());
  /**
   * Pages created on this visit, per (project, transition, sentence): drafting the same sentence again shows the page
   * already made instead of offering Create policy page a second time (no duplicate "Policy: … 2" pages).
   */
  const createdPages = useRef(new Map<string, TryCreated>());
  const ids = { text: useId(), count: useId(), hint: useId(), project: useId(), transition: useId(), space: useId() };

  useEffect(() => {
    let live = true;
    setProjects({ state: 'loading' });
    void safe(api.listAdminProjects()).then((res) => {
      if (!live) return;
      if (res.ok) {
        setProjects({ state: 'ready', data: res.data });
        if (res.data.length === 1) setProjectKey(res.data[0].key);
      } else setProjects({ state: 'error', error: res.error });
    });
    return () => {
      live = false;
    };
  }, [safe, attempt]);

  useEffect(() => {
    if (!projectKey) {
      setTransitions(null);
      return;
    }
    let live = true;
    setTransitions({ state: 'loading' });
    setTransitionId(null);
    setPickedByHand(false);
    void safe(api.listTryTransitions(projectKey)).then((res) => {
      if (!live) return;
      setTransitions(res.ok ? { state: 'ready', data: res.data } : { state: 'error', error: res.error, failed: res.failed });
    });
    return () => {
      live = false;
    };
  }, [projectKey, safe]);

  // Until a transition is picked by hand, follow the one the sentence names ("... before Pay refund").
  const transitionList = useMemo(() => (transitions?.state === 'ready' ? transitions.data.transitions : []), [transitions]);
  const fromExample = !!example && example.text === text;
  useEffect(() => {
    if (pickedByHand || transitionList.length === 0) return;
    // a clicked example: only a transition whose name fits it, otherwise none, left for the person (taste-4 ruling 7)
    if (fromExample && example) {
      setTransitionId(exampleTransition(example, transitionList));
      return;
    }
    // one governed transition: it is the one (UI gate 2 J-M4)
    const named = transitionList.length === 1 ? transitionList[0].id : namedTransition(text, transitionList);
    if (named) setTransitionId(named);
  }, [text, transitionList, pickedByHand, example, fromExample]);

  // Any change to the inputs makes the shown result stale.
  useEffect(() => {
    setResult({ state: 'idle' });
    setRovoNote(null);
  }, [text, projectKey, transitionId]);

  const counter = counterState(text);
  const ready = canDraft(text, projectKey, transitionId);
  const transitionName = transitionList.find((t) => t.id === transitionId)?.name;

  const draft = useCallback(async () => {
    if (!projectKey || !transitionId) return;
    setResult({ state: 'loading' });
    const res = await safe(api.draftFromSentence({ text, projectKey, transitionId }));
    setResult(res.ok ? { state: 'done', draft: res.data } : { state: 'error', error: res.error, failed: res.failed });
  }, [safe, text, projectKey, transitionId]);

  const draftWithRovo = async () => {
    if (!projectKey) return;
    const note = await openRovoSentence(text.trim(), projectKey, transitionName);
    if (note === 'unavailable') {
      // fall back on its own: the strict draft appears under the note (UI gate 2 J-M6)
      setRovoOff(true);
      if (ready) await draft();
      setRovoNote('unavailable');
    } else setRovoNote(note);
  };
  /** One click fills the box; a transition the project has by the example's name replaces the current one, and one
   * picked by hand otherwise stays (left for the person). */
  const useSentence = (ex: TrySentence) => {
    setText(ex.text);
    setExample(ex);
    if (!pickedByHand || (transitionList.length > 0 && exampleTransition(ex, transitionList))) setPickedByHand(false);
  };
  const useExample = () => useSentence(TRY_SENTENCES[0]);
  const hint = draftHint(text, projectKey, transitionId);
  const drafting = result.state === 'loading';
  const drafted = result.state === 'done' || result.state === 'error';

  const back = onBack && (
    <p className="rb-p">
      <button type="button" className="rb-linkish" onClick={onBack}>
        ← Back to setup
      </button>
    </p>
  );
  if (needsAccess) {
    return (
      <Frame>
        {back}
        <NeedsAccess
          onRetry={() => {
            setNeedsAccess(false);
            setAttempt((n) => n + 1);
          }}
        />
      </Frame>
    );
  }
  if (projects.state === 'loading') return <Frame>{back}<TrySkeleton /></Frame>;
  if (projects.state === 'error') {
    return (
      <Frame>
        {back}
        <LoadError error={projects.error} what="your Jira projects" where="Jira" onRetry={() => setAttempt((n) => n + 1)} />
      </Frame>
    );
  }
  if (projects.data.length === 0) return <Frame>{back}<NotAdmin host={host} sample={sample} /></Frame>;

  const projectOptions: Option[] = projects.data.map((p) => ({ label: `${p.name} (${p.key})`, value: p.key }));
  const transitionOptions: Option[] = transitionList.map((t) => ({ label: t.name, value: t.id }));
  const project = projects.data.find((p) => p.key === projectKey);

  return (
    <div className="rb-try-layout">
      <div className="rb-try rb-stack-300">
        {back}
        <section className="rb-stack-150" aria-labelledby={`${ids.text}-label`}>
          <div className="rb-try-field">
            <label className="rb-label" id={`${ids.text}-label`} htmlFor={ids.text}>
              Policy sentence
            </label>
            {/* grows with the text up to about 6 lines (UI gate 2 J-m10) */}
            <TextArea
              id={ids.text}
              value={text}
              minimumRows={3}
              maxHeight="152px"
              resize="smart"
              isInvalid={counter.over}
              isRequired
              placeholder="Paste one sentence, as your policy says it"
              aria-describedby={counter.error ? `${ids.hint} ${ids.count}` : ids.count}
              onChange={(e) => setText(e.currentTarget.value)}
            />
            <div className="rb-try-under">
              {/* no helper under the field (UI gate 2 J-M4); the drafted rule's status line says what it was read against */}
              {counter.error ? (
                <p className="rb-field-error" id={ids.hint}>
                  {counter.error}
                </p>
              ) : (
                <span />
              )}
              <span className={`rb-try-count${counter.over ? ' is-over' : ''}`} id={ids.count}>
                <span className="rb-visually-hidden">Characters: </span>
                {counter.label}
              </span>
              <span className="rb-visually-hidden" aria-live="polite">
                {counter.announce}
              </span>
            </div>
          </div>

          <div className="rb-try-pickers">
            <div className="rb-try-picker">
              <label className="rb-label" htmlFor={ids.project}>
                Jira project
              </label>
              <Select<Option>
                inputId={ids.project}
                options={projectOptions}
                value={projectOptions.find((o) => o.value === projectKey) ?? null}
                placeholder="Choose a project"
                onChange={(o) => setProjectKey(o?.value ?? null)}
              />
            </div>
            <div className="rb-try-picker">
              <label className="rb-label" htmlFor={ids.transition}>
                Transition it applies to
              </label>
              {transitions?.state === 'loading' ? (
                <div role="status" aria-label="Loading the project's transitions">
                  <SkeletonLine width="100%" height={40} subtle />
                </div>
              ) : (
                <Select<Option>
                  inputId={ids.transition}
                  options={transitionOptions}
                  isDisabled={!projectKey || transitions?.state !== 'ready'}
                  value={transitionOptions.find((o) => o.value === transitionId) ?? null}
                  placeholder={projectKey ? 'Choose a transition' : 'Choose a project first'}
                  noOptionsMessage={() => 'This project has no workflow transitions Rulebook can check'}
                  onChange={(o) => {
                    setPickedByHand(true);
                    setTransitionId(o?.value ?? null);
                  }}
                />
              )}
              {transitions?.state === 'error' && (
                <p className="rb-field-error">{failedReadText(transitions.failed, projectKey) ?? transitions.error}</p>
              )}
            </div>
          </div>

          <div className="rb-row rb-try-actions">
            {/* once a draft is shown, Create policy page is the one primary (UI gate 2 J-M5) */}
            <Button
              appearance={drafted ? 'default' : 'primary'}
              isDisabled={!ready || drafting}
              isLoading={drafting}
              onClick={() => void draft()}
            >
              {drafted ? 'Redraft' : 'Draft rule'}
            </Button>
            {/* what Draft rule waits for, right beside it (taste-5 ruling 5); ADS disabled styling stays on the button */}
            {hint && <span className="rb-try-hint">{hint}</span>}
            <span className="rb-try-rovo">
              <Button isDisabled={text.trim() === '' || counter.over || !projectKey || drafting || rovoOff} onClick={() => void draftWithRovo()}>
                Draft with Rovo
              </Button>
              {!hint && rovoOff && <span className="rb-meta-inline">Rovo isn't available on this site.</span>}
            </span>
            <span className="rb-visually-hidden" aria-live="polite">
              {drafting ? 'Drafting…' : ''}
            </span>
          </div>
        </section>

        {rovoNote === 'opened' && (
          <SectionMessage appearance="information" title="Rovo opened with your sentence">
            <p className="rb-p">Rovo explains in chat the rule it would make. To keep a rule, draft it here and create the policy page.</p>
          </SectionMessage>
        )}
        {rovoNote === 'unavailable' && (
          <SectionMessage appearance="information" title="Rovo isn't available here, so Rulebook drafted without it">
            <p className="rb-p">Below is Rulebook's own strict reading of the sentence. It drafts only what it can check exactly.</p>
          </SectionMessage>
        )}

        <div aria-live="polite" className="rb-try-result">
          {result.state === 'loading' && <CardSkeleton label="Drafting the rule" />}
          {result.state === 'error' && <TryError error={result.error} failed={result.failed} projectKey={projectKey} onRetry={() => void draft()} />}
          {result.state === 'done' && result.draft.rule && project && transitionId && (
            <RuleResult
              host={host}
              draft={result.draft}
              text={text}
              project={project}
              transitionId={transitionId}
              safe={safe}
              spaceLabelId={ids.space}
              spacesCache={spacesCache.current}
              createdPages={createdPages.current}
            />
          )}
          {result.state === 'done' && result.draft.needsHuman !== undefined && (
            <NeedsHumanResult reason={result.draft.needsHuman} onUseExample={useExample} />
          )}
        </div>
      </div>
      {/* fills the page with a way in (taste-4 ruling 7): one click puts a sentence in the box */}
      <aside className="rb-try-aside" aria-labelledby={`${ids.text}-examples`}>
        <h2 className="rb-section-title" id={`${ids.text}-examples`}>
          Sentences to try
        </h2>
        <ul className="rb-plain-list rb-try-examples">
          {TRY_SENTENCES.map((ex) => (
            <li key={ex.text}>
              {/* an ADS subtle button that wraps (taste-5 ruling 5): medium weight, subtle text, the add glyph before it */}
              <button type="button" className="rb-try-example-btn" aria-pressed={text === ex.text} onClick={() => useSentence(ex)}>
                <span className="rb-try-example-icon" aria-hidden="true">
                  <AddIcon label="" color="currentColor" size="small" />
                </span>
                <span className="rb-try-example-text">{ex.text}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}

function TryError({ error, failed, projectKey, onRetry }: { error: string; failed?: FailedRead; projectKey: string | null; onRetry: () => void }) {
  const c = tryErrorCopy(error, projectKey, failed);
  return (
    <SectionMessage
      appearance={c.tone}
      title={c.title}
      actions={c.retry ? [<SectionMessageAction key="retry" onClick={onRetry}>Try again</SectionMessageAction>] : undefined}
    >
      <p className="rb-p">{c.body}</p>
    </SectionMessage>
  );
}

function NeedsHumanResult({ reason, onUseExample }: { reason: string; onUseExample: () => void }) {
  return (
    <SectionMessage
      appearance="warning"
      title="This sentence needs a human"
      actions={[
        <SectionMessageAction key="ex" onClick={onUseExample}>
          Use the example sentence
        </SectionMessageAction>,
      ]}
    >
      <div className="rb-stack-100">
        <p className="rb-p">Jira can't check it as written. {needsHumanText(reason)}</p>
        <p className="rb-p">
          Rulebook drafts a rule only when the sentence says exactly when, who approves and before which step. {TRY_TIP}
        </p>
      </div>
    </SectionMessage>
  );
}

type Safe = ReturnType<typeof consentSafe>;

function RuleResult(props: {
  host: Host;
  draft: TryDraft;
  text: string;
  project: AdminProject;
  transitionId: string;
  safe: Safe;
  spaceLabelId: string;
  spacesCache: Map<string, TrySpaces>;
  createdPages: Map<string, TryCreated>;
}) {
  const { host, draft, text, project, transitionId, safe, spaceLabelId, spacesCache, createdPages } = props;
  const createdKey = `${project.key}|${transitionId}|${plainSentence(text)}`;
  const cached = spacesCache.get(project.key);
  const [spaces, setSpaces] = useState<Load<TrySpaces>>(cached ? { state: 'ready', data: cached } : { state: 'loading' });
  const [spaceId, setSpaceId] = useState<string | null>(cached?.defaultSpaceId ?? null);
  const madeBefore = createdPages.get(createdKey);
  const [created, setCreated] = useState<Created>(madeBefore ? { state: 'done', page: madeBefore } : { state: 'idle' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (spacesCache.has(project.key) || createdPages.has(createdKey)) return;
    let live = true;
    setSpaces({ state: 'loading' });
    void safe(api.listCreatableSpaces(project.key)).then((res) => {
      if (!live) return;
      if (res.ok) {
        spacesCache.set(project.key, res.data);
        setSpaces({ state: 'ready', data: res.data });
        setSpaceId(res.data.defaultSpaceId);
      } else setSpaces({ state: 'error', error: res.error });
    });
    return () => {
      live = false;
    };
  }, [safe, project.key, attempt, spacesCache, createdPages, createdKey]);

  if (!draft.rule) return null;
  const create = async () => {
    if (!spaceId || created.state === 'busy') return;
    setCreated({ state: 'busy' });
    const res = await safe(api.createPolicyFromSentence({ text, projectKey: project.key, transitionId, spaceId }));
    // Kept even if this card was replaced while the page was being made, so the next draft shows it.
    if (res.ok) createdPages.set(createdKey, res.data);
    setCreated(res.ok ? { state: 'done', page: res.data } : { state: 'error', error: res.error, failed: res.failed });
  };
  const open = (pageId: string) => {
    void openEditorFromJira(host, pageId).catch(() => {});
  };
  const options: Option[] = spaces.state === 'ready' ? spaces.data.spaces.map((s) => ({ label: `${s.name} (${s.key})`, value: s.id })) : [];
  const added = draft.completed ? addedStep(text, draft.sentence) : null;

  return (
    <article className="rb-try-card rb-stack-200" aria-label="The drafted rule">
      <div className="rb-card-head">
        <span className="rb-row rb-row--tight">
          <span className="rb-strong">Draft rule</span>
          {/* the project is in its picker above, so it isn't repeated here (taste-4 ruling 3) */}
          <span className="rb-meta-inline">read against the project's own fields, groups and transitions</span>
        </span>
      </div>
      {/* the quote is the sentence as written; words Rulebook adds are an insertion, as the page will carry them (UI gate 2 J-M7) */}
      <QuoteToRule
        items={[{
          key: 's',
          n: 1,
          text: added ? (
            <>
              {added.written}{' '}
              <ins className="rb-ins">
                <span className="rb-visually-hidden">added by Rulebook: </span>
                {added.added}
              </ins>
              .
            </>
          ) : draft.sentence,
          note: added ? `“${added.added}” is from the transition you picked; the policy page carries it.` : undefined,
          noteTone: 'subtle',
        }]}
        rule={draft.rule}
      />

      <section className="rb-try-apply rb-stack-150" aria-labelledby={`${spaceLabelId}-title`}>
        {/* no explanation under the title: "Create policy page" says it (taste-4 ruling 3) */}
        <h2 className="rb-section-title" id={`${spaceLabelId}-title`}>
          Put it on a policy page
        </h2>

        {created.state === 'done' ? (
          <div className="rb-stack-150">
            {/* a page already there is information, not a success (UI gate 2 J-m7) */}
            <SectionMessage
              appearance={created.page.existing ? 'information' : 'success'}
              title={created.page.existing ? 'You already made a page for this sentence' : 'Policy page created'}
            >
              {created.page.existing ? (
                <p className="rb-p">
                  “{created.page.title}”{created.page.spaceKey ? ` in ${created.page.spaceKey}` : ''} already holds this sentence for {project.key}, so
                  Rulebook didn't create another page. Open it in the editor to review its rules.
                </p>
              ) : (
                <p className="rb-p">
                  “{created.page.title}”{created.page.spaceKey ? ` in ${created.page.spaceKey}` : ''}, with {created.page.saved} draft rule
                  {created.page.saved === 1 ? '' : 's'}. Approve {created.page.saved === 1 ? 'it' : 'them'} in the editor to put the policy in force.
                </p>
              )}
            </SectionMessage>
            {/* whether Jira runs the check on that transition (UI gate 2 J-B1) */}
            <Enforcement list={created.page.enforcement ? [created.page.enforcement] : undefined} />
            <div className="rb-row">
              <Button appearance="primary" onClick={() => open(created.page.pageId)}>
                Open in the editor
              </Button>
            </div>
          </div>
        ) : spaces.state === 'loading' ? (
          <div className="rb-stack-100" role="status" aria-label="Loading your Confluence spaces">
            <SkeletonLine width={160} height={12} />
            <SkeletonLine width="100%" height={40} subtle />
          </div>
        ) : spaces.state === 'error' ? (
          <LoadError error={spaces.error} what="your Confluence spaces" where="Confluence" onRetry={() => setAttempt((n) => n + 1)} />
        ) : spaces.data.spaces.length === 0 ? (
          <SectionMessage appearance="information" title="No Confluence space to add the page to">
            <p className="rb-p">
              You can't add pages in any space Rulebook can see. Ask a Confluence admin for a space you can add pages to, or paste the sentence on
              a page you can edit, choose Rulebook in its byline, then Turn into rules.
            </p>
          </SectionMessage>
        ) : (
          <div className="rb-try-create">
            <div className="rb-try-picker">
              <label className="rb-label" htmlFor={spaceLabelId}>
                Confluence space
              </label>
              <Select<Option>
                inputId={spaceLabelId}
                options={options}
                value={options.find((o) => o.value === spaceId) ?? null}
                placeholder="Choose a space"
                onChange={(o) => setSpaceId(o?.value ?? null)}
              />
            </div>
            <Button appearance="primary" isDisabled={!spaceId} isLoading={created.state === 'busy'} onClick={() => void create()}>
              Create policy page
            </Button>
          </div>
        )}
        {created.state === 'error' && (
          <SectionMessage appearance="error" title="Rulebook couldn't create the policy page">
            <p className="rb-p">{failedReadText(created.failed, project.key) ?? created.error}</p>
          </SectionMessage>
        )}
      </section>
    </article>
  );
}

/** No project the caller administers: drafting reads a project's catalogs, so it needs project admin. */
function NotAdmin({ host, sample }: { host: Host; sample: SampleStatusResult | null }) {
  const page = sample?.state === 'ready' ? sample.view?.links?.page : undefined;
  const open = () => {
    if (page) void router.navigate(host.siteUrl ? `${host.siteUrl}${page}` : page);
  };
  return (
    <div className="rb-stack-200">
      <SectionMessage
        appearance="information"
        title="You need to administer a Jira project to draft a rule"
        actions={page ? [<SectionMessageAction key="sample" onClick={open}>Open the sample policy</SectionMessageAction>] : undefined}
      >
        <p className="rb-p">
          Rulebook reads your sentence against one project's own fields, groups and transitions, so drafting needs Administer projects on it. Ask
          a project admin to try it, or see a sentence become a rule below{page ? ' and in the sample policy' : ''}.
        </p>
      </SectionMessage>
      <QuoteToRule
        label="Example: a policy sentence and the rule Rulebook makes from it"
        items={[{ key: 'ex', n: 1, text: TRY_EXAMPLE }]}
        rule={EXAMPLE_RULE}
      />
    </div>
  );
}

function TrySkeleton() {
  return (
    <div className="rb-stack-200" role="status" aria-label="Loading Try your own">
      <SkeletonLine width={120} height={12} />
      <SkeletonLine width="100%" height={84} subtle />
      <div className="rb-try-pickers">
        <SkeletonLine width="100%" height={40} subtle />
        <SkeletonLine width="100%" height={40} subtle />
      </div>
      <SkeletonLine width={200} height={32} />
    </div>
  );
}
