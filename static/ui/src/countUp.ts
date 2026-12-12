/**
 * The preview's entrance motion (the headline's figures counting up, the strip's marks fading in) must never be what
 * the page is left showing. Frames stop in a background tab, a minimised window and an offscreen Forge iframe: a
 * count-up driven only by requestAnimationFrame then freezes part way ("10 of the last 30 days' 121 requests" for 12
 * of 140, task 16e), and marks that start invisible stay invisible. So every animation here ends on a timer, which
 * runs without frames, and none starts while the page is hidden.
 */

export const COUNT_UP_MS = 600;
/** The timer that ends a count-up if frames stopped: a little after the animation's own end. */
export const COUNT_UP_SAFETY_MS = COUNT_UP_MS + 100;
/** The strip's marks fade in over at most 600 ms of stagger + 200 ms: the class comes off after this, whatever ran. */
export const ENTRANCE_MS = 1000;

/** Ease-out cubic value of a count-up at `elapsed` ms (the target from COUNT_UP_MS on). */
export function countUpValue(target: number, elapsed: number): number {
  const p = Math.min(1, Math.max(0, elapsed / COUNT_UP_MS));
  return Math.round(target * (1 - Math.pow(1 - p, 3)));
}

export type MotionEnv = {
  raf(cb: (now: number) => void): number;
  caf(id: number): void;
  setTimeout(cb: () => void, ms: number): number;
  clearTimeout(id: number): void;
  now(): number;
  /** True while the page is hidden (document.visibilityState === 'hidden'). */
  hidden(): boolean;
  /** Subscribes to visibility changes; returns the unsubscribe. */
  onVisibility(cb: () => void): () => void;
};

/** The browser's environment (only called in the browser). */
export function browserEnv(): MotionEnv {
  return {
    raf: (cb) => window.requestAnimationFrame(cb),
    caf: (id) => window.cancelAnimationFrame(id),
    setTimeout: (cb, ms) => window.setTimeout(cb, ms),
    clearTimeout: (id) => window.clearTimeout(id),
    now: () => performance.now(),
    hidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
    onVisibility: (cb) => {
      document.addEventListener('visibilitychange', cb);
      return () => document.removeEventListener('visibilitychange', cb);
    },
  };
}

/**
 * Counts `onValue` up to `target`: by animation frames while they come, and always ending on `target` (at the
 * safety timer, or at once when the page is or becomes hidden). Returns the cancel.
 */
export function startCountUp(target: number, onValue: (v: number) => void, env: MotionEnv): () => void {
  if (env.hidden()) {
    onValue(target);
    return () => {};
  }
  let frame = 0;
  let over = false;
  const finish = () => {
    if (over) return;
    over = true;
    env.caf(frame);
    env.clearTimeout(timer);
    off();
    onValue(target);
  };
  const t0 = env.now();
  const step = (now: number) => {
    if (over) return;
    const elapsed = now - t0;
    if (elapsed >= COUNT_UP_MS) return finish();
    onValue(countUpValue(target, elapsed));
    frame = env.raf(step);
  };
  const timer = env.setTimeout(finish, COUNT_UP_SAFETY_MS);
  const off = env.onVisibility(() => {
    if (env.hidden()) finish();
  });
  frame = env.raf(step);
  return () => {
    over = true;
    env.caf(frame);
    env.clearTimeout(timer);
    off();
  };
}

/**
 * Whether the strip's marks fade in: not with reduced motion, not while the page is hidden, and only for ENTRANCE_MS
 * (then `onEnd`, which drops the class so the marks show at full opacity even if the animation never ran). Hiding
 * the page ends it at once. Returns whether to start it, and the cancel.
 */
export function startEntrance(reducedMotion: boolean, onEnd: () => void, env: MotionEnv): { animate: boolean; cancel: () => void } {
  if (reducedMotion || env.hidden()) return { animate: false, cancel: () => {} };
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    env.clearTimeout(timer);
    off();
    onEnd();
  };
  const timer = env.setTimeout(end, ENTRANCE_MS);
  const off = env.onVisibility(() => {
    if (env.hidden()) end();
  });
  return {
    animate: true,
    cancel: () => {
      over = true;
      env.clearTimeout(timer);
      off();
    },
  };
}
