import type { SampleProgress } from './types';

export const CARRIES_ON = 'You can leave this page; setup carries on when you come back.';

export type SetupProgressCopy = { headline: string; meta: string; fraction: number };

/**
 * What the sample setup's progress says (Task 16d). Live, "Step 11 of 13" sat next to "28% done": the percentage counted
 * requests, the step count counted steps. Now a progress with steps shows the step count and no percentage, and the bar
 * fills by steps (done steps plus how far the running one is), so the two always agree. A progress without steps shows
 * the percentage alone.
 */
export function setupProgress(p: SampleProgress, running: boolean): SetupProgressCopy {
  const clamp = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
  if (p.step && p.steps) {
    const part = p.part && p.part.total > 0 ? clamp(p.part.done / p.part.total) : 0;
    return {
      headline: `Step ${p.step} of ${p.steps}: ${p.label}`,
      meta: running ? CARRIES_ON : 'Paused.',
      fraction: p.done >= p.total && p.total > 0 ? 1 : clamp((p.step - 1 + part) / p.steps),
    };
  }
  const fraction = p.total ? clamp(p.done / p.total) : 0;
  const pct = Math.round(100 * fraction);
  return { headline: p.label, meta: running ? `${pct}% done. ${CARRIES_ON}` : `${pct}% done. Paused.`, fraction };
}
