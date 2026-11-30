import { vi } from 'vitest';
import { AuthzError } from '../../src/security/authz';
import { createLimiter } from '../../src/security/limits';
import { MemoryRepo } from '../../src/store/memoryRepo';
import type { SampleDeps } from '../../src/sample/setup';
import { FakeSite } from './fakeSite';

export const JUDGE = '712020:judge';
export const ctx = (accountId = JUDGE) => ({ accountId, cloudId: 'cloud-1' });

/** A fake site, an in-memory repo, a real limiter on a controllable clock, and a switchable site-admin check. */
export function harness(opts: { admin?: boolean } = {}) {
  const site = new FakeSite(JUDGE);
  const repo = new MemoryRepo();
  const state = { admin: opts.admin !== false, now: new Date('2026-12-05T10:00:00Z') };
  const limiter = createLimiter(repo, () => state.now);
  site.clock = () => state.now;
  const guarded = vi.fn(limiter.guarded) as unknown as SampleDeps['guarded'];
  const assertSiteAdmin = vi.fn(async () => {
    if (!state.admin) throw new AuthzError();
  });
  const deps: SampleDeps = {
    repo, guarded, assertSiteAdmin, call: site.call as unknown as SampleDeps['call'], appId: 'app-1', now: () => state.now, budgetMs: 60_000,
  };
  /** Moves the clock past the sample limiter's window. */
  const later = (minutes = 11) => {
    state.now = new Date(state.now.getTime() + minutes * 60_000);
  };
  return { site, repo, deps, state, later, guarded: guarded as unknown as ReturnType<typeof vi.fn>, assertSiteAdmin };
}
