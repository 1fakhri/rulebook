import { Suspense, lazy } from 'react';
import { LinesSkeleton } from './components/Skeleton';
import type { Host } from './host';
import { Placeholder } from './views/Placeholder';

// One bundle per surface: the byline popup doesn't download the editor.
const Byline = lazy(() => import('./views/Byline').then((m) => ({ default: m.Byline })));
const Editor = lazy(() => import('./views/Editor').then((m) => ({ default: m.Editor })));
const SampleSetup = lazy(() => import('./components/SampleSetup').then((m) => ({ default: m.SampleSetup })));

const PLACEHOLDERS: Record<string, { title: string; line: string }> = {
  'jira:globalPage': { title: 'Rulebook', line: 'Home: your approved policies and what they enforce across Jira projects.' },
  'jira:issuePanel': { title: 'Rulebook', line: 'Issue panel: the policies that apply to this issue.' },
  'jira:adminPage': { title: 'Rulebook', line: 'Settings: configure Rulebook for this site.' },
};

const fallback = (
  <div style={{ padding: 'var(--ds-space-200)' }}>
    <LinesSkeleton lines={3} label="Loading Rulebook" />
  </div>
);

export function App({ host }: { host: Host }) {
  if (host.extensionType === 'confluence:contentBylineItem') {
    return (
      <Suspense fallback={fallback}>
        <Byline host={host} />
      </Suspense>
    );
  }
  if (host.extensionType === 'confluence:globalPage') {
    return (
      <Suspense fallback={fallback}>
        <Editor host={host} />
      </Suspense>
    );
  }
  if (host.extensionType === 'jira:globalPage') {
    // Placeholder home until Task 11; the sample setup trigger is its own component.
    const home = PLACEHOLDERS['jira:globalPage'];
    return (
      <>
        <Placeholder title={home.title} line={home.line} />
        <div style={{ padding: '0 var(--ds-space-200) var(--ds-space-200)' }}>
          <Suspense fallback={fallback}>
            <SampleSetup siteUrl={host.siteUrl} />
          </Suspense>
        </div>
      </>
    );
  }
  const v = PLACEHOLDERS[host.extensionType] ?? { title: 'Rulebook', line: 'This view is not available here.' };
  return <Placeholder title={v.title} line={v.line} />;
}
