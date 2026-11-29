import { invoke } from '@forge/bridge';
import { isConsentRejection } from './consent';
import type {
  AdminProject, ApproveResult, DraftResult, DraftStatus, PolicyState, Result, RulePatch, RuleView, SampleStatusResult, SampleView,
} from './types';

export const GENERIC_ERROR = "Rulebook couldn't do that right now. Try again in a moment.";

/**
 * One resolver call. Transport failures become the same plain error as a server-side refusal, except Forge's
 * consent error, which is rethrown so the "Allow access" flow is never masked as an ordinary failure.
 */
export async function call<T>(name: string, payload: Record<string, unknown> = {}): Promise<Result<T>> {
  try {
    const res = (await invoke(name, payload)) as Result<T> | undefined;
    if (res && typeof res === 'object' && 'ok' in res) return res;
    return { ok: false, error: GENERIC_ERROR };
  } catch (e) {
    if (isConsentRejection(e)) throw e;
    return { ok: false, error: GENERIC_ERROR };
  }
}

export const api = {
  getPolicyState: (pageId: string) => call<PolicyState>('getPolicyState', { pageId }),
  /** Cheap poll while Rovo drafts: latest version only (no catalogs). */
  getDraftStatus: (pageId: string) => call<DraftStatus>('getDraftStatus', { pageId }),
  listAdminProjects: () => call<AdminProject[]>('listAdminProjects'),
  updateRule: (pageId: string, ruleId: string, patch: RulePatch) => call<RuleView>('updateRule', { pageId, ruleId, patch }),
  removeRule: (pageId: string, ruleId: string) => call<{ removed: string }>('removeRule', { pageId, ruleId }),
  approveRules: (pageId: string, projectKey: string, ruleIds: string[]) =>
    call<ApproveResult>('approveRules', { pageId, projectKey, ruleIds }),
  draftWithoutRovo: (pageId: string, projectKey: string) => call<DraftResult>('draftWithoutRovo', { pageId, projectKey }),
  sampleStatus: () => call<SampleStatusResult>('sampleStatus'),
  sampleStart: () => call<SampleView>('sampleStart'),
  sampleStep: (setupId: string) => call<SampleView>('sampleStep', { setupId }),
};
