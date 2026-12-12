import { describe, expect, it } from 'vitest';
import { FIRST_LOAD_RETRY_MS, firstLoadError, firstLoadWithRetry, retriesFirstLoad } from './firstLoad';
import { NEEDS_ACCESS_COPY } from './consent';
import { LIMIT_MESSAGE } from '../../../src/security/limits';

const GENERIC = "Rulebook couldn't do that right now. Try again in a moment.";
type R = { ok: true; data: string } | { ok: false; error: string };
const ok = (data: string): R => ({ ok: true, data });
const fail = (error: string): R => ({ ok: false, error });

describe('the Jira home first load (Task 16d: fresh install)', () => {
  it('retries once, after about 1.5 s, when the first load fails with the generic error', async () => {
    const answers = [fail(GENERIC), ok('policies')];
    const slept: number[] = [];
    const out = await firstLoadWithRetry(async () => answers.shift()!, (r) => (r.ok ? null : r.error), async (ms) => { slept.push(ms); });
    expect(out).toEqual(ok('policies'));
    expect(slept).toEqual([FIRST_LOAD_RETRY_MS]);
    expect(FIRST_LOAD_RETRY_MS).toBe(1500);
  });

  it('shows the error after the one retry fails too (never more than two loads)', async () => {
    let calls = 0;
    const out = await firstLoadWithRetry(async () => { calls++; return fail(GENERIC); }, (r) => (r.ok ? null : r.error), async () => {});
    expect(out).toEqual(fail(GENERIC));
    expect(calls).toBe(2);
  });

  it('does not retry a success, a permission refusal, the consent prompt or the limiter', async () => {
    for (const first of [ok('x'), fail("You don't have permission for this."), fail(NEEDS_ACCESS_COPY), fail(LIMIT_MESSAGE)]) {
      let calls = 0;
      const out = await firstLoadWithRetry(async () => { calls++; return first; }, (r) => (r.ok ? null : r.error), async () => {});
      expect(out).toBe(first);
      expect(calls).toBe(1);
    }
  });

  it('retriesFirstLoad: only the generic "couldn\'t do that right now"', () => {
    expect(retriesFirstLoad(GENERIC)).toBe(true);
    expect(retriesFirstLoad(LIMIT_MESSAGE)).toBe(false);
    expect(retriesFirstLoad(NEEDS_ACCESS_COPY)).toBe(false);
  });

  it('the home loads policies and the sample status together: a generic failure of either retries both (Task 16g)', async () => {
    const PERMISSION = "You don't have permission for this.";
    // only the sample status fails with the generic error: one retry, and the second answer is the one shown
    const answers: [R, R][] = [[ok('policies'), fail(GENERIC)], [ok('policies'), ok('sample')]];
    let calls = 0;
    const slept: number[] = [];
    const out = await firstLoadWithRetry(async () => { calls++; return answers.shift()!; }, firstLoadError, async (ms) => { slept.push(ms); });
    expect(out).toEqual([ok('policies'), ok('sample')]);
    expect(calls).toBe(2);
    expect(slept).toEqual([FIRST_LOAD_RETRY_MS]);

    expect(firstLoadError([ok('a'), ok('b')])).toBeNull();
    expect(firstLoadError([fail(PERMISSION), fail(GENERIC)])).toBe(GENERIC);
    expect(firstLoadError([ok('a'), fail(PERMISSION)])).toBe(PERMISSION);
    expect(retriesFirstLoad(firstLoadError([fail(PERMISSION), ok('b')])!)).toBe(false);
  });
});
