import { Suspense, lazy } from 'react';
import { LinesSkeleton } from './components/Skeleton';
import type { Host } from './host';
import { Placeholder } from './views/Placeholder';

// One bundle per surface: the byline popup doesn't download the editor.
const Byline = lazy(() => import('./views/Byline').then((m) => ({ default: m.Byline })));
const Editor = lazy(() => import('./views/Editor').then((m) => ({ default: m.Editor })));
const Home = lazy(() => import('./views/Home').then((m) => ({ default: m.Home })));
const IssuePanel = lazy(() => import('./views/IssuePanel').then((m) => ({ default: m.IssuePanel })));
const AdminSettings = lazy(() => import('./views/AdminSettings').then((m) => ({ default: m.AdminSettings })));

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
    return (
      <Suspense fallback={fallback}>
        <Home host={host} />
      </Suspense>
    );
  }
  if (host.extensionType === 'jira:issuePanel') {
    return (
      <Suspense fallback={fallback}>
        <IssuePanel host={host} />
      </Suspense>
    );
  }
  if (host.extensionType === 'jira:adminPage') {
    return (
      <Suspense fallback={fallback}>
        <AdminSettings host={host} />
      </Suspense>
    );
  }
  // Only a module this app doesn't declare lands here.
  return <Placeholder title="Rulebook" line="Rulebook doesn't show anything in this part of the product. Open Apps → Rulebook in Jira." />;
}
