import { plural } from './format';
import type { StagingView } from './types';

/** Copy of a staged change (Task 14), pure so it can be tested; StagingStatus renders it. */

/** "v2 staged · goes live on publish" / "v2 active · 3 requests flagged · 1 not checked" / the expired note. */
export function stagingText(s: StagingView): string {
  if (s.state === 'active') {
    if (s.unstagedLate) return `v${s.version} active (unstage came too late)`;
    const base = `v${s.version} active · ${plural(s.flagged ?? 0, 'request')} flagged`;
    return s.unchecked ? `${base} · ${s.unchecked} not checked` : base;
  }
  if (s.expired) return `v${s.version} staged · ${STAGING_EXPIRED}`;
  return `v${s.version} staged · goes live on publish`;
}

export const STAGING_EXPIRED = 'Staged change expired. Preview again.';

/** "1 sentence wasn't previewed; review it in Rulebook" (null when every sentence was previewed). */
export function notPreviewedText(s: StagingView, inRulebook = false): string | null {
  if (!s.notPreviewed || s.state !== 'staged' || s.expired) return null;
  const one = s.notPreviewed === 1;
  const head = `${plural(s.notPreviewed, 'sentence')} ${one ? "wasn't" : "weren't"} previewed`;
  return `${head}; review ${one ? 'it' : 'them'} ${inRulebook ? 'under Needs a human' : 'in Rulebook'}`;
}

export const PUBLISHED_DIFFERS = 'Published text differs from what you previewed. Preview again.';

