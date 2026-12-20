import { AuthzError, callerFrom, isConsentError } from '../security/authz';
import { LimitError, type GuardResult, type LimitKey, type LimitKind } from '../security/limits';
import { newId, type FeedbackAnswer, type Repo } from '../store/repo';
import { storeWarmingRefusal } from '../store/warming';
import { errorTag } from '../platform/http';
import type { Result } from './editorTypes';
import type { FeedbackPromptView, FeedbackSavedView } from './feedbackTypes';

/**
 * The impact preview's one-question prompt (traction instrumentation, build/traction.md): "Did this preview change
 * what you'd publish?" Yes / No / Not sure, an optional comment and "You may quote this, with my role".
 *
 * - Identity is the context's accountId only (callerFrom); the payload never names a user.
 * - Once per user: the feedback table's UNIQUE account_id; a dismissal is stored too, so the prompt never returns.
 * - The comment is stored as typed, at most 500 characters; a longer one is refused, never cut.
 * - Writes go through the limiter ('feedback': 5/user/hour, 200/install/hour) after the cheap input checks.
 */

export type FeedbackDeps = {
  repo: Repo;
  prepare?: () => Promise<void>;
  /** Whether a failure means the brand-new database is still provisioning (storeWarming in production; src/store/warming.ts). */
  storeWarming?: (e: unknown) => boolean;
  guarded<T>(key: LimitKey, kind: LimitKind, run: () => Promise<GuardResult<T>>): Promise<GuardResult<T>>;
  now(): Date;
};

type Input = Record<string, unknown> | undefined;

export const MAX_FEEDBACK_COMMENT = 500;
export const FEEDBACK_TOO_LONG = `Keep the comment to ${MAX_FEEDBACK_COMMENT} characters.`;
export const FEEDBACK_BAD_ANSWER = 'Choose Yes, No or Not sure.';
export const FEEDBACK_BAD_COMMENT = 'The comment must be plain text.';
const ANSWERS: FeedbackAnswer[] = ['yes', 'no', 'not_sure', 'dismissed'];

export class FeedbackInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FeedbackInputError';
  }
}

export async function feedbackPrompt(_input: Input, context: unknown, deps: FeedbackDeps): Promise<FeedbackPromptView> {
  const caller = callerFrom(context as Record<string, any>);
  await deps.prepare?.();
  return { show: !(await deps.repo.hasFeedback(caller.accountId)) };
}

export async function saveFeedback(input: Input, context: unknown, deps: FeedbackDeps): Promise<FeedbackSavedView> {
  const caller = callerFrom(context as Record<string, any>);
  const answer = input?.answer;
  if (typeof answer !== 'string' || !ANSWERS.includes(answer as FeedbackAnswer)) throw new FeedbackInputError(FEEDBACK_BAD_ANSWER);
  const raw = input?.comment;
  if (raw !== undefined && raw !== null && typeof raw !== 'string') throw new FeedbackInputError(FEEDBACK_BAD_COMMENT);
  if (typeof raw === 'string' && raw.length > MAX_FEEDBACK_COMMENT) throw new FeedbackInputError(FEEDBACK_TOO_LONG);
  const mayQuote = input?.mayQuote === true;
  const dismissed = answer === 'dismissed';
  const comment = !dismissed && typeof raw === 'string' && raw.trim() !== '' ? raw : undefined;

  await deps.prepare?.();
  const saved = await deps.guarded<boolean>({ user: caller.accountId }, 'feedback', () =>
    deps.repo.saveFeedback({
      id: newId(),
      accountId: caller.accountId,
      answer: answer as FeedbackAnswer,
      ...(comment !== undefined ? { comment } : {}),
      mayQuote: dismissed ? false : mayQuote,
      createdAt: deps.now().toISOString(),
    }),
  );
  return { saved: saved === true };
}

const SAFE = [AuthzError, LimitError, FeedbackInputError];
export const FEEDBACK_GENERIC = "Rulebook couldn't save that right now. Try again in a moment.";

/** `(req) => Result<T>`: typed refusals keep their plain message; anything else is logged by class name only. */
export function feedbackResolver<T>(
  fn: (input: Input, context: unknown, deps: FeedbackDeps) => Promise<T>,
  depsFactory: () => FeedbackDeps,
): (req: { payload?: unknown; context?: unknown }) => Promise<Result<T>> {
  return async (req) => {
    let deps: FeedbackDeps | undefined;
    try {
      deps = depsFactory();
      return { ok: true, data: await fn((req?.payload ?? {}) as Input, req?.context, deps) };
    } catch (e) {
      if (isConsentError(e)) throw e;
      if (SAFE.some((E) => e instanceof E)) return { ok: false, error: (e as Error).message };
      const warming = storeWarmingRefusal(e, deps?.storeWarming, 'feedback resolver');
      if (warming) return warming;
      console.error(`feedback resolver failed (${errorTag(e)})`);
      return { ok: false, error: FEEDBACK_GENERIC };
    }
  };
}
