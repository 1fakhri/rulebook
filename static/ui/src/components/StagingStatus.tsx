import Lozenge from '@atlaskit/lozenge';
import { notPreviewedText, stagingDisplay, stagingText } from '../stagingCopy';
import type { StagingView } from '../types';

export { PUBLISHED_DIFFERS, STAGING_EXPIRED } from '../stagingCopy';

/**
 * The staged change's status (Task 14), shared by the byline, the editor header and the preview's stage bar:
 * "v2 staged · goes live on publish" with a "Staged" lozenge, then "v2 active · 3 requests flagged" with "Active".
 * The lozenge cross-fades Staged -> Active in 200 ms when the state changes while it is on screen (design direction,
 * Motion); with reduced motion the new lozenge simply replaces the old one. Both lozenges are always rendered (stacked
 * in one grid cell) so the swap is a pure opacity change in bundled CSS; the hidden one is aria-hidden.
 */
export function StagingLozenge({ state }: { state: StagingView['state'] }) {
  return (
    <span className="rb-xfade" data-state={state}>
      <span className="rb-xfade-item rb-xfade-staged" aria-hidden={state !== 'staged'}>
        <Lozenge appearance="information">Staged</Lozenge>
      </span>
      <span className="rb-xfade-item rb-xfade-active" aria-hidden={state !== 'active'}>
        <Lozenge appearance="success">Active</Lozenge>
      </span>
    </span>
  );
}

export function StagingStatus({ staging, inRulebook = false }: { staging: StagingView; inRulebook?: boolean }) {
  const extra = notPreviewedText(staging, inRulebook);
  const display = stagingDisplay(staging);
  return (
    <div className="rb-stack-050 rb-staging" role="status" aria-live="polite">
      <div className="rb-row rb-row--tight">
        {display === 'expired' || display === 'needs_preview' ? (
          // UI gate 2 C-M5: a change that can't go live is not shown as "Staged"
          <Lozenge appearance="warning">{display === 'expired' ? 'Expired' : 'Needs preview'}</Lozenge>
        ) : (
          <StagingLozenge state={staging.state} />
        )}
        <span className="rb-meta-inline">{stagingText(staging)}</span>
      </div>
      {extra && <p className="rb-meta">{extra}</p>}
    </div>
  );
}
