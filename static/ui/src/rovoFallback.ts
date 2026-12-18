import type { RovoOpen } from './host';
import type { DraftResult, Result } from './types';

/** The quiet note after the one-click no-Rovo draft (post-submit fix A1): information, not a warning. */
export const NO_ROVO_NOTE = "Rovo isn't on this site, so Rulebook drafted these with its built-in reader.";

/**
 * What "Turn into rules" did:
 * - 'opened': Rovo chat is drafting;
 * - 'drafted': Rovo isn't on this site, so the built-in reader drafted at once (one click, no warning first);
 * - 'draft-failed': that draft failed (the view shows its usual error);
 * - 'rovo-error': a bridge error that isn't "Rovo unavailable": the warning with "Draft without Rovo", as before.
 */
export type TurnOutcome =
  | { kind: 'opened' }
  | { kind: 'drafted'; data: DraftResult }
  | { kind: 'draft-failed'; error: string }
  | { kind: 'rovo-error' };

export async function turnIntoRulesFlow(open: () => Promise<RovoOpen>, draft: () => Promise<Result<DraftResult>>): Promise<TurnOutcome> {
  const opened = await open();
  if (opened === 'opened') return { kind: 'opened' };
  if (opened === 'error') return { kind: 'rovo-error' };
  const res = await draft();
  return res.ok ? { kind: 'drafted', data: res.data } : { kind: 'draft-failed', error: res.error };
}
