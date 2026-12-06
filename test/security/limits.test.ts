import { describe, expect, it } from 'vitest';
import { LIMIT_MESSAGE, LimitError, REFUSED, createLimiter } from '../../src/security/limits';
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
