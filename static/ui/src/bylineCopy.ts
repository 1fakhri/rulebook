import { plural, shortDate } from './format';
import type { PolicyState } from './types';

/** Said on its own line while the page has an unpublished edit (post-submit fix A3), apart from what is in force. */
export const UNPUBLISHED_EDIT_LINE = 'You have an unpublished edit. Preview impact shows what it would change.';

/**
 * The byline's status line: the status lozenge, then "v1 since Nov 24 · Project RFS" (taste-1 ruling 8: the lozenge
 * moved here from beside each truncated sentence). The status is the listed rules': Active when any are in force, else
 * Draft. With an unpublished page edit, the line says what is in force ("In force · v1 since Nov 24"), and the edit is
 * said apart (UNPUBLISHED_EDIT_LINE), so the rules listed are never read as the edit's.
 */
export function bylineMeta(s: PolicyState): string {
  const p = s.policy;
  const parts: string[] = [];
  if (p?.activeVersion) parts.push(`${s.pageDraftDiffers ? 'In force · ' : ''}v${p.activeVersion} since ${shortDate(p.activeSince)}`);
  // A staged change says so on its own line (StagingStatus); a waiting draft is summarised here.
  if (s.staging?.state !== 'staged' && p && p.latestVersion && p.latestVersion !== p.activeVersion && (s.rules.draft.length || s.rules.staged.length)) {
    const waiting = s.rules.draft.length + s.rules.staged.length;
    parts.push(p.activeVersion ? `v${p.latestVersion} draft: ${plural(waiting, 'rule')} to review` : `v${p.latestVersion}, not in force yet`);
  }
  if (p?.projectKey) parts.push(`Project ${p.projectKey}`);
  return parts.join(' · ');
}
