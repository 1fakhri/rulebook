import { describe, expect, it } from 'vitest';
import { LIMITS, LIMIT_MESSAGE, LimitError, REFUSED, createLimiter, type LimitKind } from '../../src/security/limits';
import { DRAFTING_TTL_MS } from '../../static/ui/src/prefs';
import { STAGED_WATCH_MS, pollsWithin } from '../../static/ui/src/pollSchedule';
import { STAGING_WATCH_POLLS } from '../../static/ui/src/stagingWatch';
import { MemoryRepo } from '../../src/store/memoryRepo';
import { windowStartIso } from '../../src/store/repo';

const T0 = new Date('2026-03-01T10:05:00.000Z');
const setup = () => {
  let now = T0;
  const repo = new MemoryRepo();
  const { guarded } = createLimiter(repo, () => now);
  return { repo, guarded, setNow: (d: Date) => { now = d; } };
};
const ok = async () => 'done';
const refused = async () => REFUSED;
const k = (user: string) => ({ user });

describe('limiter', () => {
  it('replay limited to 6/user/hour and 20/install/hour', async () => {
    const { guarded } = setup();
    for (let i = 0; i < 6; i++) expect(await guarded(k('u1'), 'replay', ok)).toBe('done');
    await expect(guarded(k('u1'), 'replay', ok)).rejects.toThrow(LimitError);
    // other users in the same installation: 14 more allowed (6 used so far), then the install cap hits
    let n = 6;
    for (const u of ['u2', 'u3', 'u4']) {
      for (let i = 0; i < 6 && n < 20; i++, n++) expect(await guarded(k(u), 'replay', ok)).toBe('done');
    }
    expect(n).toBe(20);
    await expect(guarded(k('u4'), 'replay', ok)).rejects.toThrow(LIMIT_MESSAGE);
  });

  it('refund only when refused before queue push', async () => {
    const { guarded } = setup();
    // refused-before-push results never consume the quota
    for (let i = 0; i < 10; i++) expect(await guarded(k('u1'), 'replay', refused)).toBe(REFUSED);
    for (let i = 0; i < 6; i++) await guarded(k('u1'), 'replay', ok);
    await expect(guarded(k('u1'), 'replay', ok)).rejects.toThrow(LimitError);
    // a thrown error after the costly step still counts
    const s = setup();
    for (let i = 0; i < 6; i++) await expect(s.guarded(k('u1'), 'replay', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    await expect(s.guarded(k('u1'), 'replay', ok)).rejects.toThrow(LimitError);
  });

  it('draft is 30/user/hour', async () => {
    const { guarded } = setup();
    for (let i = 0; i < 30; i++) await guarded(k('u1'), 'draft', ok);
    await expect(guarded(k('u1'), 'draft', ok)).rejects.toThrow(LimitError);
    expect(await guarded(k('u2'), 'draft', ok)).toBe('done');
  });

  /** Fills `kind` to its user cap for enough users to reach the install cap; returns the caps used. */
  async function userThenInstall(kind: LimitKind) {
    const { repo, guarded } = setup();
    const [user, install] = LIMITS[kind].buckets;
    expect(user.scope).toBe('user');
    for (let i = 0; i < user.limit; i++) await guarded(k('u0'), kind, ok);
    await expect(guarded(k('u0'), kind, ok)).rejects.toThrow(LimitError);
    const w = windowStartIso(T0, LIMITS[kind].windowSeconds);
    // the refused try never reached the install bucket
    expect(await repo.reserveLimit(`${kind}:install:install`, w)).toBe(user.limit + 1);
    await repo.refundLimit(`${kind}:install:install`, w);
    let used = user.limit;
    for (let u = 1; used < install.limit; u++) {
      for (let i = 0; i < user.limit && used < install.limit; i++, used++) await guarded(k(`u${u}`), kind, ok);
    }
    await expect(guarded(k('fresh'), kind, ok)).rejects.toThrow(LIMIT_MESSAGE);
    expect(await repo.reserveLimit(`${kind}:user:fresh`, w)).toBe(1); // its user point was handed back
    return { user: user.limit, install: install.limit };
  }

  it('draft has an install bucket after the user bucket (security gate 2 L7)', async () => {
    expect(LIMITS.draft.buckets.map((b) => b.scope)).toEqual(['user', 'install']);
    expect(await userThenInstall('draft')).toEqual({ user: 30, install: 300 });
  });

  it('browse is per user, then per install (security gate 2 M1(a))', async () => {
    expect(await userThenInstall('browse')).toEqual({ user: LIMITS.browse.buckets[0].limit, install: LIMITS.browse.buckets[1].limit });
  });

  it('browse covers an hour of heavy normal use: two Rovo drafts and a staged change watched (editor and byline), plus 40 page loads', () => {
    const heavyHour = 2 * pollsWithin(DRAFTING_TTL_MS) + pollsWithin(STAGED_WATCH_MS) + STAGING_WATCH_POLLS + 40;
    expect(LIMITS.browse.windowSeconds).toBe(3600);
    expect(heavyHour).toBeLessThanOrEqual(LIMITS.browse.buckets[0].limit);
    // and the install cap holds at least ten such users
    expect(10 * heavyHour).toBeLessThanOrEqual(LIMITS.browse.buckets[1].limit);
  });

  it('check (check-policy, Rovo and MCP) is 60/user/hour, then 1,000/install/hour, apart from read (Run 8 L3)', async () => {
    expect(await userThenInstall('check')).toEqual({ user: 60, install: 1000 });
    // a full check bucket leaves the shared read bucket untouched
    const { guarded } = setup();
    for (let i = 0; i < 60; i++) await guarded(k('u1'), 'check', ok);
    await expect(guarded(k('u1'), 'check', ok)).rejects.toThrow(LimitError);
    expect(await guarded(k('u1'), 'read', ok)).toBe('done');
  });

  it('panel is 240/user/hour, then 5,000/install/hour (security gate 2 L1)', async () => {
    expect(await userThenInstall('panel')).toEqual({ user: 240, install: 5000 });
  });

  it("userRead (work done with the caller's own token) has a user bucket only (security gate 2 L1)", async () => {
    expect(LIMITS.userRead.buckets).toEqual([{ scope: 'user', limit: 60 }]);
    const { guarded } = setup();
    for (let i = 0; i < 60; i++) await guarded(k('u1'), 'userRead', ok);
    await expect(guarded(k('u1'), 'userRead', ok)).rejects.toThrow(LimitError);
    for (let u = 2; u <= 20; u++) expect(await guarded(k(`u${u}`), 'userRead', ok)).toBe('done');
  });

  it('read is 60/user/hour, then 600/install/hour; the user bucket is reserved first', async () => {
    const { repo, guarded } = setup();
    for (let i = 0; i < 60; i++) await guarded(k('u1'), 'read', ok);
    await expect(guarded(k('u1'), 'read', ok)).rejects.toThrow(LimitError);
    const w = windowStartIso(T0, 3600);
    // u1's 61st try was refused by its user bucket and never reached the install bucket
    expect(await repo.reserveLimit('read:install:install', w)).toBe(61);
    await repo.refundLimit('read:install:install', w);
    // 9 more users x 60 = 600 in the installation; then everyone is refused, a fresh user included
    for (let u = 2; u <= 10; u++) for (let i = 0; i < 60; i++) await guarded(k(`u${u}`), 'read', ok);
    await expect(guarded(k('fresh'), 'read', ok)).rejects.toThrow(LIMIT_MESSAGE);
    expect(await repo.reserveLimit('read:user:fresh', w)).toBe(1); // its user point was handed back
  });

  it('sample is once per installation per 10 minutes', async () => {
    const { guarded, setNow } = setup(); // 10:05 -> window 10:00-10:10
    await guarded(k('u1'), 'sample', ok);
    await expect(guarded(k('u2'), 'sample', ok)).rejects.toThrow(LimitError);
    setNow(new Date('2026-03-01T10:10:00.000Z'));
    expect(await guarded(k('u2'), 'sample', ok)).toBe('done');
  });

  it('window rollover resets the counters', async () => {
    const { guarded, setNow } = setup();
    for (let i = 0; i < 6; i++) await guarded(k('u1'), 'replay', ok);
    await expect(guarded(k('u1'), 'replay', ok)).rejects.toThrow(LimitError);
    setNow(new Date('2026-03-01T11:00:00.000Z'));
    expect(await guarded(k('u1'), 'replay', ok)).toBe('done');
  });

  it('refund never goes below zero and never into a different window', async () => {
    const { repo, guarded, setNow } = setup();
    // refund on an empty row stays at zero: next reserve returns 1
    await repo.refundLimit('b', 'w1');
    expect(await repo.reserveLimit('b', 'w1')).toBe(1);
    await repo.refundLimit('b', 'w1');
    await repo.refundLimit('b', 'w1');
    expect(await repo.reserveLimit('b', 'w1')).toBe(1);
    // a run that spans the window boundary refunds the window it reserved in
    const w1 = windowStartIso(T0, 3600);
    const later = new Date('2026-03-01T11:00:01.000Z');
    await guarded(k('u1'), 'draft', async () => {
      setNow(later); // clock moves into the next hour mid-run
      return REFUSED;
    });
    expect(await repo.reserveLimit('draft:user:u1', w1)).toBe(1); // refunded in the old window
    expect(await repo.reserveLimit('draft:user:u1', windowStartIso(later, 3600))).toBe(1); // new window untouched
  });

  it('a refusal by the second bucket refunds the first', async () => {
    const { repo, guarded } = setup();
    // fill the installation bucket with other users (6 + 6 + 6 + 2 = 20)
    for (const [u, n] of [['a', 6], ['b', 6], ['c', 6], ['d', 2]] as const) for (let i = 0; i < n; i++) await guarded(k(u), 'replay', ok);
    await expect(guarded(k('fresh'), 'replay', ok)).rejects.toThrow(LimitError);
    const w = windowStartIso(T0, 3600);
    // fresh's user point was handed back: next reserve is its first
    expect(await repo.reserveLimit('replay:user:fresh', w)).toBe(1);
    // and the install bucket stayed at its cap (refused point returned): next reserve is 21 exactly
    expect(await repo.reserveLimit('replay:install:install', w)).toBe(21);
  });

  it('a plain object shaped like the old refund signal is not refunded and passes through', async () => {
    const { guarded } = setup();
    const forged = { refusedBeforeCostlyStep: true };
    for (let i = 0; i < 6; i++) expect(await guarded(k('u1'), 'replay', async () => forged)).toBe(forged);
    await expect(guarded(k('u1'), 'replay', ok)).rejects.toThrow(LimitError);
  });

  it('fails closed and gives back earlier points when a reserve throws', async () => {
    const repo = new MemoryRepo();
    const real = repo.reserveLimit.bind(repo);
    repo.reserveLimit = async (b, w) => { if (b.startsWith('replay:install')) throw new Error('db down'); return real(b, w); };
    const { guarded } = createLimiter(repo, () => T0);
    let ran = false;
    await expect(guarded(k('u1'), 'replay', async () => { ran = true; return 'x'; })).rejects.toThrow('db down');
    expect(ran).toBe(false);
    expect(await repo.reserveLimit('replay:user:u1', windowStartIso(T0, 3600))).toBe(1);
  });
});
