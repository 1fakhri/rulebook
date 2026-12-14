/**
 * Wire types of the Jira issue panel and Rulebook home resolvers (src/resolvers/home.ts), shared with the Custom UI
 * (types only). No imports: it must stay free of server-only modules.
 */

export type DecisionResultView = 'pass' | 'block' | 'not_applicable' | 'indeterminate' | 'not_checked' | 'override';

/** A rule's policy citation as the caller may see it (title and sentence only when they can view the policy page). */
export type CitationView = {
  policyId: string;
  /** The policy title, or "A Rulebook policy" when the caller can't view the page. */
  policy: string;
  visible: boolean;
  version: number;
  /** Sentence number in that policy version, null when it can't be found. */
  n: number | null;
  /** The (first) cited sentence, '' when hidden. */
  sentence: string;
  /** Every cited sentence: numbers (null when not found) and texts ('' when hidden). */
  ns: (number | null)[];
  sentences: string[];
  /** The policy page id, only when visible. */
  pageId?: string;
};

/** A rule's structure for THE rule sentence (src/domain/ruleWords.ts); only sent when the caller can view its page. */
export type RuleWordsView = {
  conditions: { fieldId: string; fieldName: string; op: '>' | '>=' | '<' | '<=' | '=' | '!=' | 'in'; value: number | string | string[] }[];
  exceptions: { fieldId: string; fieldName: string; op: '>' | '>=' | '<' | '<=' | '=' | '!=' | 'in'; value: number | string | string[] }[];
  requirement: { group: string; minCount: number };
  scope: { transitionName: string; issueTypeOrRequestType?: string };
};

export type ApprovalView = {
  displayName: string;
  /** When the approval was given (absent on decisions logged before approvals were recorded). */
  at?: string;
  /** The rule's group when the approver is in it; absent when not (or unknown). */
  group?: string;
  /** Whether the approver is in the rule's group (unknown on older decisions). */
  inGroup?: boolean;
  /** The requester's own approval (task 16p): listed as "requester: doesn't count", never counted, no group shown. */
  requester?: true;
};

/** A field value used by a decision: `name` is the field id when the policy page is hidden. */
export type FieldValueView = { id: string; name: string; value: string };

/** An issue's type as the caller reads it (taste-3 ruling 2): its name, and Jira's own icon on an Atlassian host. */
export type IssueTypeView = { name: string; iconUrl?: string };

export type DecisionView = {
  id: string;
  issueKey: string;
  /** The issue's type, from the caller's own visibility search (absent when Jira didn't say). */
  issueType?: IssueTypeView;
  at: string;
  result: DecisionResultView;
  /**
   * The outcome clause read after the rule sentence ("No Finance approval found."), or a plain explanation when the
   * decision wasn't checked; neutral ("Blocked by a Rulebook policy (v1 §3).") when the page is hidden.
   */
  reason: string;
  /** The rule, for THE rule sentence: only when the citation is visible. */
  rule?: RuleWordsView;
  ruleId?: string;
  cite?: CitationView;
  /** Transition and group: only when the citation is visible (policy content). */
  transitionName?: string;
  group?: string;
  /** Who made the transition (display name), when known. */
  actor?: string;
  /** Their avatar (read as the caller with the name), on an Atlassian or Gravatar host only. */
  actorAvatar?: string;
  approvals: ApprovalView[];
  fieldValues: FieldValueView[];
};

/** One check of a transition: the decisions it logged (one per rule), with the most severe result. */
export type CheckView = { at: string; result: DecisionResultView; decisions: DecisionView[] };

export type GovernedRuleView = {
  ruleId: string;
  cite: CitationView;
  minCount: number;
  /** Transition, group and the rule itself: only when the caller can view the policy page (cite.visible). */
  transitionName?: string;
  group?: string;
  rule?: RuleWordsView;
  /** "If moved to <transition> now": the dry run's verdict, only with the rule (visible page) and when it ran. */
  precheck?: PrecheckView;
};

export type PrecheckView = { verdict: 'block' | 'pass'; text: string };

export type IssueGovernance = {
  issueKey: string;
  projectKey: string;
  governedBy: GovernedRuleView[];
  /** True when Jira didn't answer for some rules' scope: those project rules are listed as governing. */
  scopeUncertain: boolean;
  lastCheck: CheckView | null;
  /** Older checks, newest first (at most 20 decisions in all, with the last check). */
  history: CheckView[];
  canRequestApproval: boolean;
  /** What "Request approval" asks for, when it is offered and the caller can view the policy page. */
  request?: { group: string; transitionName: string };
};

export type RequestApprovalResult = { posted: true; message: string };

export type PolicyRow = {
  id: string;
  title: string;
  pageId: string;
  projectKey?: string;
  /** Version of the rules in force, else the latest drafted version (0 when none). */
  version: number;
  inForce: boolean;
  activeRules: number;
  /** Sentences of the shown version (in force, else the latest draft) that its rules cite, of all its sentences. */
  coverage: { mapped: number; total: number };
  lastChange: string | null;
  decisions30d: number;
  /**
   * The last 30 days of decisions on requests the caller can view (taste-2 ruling 5): counts and one entry per day,
   * oldest first. Absent when Rulebook couldn't tell which requests the caller can view.
   */
  activity30d?: PolicyActivity;
  /**
   * Per transition its rules in force name: does the project's workflow run "Rulebook policy check" (UI gate 2 J-B1)?
   * Only for policies in force, and only to admins of the policy's project (the workflow is project configuration).
   */
  enforcement?: { transitionId: string; transitionName: string; state: 'runs' | 'missing' | 'unknown' }[];
};

/** Decisions of one day (or of the whole window) by outcome: blocked (block), passed (pass), not checked (not_checked, indeterminate). */
export type ActivityCounts = { blocked: number; passed: number; notChecked: number };

export type PolicyActivity = ActivityCounts & {
  /** ACTIVITY_DAYS entries, oldest first: day i covers [windowStart + i days, windowStart + i + 1 days). */
  days: ActivityCounts[];
};

export type RuleFocus = { policyId: string; ruleId: string } | { hidden: true };

export type PolicyList = {
  policies: PolicyRow[];
  /** Transitions in the last 30 days that couldn't be checked (Rulebook let them through), on issues the caller can view. */
  notChecked30d: number;
  /** More policies exist than the 50 listed. */
  truncated: boolean;
  /** Whether any policy exists on the site, viewable or not (no titles): decides the first-run screen. */
  anyPolicies: boolean;
  /** Start of the policies' 30-day activity window (ISO); with activity30d. */
  activitySince?: string;
  /** The activity counts cover only the newest decisions (more were logged than one list reads). */
  activityPartial?: boolean;
  /**
   * The newest decisions on requests the caller can view (RECENT_SHOWN at most; taste-3 ruling 4), shaped as the
   * Decisions view's rows. Absent when they couldn't be read.
   */
  recent?: DecisionView[];
  focus?: RuleFocus;
};

export type PolicyRuleView = {
  id: string;
  version: number;
  n: number | null;
  sentence: string;
  /** Every cited sentence. */
  ns: (number | null)[];
  sentences: string[];
  rule: RuleWordsView;
};

export type PolicyRules = { policyId: string; rules: PolicyRuleView[] };

export type DecisionPage = {
  decisions: DecisionView[];
  /** More (older) pages follow (security gate 2 L8: never how many rows were looked at). */
  morePages: boolean;
  /** Pass back as `cursor` for the next page; null at the end. */
  nextCursor: string | null;
};

/** rulesActive, appVersion and environment come only to Jira admins (health resolver). */
export type HomeHealth = { ok: true; rulesActive?: number; feedbackAnswers?: number; appVersion?: string; environment?: string };
