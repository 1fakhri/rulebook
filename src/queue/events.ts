/**
 * Async event bodies (@forge/events v2+): the consumer function receives the pushed event, `{ body, jobId,
 * retryContext }`, directly (manifest `consumer` with `function:`, no resolver). These parsers read and validate the
 * body; an older payload shape (the body at the top level) is read too. Anything else is dropped (null).
 */
type Raw = { body?: Record<string, unknown> } & Record<string, unknown>;
const bodyOf = (event: unknown): Record<string, unknown> => {
  const e = (event ?? {}) as Raw;
  return e.body && typeof e.body === 'object' ? e.body : e;
};

/** `{replayId}` for the replay consumer. */
export function replayEventOf(event: unknown): { replayId: string } | null {
  const id = bodyOf(event).replayId;
  return typeof id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(id) ? { replayId: id } : null;
}

/** `{stagingId, pageVersion}` for the flag consumer. */
export function flagEventOf(event: unknown): { stagingId: string; pageVersion: number } | null {
  const b = bodyOf(event);
  const pageVersion = Number(b.pageVersion);
  if (typeof b.stagingId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(b.stagingId) || !Number.isInteger(pageVersion) || pageVersion < 1) return null;
  return { stagingId: b.stagingId, pageVersion };
}
