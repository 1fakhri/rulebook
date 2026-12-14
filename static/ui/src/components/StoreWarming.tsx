import Spinner from '@atlaskit/spinner';
import { WARMING_BODY, WARMING_TITLE } from '../firstLoad';

/**
 * The first minute after install (Task 16n): Rulebook's database is still being set up, so the first load waits and
 * retries by itself. A calm state, never the red error: an ADS spinner, what is happening and how long it takes.
 */
export function StoreWarming({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`rb-warming${compact ? ' rb-warming--compact' : ''}`} role="status" aria-live="polite">
      <Spinner size={compact ? 'small' : 'medium'} label="Setting up Rulebook" />
      <div className="rb-stack-050">
        <p className="rb-warming-title">{WARMING_TITLE}</p>
        <p className="rb-meta">{WARMING_BODY}</p>
      </div>
    </div>
  );
}
