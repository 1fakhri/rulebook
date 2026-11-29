import { SqlRepo } from '../store/sqlRepo';
import { windowStartIso, type Clock, type Repo } from '../store/repo';

/**
 * Attempt limiter: the one module every limited resolver / Rovo action calls (security-recipes section 1).
 * Forge functions are stateless, so counters live in Forge SQL (`limits` table, fixed aligned windows).
 *
 * - Reserve first: the point is taken before the costly step, never check-then-act.
 * - Over the limit: our own point is given back and a LimitError (generic copy) is thrown.
 * - Refund: only when `run` returns `{ refusedBeforeCostlyStep: true }` (refused before the costly step, e.g.
 *   before the queue push). It hits the same window row the reserve used, never below zero. Once the costly
 *   step ran, the attempt counts whatever the outcome; a thrown error counts too.
 *
 * API: `guarded(key, kind, run)` where `run: () => Promise<T | { refusedBeforeCostlyStep: true }>`; the value
 * `run` returns is passed through unchanged. `createLimiter(repo, clock)` is the injectable form for tests.
 *
 * Limits: replay 6/user/hour AND 20/install/hour; draft 30/user/hour; sample 1/install/10 minutes.
 */

export const LIMIT_MESSAGE = 'Too many tries. Wait a moment and retry.';

export class LimitError extends Error {
  constructor() {
    super(LIMIT_MESSAGE);
    this.name = 'LimitError';
  }
}

export type LimitKind = 'replay' | 'draft' | 'sample';
export type LimitKey = { user: string; install: string };
/** What `run` returns to say it refused before doing the costly step; the points are refunded. */
export type RefusedBeforeCostlyStep = { refusedBeforeCostlyStep: true };
export type GuardResult<T> = T | RefusedBeforeCostlyStep;

type Bucket = { scope: 'user' | 'install'; limit: number };
type Spec = { windowSeconds: number; buckets: Bucket[] };
export const LIMITS: Record<LimitKind, Spec> = {
  replay: { windowSeconds: 3600, buckets: [{ scope: 'user', limit: 6 }, { scope: 'install', limit: 20 }] },
  draft: { windowSeconds: 3600, buckets: [{ scope: 'user', limit: 30 }] },
  sample: { windowSeconds: 600, buckets: [{ scope: 'install', limit: 1 }] },
};

const isRefused = (r: unknown): r is RefusedBeforeCostlyStep =>
  typeof r === 'object' && r !== null && (r as RefusedBeforeCostlyStep).refusedBeforeCostlyStep === true;

export function createLimiter(repo: Repo, clock: Clock = () => new Date()) {
  async function guarded<T>(key: LimitKey, kind: LimitKind, run: () => Promise<GuardResult<T>>): Promise<GuardResult<T>> {
    const spec = LIMITS[kind];
    const ws = windowStartIso(clock(), spec.windowSeconds);
    const taken: string[] = [];
    for (const b of spec.buckets) {
      const bucket = `${kind}:${b.scope}:${b.scope === 'user' ? key.user : key.install}`;
      const count = await repo.reserveLimit(bucket, ws);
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
