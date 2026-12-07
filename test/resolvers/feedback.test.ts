import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FEEDBACK_BAD_ANSWER, FEEDBACK_GENERIC, FEEDBACK_TOO_LONG, MAX_FEEDBACK_COMMENT, feedbackPrompt, feedbackResolver, saveFeedback, type FeedbackDeps,
} from '../../src/resolvers/feedback';
import { AUTHZ_MESSAGE } from '../../src/security/authz';
import { LIMIT_MESSAGE, createLimiter } from '../../src/security/limits';
import { MemoryRepo } from '../../src/store/memoryRepo';

const NOW = '2026-12-07T10:00:00.000Z';
const ctx = (accountId: string) => ({ accountId, installContext: 'ari:cloud:jira::site/1' });

let repo: MemoryRepo;
let kinds: string[];
let deps: FeedbackDeps;

beforeEach(() => {
  repo = new MemoryRepo(() => new Date(NOW));
  const limiter = createLimiter(repo, () => new Date(NOW));
  kinds = [];
  deps = {
    repo,
    prepare: async () => {},
    guarded: (key, kind, run) => {
      kinds.push(`${kind}:${key.user}`);
      return limiter.guarded(key, kind, run);
    },
    now: () => new Date(NOW),
  };
});

describe('saveFeedback (Task 13 traction prompt)', () => {
  it('stores the answer for the caller from the context; a payload accountId is ignored', async () => {
    const out = await saveFeedback({ answer: 'yes', comment: 'It caught two refunds I would have missed.', mayQuote: true, accountId: 'acc-other' }, ctx('acc-lead'), deps);
    expect(out).toEqual({ saved: true });
    expect(kinds).toEqual(['feedback:acc-lead']);
    expect(repo.feedbackRows()).toEqual([
      { id: expect.any(String), accountId: 'acc-lead', answer: 'yes', comment: 'It caught two refunds I would have missed.', mayQuote: true, createdAt: NOW },
    ]);
    expect(await repo.hasFeedback('acc-other')).toBe(false);
  });

  it('is once per user: a second answer changes nothing, and the prompt is no longer shown', async () => {
    expect(await feedbackPrompt({}, ctx('acc-lead'), deps)).toEqual({ show: true });
    await saveFeedback({ answer: 'no' }, ctx('acc-lead'), deps);
    expect(await saveFeedback({ answer: 'yes', comment: 'changed my mind' }, ctx('acc-lead'), deps)).toEqual({ saved: false });
    expect(repo.feedbackRows().map((r) => [r.accountId, r.answer, r.comment])).toEqual([['acc-lead', 'no', undefined]]);
    expect(await feedbackPrompt({}, ctx('acc-lead'), deps)).toEqual({ show: false });
    // another user still gets the prompt
    expect(await feedbackPrompt({}, ctx('acc-2'), deps)).toEqual({ show: true });
  });

  it('a dismissal is stored (never shown again) without a comment or quote permission, and is not counted as an answer', async () => {
    await saveFeedback({ answer: 'dismissed', comment: 'ignored', mayQuote: true }, ctx('acc-lead'), deps);
    expect(repo.feedbackRows()[0]).toMatchObject({ answer: 'dismissed', mayQuote: false });
    expect(repo.feedbackRows()[0]).not.toHaveProperty('comment');
    expect(await feedbackPrompt({}, ctx('acc-lead'), deps)).toEqual({ show: false });
    await saveFeedback({ answer: 'not_sure' }, ctx('acc-2'), deps);
    expect(await repo.countFeedback()).toBe(1);
  });

  it('refuses a comment over 500 characters instead of cutting it; exactly 500 is stored as typed', async () => {
    const long = 'x'.repeat(MAX_FEEDBACK_COMMENT + 1);
    await expect(saveFeedback({ answer: 'yes', comment: long }, ctx('acc-lead'), deps)).rejects.toThrow(FEEDBACK_TOO_LONG);
    expect(repo.feedbackRows()).toEqual([]);
    expect(kinds).toEqual([]); // refused before the limiter
    const exact = `  ${'y'.repeat(MAX_FEEDBACK_COMMENT - 4)}  `;
    await saveFeedback({ answer: 'yes', comment: exact }, ctx('acc-lead'), deps);
    expect(repo.feedbackRows()[0].comment).toBe(exact);
  });

  it('refuses an unknown answer, and a caller without an account', async () => {
    await expect(saveFeedback({ answer: 'maybe' }, ctx('acc-lead'), deps)).rejects.toThrow(FEEDBACK_BAD_ANSWER);
    await expect(saveFeedback({ answer: 'yes' }, {}, deps)).rejects.toThrow(AUTHZ_MESSAGE);
    await expect(feedbackPrompt({}, {}, deps)).rejects.toThrow(AUTHZ_MESSAGE);
    expect(repo.feedbackRows()).toEqual([]);
  });

  it('is limited per user: the 6th write in an hour is refused with the limiter copy', async () => {
    const wrapped = feedbackResolver(saveFeedback, () => deps);
    for (let i = 0; i < 5; i++) {
      // each try is a distinct (already answered) write attempt by the same user
      expect((await wrapped({ payload: { answer: 'yes' }, context: ctx('acc-lead') })).ok).toBe(true);
    }
    expect(await wrapped({ payload: { answer: 'yes' }, context: ctx('acc-lead') })).toEqual({ ok: false, error: LIMIT_MESSAGE });
    // another user is unaffected
    expect(await wrapped({ payload: { answer: 'no' }, context: ctx('acc-2') })).toEqual({ ok: true, data: { saved: true } });
  });

  it('the resolver wrapper keeps typed refusals and hides anything else behind the generic copy', async () => {
    const wrapped = feedbackResolver(saveFeedback, () => deps);
    expect(await wrapped({ payload: { answer: 'yes', comment: 'z'.repeat(501) }, context: ctx('acc-lead') })).toEqual({ ok: false, error: FEEDBACK_TOO_LONG });
    const bad = new MemoryRepo(() => new Date(NOW));
    bad.saveFeedback = async () => {
      throw new Error('db down');
    };
    const broken = feedbackResolver(saveFeedback, () => ({ ...deps, repo: bad }));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await broken({ payload: { answer: 'yes' }, context: ctx('acc-lead') })).toEqual({ ok: false, error: FEEDBACK_GENERIC });
    expect(spy).toHaveBeenCalledWith('feedback resolver failed (Error)');
    spy.mockRestore();
  });
});
