import { plural } from './format';
import type { StagingView } from './types';

/** Copy of a staged change (Task 14), pure so it can be tested; StagingStatus renders it. */

/**
 * What the staged change's lozenge says (UI gate 2 C-M5): a staged change that can no longer go live (expired, or the
 * page was published with other text) is not "Staged".
 */
export type StagingDisplay = 'staged' | 'active' | 'expired' | 'needs_preview';
export function stagingDisplay(s: StagingView): StagingDisplay {
  if (s.state === 'active') return 'active';
  if (s.expired) return 'expired';
  if (s.publishedDiffers !== undefined) return 'needs_preview';
  return 'staged';
}

/**
 * "v2 staged · goes live on publish" / "v2 active · flagging 3 open requests…" while the flag pass runs / "v2 active · 3
 * requests flagged · 1 not checked" / why a staged change won't go live. "Not checked" is only ever a real outcome of
 * a finished flag pass (task 16p).
 */
export function stagingText(s: StagingView): string {
  if (s.state === 'active') {
    if (s.unstagedLate) return `Unstage arrived after publish; v${s.version} is in force.`;
    if (s.flagged === undefined) return `v${s.version} active`; // counts are for page editors who administer the project
    if (s.flagging && s.openAffected) return `v${s.version} active · flagging ${plural(s.openAffected, 'open request')}…`;
    const base = `v${s.version} active · ${plural(s.flagged, 'request')} flagged`;
    return s.unchecked ? `${base} · ${s.unchecked} not checked` : base;
  }
  if (s.expired) return `v${s.version} won't go live · staged more than 14 days ago`;
  if (s.publishedDiffers !== undefined) return `v${s.version} won't go live · page edit ${s.publishedDiffers} has other text`;
  return `v${s.version} staged · goes live on publish`;
}

/**
 * The waiting state after "Stage change" (mock-judge round 2, fix 7), in the editor and the preview: the change is
 * staged and nothing happens until the page is published with the previewed text. The editor's status poll moves it
 * on by itself when the publish lands (no new polling).
 */
export const waitingText = (version: number) => `Staged as v${version} · waiting for the page to be published with this text`;

export const STAGING_EXPIRED = 'Staged change expired. Preview again.';

/** "1 sentence wasn't previewed; review it in Rulebook" (null when every sentence was previewed). */
export function notPreviewedText(s: StagingView, inRulebook = false): string | null {
  if (!s.notPreviewed || s.state !== 'staged' || s.expired) return null;
  const one = s.notPreviewed === 1;
  const head = `${plural(s.notPreviewed, 'sentence')} ${one ? "wasn't" : "weren't"} previewed`;
  return `${head}; review ${one ? 'it' : 'them'} ${inRulebook ? 'under Needs a human' : 'in Rulebook'}`;
}

export const PUBLISHED_DIFFERS = 'Published text differs from what you previewed. Preview again.';

