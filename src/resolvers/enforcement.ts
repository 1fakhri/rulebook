import { checkStateFor, type WorkflowTransition } from '../domain/enforcement';
import type { RovoDeps } from '../rovo/actions';
import { AuthzError, type Caller } from '../security/authz';
import type { EnforcementView } from './editorTypes';

/**
 * "Does Jira run Rulebook policy check on this transition?" for the places that promise enforcement (UI gate 2 J-B1):
 * Try your own's created page, Approve in the editor, and the home's Policies rows.
 *
 * Only for a caller who administers the project (the workflow is project configuration): callers check that before,
 * or use `adminProjects`. The workflow is read as the app (read:workflow:jira), under the caller's 'read' limiter (one
 * point per call, whatever the number of projects). Never fails the surrounding answer: a refusal, a limit or a
 * platform error reads as 'unknown', and the UI then shows the explicit step with the exact path.
 */

export type EnforcementDeps = Pick<RovoDeps, 'guarded'> & {
  /** Every transition of the project's workflows with its validators, as the app (absent: always 'unknown'). */
  getWorkflowTransitions?(projectKey: string): Promise<WorkflowTransition[]>;
  /** Rulebook's own app id (picks our validator among the workflow's Forge rules). */
  appId?: string;
};

/** A governed transition: its id, its destination status (the rule's scope.toStatusId) and its name ('' = read it). */
type Wanted = { projectKey: string; transitions: { id: string; name: string; toStatusId?: string }[] };

const unknown = (w: Wanted): EnforcementView[] => w.transitions.map((t) => ({ transitionId: t.id, transitionName: t.name, state: 'unknown' }));

/** Per project, its transitions' check states, in the order asked (a transition id once per project). */
export async function enforcementOf(deps: EnforcementDeps, caller: Caller, wanted: Wanted[]): Promise<Map<string, EnforcementView[]>> {
  const out = new Map<string, EnforcementView[]>();
  const asked = wanted
    .map((w) => ({ ...w, transitions: w.transitions.filter((t, i, all) => all.findIndex((x) => x.id === t.id && x.toStatusId === t.toStatusId) === i) }))
    .filter((w) => w.transitions.length > 0);
  for (const w of asked) out.set(w.projectKey, unknown(w));
  const read = deps.getWorkflowTransitions;
  if (!read || asked.length === 0) return out;
  try {
    await deps.guarded({ user: caller.accountId }, 'read', async () => {
      for (const w of asked) {
        let transitions: WorkflowTransition[] | null = null;
        try {
          transitions = await read(w.projectKey);
        } catch (e) {
          console.warn(`enforcement: workflow of ${w.projectKey} unreadable (${e instanceof Error ? e.name : 'UnknownError'})`);
        }
        out.set(
          w.projectKey,
          w.transitions.map((t) => ({
            transitionId: t.id,
            // a name not given is the workflow's own (review 16b round 1, finding 3: no second read for it)
            transitionName: t.name || transitions?.find((x) => x.id === t.id && (t.toStatusId === undefined || x.toStatusId === t.toStatusId))?.name || '',
            state: checkStateFor(transitions, t.id, deps.appId, t.toStatusId),
          })),
        );
      }
      return true;
    });
  } catch (e) {
    console.warn(`enforcement: not checked (${e instanceof Error ? e.name : 'UnknownError'})`);
  }
  return out;
}

/** The projects among `projectKeys` the caller administers (as the caller), at most `max` asked. */
export async function adminProjects(
  deps: Pick<RovoDeps, 'assertProjectAdmin'>, caller: Caller, projectKeys: string[], max = 5,
): Promise<Set<string>> {
  const keys = [...new Set(projectKeys)].slice(0, max);
  const ok = await Promise.all(
    keys.map((k) =>
      deps.assertProjectAdmin(caller.accountId, k).then(
        () => true,
        (e) => {
          if (e instanceof AuthzError) return false;
          if ((e as { name?: unknown } | null)?.name === 'NEEDS_AUTHENTICATION_ERR') throw e;
          return false;
        },
      ),
    ),
  );
  return new Set(keys.filter((_, i) => ok[i]));
}
