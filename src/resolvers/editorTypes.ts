/**
 * Wire types of the editor resolvers (src/resolvers/editor.ts), shared with the Custom UI (static/ui imports this
 * file for types only). No imports: it must stay free of server-only modules.
 */

export type Op = '>' | '>=' | '<' | '<=' | '=' | '!=' | 'in';
export type ConditionView = { fieldId: string; fieldName: string; op: Op; value: number | string | string[] };

/** A sentence a rule cites. `n` is its 1-based number on the current page (null when it's no longer there). */
export type CiteView = { sentenceId: string; n: number | null; text: string; changed: boolean };

export type RuleView = {
  id: string;
  version: number;
  status: 'draft' | 'staged' | 'active';
  sentenceIds: string[];
  cites: CiteView[];
  scope: { projectKey: string; issueTypeOrRequestType?: string; transitionId: string; transitionName: string; toStatusId: string };
  conditions: ConditionView[];
  exceptions: ConditionView[];
  requirement: { group: string; minCount: number };
  approvedAt?: string;
};

/** A sentence of the current page. `diff` compares it with the version the latest rules were drafted from. */
export type SentenceView = {
  id: string;
  n: number;
  text: string;
  diff: 'same' | 'changed' | 'added' | 'moved' | 'new';
  /** The drafted version's text, when `diff` is 'changed'. */
  before?: string;
  /**
   * What the sentence is when no person needs to write a rule for it (judge fix 3; only once the policy is drafted):
   * built_in when it states the rule Rulebook always applies (the requester's own approval never counts), and
   * not_requirement when it states no requirement. Absent otherwise.
   */
  role?: 'built_in' | 'not_requirement';
};

export type Catalogs = {
  fields: { id: string; name: string; type: 'number' | 'option' | 'text' }[];
  transitions: { id: string; name: string; toStatusId: string }[];
  issueTypes: string[];
  groups: string[];
};

export type PolicyState = {
  pageId: string;
  title: string;
  pageVersion: number;
  policy: null | {
    id: string;
    projectKey?: string;
    /** Highest drafted policy version (0 when none). */
    latestVersion: number;
    /** The version a staged change becomes (latest + 1): the one target version every surface shows. */
    nextVersion: number;
    /** Version of the rules in force, or null when none are active. */
    activeVersion: number | null;
    /** When the rules in force went live (ISO), or null. */
    activeSince: string | null;
    /** Who drafted the latest version. */
    source?: 'rovo' | 'fallback';
    /** When the latest version was drafted (ISO). */
    draftedAt?: string;
  };
  rules: { draft: RuleView[]; staged: RuleView[]; active: RuleView[] };
  /** Items of the latest version that need a person (page-sourced text: render as plain text only). */
  needsHuman: string[];
  sentences: SentenceView[];
  /** Sentences of the drafted version that are gone from the current page. */
  /** Sentences of the drafted version no longer on the page, with their number in that version. */
  removedSentences: { id: string; text: string; n?: number }[];
  /** Coverage of the shown version (the waiting draft, else the version in force). */
  coverage: { version: number | null; mapped: number; total: number; needsHuman: number; text: string };
  /** The current page differs from the version the latest rules were drafted from. */
  pageChanged: boolean;
  /** Drafted or staged rules exist that differ from the rules in force (and some rules are in force). */
  draftPending: boolean;
  /**
   * The latest version is a staged change waiting for the page to be published with its text (Task 16q). `sentences`
   * are still the published page, and a 'changed' sentence's `before` is the staged text: the UI reads that diff the
   * other way round (src: static/ui/src/draftDiff.ts). Absent otherwise, and when the page was published with other text.
   */
  stagedChange?: boolean;
  /**
   * The page has an unpublished Confluence draft whose sentences differ from the version in force (read as the caller,
   * for editors only). The impact preview runs it at once; `draftSentences` holds its sentences.
   */
  pageDraftDiffers?: boolean;
  draftSentences?: string[];
  /** Caller can edit the page and administer the linked project (or, when unlinked, edit the page). */
  canEdit: boolean;
  /**
   * Caller can edit the page (whether or not they administer the project). With canEdit false it marks a page editor
   * who isn't a project admin: the editor hands approval to one (round-2 fix 6). It changes no check.
   */
  canEditPage?: boolean;
  /** Catalogs for the inline editors: only for a project admin of the linked project, else null (read-only). */
  catalogs: Catalogs | null;
  /**
   * The latest "Stage change" while it matters: still staged (waiting for the publish), or active and still the
   * version in force. Null otherwise (and absent on older servers).
   */
  staging?: StagingView | null;
};

/** A staged change (Task 14): `staged` waits for the page publish with the previewed text; `active` went live. */
export type StagingView = {
  version: number;
  state: 'staged' | 'active';
  stagedAt: string;
  /**
   * Sentences the preview couldn't read as rules (their rules were carried over as they were). This and the other
   * counts (openAffected, flagged, unchecked) are given only to a page editor who administers the linked project: they
   * count issues the viewer may not be able to see (security gate 2 L3).
   */
  notPreviewed?: number;
  /** Open requests the preview said the change would stop. */
  openAffected?: number;
  /** The page was published (this page version) with text that differs from what was previewed. */
  publishedDiffers?: number;
  activatedAt?: string;
  /** Open requests flagged with a comment and the rulebook-needs-action label after the activation. */
  flagged?: number;
  /** Open requests the last flag pass couldn't check: a real outcome only (absent while `flagging`). */
  unchecked?: number;
  /**
   * The flag pass after the activation is still running (task 16p): "flagging 3 open requests…". Not a count, so the
   * cheap poll keeps it (it says nothing about how many issues): the editor polls on until it is gone.
   */
  flagging?: true;
  /** Still staged after 14 days: it will never activate ("Staged change expired. Preview again."). */
  expired?: boolean;
  /** Went live although it had been unstaged (the publish won): nobody was flagged. */
  unstagedLate?: boolean;
};

/**
 * stageChange: the staged version; `activated` when the published page already had the previewed text (it went live
 * at once; `checking` open requests are being checked and flagged in the background).
 */
export type StageResult = { version: number; staged: number; notPreviewed: number; openAffected: number; activated?: { checking: number } };

export type AdminProject = { key: string; name: string };

export type RulePatch = {
  scope?: { transitionId?: string; issueTypeOrRequestType?: string };
  conditions?: { fieldId: string; op: Op; value: number | string | string[] }[];
  exceptions?: { fieldId: string; op: Op; value: number | string | string[] }[];
  requirement?: { group?: string; minCount?: number };
};

export type FieldError = { path: string; message: string };
/** Refusals the UI acts on, by code (the message is for people and may change). */
export type RefusalCode = 'NARROW_WINDOW' | 'TOO_MANY_OPEN' | 'PREVIEW_EXPIRED' | 'PREVIEW_NOT_DONE' | 'PREVIEW_AGAIN' | 'STORE_WARMING';
/** A platform read that failed (task C3): its call name ("getGroupNames") and HTTP status, nothing else. */
export type FailedCall = { what: string; status: number };
export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; fieldErrors?: FieldError[]; code?: RefusalCode; failed?: FailedCall };

/**
 * Does the project's workflow run "Rulebook policy check" on the transition (UI gate 2 J-B1)? Only sent to admins of
 * the project. 'unknown': Rulebook couldn't tell (the UI then shows the step to add it, with the exact path).
 */
export type EnforcementView = { transitionId: string; transitionName: string; state: 'runs' | 'missing' | 'unknown' };

/** `staged`: rules approved by this call; `activated`: of those, live now (0 when they wait for the page publish). */
export type ApproveResult = { staged: number; activated: number; activatesOnPublish: boolean; enforcement?: EnforcementView[] };
/** The editor's cheap drafting poll. */
export type DraftStatus = { latestVersion: number; source?: 'rovo' | 'fallback'; staging?: StagingView | null };
export type DraftResult = { saved: number; needsHuman: number; policyVersion?: number; message: string };
