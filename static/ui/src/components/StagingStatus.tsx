import { Lozenge } from './Lozenge';
import { notPreviewedText, stagingDisplay, stagingText, waitingText } from '../stagingCopy';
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

/**
 * `waiting` (the preview's stage bar after "Stage change", round-2 fix 7): a staged change reads as the explicit waiting
 * state, "Staged as v2 · waiting for the page to be published with this text", as the editor's staged banner does.
 */
export function StagingStatus({ staging, inRulebook = false, waiting = false }: { staging: StagingView; inRulebook?: boolean; waiting?: boolean }) {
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
        <span className={waiting && display === 'staged' ? 'rb-p' : 'rb-meta-inline'}>
          {waiting && display === 'staged' ? waitingText(staging.version) : stagingText(staging)}
        </span>
      </div>
      {extra && <p className="rb-meta">{extra}</p>}
    </div>
  );
}
