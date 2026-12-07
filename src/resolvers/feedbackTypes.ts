/**
 * Wire types of the preview feedback resolvers (src/resolvers/feedback.ts), shared with the Custom UI (types only).
 * No imports: it must stay free of server-only modules.
 */

export type FeedbackAnswerView = 'yes' | 'no' | 'not_sure';

/** Whether the caller still gets the one-question prompt (they haven't answered or dismissed it). */
export type FeedbackPromptView = { show: boolean };

/** `saved` false: this account had already answered or dismissed (nothing changed). */
export type FeedbackSavedView = { saved: boolean };
