import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import Button from '@atlaskit/button/new';
import { Lozenge } from '../../components/Lozenge';
import { router } from '@forge/bridge';
import { api, consentSafe } from '../../api';
import { LinesSkeleton } from '../../components/Skeleton';
import { plural, type LozengeAppearance } from '../../format';
import { LoadError } from '../../components/LoadError';
import type { Host } from '../../host';
import type { HomeHealth, SampleStatusResult } from '../../types';
import { sampleNeedsAction } from '../../sampleResume';

const SampleSetup = lazy(() => import('../../components/SampleSetup').then((m) => ({ default: m.SampleSetup })));

const SAMPLE_TEXT: Record<SampleStatusResult['state'], { label: string; appearance: LozengeAppearance }> = {
  ready: { label: 'Ready', appearance: 'success' },
  running: { label: 'Setting up', appearance: 'information' },
  failed: { label: 'Stopped', appearance: 'danger' },
  stale: { label: 'Project deleted', appearance: 'warning' },
  not_set_up: { label: 'Not set up', appearance: 'neutral' },
};

/**
 * Health, sample status, app version. Read-only, except that a paused, stopped or stale sample setup offers its own
 * action here too (Continue setup, or set it up again: task C1), so it can always be resumed.
 */
export function Settings({ host, sample, onConsent }: { host: Host; sample: SampleStatusResult | null; onConsent: () => void }) {
  const [health, setHealth] = useState<HomeHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const safe = useMemo(() => consentSafe(onConsent), [onConsent]);

  const load = useCallback(async () => {
    setError(null);
    setHealth(null);
    const res = await safe(api.health());
    if (res.ok) setHealth(res.data);
    else setError(res.error);
  }, [safe]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) {
    return (
      <LoadError error={error} what="Rulebook's status" where="Jira" onRetry={() => void load()} />
    );
  }
  if (!health) return <LinesSkeleton lines={4} label="Loading Rulebook's status" />;

  const s = sample ? SAMPLE_TEXT[sample.state] : null;
  const open = (path?: string) => {
    if (path) void router.navigate(host.siteUrl ? `${host.siteUrl}${path}` : path);
  };
  return (
    <div className="rb-stack-300">
      <dl className="rb-settings">
        {/* "Health": what a not-checked decision's next step points to ("see Settings → Health", round-2 fix 2) */}
        <dt>Health</dt>
        <dd>
          <span className="rb-row rb-row--tight">
            {/* UI gate 2 J-m14: "Active", not "Working" */}
            <Lozenge appearance="success">Active</Lozenge>
            <span className="rb-meta-inline">Checking transitions on this site</span>
          </span>
        </dd>
        <dt>Rules in force</dt>
        {health.rulesActive === undefined ? (
          <dd className="rb-subtle">Only Jira admins see this count</dd>
        ) : (
          <dd className="rb-num">{plural(health.rulesActive, 'rule')} across this site</dd>
        )}
        {health.feedbackAnswers !== undefined && (
          <>
            <dt>Preview feedback</dt>
            <dd className="rb-num">{plural(health.feedbackAnswers, 'answer')} to “Did this preview change what you'd publish?”</dd>
          </>
        )}
        <dt>Sample data</dt>
        <dd>
          {s ? (
            <span className="rb-stack-075">
              <span className="rb-row rb-row--tight">
                <Lozenge appearance={s.appearance}>{s.label}</Lozenge>
                {sample?.view?.projectKey && <span className="rb-meta-inline">Project {sample.view.projectKey}</span>}
              </span>
              {sampleNeedsAction(sample) && (
                <Suspense fallback={<LinesSkeleton lines={2} label="Loading the sample setup" />}>
                  <SampleSetup siteUrl={host.siteUrl} embedded initial={sample} />
                </Suspense>
              )}
              {!sampleNeedsAction(sample) && sample?.view?.links && (
                <span className="rb-row">
                  {sample.view.links.page && <Button spacing="compact" onClick={() => open(sample.view?.links?.page)}>Open the policy page</Button>}
                  {sample.view.links.project && <Button spacing="compact" onClick={() => open(sample.view?.links?.project)}>Open {sample.view.projectKey}</Button>}
                </span>
              )}
            </span>
          ) : (
            <span className="rb-subtlest">Unknown</span>
          )}
        </dd>
        <dt>App version</dt>
        <dd className="rb-num">
          {health.appVersion ?? 'Unknown'}
        </dd>
        <dt>Data</dt>
        <dd>
          Policies, rules and decisions stay on this Atlassian site. A decision keeps only the field values its rule used and the approvers'
          names, nothing else from the request.
        </dd>
      </dl>
    </div>
  );
}
