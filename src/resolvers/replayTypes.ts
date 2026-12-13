/**
 * Wire types of the replay resolvers (startReplay, getReplay in src/resolvers/replay.ts), shared with the Custom UI
 * (types only). No imports: it must stay free of server-only modules.
 */

export type ReplayVerdict = 'pass' | 'block' | 'not_applicable' | 'indeterminate';
export type ReplayStatusView = 'queued' | 'running' | 'done' | 'failed';

/** One request in the replay, judged as it was at its transition (past) or as it is now (open). */
export type ReplayRowView = {
  key: string;
  /** The issue's type, from the caller's visibility search when the preview is read (taste-3 ruling 2). */
  issueType?: { name: string; iconUrl?: string };
  /** Not yet through the governed transition: judged on current values as if it happened now. */
  open: boolean;
  /** YYYY-MM-DD: the Request date field when the issue has one, else the transition date (or created date, open). */
  date: string;
  dateSource: 'request' | 'transition' | 'created' | 'now';
  /** When it first went through the governed transition (past requests). */
  transitionAt?: string;
  /** The first number condition field's value, as judged ("Amount"). */
  amount?: number;
  amountField?: string;
  /** The other fields the rules use, as judged ("Customer plan": "Pro"). */
  values: { field: string; value: string }[];
  /** Approvals at the time (late = given after the transition, which never counts). */
  approvers: { name: string; at: string; decision: 'approved' | 'declined'; late?: boolean }[];
  before: ReplayVerdict;
  after: ReplayVerdict;
  /** Why, under the new rules, in THE rule wording. */
  reason: string;
  /** The new rule that decided it (ReplayView.result.rules): the UI shows its RuleSentence + the outcome clause. */
  ruleId?: string;
};

/** A previewed rule's structure for THE rule sentence (the same shape as the home's RuleWordsView). */
export type ReplayRuleWords = {
  conditions: { fieldId: string; fieldName: string; op: '>' | '>=' | '<' | '<=' | '=' | '!=' | 'in'; value: number | string | string[] }[];
  exceptions: { fieldId: string; fieldName: string; op: '>' | '>=' | '<' | '<=' | '=' | '!=' | 'in'; value: number | string | string[] }[];
  requirement: { group: string; minCount: number };
  scope: { transitionName: string; issueTypeOrRequestType?: string };
};

/** A sentence that differs from the version in force, and what the preview made of it. */
export type ReplaySentenceView = {
  kind: 'changed' | 'added' | 'removed' | 'moved';
  before?: string;
  after?: string;
  preview: 'previewed' | 'kept' | 'dropped' | 'not_previewed' | 'no_rule';
  reason?: string;
};

export type ReplayNotPreviewed = { text: string; reason: string };

export type StartReplayResult = {
  replayId: string;
  windowDays: number;
  windowStart: string;
  windowEnd: string;
  sentences: ReplaySentenceView[];
  notPreviewed: ReplayNotPreviewed[];
  /** Plain notes ("Open requests created more than 90 days ago aren't previewed."). */
  notes: string[];
  /** An identical recent replay of this caller was returned instead of starting a new one (no limiter point, no push). */
  reused?: boolean;
};

export type ReplayFailure = { keys: string[]; reason: string };

export type ReplayView = {
  replayId: string;
  status: ReplayStatusView;
  /** 0 to 100. */
  progress: number;
  windowStart: string;
  windowEnd: string;
  sentences: ReplaySentenceView[];
  notPreviewed: ReplayNotPreviewed[];
  notes: string[];
  /** Present once the replay finished (done, or failed with a partial result). Counts cover the rows shown. */
  result?: {
    total: number;
    blockedBefore: number;
    blockedAfter: number;
    newlyBlocked: string[];
    newlyAllowed: string[];
    openAffected: string[];
    /**
     * THE "open requests affected" figure: stored once with the run, over every row (those the caller can't view
     * included), the same number stageChange stages. The headline, stage card, staged message, Flag, byline and active
     * line all read it; `openAffected` above lists only the keys shown.
     */
    openAffectedCount: number;
    rows: ReplayRowView[];
    /** The previewed rules, for RuleSentence (UI gate 2 C-M1: one rule wording; rows add only the outcome clause). */
    rules: { id: string; rule: ReplayRuleWords }[];
    /**
     * Requests Rulebook couldn't read that the caller can view (the visible keys of `failed`; 0 otherwise). Counted over
     * visible rows only (security gate 2 L8): a run that stopped early may have left more unread, which `partial` says.
     */
    notRead: number;
    /** Some rows were left out because the caller can't view those requests (never how many: security gate 2 L8). */
    someHidden: boolean;
    /** Chunks Rulebook couldn't read (the rest of the result still stands). */
    failed: ReplayFailure[];
    partial: boolean;
    elapsedMs?: number;
  };
  /** A plain reason when the replay failed. */
  error?: string;
};
