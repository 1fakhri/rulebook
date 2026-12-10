/**
 * Log text for a refused queue push. The @forge/events error subclasses (RateLimitError, InvocationLimitReachedError,
 * InternalServerError, PartialSuccessError, PayloadTooBigError, InvalidPayloadError, ...) don't set `.name`, so the
 * class comes from the constructor. Their messages and error codes are platform text only (no user data); the text
 * is cut to 300 characters.
 */
export function queueErrorText(e: unknown): string {
  if (!(e instanceof Error)) return 'UnknownError';
  const cls = e.constructor?.name && e.constructor.name !== 'Error' ? e.constructor.name : e.name || 'Error';
  const code = (e as { errorCode?: unknown }).errorCode;
  const text = `${cls}: ${e.message}${typeof code === 'string' || typeof code === 'number' ? ` [errorCode ${code}]` : ''}`;
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}
