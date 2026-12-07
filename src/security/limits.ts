import { SqlRepo } from '../store/sqlRepo';
import { windowStartIso, type Clock, type Repo } from '../store/repo';

/**
 * Attempt limiter: the one module every limited resolver / Rovo action calls (security-recipes section 1).
 * Forge functions are stateless, so counters live in Forge SQL (`limits` table, fixed aligned windows).
 *
 * - Reserve first: the point is taken before the costly step, never check-then-act.
 * - Over the limit: our own point is given back and a LimitError (generic copy) is thrown.
 * - Refund: only when `run` returns the `REFUSED` sentinel (refused before the costly step, e.g.
 *   before the queue push). It hits the same window row the reserve used, never below zero. Once the costly
 *   step ran, the attempt counts whatever the outcome; a thrown error counts too.
 *
 * API: `guarded(key, kind, run)` where `run: () => Promise<T | typeof REFUSED>`; the value
 * `run` returns is passed through unchanged. `createLimiter(repo, clock)` is the injectable form for tests.
 *
 * Limits: replay 6/user/hour AND 20/install/hour; draft 30/user/hour; sample 1/install/10 minutes;
 * read (check-policy, read-policy-page: many Jira calls as the app) 60/user/hour AND 600/install/hour;
 * feedback (the preview prompt) 5/user/hour AND 200/install/hour.
 */

export const LIMIT_MESSAGE = 'Too many tries. Wait a moment and retry.';

export class LimitError extends Error {
  constructor() {
    super(LIMIT_MESSAGE);
    this.name = 'LimitError';
  }
}

export type LimitKind = 'replay' | 'draft' | 'sample' | 'read' | 'feedback';
/**
 * Forge SQL is per installation, so the installation bucket key is the constant INSTALL_KEY: every context shape
 * (resolver, Rovo action, ...) lands in the same bucket whatever install id fields it carries.
 */
export const INSTALL_KEY = 'install';
export type LimitKey = { user: string };
/**
 * What `run` returns to say it refused before doing the costly step; the points are refunded. Unforgeable: it is
 * compared by identity, so data flowing through `run` (parsed model output, JSON) can never match it.
 */
export const REFUSED: unique symbol = Symbol('rulebook.refused');
export type GuardResult<T> = T | typeof REFUSED;

type Bucket = { scope: 'user' | 'install'; limit: number };
type Spec = { windowSeconds: number; buckets: Bucket[] };
export const LIMITS: Record<LimitKind, Spec> = {
  replay: { windowSeconds: 3600, buckets: [{ scope: 'user', limit: 6 }, { scope: 'install', limit: 20 }] },
  draft: { windowSeconds: 3600, buckets: [{ scope: 'user', limit: 30 }] },
  sample: { windowSeconds: 600, buckets: [{ scope: 'install', limit: 1 }] },
  read: { windowSeconds: 3600, buckets: [{ scope: 'user', limit: 60 }, { scope: 'install', limit: 600 }] },
  feedback: { windowSeconds: 3600, buckets: [{ scope: 'user', limit: 5 }, { scope: 'install', limit: 200 }] },
};

const isRefused = (r: unknown): r is typeof REFUSED => r === REFUSED;

export function createLimiter(repo: Repo, clock: Clock = () => new Date()) {
  async function guarded<T>(key: LimitKey, kind: LimitKind, run: () => Promise<GuardResult<T>>): Promise<GuardResult<T>> {
    const spec = LIMITS[kind];
    const ws = windowStartIso(clock(), spec.windowSeconds);
    const taken: string[] = [];
    for (const b of spec.buckets) {
      const bucket = `${kind}:${b.scope}:${b.scope === 'user' ? key.user : INSTALL_KEY}`;
      let count: number;
      try {
        count = await repo.reserveLimit(bucket, ws);
      } catch (e) {
        // fail closed: no usable counter means no run; give back what this call already took
        for (const t of taken) await repo.refundLimit(t, ws).catch(() => {});
        throw e;
      }
      if (count > b.limit) {
        await repo.refundLimit(bucket, ws); // our own point
        for (const t of taken) await repo.refundLimit(t, ws); // and the earlier bucket's
        throw new LimitError();
      }
      taken.push(bucket);
    }
    const result = await run(); // a throw here counts: the costly step may have run
    if (isRefused(result)) for (const t of taken) await repo.refundLimit(t, ws);
    return result;
  }
  return { guarded };
}

let defaultLimiter: ReturnType<typeof createLimiter> | null = null;
/** Production entry point (Forge SQL, real clock). Callers must have run ensureSchema() first. */
export function guarded<T>(key: LimitKey, kind: LimitKind, run: () => Promise<GuardResult<T>>): Promise<GuardResult<T>> {
  defaultLimiter ??= createLimiter(new SqlRepo());
  return defaultLimiter.guarded(key, kind, run);
}
