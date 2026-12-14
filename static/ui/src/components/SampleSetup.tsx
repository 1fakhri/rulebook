import { useCallback, useEffect, useRef, useState } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import SectionMessage from '@atlaskit/section-message';
import { router } from '@forge/bridge';
import { api } from '../api';
import { CONSENT_COPY, isConsentRejection } from '../consent';
import { setupProgress } from '../sampleProgress';
import { firstLoadWithBackoff, retryKindOf } from '../firstLoad';
import { StoreWarming } from './StoreWarming';
import { SAMPLE_PAGE_TITLE, SAMPLE_PROJECT, SAMPLE_REQUESTS, SAMPLE_SPACE, sampleNames } from '../sampleCopy';
import type { SampleStatusResult, SampleView } from '../types';

/**
 * "Set up the sample" for the Rulebook home's first run (embedded in the onboarding's first path).
 * Calls sampleStart, then sampleStep until the setup is no longer running; each step is ~12 s of server work.
 * Non-admins only learn whether a sample is ready.
 */

const BUSY_WAIT_MS = 3000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Props = {
  siteUrl?: string;
  /** Inside a card that has its own heading: no box, no heading of its own. */
  embedded?: boolean;
  /** The status the home already loaded (skips the first sampleStatus call). */
  initial?: SampleStatusResult | null;
  /** "Try one sentence" (first run): the way on for someone who can't set up the sample. */
  onTry?: () => void;
};

export function SampleSetup({ siteUrl, embedded = false, initial = null, onTry }: Props) {
  const [status, setStatus] = useState<SampleStatusResult | null>(initial);
  const [view, setView] = useState<SampleView | null>(initial?.view ?? null);
  const [error, setError] = useState<string | null>(initial?.view?.error ?? null);
  const [running, setRunning] = useState(false);
  const [loaded, setLoaded] = useState(initial !== null);
  /** Its own first load is waiting for a brand-new database (Task 16n). */
  const [warming, setWarming] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    if (initial) {
      return () => {
        alive.current = false;
      };
    }
    // Its own first load waits for a brand-new database with backoff (Task 16n, firstLoad.ts): the card shows the calm
    // "Setting up" state meanwhile, and its button only once the status is known or the minute is up.
    const stop = new AbortController();
    firstLoadWithBackoff(() => api.sampleStatus(), retryKindOf, { signal: stop.signal, onWaiting: (kind) => setWarming(kind === 'warming') })
      .then((r) => {
        if (!alive.current) return;
        if (r.ok) {
          setStatus(r.data);
          setView(r.data.view ?? null);
          if (r.data.view?.error) setError(r.data.view.error);
        }
      })
      .catch((e) => {
        if (alive.current && isConsentRejection(e)) setError(CONSENT_COPY);
      })
      .finally(() => {
        if (!alive.current) return;
        setWarming(false);
        setLoaded(true);
      });
    return () => {
      alive.current = false;
      stop.abort();
    };
  }, []);

  const run = useCallback(async () => {
    setRunning(true);
    setError(null);
    try {
      let v: SampleView | null = view;
      if (!v || v.status !== 'running') {
        const r = await api.sampleStart();
        if (!r.ok) {
          setError(r.error);
          return;
        }
        v = r.data;
        setView(v);
      }
      while (alive.current && v.status === 'running') {
        const r = await api.sampleStep(v.setupId);
        if (!r.ok) {
          setError(r.error);
          break;
        }
        v = r.data;
        setView(v);
        if (v.error) {
          setError(v.error);
          break;
        }
        if (v.busy) await wait(BUSY_WAIT_MS);
      }
    } catch (e) {
      // Forge shows "Allow access"; once allowed, "Continue setup" resumes where it stopped.
      setError(isConsentRejection(e) ? CONSENT_COPY : "Rulebook couldn't do that right now. Try again in a moment.");
    } finally {
      if (alive.current) setRunning(false);
    }
  }, [view]);

  const open = (path?: string) => {
    if (!path) return;
    void router.navigate(siteUrl ? `${siteUrl}${path}` : path);
  };

  // Not an admin: no ids or links, just whether there is a sample. One heading (the card's), and a way on (UI gate 2 J-M2).
  if (loaded && status && !status.view && !status.canSetUp) {
    return (
      <section className={`${embedded ? '' : 'rb-sample '}rb-stack-150`} aria-label="Sample data">
        {!embedded && (
          <Heading size="small" as="h2">
            {status.state === 'ready' ? 'A sample is set up on this site' : 'Set up the sample'}
          </Heading>
        )}
        <p className="rb-p">
          {status.state === 'ready'
            ? `A sample is set up on this site: look for the ${SAMPLE_PROJECT} project and the “${SAMPLE_PAGE_TITLE}” page in ${SAMPLE_SPACE}.`
            : 'Only a Jira admin can create the sample. Ask your admin, or try one sentence of your own.'}
        </p>
        {onTry && (
          <div className="rb-row">
            <Button onClick={onTry}>Try one sentence</Button>
          </div>
        )}
      </section>
    );
  }

  const p = view?.progress;
  const shown = p ? setupProgress(p, running) : null;
  const done = view?.status === 'done';
  const resumable = view?.status === 'running';
  // The names the setup really used once it has them (a carried space keeps its own name); the planned ones before.
  const { project, space, group } = sampleNames(view);

  return (
    <section className={`${embedded ? '' : 'rb-sample '}rb-stack-200`} aria-label="Sample data">
      {(!embedded || done) && (
        <Heading size={embedded ? 'xsmall' : 'small'} as={embedded ? 'h3' : 'h2'}>
          {done ? 'The sample is ready' : 'Try Rulebook on sample data'}
        </Heading>
      )}
      {!done && !(p && (running || resumable)) &&
        (embedded ? (
          <>
            {/* what the sample holds: a plain list, figures in bold, no icons (taste-4 ruling 1) */}
            <ul className="rb-sample-list" aria-label="What the sample creates">
              <li>A refund policy page</li>
              <li>
                <strong className="rb-figure">{SAMPLE_REQUESTS}</strong> refund requests
              </li>
              <li>{group} approvers, with you in the group</li>
            </ul>
            <p className="rb-p">
              All sample data, in a new {project} project, {space} space and {group} group. Takes about four minutes.
            </p>
          </>
        ) : (
          <p className="rb-p">
            Creates sample data: the {project} project with {SAMPLE_REQUESTS} labelled refund requests and their approval history, a
            policy page in the {space} space, and the {group} group with you in it. Takes about four minutes.
          </p>
        ))}
      {done && view?.counts && (
        <p className="rb-p">
          {view.counts.past} past and {view.counts.open} open requests in {view.projectKey}, approved by {group}. Open the policy
          page and turn it into rules.
        </p>
      )}

      {p && shown && (running || resumable) && (
        <div className="rb-stack-100">
          {/* "Step 2 of 12: Creating the workflow" (UI gate 2 J-m5); the bar fills by steps, so no percentage can disagree
              with the step count (Task 16d); a paused bar is neutral, not brand blue */}
          <p className="rb-p rb-strong" aria-live="polite">
            {shown.headline}
          </p>
          <div
            className={`rb-progress${running ? '' : ' rb-progress--paused'}`}
            role="progressbar"
            aria-label="Sample setup progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(100 * shown.fraction)}
            aria-valuetext={shown.headline}
          >
            <div className="rb-progress-fill" style={{ width: `${(100 * shown.fraction).toFixed(1)}%` }} />
          </div>
          <p className="rb-meta">{shown.meta}</p>
        </div>
      )}

      {warming && <StoreWarming compact />}
      {error && (
        <SectionMessage appearance="warning" title={resumable ? 'Setup paused' : 'Setup stopped'}>
          <p className="rb-p">{error}</p>
        </SectionMessage>
      )}
      {view?.warnings?.map((w) => (
        <SectionMessage key={w} appearance="information" title="One more step">
          <p className="rb-p">{w}</p>
        </SectionMessage>
      ))}

      <div className="rb-row">
        {!done && !running && (
          <Button appearance="primary" isDisabled={!loaded} onClick={() => void run()}>
            {resumable ? 'Continue setup' : 'Set up the sample'}
          </Button>
        )}
        {view?.links?.page && (
          <Button appearance={done ? 'primary' : 'default'} onClick={() => open(view.links?.page)}>
            Open the policy page
          </Button>
        )}
        {view?.links?.project && <Button onClick={() => open(view.links?.project)}>Open {view.projectKey}</Button>}
      </div>
    </section>
  );
}
