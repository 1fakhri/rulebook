import { useCallback, useEffect, useMemo, useState } from 'react';
import Button from '@atlaskit/button/new';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';
import { router } from '@forge/bridge';
import { api, consentSafe } from '../../api';
import { LinesSkeleton } from '../../components/Skeleton';
import { plural } from '../../format';
import type { Host } from '../../host';
import type { HomeHealth, SampleStatusResult } from '../../types';

const SAMPLE_TEXT: Record<SampleStatusResult['state'], { label: string; appearance: 'success' | 'inprogress' | 'removed' | 'moved' | 'default' }> = {
  ready: { label: 'Ready', appearance: 'success' },
  running: { label: 'Setting up', appearance: 'inprogress' },
  failed: { label: 'Stopped', appearance: 'removed' },
  stale: { label: 'Project deleted', appearance: 'moved' },
  not_set_up: { label: 'Not set up', appearance: 'default' },
};

/** Read-only: health, sample status, app version. Nothing here changes anything. */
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
      <SectionMessage appearance="error" title="Rulebook couldn't read its status" actions={[<SectionMessageAction key="r" onClick={() => void load()}>Try again</SectionMessageAction>]}>
        <p className="rb-p">{error}</p>
      </SectionMessage>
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
        <dt>Status</dt>
        <dd>
          <span className="rb-row rb-row--tight">
            <Lozenge appearance="success">Working</Lozenge>
            <span className="rb-meta-inline">Storage answered just now</span>
          </span>
        </dd>
        <dt>Rules in force</dt>
        {health.rulesActive === undefined ? (
          <dd className="rb-subtlest">Visible to Jira admins</dd>
        ) : (
          <dd className="rb-num">{plural(health.rulesActive, 'rule')} across this site</dd>
        )}
        <dt>Sample data</dt>
        <dd>
          {s ? (
            <span className="rb-stack-075">
              <span className="rb-row rb-row--tight">
                <Lozenge appearance={s.appearance}>{s.label}</Lozenge>
                {sample?.view?.projectKey && <span className="rb-meta-inline">Project {sample.view.projectKey}</span>}
              </span>
              {sample?.view?.links && (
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
          {health.environment ? <span className="rb-meta-inline"> · {health.environment.toLowerCase()}</span> : null}
        </dd>
        <dt>Data</dt>
        <dd>
          Policies, rules and decisions stay in this site's Forge storage. Decisions keep the field values a rule used and the approvers'
          names, never other issue data.
        </dd>
      </dl>
    </div>
  );
}
