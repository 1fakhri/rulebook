/**
 * Forge's user-consent flow. When a resolver's asUser call needs scopes the user hasn't allowed yet, the resolver
 * lets Forge's NEEDS_AUTHENTICATION_ERR through unhandled; the host shows "Allow access", and the invoke() promise
 * rejects with that error. @forge/bridge itself has no special handling (invoke just forwards callBridge), so the
 * UI must not turn that rejection into an ordinary failure: api.ts rethrows it and the caller shows CONSENT_COPY.
 */
export const CONSENT_COPY = 'Rulebook needs your permission for this. Allow access in the prompt, then try again.';
/** What the byline and editor show when Forge asks the user to allow access. */
export const NEEDS_ACCESS_COPY = 'Choose Allow access in the prompt, then Try again. Rulebook reads pages and requests as you, so it never shows more than you can see.';

const MARK = /NEEDS_AUTHENTICATION/;

export function isConsentRejection(e: unknown): boolean {
  if (!e || typeof e !== 'object') return typeof e === 'string' && MARK.test(e);
  const o = e as Record<string, unknown>;
  return [o.name, o.code, o.message, o.errorType].some((v) => typeof v === 'string' && MARK.test(v));
}
