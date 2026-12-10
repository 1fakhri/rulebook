import type { EnforcementView } from './types';

/**
 * THE wording of the validator step (UI gate 2 J-B1), used by first-run Path 2, Add a policy, Try your own, the
 * editor's approval and the Policies rows: a rule is only enforced where Jira runs "Rulebook policy check".
 */
export const CHECK_NAME = 'Rulebook policy check';

/** "Project settings → Workflows → Pay refund → Validators → add “Rulebook policy check”" */
export const checkPath = (transition = 'the transition') =>
  `Project settings → Workflows → ${transition} → Validators → add “${CHECK_NAME}”`;

/** The step, as a numbered step reads it. */
export const checkStep = (transition?: string) =>
  `In Jira, add the validator “${CHECK_NAME}” to ${transition ?? 'that transition'}: ${checkPath(transition)}.`;

export const runsText = (transition: string) => `${transition} already runs Rulebook.`;
export const missingTitle = (transition: string) => `${transition} doesn't run Rulebook yet`;
export const missingText = (transition: string) =>
  `Jira only checks this rule where the workflow runs the “${CHECK_NAME}” validator. Add it: ${checkPath(transition)}.`;
export const unknownTitle = (transition: string) => `Make sure ${transition} runs Rulebook`;
export const unknownText = (transition: string) =>
  `Rulebook couldn't read the workflow to check. Jira only checks this rule where the workflow runs the “${CHECK_NAME}” validator: ${checkPath(transition)}.`;

/** The transitions that need attention (missing first, then unknown), and the ones already covered. */
export function enforcementSummary(list: EnforcementView[] | undefined) {
  const all = list ?? [];
  return {
    runs: all.filter((e) => e.state === 'runs'),
    missing: all.filter((e) => e.state === 'missing'),
    unknown: all.filter((e) => e.state === 'unknown'),
  };
}
