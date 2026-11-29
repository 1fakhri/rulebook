import { useCallback, useEffect, useRef, useState } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import SectionMessage from '@atlaskit/section-message';
import { router } from '@forge/bridge';
import { api } from '../api';
import type { SampleView } from '../types';

/**
 * Minimal "Set up the sample" trigger for the Jira global page (Task 11 replaces the home around it).
 * Calls sampleStart, then sampleStep until the setup is no longer running; each step is ~12 s of server work.
 */

const BUSY_WAIT_MS = 3000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function SampleSetup({ siteUrl }: { siteUrl?: string }) {
  const [view, setView] = useState<SampleView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    void api.sampleStatus().then((r) => {
      if (!alive.current) return;
      if (r.ok) setView(r.data);
      setLoaded(true);
    });
    return () => {
      alive.current = false;
    };
  }, []);

  const run = useCallback(async () => {
    setRunning(true);
    setError(null);
    let v: SampleView | null = view;
    if (!v || v.status !== 'running') {
      const r = await api.sampleStart();
      if (!r.ok) {
        setError(r.error);
        setRunning(false);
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
    setRunning(false);
  }, [view]);

  const open = (path?: string) => {
    if (!path) return;
    void router.navigate(siteUrl ? `${siteUrl}${path}` : path);
  };

  const p = view?.progress;
  const pct = p && p.total ? Math.round((100 * p.done) / p.total) : 0;
  const done = view?.status === 'done';
  const resumable = view?.status === 'running';

  return (
    <section className="rb-sample rb-stack-200" aria-labelledby="rb-sample-title">
      <Heading size="small" as="h2" id="rb-sample-title">
        {done ? 'The sample is ready' : 'Try Rulebook on sample data'}
      </Heading>
      {!done && (
        <p className="rb-p">
          Creates a Refunds (sample) project with 145 labelled refund requests and their approval history, a policy page in
          Confluence, and the Finance (sample) group with you in it. Takes about three minutes.
        </p>
      )}
      {done && view?.counts && (
        <p className="rb-p">
          {view.counts.past} past and {view.counts.open} open requests in {view.projectKey}. Open the policy page and turn it into rules.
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
        <SectionMessage appearance="warning" title="Setup paused">
          <p className="rb-p">{error}</p>
        </SectionMessage>
      )}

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
