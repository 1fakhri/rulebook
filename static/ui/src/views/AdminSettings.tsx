import { useCallback, useEffect, useMemo, useState } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import { router } from '@forge/bridge';
import { api, consentSafe } from '../api';
import { ProductHeader } from '../components/Brand';
import { NeedsAccess } from '../components/NeedsAccess';
import type { Host } from '../host';
import type { SampleStatusResult } from '../types';
import { Settings } from './home/Settings';

export const HOME_MODULE_KEY = 'rulebook-home';

/** `ari:cloud:ecosystem::extension/<appId>/<envId>/static/<moduleKey>` -> the Jira home's global page path. */
export function homePathFromLocalId(localId?: string): string | null {
  const m = /extension\/([0-9a-f-]{36})\/([0-9a-f-]{36})\//i.exec(localId ?? '');
  return m ? `/jira/apps/${m[1]}/${m[2]}` : null;
}

/**
 * Jira admin page ("Apps → Rulebook settings"): the same read-only status as the home's Settings tab, plus a way to
 * the home, where policies, decisions and Try your own live. Nothing here changes anything.
 */
export function AdminSettings({ host }: { host: Host }) {
  const [sample, setSample] = useState<SampleStatusResult | null>(null);
  const [needsAccess, setNeedsAccess] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const onConsent = useCallback(() => setNeedsAccess(true), []);
  const safe = useMemo(() => consentSafe(onConsent), [onConsent]);

  useEffect(() => {
    let live = true;
    void safe(api.sampleStatus()).then((res) => {
      if (live && res.ok) setSample(res.data);
    });
    return () => {
      live = false;
    };
  }, [safe, attempt]);

  const openHome = () => {
    void router.navigate({ target: 'module', moduleKey: HOME_MODULE_KEY }).catch(() => {
      const path = homePathFromLocalId(host.localId);
      if (path) void router.navigate(host.siteUrl ? `${host.siteUrl}${path}` : path);
    });
  };

  return (
    <div className="rb-home">
      <ProductHeader context="Settings" actions={<Button onClick={openHome}>Open Rulebook</Button>} />
      <header className="rb-home-header rb-stack-050">
        <Heading size="medium" as="h1">
          Site setup
        </Heading>
        <p className="rb-meta">How Rulebook is set up on this site. Policies, decisions and Try your own are in Apps → Rulebook.</p>
      </header>
      <div className="rb-admin-main">
        {needsAccess ? (
          <NeedsAccess
            onRetry={() => {
              setNeedsAccess(false);
              setAttempt((n) => n + 1);
            }}
          />
        ) : (
          <Settings key={attempt} host={host} sample={sample} onConsent={onConsent} />
        )}
      </div>
    </div>
  );
}
