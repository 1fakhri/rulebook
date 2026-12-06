import { useCallback, useEffect, useRef, useState } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import SectionMessage from '@atlaskit/section-message';
import { router } from '@forge/bridge';
import { api } from '../api';
import { CONSENT_COPY, isConsentRejection } from '../consent';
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
};

export function SampleSetup({ siteUrl, embedded = false, initial = null }: Props) {
  const [status, setStatus] = useState<SampleStatusResult | null>(initial);
  const [view, setView] = useState<SampleView | null>(initial?.view ?? null);
  const [error, setError] = useState<string | null>(initial?.view?.error ?? null);
  const [running, setRunning] = useState(false);
  const [loaded, setLoaded] = useState(initial !== null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    if (initial) {
      return () => {
        alive.current = false;
      };
    }
    api
      .sampleStatus()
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
      .finally(() => alive.current && setLoaded(true));
    return () => {
      alive.current = false;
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

  // Not an admin: no ids or links, just whether there is a sample.
  if (loaded && status && !status.view && !status.canSetUp) {
    return (
      <section className={`${embedded ? '' : 'rb-sample '}rb-stack-100`} aria-label="Sample data">
        <Heading size={embedded ? 'xsmall' : 'small'} as={embedded ? 'h3' : 'h2'}>
          {status.state === 'ready' ? 'A sample is set up on this site' : 'Try Rulebook on sample data'}
        </Heading>
        <p className="rb-p">
          {status.state === 'ready'
            ? 'Look for the Refunds (sample) project and the "Sample: Refund & Payments Policy" page.'
            : 'A Jira admin can set up a sample project and policy page here.'}
        </p>
      </section>
    );
  }

  const p = view?.progress;
  const pct = p && p.total ? Math.round((100 * p.done) / p.total) : 0;
  const done = view?.status === 'done';
  const resumable = view?.status === 'running';
  const group = view?.group ?? 'Finance (sample)';

  return (
    <section className={`${embedded ? '' : 'rb-sample '}rb-stack-200`} aria-label="Sample data">
      {(!embedded || done) && (
        <Heading size={embedded ? 'xsmall' : 'small'} as={embedded ? 'h3' : 'h2'}>
          {done ? 'The sample is ready' : 'Try Rulebook on sample data'}
        </Heading>
      )}
      {!done && (
        <p className="rb-p">
          Creates a Refunds (sample) project with 145 labelled refund requests and their approval history, a policy page in
          Confluence, and the {group} group with you in it.{embedded ? '' : ' Takes about four minutes.'}
        </p>
      )}
      {done && view?.counts && (
        <p className="rb-p">
          {view.counts.past} past and {view.counts.open} open requests in {view.projectKey}, approved by {group}. Open the policy
          page and turn it into rules.
        </p>
      )}

      {p && (running || resumable) && (
        <div className="rb-stack-100">
          <div
            className="rb-progress"
            role="progressbar"
            aria-label="Sample setup progress"
            aria-valuemin={0}
            aria-valuemax={p.total}
            aria-valuenow={p.done}
          >
            <div className="rb-progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <p className="rb-meta" aria-live="polite">
            {p.label} ({pct}%)
          </p>
        </div>
      )}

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
        {!done && (
          <Button appearance="primary" isDisabled={!loaded || running} onClick={() => void run()}>
            {running ? 'Setting up…' : resumable ? 'Continue setup' : 'Set up the sample'}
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
