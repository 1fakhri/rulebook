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
 * Limits (the user bucket is always reserved before the install bucket):
 * - replay 6/user/hour AND 20/install/hour; draft 30/user/hour AND 300/install/hour; sample 1/install/10 minutes;
 * - read (read-policy-page and other work as the app) 60/user/hour AND 600/install/hour;
 * - check (check-policy, the Rovo and MCP tool; security re-check Run 8 L3) 60/user/hour AND 1,000/install/hour: its own
 *   kind, so outside MCP clients can't drain the shared `read` install bucket;
 * - feedback (the preview prompt) 5/user/hour AND 200/install/hour;
 * - browse (listPolicies, listDecisions, getDraftStatus, getPolicyState: store reads) 240/user/hour AND
 *   3,000/install/hour. Asked for 120/2,000; raised so that an hour of heavy normal use (two Rovo drafts and a staged
 *   change watched by the editor's status poll, plus 40 page loads) fits (test/security/limits.test.ts);
 * - panel (the Jira issue panel's dry run) 240/user/hour AND 5,000/install/hour;
 * - userRead (work done with the caller's own token: listCreatableSpaces, the editor's page-draft read) 60/user/hour
 *   only: it costs no app quota, so no install bucket (security gate 2 L1);
 * - workflow (the workflow check state, read as the app only on a 5-minute cache miss) 60/user/hour only: its own
 *   kind, so admins loading their policies never drain the shared `read` install bucket (security gate 2 N2).
 */

export const LIMIT_MESSAGE = 'Too many tries. Wait a moment and retry.';

export class LimitError extends Error {
  constructor() {
    super(LIMIT_MESSAGE);
    this.name = 'LimitError';
  }
}

export type LimitKind = 'replay' | 'draft' | 'sample' | 'read' | 'check' | 'feedback' | 'browse' | 'panel' | 'userRead' | 'workflow';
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
  draft: { windowSeconds: 3600, buckets: [{ scope: 'user', limit: 30 }, { scope: 'install', limit: 300 }] },
  sample: { windowSeconds: 600, buckets: [{ scope: 'install', limit: 1 }] },
  read: { windowSeconds: 3600, buckets: [{ scope: 'user', limit: 60 }, { scope: 'install', limit: 600 }] },
  check: { windowSeconds: 3600, buckets: [{ scope: 'user', limit: 60 }, { scope: 'install', limit: 1000 }] },
  feedback: { windowSeconds: 3600, buckets: [{ scope: 'user', limit: 5 }, { scope: 'install', limit: 200 }] },
  browse: { windowSeconds: 3600, buckets: [{ scope: 'user', limit: 240 }, { scope: 'install', limit: 3000 }] },
  panel: { windowSeconds: 3600, buckets: [{ scope: 'user', limit: 240 }, { scope: 'install', limit: 5000 }] },
  userRead: { windowSeconds: 3600, buckets: [{ scope: 'user', limit: 60 }] },
  workflow: { windowSeconds: 3600, buckets: [{ scope: 'user', limit: 60 }] },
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

export type GuardFn = <T>(key: LimitKey, kind: LimitKind, run: () => Promise<GuardResult<T>>) => Promise<GuardResult<T>>;

/**
 * `guarded` for a run that has no refusal before its costly step (it starts with the reads it is charged for), so it
 * never returns REFUSED: the run's value, or the limiter's LimitError. The point is reserved before any read.
 */
export async function charged<T>(g: GuardFn, key: LimitKey, kind: LimitKind, run: () => Promise<T>): Promise<T> {
  const out = await g<T>(key, kind, run);
  if (out === REFUSED) throw new Error('charged: run returned REFUSED');
  return out;
}
