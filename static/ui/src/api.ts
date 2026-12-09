import { invoke } from '@forge/bridge';
import { NEEDS_ACCESS_COPY, isConsentRejection } from './consent';
import type {
  AdminProject, ApproveResult, DecisionPage, DecisionResultView, DraftResult, DraftStatus, FeedbackAnswerView, FeedbackPromptView,
  FeedbackSavedView, HomeHealth, IssueGovernance, PolicyList, PolicyRules, PolicyState, ReplayView, RequestApprovalResult, Result, RulePatch,
  RuleView, SampleStatusResult, SampleView, StageResult, StartReplayResult, TryCreated, TryDraft, TrySpaces, TryTransitions,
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

/**
 * For views: wraps an api call so Forge's consent rejection (rethrown by `call`) becomes `onConsent()` plus a plain
 * failed Result, instead of an unhandled promise rejection. @forge/bridge has no consent API of its own: the host shows
 * its "Allow access" prompt, and the view offers "Try again" / "Reload".
 */
export function consentSafe(onConsent: () => void) {
  return async <T,>(p: Promise<Result<T>>): Promise<Result<T>> => {
    try {
      return await p;
    } catch (e) {
      if (isConsentRejection(e)) {
        onConsent();
        return { ok: false, error: NEEDS_ACCESS_COPY };
      }
      return { ok: false, error: GENERIC_ERROR };
    }
  };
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
  getIssueGovernance: (issueKey: string) => call<IssueGovernance>('getIssueGovernance', { issueKey }),
  requestApproval: (issueKey: string) => call<RequestApprovalResult>('requestApproval', { issueKey }),
  listPolicies: (focusRuleId?: string) => call<PolicyList>('listPolicies', focusRuleId ? { focusRuleId } : {}),
  getPolicyRules: (policyId: string) => call<PolicyRules>('getPolicyRules', { policyId }),
  listDecisions: (filter: DecisionFilterInput = {}) => call<DecisionPage>('listDecisions', { ...filter }),
  /** Impact preview: the page draft (`draft`), or a proposed text, against the rules in force over a window of days. */
  startReplay: (input: { pageId: string; windowDays: number; draft?: boolean; proposedText?: string }) =>
    call<StartReplayResult>('startReplay', { ...input }),
  getReplay: (replayId: string) => call<ReplayView>('getReplay', { replayId }),
  /** Stage a finished preview as the next version: it goes live when the page is published with the previewed text. */
  stageChange: (replayId: string) => call<StageResult>('stageChange', { replayId }),
  /** Withdraw the staged change of this page's policy (its rules retire; the rules in force stay). */
  unstageChange: (pageId: string) => call<{ version: number }>('unstageChange', { pageId }),
  /** Try your own: the governed transitions of a project the caller administers. */
  listTryTransitions: (projectKey: string) => call<TryTransitions>('listTryTransitions', { projectKey }),
  /** Try your own: one sentence (at most 500 characters, never cut) to a rule, or why it needs a human. */
  draftFromSentence: (input: { text: string; projectKey: string; transitionId: string }) => call<TryDraft>('draftFromSentence', { ...input }),
  listCreatableSpaces: (projectKey?: string) => call<TrySpaces>('listCreatableSpaces', projectKey ? { projectKey } : {}),
  /** Try your own: a new policy page with the sentence, linked to the project, its rule saved as a draft. */
  createPolicyFromSentence: (input: { text: string; projectKey: string; transitionId: string; spaceId: string }) =>
    call<TryCreated>('createPolicyFromSentence', { ...input }),
  feedbackPrompt: () => call<FeedbackPromptView>('feedbackPrompt'),
  saveFeedback: (input: { answer: FeedbackAnswerView | 'dismissed'; comment?: string; mayQuote?: boolean }) =>
    call<FeedbackSavedView>('saveFeedback', { ...input }),
  /** The health resolver answers `{ok, rulesActive, appVersion}` without a `data` wrapper (only `{ok}` to non-admins). */
  health: async (): Promise<Result<HomeHealth>> => {
    const r = (await call<unknown>('health')) as Record<string, unknown>;
    if (r.ok !== true) return { ok: false, error: typeof r.error === 'string' ? r.error : GENERIC_ERROR };
    const version = typeof r.appVersion === 'string' ? r.appVersion : undefined;
    const environment = typeof r.environment === 'string' ? r.environment : undefined;
    return {
      ok: true,
      data: {
        ok: true,
        rulesActive: typeof r.rulesActive === 'number' ? r.rulesActive : undefined,
        feedbackAnswers: typeof r.feedbackAnswers === 'number' ? r.feedbackAnswers : undefined,
        appVersion: version,
        environment,
      },
    };
  },
};

export type DecisionFilterInput = { policyId?: string; result?: DecisionResultView; from?: string; to?: string; cursor?: string };
