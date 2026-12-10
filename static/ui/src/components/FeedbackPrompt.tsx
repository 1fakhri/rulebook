import { useState } from 'react';
import Button from '@atlaskit/button/new';
import { Checkbox } from '@atlaskit/checkbox';
import TextArea from '@atlaskit/textarea';
import { commentCounter } from '../previewModel';
import type { FeedbackAnswerView, Result } from '../types';

/**
 * The one-question prompt under the first completed preview (build/traction.md). Inline, never an overlay; shown once
 * per user (the server decides); dismissible. The comment is never cut: over 500 characters the counter turns into an
 * error and Send is off (the server refuses a longer one too).
 */

const ANSWERS: { value: FeedbackAnswerView; label: string }[] = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
  { value: 'not_sure', label: 'Not sure' },
];

type Save = (input: { answer: FeedbackAnswerView | 'dismissed'; comment?: string; mayQuote?: boolean }) => Promise<Result<{ saved: boolean }>>;

export function FeedbackPrompt({ onSave, initial }: { onSave: Save; initial?: { answer?: FeedbackAnswerView; comment?: string; done?: boolean } }) {
  const [answer, setAnswer] = useState<FeedbackAnswerView | null>(initial?.answer ?? null);
  const [comment, setComment] = useState(initial?.comment ?? '');
  const [mayQuote, setMayQuote] = useState(false);
  const [busy, setBusy] = useState<'send' | 'dismiss' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<'open' | 'sent' | 'already' | 'dismissed'>(initial?.done ? 'sent' : 'open');
  const counter = commentCounter(comment.length);

  if (state === 'dismissed') return null;
  if (state === 'already') {
    return (
      // UI gate 2 C-m: a plain line, not the prompt's box (there is nothing to answer)
      <p className="rb-meta" role="status">
        You've already answered this question. Thanks.
      </p>
    );
  }
  if (state === 'sent') {
    return (
      <section className="rb-feedback" aria-live="polite">
        <p className="rb-p">Thanks. Your answer is saved{mayQuote ? ', and you said we may quote it with your role' : ''}.</p>
      </section>
    );
  }

  const send = async () => {
    if (!answer || counter.over) return;
    setBusy('send');
    setError(null);
    const res = await onSave({ answer, ...(comment.trim() ? { comment } : {}), mayQuote });
    setBusy(null);
    if (res.ok) setState(res.data.saved ? 'sent' : 'already');
    else setError(res.error);
  };
  const dismiss = async () => {
    setBusy('dismiss');
    const res = await onSave({ answer: 'dismissed' });
    setBusy(null);
    // Closing never fails for the user: if the server didn't record it, the prompt may come back next time.
    void res;
    setState('dismissed');
  };

  return (
    <section className="rb-feedback rb-stack-150" aria-labelledby="rb-feedback-q">
      <div className="rb-spread rb-spread--top">
        <fieldset className="rb-feedback-set">
          <legend id="rb-feedback-q" className="rb-feedback-q">
            Did this preview change what you'd publish?
          </legend>
          <div className="rb-row">
            {ANSWERS.map((a) => (
              <Button key={a.value} isSelected={answer === a.value} aria-pressed={answer === a.value} onClick={() => setAnswer(a.value)}>
                {a.label}
              </Button>
            ))}
          </div>
        </fieldset>
        <Button appearance="subtle" isLoading={busy === 'dismiss'} onClick={() => void dismiss()}>
          Dismiss
        </Button>
      </div>
      <div className="rb-stack-050">
        <label htmlFor="rb-feedback-comment" className="rb-label">
          Anything to add? (optional)
        </label>
        <TextArea
          id="rb-feedback-comment"
          value={comment}
          isInvalid={counter.over}
          minimumRows={2}
          resize="vertical"
          onChange={(e) => setComment(e.currentTarget.value)}
          aria-describedby="rb-feedback-count"
        />
        <p id="rb-feedback-count" className={counter.over ? 'rb-field-error' : 'rb-meta'} aria-live={counter.over ? 'polite' : undefined}>
          {counter.text}
        </p>
      </div>
      <Checkbox isChecked={mayQuote} onChange={(e) => setMayQuote(e.currentTarget.checked)} label="You may quote this, with my role" />
      {error && (
        <p className="rb-field-error" role="alert">
          {error}
        </p>
      )}
      <div>
        <Button isDisabled={!answer || counter.over} isLoading={busy === 'send'} onClick={() => void send()}>
          Send answer
        </Button>
      </div>
    </section>
  );
}
