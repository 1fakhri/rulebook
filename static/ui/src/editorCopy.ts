import type { PolicyState } from './types';

/**
 * The header's one meta line (taste-4 ruling 3): "v1 · live once approved · RFS". Dates and the version in force are
 * said by the rule groups below, so the header doesn't repeat them.
 */
export function versionMeta(p: PolicyState['policy'], awaitingApproval: boolean): string {
  if (!p) return 'Not turned into rules yet';
  const parts: string[] = [];
  const latest = p.latestVersion || p.activeVersion;
  if (latest) parts.push(`v${latest}`);
  if (awaitingApproval) {
    if (p.latestVersion && p.latestVersion !== p.activeVersion) parts.push(p.activeVersion ? 'live on the next page publish once approved' : 'live once approved');
    else parts.push('more rules live once approved');
  }
  if (p.projectKey) parts.push(p.projectKey);
  return parts.join(' · ');
}

/** "2 of 8 sentences mapped", for the version shown ("v2: …" while a new version waits). */
export function coverageLead(c: PolicyState['coverage'], activeVersion: number | null): string {
  const prefix = activeVersion && c.version && c.version !== activeVersion ? `v${c.version}: ` : '';
  return `${prefix}${c.mapped} of ${c.total} sentence${c.total === 1 ? '' : 's'} mapped`;
}
