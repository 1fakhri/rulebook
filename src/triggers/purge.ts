import { DEFAULT_REPLAY_RETENTION_DAYS, LIMITS_RETENTION_DAYS, STAGING_RETENTION_DAYS, type Repo } from '../store/repo';

/**
 * The daily scheduled trigger (manifest `scheduledTrigger` rulebook-daily-purge): replays older than 14 days (they
 * quote page text and request details) and limiter counters older than 2 days (the longest window is one hour;
 * security gate L6), and stagings older than 90 days with their notices (security gate 2 L5). Decisions and policy
 * versions are the audit and are kept until uninstall. Each purge is independent: one failing doesn't stop the others.
 */
export async function dailyPurge(deps: { repo: Repo; prepare?: () => Promise<void> }): Promise<{ replays: number; limits: number; stagings: number }> {
  await deps.prepare?.();
  const errName = (e: unknown) => (e instanceof Error ? e.name : 'UnknownError');
  const replays = await deps.repo.purgeReplays(DEFAULT_REPLAY_RETENTION_DAYS).catch((e) => {
    console.error(`daily purge: replays failed (${errName(e)})`);
    return 0;
  });
  const limits = await deps.repo.purgeLimits(LIMITS_RETENTION_DAYS).catch((e) => {
    console.error(`daily purge: limits failed (${errName(e)})`);
    return 0;
  });
  const stagings = await deps.repo.purgeStagings(STAGING_RETENTION_DAYS).catch((e) => {
    console.error(`daily purge: stagings failed (${errName(e)})`);
    return 0;
  });
  return { replays, limits, stagings };
}
