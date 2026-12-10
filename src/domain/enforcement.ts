/**
 * Does the project's workflow run "Rulebook policy check" (the jira:workflowValidator module) on a transition? A rule
 * is only enforced where it does (UI gate 2 J-B1). Pure: the workflow is read as the app by
 * src/platform/catalogs.ts (getWorkflowChecks), after the caller was checked as an admin of that project.
 */

/** The manifest key of the validator module (manifest.yml jira:workflowValidator). */
export const RULEBOOK_CHECK_MODULE = 'rulebook-validator';
export const FORGE_VALIDATOR_RULE = 'forge:expression-validator';

/** runs: every copy of the transition carries the check; missing: one doesn't; unknown: Rulebook couldn't tell. */
export type CheckState = 'runs' | 'missing' | 'unknown';

export type WorkflowValidator = { ruleKey?: string; parameters?: { key?: string } };
/** One workflow's copy of a transition: ids are numbered per workflow, so the destination status tells copies apart. */
export type WorkflowTransition = { id: string; name: string; toStatusId?: string; validators: WorkflowValidator[] };

/** Is this validator Rulebook's own check (this app's id and module key)? */
export function isRulebookCheck(v: WorkflowValidator, appId: string): boolean {
  const key = v.parameters?.key ?? '';
  return v.ruleKey === FORGE_VALIDATOR_RULE && key.endsWith(`/static/${RULEBOOK_CHECK_MODULE}`) && key.includes(`/${appId}/`);
}

/**
 * The check on one transition across the project's workflows (a transition can appear once per workflow, one workflow
 * per issue type): runs only when every copy carries it. With `toStatusId` (the rule's destination status), only the
 * copies with that id AND that destination count, as the validator matches a rule (governedTransition.ts): the same id
 * in another workflow can be another transition (review 16b round 1).
 */
export function checkStateFor(
  transitions: WorkflowTransition[] | null, transitionId: string, appId: string | undefined, toStatusId?: string,
): CheckState {
  if (!transitions || !appId) return 'unknown';
  const copies = transitions.filter((t) => t.id === transitionId && (toStatusId === undefined || t.toStatusId === toStatusId));
  if (copies.length === 0) return 'unknown';
  return copies.every((t) => t.validators.some((v) => isRulebookCheck(v, appId))) ? 'runs' : 'missing';
}

export function checkStates(transitions: WorkflowTransition[] | null, transitionIds: string[], appId: string | undefined): Record<string, CheckState> {
  const out: Record<string, CheckState> = {};
  for (const id of new Set(transitionIds)) out[id] = checkStateFor(transitions, id, appId);
  return out;
}
