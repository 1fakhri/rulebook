import { plural } from './format';
import type { StagingView } from './types';

/** Copy of a staged change (Task 14), pure so it can be tested; StagingStatus renders it. */

/** "v2 staged · goes live on publish" / "v2 active · 3 requests flagged". */
export function stagingText(s: StagingView): string {
  if (s.state === 'active') return `v${s.version} active · ${plural(s.flagged ?? 0, 'request')} flagged`;
  return `v${s.version} staged · goes live on publish`;
}

/** "1 sentence wasn't previewed; review it in Rulebook" (null when every sentence was previewed). */
export function notPreviewedText(s: StagingView, inRulebook = false): string | null {
  if (!s.notPreviewed || s.state !== 'staged') return null;
  const one = s.notPreviewed === 1;
  const head = `${plural(s.notPreviewed, 'sentence')} ${one ? "wasn't" : "weren't"} previewed`;
  return `${head}; review ${one ? 'it' : 'them'} ${inRulebook ? 'under Needs a human' : 'in Rulebook'}`;
}

export const PUBLISHED_DIFFERS = 'Published text differs from what you previewed. Preview again.';

