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
  /** The cited sentence, '' when hidden. */
  sentence: string;
  /** The policy page id, only when visible. */
  pageId?: string;
};

export type ApprovalView = {
  displayName: string;
  /** When the approval was given (absent on decisions logged before approvals were recorded). */
  at?: string;
  /** The rule's group when the approver is in it; absent when not (or unknown). */
  group?: string;
  /** Whether the approver is in the rule's group (unknown on older decisions). */
  inGroup?: boolean;
};

/** A field value used by a decision: `name` is the field id when the policy page is hidden. */
export type FieldValueView = { id: string; name: string; value: string };

export type DecisionView = {
  id: string;
  issueKey: string;
  at: string;
  result: DecisionResultView;
  /** The decision's reason; neutral ("Checked against A Rulebook policy v1 §3: blocked") when the page is hidden. */
  reason: string;
  ruleId?: string;
  cite?: CitationView;
  /** Transition and group: only when the citation is visible (policy content). */
  transitionName?: string;
  group?: string;
  /** Who made the transition (display name), when known. */
  actor?: string;
  approvals: ApprovalView[];
  fieldValues: FieldValueView[];
};

/** One check of a transition: the decisions it logged (one per rule), with the most severe result. */
export type CheckView = { at: string; result: DecisionResultView; decisions: DecisionView[] };

export type GovernedRuleView = {
  ruleId: string;
  cite: CitationView;
  minCount: number;
  /** Transition, group and conditions: only when the caller can view the policy page (cite.visible). */
  transitionName?: string;
  group?: string;
  /** "refund amounts over $500" ('' when the rule has no conditions). */
  appliesTo?: string;
};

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
  lastChange: string | null;
  decisions30d: number;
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
  focus?: RuleFocus;
};

export type PolicyRuleView = {
  id: string;
  version: number;
  n: number | null;
  sentence: string;
  transitionName: string;
  issueType?: string;
  appliesTo: string;
  unless: string;
  requirement: string;
};

export type PolicyRules = { policyId: string; rules: PolicyRuleView[] };

export type DecisionPage = {
  decisions: DecisionView[];
  /** How many logged decisions this page looked at, before rows on issues the caller can't view were dropped. */
  scanned: number;
  /** Pass back as `cursor` for the next page; null at the end. */
  nextCursor: string | null;
};

/** rulesActive, appVersion and environment come only to Jira admins (health resolver). */
export type HomeHealth = { ok: true; rulesActive?: number; appVersion?: string; environment?: string };
