import { DEFAULT_REPLAY_RETENTION_DAYS, LIMITS_RETENTION_DAYS, type Repo } from '../store/repo';

/**
 * The daily scheduled trigger (manifest `scheduledTrigger` rulebook-daily-purge): replays older than 14 days (they
 * quote page text and request details) and limiter counters older than 2 days (the longest window is one hour;
 * security gate L6). Decisions, stagings and notices are never purged. Each purge is independent: one failing doesn't
 * stop the other.
 */
export async function dailyPurge(deps: { repo: Repo; prepare?: () => Promise<void> }): Promise<{ replays: number; limits: number }> {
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
  return { replays, limits };
}
