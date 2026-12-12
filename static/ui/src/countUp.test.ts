import { describe, expect, it } from 'vitest';
import { COUNT_UP_MS, COUNT_UP_SAFETY_MS, ENTRANCE_MS, countUpValue, startCountUp, startEntrance, type MotionEnv } from './countUp';

/** A clock with frames we deliver by hand (or never), timers, and page visibility. */
function fakeEnv() {
  let t = 0;
  let hidden = false;
  let nextId = 1;
  const frames = new Map<number, (now: number) => void>();
  const timers = new Map<number, { at: number; cb: () => void }>();
  const listeners = new Set<() => void>();
  const env: MotionEnv = {
    raf: (cb) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    },
    caf: (id) => void frames.delete(id),
    setTimeout: (cb, ms) => {
      const id = nextId++;
      timers.set(id, { at: t + ms, cb });
      return id;
    },
    clearTimeout: (id) => void timers.delete(id),
    now: () => t,
    hidden: () => hidden,
    onVisibility: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  return {
    env,
    /** Moves the clock; timers due fire; a frame is delivered at the new time only when `frame`. */
    advance(ms: number, frame: boolean) {
      t += ms;
      for (const [id, x] of [...timers]) if (x.at <= t) {
        timers.delete(id);
        x.cb();
      }
      if (frame) {
        const due = [...frames];
        frames.clear();
        for (const [, cb] of due) cb(t);
      }
    },
    hide() {
      hidden = true;
      for (const cb of [...listeners]) cb();
    },
    setHidden(h: boolean) {
      hidden = h;
    },
    pending: () => ({ frames: frames.size, timers: timers.size, listeners: listeners.size }),
  };
}

/** The figures of the live headline at 10:00 on 2026-12-11 were 12, 140 and 3 (legend and tabs). */
const FIGURES = [12, 140, 3];

describe('the headline count-up always ends on its figure (task 16e)', () => {
  it('reproduces the live headline: frames that stop about 290 ms in leave "10 of 121" for 12 of 140', () => {
    // the frozen values the QC saw are one moment of the same ease-out: find it in code, don't assume it
    const moments = Array.from({ length: COUNT_UP_MS }, (_, ms) => ms).filter(
      (ms) => countUpValue(12, ms) === 10 && countUpValue(140, ms) === 121 && countUpValue(3, ms) === 3,
    );
    expect(moments.length).toBeGreaterThan(0);
    const frozenAt = moments[0];

    const f = fakeEnv();
    const shown = FIGURES.map(() => 0);
    FIGURES.forEach((n, i) => startCountUp(n, (v) => (shown[i] = v), f.env));
    f.advance(1, true);
    f.advance(frozenAt - 1, true);
    expect(shown).toEqual([10, 121, 3]); // what the QC saw
    // no frame ever comes again (background tab, offscreen iframe): the timer still ends every figure on its value
    f.advance(COUNT_UP_SAFETY_MS, false);
    expect(shown).toEqual(FIGURES);
    expect(f.pending()).toEqual({ frames: 0, timers: 0, listeners: 0 });
  });

  it('with no frame at all, the figures end on their values', () => {
    const f = fakeEnv();
    const shown = FIGURES.map(() => -1);
    FIGURES.forEach((n, i) => startCountUp(n, (v) => (shown[i] = v), f.env));
    f.advance(COUNT_UP_SAFETY_MS - 1, false);
    expect(shown).toEqual([-1, -1, -1]);
    f.advance(1, false);
    expect(shown).toEqual(FIGURES);
  });

  it('with frames all the way, it counts up and ends on the value at COUNT_UP_MS', () => {
    const f = fakeEnv();
    const seen: number[] = [];
    startCountUp(140, (v) => seen.push(v), f.env);
    for (let ms = 0; ms <= COUNT_UP_MS; ms += 16) f.advance(16, true);
    expect(seen.at(-1)).toBe(140);
    expect(seen[0]).toBeLessThan(140);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect(f.pending()).toEqual({ frames: 0, timers: 0, listeners: 0 });
  });

  it('a page hidden mid-way ends the count at once; a page hidden at the start never animates', () => {
    const f = fakeEnv();
    let v = 0;
    startCountUp(140, (x) => (v = x), f.env);
    f.advance(100, true);
    expect(v).toBeLessThan(140);
    f.hide();
    expect(v).toBe(140);

    const g = fakeEnv();
    g.setHidden(true);
    let w = 0;
    startCountUp(12, (x) => (w = x), g.env);
    expect(w).toBe(12);
    expect(g.pending()).toEqual({ frames: 0, timers: 0, listeners: 0 });
  });

  it('cancelling stops every frame, timer and listener', () => {
    const f = fakeEnv();
    let v = 0;
    const cancel = startCountUp(140, (x) => (v = x), f.env);
    f.advance(50, true);
    cancel();
    const at = v;
    f.advance(COUNT_UP_SAFETY_MS, true);
    expect(v).toBe(at);
    expect(f.pending()).toEqual({ frames: 0, timers: 0, listeners: 0 });
  });
});

describe("the strip's marks are never left invisible (task 16e)", () => {
  it('the fade class comes off after ENTRANCE_MS without any frame', () => {
    const f = fakeEnv();
    let ended = false;
    const e = startEntrance(false, () => (ended = true), f.env);
    expect(e.animate).toBe(true);
    f.advance(ENTRANCE_MS - 1, false);
    expect(ended).toBe(false);
    f.advance(1, false);
    expect(ended).toBe(true);
    expect(f.pending()).toEqual({ frames: 0, timers: 0, listeners: 0 });
  });

  it('no fade with reduced motion or a hidden page; hiding the page ends it at once', () => {
    const f = fakeEnv();
    expect(startEntrance(true, () => {}, f.env).animate).toBe(false);
    f.setHidden(true);
    expect(startEntrance(false, () => {}, f.env).animate).toBe(false);
    const g = fakeEnv();
    let ended = false;
    startEntrance(false, () => (ended = true), g.env);
    g.hide();
    expect(ended).toBe(true);
  });
});
