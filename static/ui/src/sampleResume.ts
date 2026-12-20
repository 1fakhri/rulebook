import type { PolicyList, SampleStatusResult } from './types';

/**
 * Task C1 (outside tester, fresh trial site): a sample setup that paused (still 'running', with an error), stopped
 * ('failed') or lost its project ('stale') must always be resumable. The onboarding card shows on an empty site for
 * every sample state but 'ready'; before, it showed only for 'not_set_up', so a paused setup left no way on.
 */
export function showsFirstRun(list: Pick<PolicyList, 'anyPolicies' | 'truncated'> | null, sample: SampleStatusResult | null): boolean {
  return list !== null && !list.anyPolicies && !list.truncated && (sample === null || sample.state !== 'ready');
}

/** Settings' Sample data row offers the setup's own action (Continue setup, or set it up again) for these, to an admin. */
export function sampleNeedsAction(sample: SampleStatusResult | null): boolean {
  return !!sample?.view && (sample.state === 'running' || sample.state === 'failed' || sample.state === 'stale');
}
