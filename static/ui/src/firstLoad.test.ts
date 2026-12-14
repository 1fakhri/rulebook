import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FIRST_LOAD_BACKOFF_MS, FirstLoadLatch, STORE_WARMING, WARMING_BODY, WARMING_TITLE, abortableWait, firstLoadError, firstLoadWithBackoff, retriesFirstLoad,
  retryKindOf, retryKindOfAll, type RetryKind,
} from './firstLoad';
import { NEEDS_ACCESS_COPY } from './consent';
import { LIMIT_MESSAGE } from '../../../src/security/limits';
import { STORE_WARMING as SERVER_CODE, STORE_WARMING_MESSAGE } from '../../../src/store/warming';

vi.mock('@atlaskit/section-message', () => ({ default: () => null, SectionMessageAction: () => null }));
import { errorCopy } from './components/LoadError';

const GENERIC = "Rulebook couldn't do that right now. Try again in a moment.";
const PERMISSION = "You don't have permission for this.";
type R = { ok: true; data: string } | { ok: false; error: string; code?: string };
const ok = (data: string): R => ({ ok: true, data });
const fail = (error: string): R => ({ ok: false, error });
const warming = (): R => ({ ok: false, error: STORE_WARMING_MESSAGE, code: STORE_WARMING });

/** A load that answers from a script and counts its calls, with the clock time of each. */
function scripted(answers: R[], last: R = warming()) {
  const at: number[] = [];
  return {
    at,
    load: async () => {
      at.push(Date.now());
      return answers.length ? answers.shift()! : last;
    },
  };
}

describe('the first load after a fresh install (Task 16n: the database is still being provisioned)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-14T04:37:40Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('the UI and the server agree on the code; the backoff is 2, 4, 6, 8, 10, 10, 10 s (about a minute in all)', () => {
    expect(STORE_WARMING).toBe(SERVER_CODE);
    expect(FIRST_LOAD_BACKOFF_MS).toEqual([2000, 4000, 6000, 8000, 10000, 10000, 10000]);
    expect(FIRST_LOAD_BACKOFF_MS.reduce((a, b) => a + b, 0)).toBe(50_000);
    expect(WARMING_TITLE).toBe('Setting up Rulebook on this site…');
    expect(WARMING_BODY).toBe('This takes up to a minute after install.');
  });

  it('waits 2 s, then 4 s, ... between loads, and settles on the first success with no timer left', async () => {
    const s = scripted([warming(), warming(), warming(), ok('policies')]);
    const waiting: [RetryKind, number][] = [];
    const t0 = Date.now();
    const done = firstLoadWithBackoff(s.load, retryKindOf, { onWaiting: (k, n) => waiting.push([k, n]) });

    await vi.advanceTimersByTimeAsync(1999);
    expect(s.at.length).toBe(1); // nothing before the first 2 s are up
    await vi.advanceTimersByTimeAsync(1);
    expect(s.at.length).toBe(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(s.at.length).toBe(3);
    await vi.advanceTimersByTimeAsync(6000);
    expect(await done).toEqual(ok('policies'));
    expect(s.at.map((t) => t - t0)).toEqual([0, 2000, 6000, 12000]);
    expect(waiting).toEqual([['warming', 1], ['warming', 2], ['warming', 3]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up after the budget: 8 loads, 50 s of waiting, the last answer is returned, no timer left', async () => {
    const s = scripted([]);
    const t0 = Date.now();
    const done = firstLoadWithBackoff(s.load, retryKindOf);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await done).toEqual(warming());
    expect(s.at.length).toBe(FIRST_LOAD_BACKOFF_MS.length + 1);
    expect(s.at.map((t) => t - t0)).toEqual([0, 2000, 6000, 12000, 20000, 30000, 40000, 50000]);
    expect(vi.getTimerCount()).toBe(0);
    // and nothing more happens later
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.at.length).toBe(8);
  });

  it('an unmount (abort) mid-wait clears the timer and loads no more', async () => {
    const s = scripted([]);
    const stop = new AbortController();
    const done = firstLoadWithBackoff(s.load, retryKindOf, { signal: stop.signal });
    await vi.advanceTimersByTimeAsync(2000 + 1000); // second load, then 1 s into the 4 s wait
    expect(s.at.length).toBe(2);
    expect(vi.getTimerCount()).toBe(1);
    stop.abort();
    expect(await done).toEqual(warming());
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.at.length).toBe(2);
  });

  it('abortableWait: resolves after the time, or at once (timer cleared) when aborted, also when already aborted', async () => {
    let resolved = false;
    void abortableWait(500).then(() => (resolved = true));
    await vi.advanceTimersByTimeAsync(499);
    expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).toBe(true);
    const stop = new AbortController();
    stop.abort();
    await abortableWait(10_000, stop.signal);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the generic failure is retried on the same schedule (the 16d race, a dropped call), as "generic"', async () => {
    const s = scripted([fail(GENERIC)], ok('x'));
    const kinds: RetryKind[] = [];
    const done = firstLoadWithBackoff(s.load, retryKindOf, { onWaiting: (k) => kinds.push(k) });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await done).toEqual(ok('x'));
    expect(kinds).toEqual(['generic']);
  });

  it('never retries a success, a permission refusal, the consent prompt or the limiter', async () => {
    for (const first of [ok('x'), fail(PERMISSION), fail(NEEDS_ACCESS_COPY), fail(LIMIT_MESSAGE)]) {
      const s = scripted([first]);
      const out = await firstLoadWithBackoff(s.load, retryKindOf);
      expect(out).toBe(first);
      expect(s.at.length).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it('a failed load that throws (consent) rejects at once and leaves no timer', async () => {
    const consent = Object.assign(new Error('consent'), { name: 'NEEDS_AUTHENTICATION_ERR' });
    let calls = 0;
    const answers: (() => Promise<R>)[] = [async () => warming(), async () => { throw consent; }];
    const done = firstLoadWithBackoff(() => answers[calls++](), retryKindOf);
    const caught = done.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await caught).toBe(consent);
    expect(calls).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('what is worth retrying', () => {
  it('retryKindOf: the store code, then the generic text; nothing else', () => {
    expect(retryKindOf(warming())).toBe('warming');
    expect(retryKindOf(fail(GENERIC))).toBe('generic');
    expect(retryKindOf(fail(PERMISSION))).toBeNull();
    expect(retryKindOf(fail(LIMIT_MESSAGE))).toBeNull();
    expect(retryKindOf(ok('x'))).toBeNull();
    expect(retriesFirstLoad(GENERIC)).toBe(true);
    expect(retriesFirstLoad(NEEDS_ACCESS_COPY)).toBe(false);
  });

  it('the home loads policies and the sample status together: either warming, or either generic, retries both (16g, 16n)', () => {
    expect(retryKindOfAll([ok('policies'), warming()])).toBe('warming');
    expect(retryKindOfAll([fail(GENERIC), warming()])).toBe('warming');
    expect(retryKindOfAll([ok('policies'), fail(GENERIC)])).toBe('generic');
    expect(retryKindOfAll([fail(PERMISSION), ok('b')])).toBeNull();
    expect(retryKindOfAll([ok('a'), ok('b')])).toBeNull();

    expect(firstLoadError([ok('a'), ok('b')])).toBeNull();
    expect(firstLoadError([fail(PERMISSION), fail(GENERIC)])).toBe(GENERIC);
    expect(firstLoadError([ok('a'), fail(PERMISSION)])).toBe(PERMISSION);
  });

  it('STORE_WARMING outside a first load (an action, or after the minute) shows the ordinary try-again copy (fix round 1, minor 3)', () => {
    const c = errorCopy(STORE_WARMING_MESSAGE, 'your policies', 'Confluence');
    expect(c).toEqual({ title: "Your policies didn't load", body: "Confluence didn't answer in time. Try again in a moment.", retry: true });
    expect(STORE_WARMING_MESSAGE).not.toMatch(/setting up/i);
  });
});

describe('the first-load latch (fix round 1, minor 1)', () => {
  it('says "first" once; a settled first load stays used', () => {
    const l = new FirstLoadLatch();
    expect(l.take()).toBe(true);
    l.settle();
    l.release(); // the effect cleanup after a settled load changes nothing
    expect(l.take()).toBe(false);
  });

  it('an unmount mid-wait gives the latch back synchronously, in the cleanup: the remount\'s load is the first again', () => {
    const l = new FirstLoadLatch();
    expect(l.take()).toBe(true); // the first load starts, and waits
    l.release(); // cleanup, before the aborted load has resumed
    expect(l.take()).toBe(true); // the remount's load
  });

  it('Try again after a settled first load, and its own cleanup, never becomes a first load', () => {
    const l = new FirstLoadLatch();
    l.take();
    l.settle();
    expect(l.take()).toBe(false); // Try again
    l.release();
    expect(l.take()).toBe(false);
  });
});
