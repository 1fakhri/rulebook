import type { WorkflowTransition } from '../domain/enforcement';
import type { Rule } from '../domain/rules';

export type Policy = {
  id: string;
  pageId: string;
  spaceKey: string;
  title: string;
  currentVersion: number;
  ownerAccountId: string;
  createdAt: string;
  /** The one Jira project this policy governs (set when rules are first drafted; v008). */
  projectKey?: string;
};

export type PolicyVersion = {
  id: string;
  policyId: string;
  version: number;
  pageVersion: number;
  sentences: unknown[];
  publishedAt: string;
  /** Sentences or drafted rules that need a person to read them (v009). */
  needsHuman?: string[];
  /** Who drafted this version: the Rovo agent or Rulebook's own parser without Rovo (v010; absent on older rows). */
  source?: 'rovo' | 'fallback';
};

export type RuleStatus = 'draft' | 'staged' | 'active' | 'retired';
export type RuleMeta = { createdBy?: string };
/** A rule row as stored: the domain Rule plus audit columns. */
export type StoredRule = Rule & { createdBy?: string; approvedBy?: string; approvedAt?: string };

/** An active rule row that failed to parse. projectKey is read from the raw scope JSON when possible. */
export type InvalidRuleRow = { id: string; policyId: string; version: number; projectKey?: string };
/** Valid active rules of a project, plus invalid active rows of that project (or of an unreadable project). */
export type ActiveRules = { rules: StoredRule[]; invalid: InvalidRuleRow[] };

export type DecisionResult = 'pass' | 'block' | 'not_applicable' | 'indeterminate' | 'not_checked' | 'override';

/** Minimal evidence kept per decision: field values used, approver accountIds, timestamps. */
export type DecisionEvidence = {
  fieldValues?: Record<string, unknown>;
  approverAccountIds?: string[];
  timestamps?: Record<string, string>;
  /**
   * The approvals Rulebook saw (each approver's latest decision at or before the transition, approvals only): name and
   * time as Jira reported them, and whether the approver is in the rule's group. Absent on rows logged before Task 11.
   * `requester`: the requester's own approval, listed but never counted (task 16p).
   */
  approvals?: { accountId: string; displayName: string; at: string; inGroup: boolean; requester?: boolean }[];
};

/** Caps on stored decision evidence (security gate 2 L5): scalars in code points, lists and maps in entries. */
export const EVIDENCE_SCALAR_CHARS = 200;
export const EVIDENCE_LIST_ITEMS = 20;

const capText = (s: string) => {
  const cps = [...s];
  return cps.length > EVIDENCE_SCALAR_CHARS ? cps.slice(0, EVIDENCE_SCALAR_CHARS).join('') : s;
};
/** One stored value: strings capped, lists cut to 20 capped items, anything else (an object) stored as capped JSON text. */
function capValue(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return capText(v);
  if (Array.isArray(v) && depth === 0) return v.slice(0, EVIDENCE_LIST_ITEMS).map((x) => capValue(x, 1));
  return capText(JSON.stringify(v) ?? '');
}
const capEntries = <T>(o: Record<string, T> | undefined, f: (v: T) => T) =>
  o ? Object.fromEntries(Object.entries(o).slice(0, EVIDENCE_LIST_ITEMS).map(([k, v]) => [capText(k), f(v)])) : undefined;

/**
 * Decision evidence as it is stored (both repos, every writer): every scalar at most 200 code points, every list and
 * map at most 20 entries (security gate 2 L5). The decision itself is never changed by this, only what is kept.
 */
export function capEvidence(ev: DecisionEvidence | undefined): DecisionEvidence {
  if (!ev) return {};
  return {
    ...(ev.fieldValues ? { fieldValues: capEntries(ev.fieldValues, (v) => capValue(v)) } : {}),
    ...(ev.approverAccountIds ? { approverAccountIds: ev.approverAccountIds.slice(0, EVIDENCE_LIST_ITEMS).map((a) => capText(String(a))) } : {}),
    ...(ev.timestamps ? { timestamps: capEntries(ev.timestamps, (v) => capText(String(v))) } : {}),
    ...(ev.approvals
      ? {
          approvals: ev.approvals.slice(0, EVIDENCE_LIST_ITEMS).map((a) => ({
            accountId: capText(String(a.accountId)), displayName: capText(String(a.displayName)), at: capText(String(a.at)), inGroup: a.inGroup === true,
            ...(a.requester === true ? { requester: true } : {}),
          })),
        }
      : {}),
  };
}

export type Decision = {
  id?: string;
  issueKey: string;
  policyId?: string;
  ruleId?: string;
  ruleVersion?: number;
  policyVersion?: number;
  result: DecisionResult;
  reason: string;
  evidence: DecisionEvidence;
  actorAccountId?: string;
  at: string;
};
export type StoredDecision = Decision & { id: string };
/** A decision as the Policies home's activity reads it: no reason, no evidence, no actor. */
export type ActivityRow = { issueKey: string; policyId: string; result: DecisionResult; at: string };

export type DecisionFilter = {
  policyId?: string;
  /**
   * Only these policies (and, with `orNoPolicy`, decisions logged before any policy matched): the Policies home's
   * Recent decisions (taste-3 ruling 4), so hidden policies never use up its rows. An empty list matches no policy.
   */
  policyIds?: string[];
  orNoPolicy?: boolean;
  issueKey?: string;
  ruleId?: string;
  result?: DecisionResult;
  /** Inclusive lower bound on `at` (ISO). */
  from?: string;
  /** Exclusive upper bound on `at` (ISO). */
  to?: string;
  /** Keyset cursor: only rows strictly after this one in newest-first order (at DESC, id DESC). */
  before?: { at: string; id: string };
  limit?: number;
};

/** Per-policy figures for the Rulebook home's Policies table. */
export type PolicyStats = {
  activeRules: number;
  /** Highest version among the policy's active rules, null when none is active. */
  activeVersion: number | null;
  /** Latest policy version number drafted (0 when none). */
  latestVersion: number;
  /** Latest of: a version drafted, a rule approved. */
  lastChange: string | null;
  /** Decisions logged since the given time. */
  decisions: number;
};

export const MAX_POLICIES_LISTED = 50;
/** Hard cap of one listPolicies call (the home asks for one more than it shows, to know there are more). */
export const MAX_POLICIES_QUERY = 200;

export type ReplayStatus = 'queued' | 'running' | 'done' | 'failed';
export type Replay = {
  id: string;
  policyId: string;
  fromVersion: number;
  draftHash: string;
  windowStart: string;
  windowEnd: string;
  status: ReplayStatus;
  progress: number;
  result?: unknown;
  createdAt: string;
  /** accountId of the user who started it (v011; absent on older rows, which then nobody can read). */
  createdBy?: string;
  /** What the replay evaluates, for the consumer (v012). */
  input?: unknown;
  /** Last write (create, progress, status; v013). Absent on older rows: createdAt stands in. */
  updatedAt?: string;
  /** Hash of what was previewed (page, text, rules in force, window; v015), for reuse by startReplay. */
  inputHash?: string;
};
/** The preview feedback prompt's answer ('dismissed': closed without answering; never shown again either way). */
export type FeedbackAnswer = 'yes' | 'no' | 'not_sure' | 'dismissed';
export type Feedback = {
  id: string;
  accountId: string;
  answer: FeedbackAnswer;
  /** As typed (at most 500 characters; longer is refused upstream, never cut). */
  comment?: string;
  mayQuote: boolean;
  createdAt: string;
};
/**
 * One "Stage change" (Task 14). `staged` waits for the page to be published with exactly `expected` (the previewed
 * text's ordered sentence ids); `active` once it went live; `superseded` when a later staging replaced it;
 * `withdrawn` when someone unstaged it.
 */
export type StagingStatus = 'staged' | 'active' | 'superseded' | 'withdrawn';
export type Staging = {
  id: string;
  policyId: string;
  /** The policy version the staged rules carry. Its policy_versions row has page_version 0 until the publish. */
  version: number;
  /** The replay that previewed it (for the record; openAffected is copied below). */
  replayId?: string;
  stagedBy: string;
  stagedAt: string;
  /** The published page version when it was staged: only a later published version can activate it. */
  basePageVersion: number;
  /** Ordered sentence ids of the previewed text ("the expected published text"). */
  expected: string[];
  /** Open requests the preview said the change would stop (keys), flagged on activation if still blocked. */
  openAffected: string[];
  /** Rules of this version that came from changed or added sentences (the rest were carried over unchanged). */
  changedRuleIds: string[];
  /** Sentences the preview couldn't read as rules (carried over as they were). */
  notPreviewed: { text: string; reason: string }[];
  status: StagingStatus;
  /** The last published page version whose text differed from `expected` (while still staged). */
  publishedDiffers?: number;
  activatedPageVersion?: number;
  activatedAt?: string;
  /** Open requests flagged (comment + label) after the activation; incremented per comment, never overwritten. */
  flagged?: number;
  /** Open requests the last flag pass couldn't check (time budget or read failures). Unset while the pass runs. */
  unchecked?: number;
  /**
   * When the flag pass was handed to the flag queue (the activation): set until a pass finishes (setStagingUnchecked
   * clears it). While it is set, the open requests are being flagged, never "not checked" (task 16p).
   */
  flaggingSince?: string;
  /** Activated although it had been unstaged (the publish won the race): nobody was flagged. */
  unstagedLate?: boolean;
};
/** Stagings wait this long for the publish; after that the activation is refused ("Preview again"). */
export const STAGING_TTL_DAYS = 14;
/** A staging still waiting after STAGING_TTL_DAYS never activates (the page trigger and the editor's state agree). */
export const stagingExpired = (st: Staging, now: Date) =>
  st.status === 'staged' && Date.parse(st.stagedAt) < now.getTime() - STAGING_TTL_DAYS * 86_400_000;
/**
 * A later version approved in the editor (staged rules, no staging row) expires the same way, counted from its
 * version's publishedAt (security gate 2 L9): publishing its text after that never activates it.
 */
export const versionExpired = (publishedAt: string, now: Date) =>
  !Number.isFinite(Date.parse(publishedAt)) || Date.parse(publishedAt) < now.getTime() - STAGING_TTL_DAYS * 86_400_000;
/**
 * A flag pass still unfinished this long after it was queued never finishes (the consumer runs for at most 120 s): its
 * open requests then read as not checked.
 */
export const FLAGGING_STALE_MS = 10 * 60_000;
/** The flag pass of an active staging is still running: queued, not finished, not stale. */
export const flaggingPending = (st: Staging, now: Date) =>
  st.status === 'active' && !!st.flaggingSince && !st.unstagedLate && Date.parse(st.flaggingSince) > now.getTime() - FLAGGING_STALE_MS;
/** A notice claimed this long ago without a comment (a killed run) may be claimed again. */
export const NOTICE_RECLAIM_MS = 10 * 60_000;

export type NewReplay = Omit<Replay, 'createdAt' | 'progress' | 'status' | 'updatedAt'> & Partial<Pick<Replay, 'createdAt' | 'progress' | 'status'>>;
export type ReplayPatch = Partial<Pick<Replay, 'status' | 'progress' | 'result'>>;

export type SampleSetup = {
  id: string;
  projectKey: string;
  pageId: string;
  createdAt: string;
  details?: unknown;
};
export type NewSample = Omit<SampleSetup, 'id' | 'createdAt'> & Partial<Pick<SampleSetup, 'id' | 'createdAt'>>;

export interface Repo {
  /**
   * page_id is the identity. If a policy exists for p.pageId its id and createdAt are kept and the mutable
   * fields (title, spaceKey, currentVersion, ownerAccountId) are updated; projectKey links the policy to one project,
   * atomically: an unlinked policy takes it, the same key is a no-op, a different key throws StoreError
   * POLICY_LINKED (an undefined projectKey keeps the stored one). Throws StoreError POLICY_CONFLICT if p.id already belongs to a
   * different page. Returns the stored policy.
   */
  upsertPolicy(p: Policy): Promise<Policy>;
  getPolicyByPage(pageId: string): Promise<Policy | null>;
  getPolicy(id: string): Promise<Policy | null>;
  getVersion(policyId: string, version: number): Promise<PolicyVersion | null>;
  saveVersion(v: PolicyVersion): Promise<void>;
  /** Inserts a NEW version; throws StoreError DUPLICATE when (policy, version) exists (two stagings racing). */
  createVersion(v: PolicyVersion): Promise<void>;
  /** Deletes one version row (rolling back a staging that failed half-way). */
  deleteVersion(policyId: string, version: number): Promise<void>;
  /** Highest stored policy version number of the policy, 0 when it has none. */
  latestVersion(policyId: string): Promise<number>;
  /**
   * Frees the number of a discarded version (task 16p): deletes the version row `versionRowId` (policy, version) and
   * its retired rule rows, only while it never went live and nothing refers to it: page_version 0 (never matched to a
   * publish), no rule of it draft, staged or active, no staging of it staged or active, no decision citing it, no
   * notice for it. The row id pins the row the caller read while it owned it, so a NEW row that took the number is
   * never deleted. The discarded staging `stagingId` (withdrawn or superseded) stays as the audit record, renumbered to
   * -version so no stale row shares (policy, version) with the version that reuses the number (the staging purge keys
   * notices by it). No notice exists for it (a guard). True when the version was deleted.
   */
  reclaimVersion(policyId: string, version: number, versionRowId: string, stagingId: string): Promise<boolean>;
  /**
   * Stamps the published page version on the version row `versionRowId`, only while it still has `fromPageVersion`
   * (the value the caller read): a compare-and-set, so a publish never stamps a row it didn't read, such as a NEW row
   * that reused the number (review fix S4). True when it was stamped.
   */
  stampVersion(policyId: string, version: number, versionRowId: string, fromPageVersion: number, toPageVersion: number): Promise<boolean>;
  saveRules(rules: Rule[], meta?: RuleMeta): Promise<void>;
  listRules(policyId: string, status?: RuleStatus): Promise<StoredRule[]>;
  /**
   * Rules of several policies in ONE statement (`policy_id IN (...)`, security gate 2 M1(b)), ordered by policy id,
   * version, id. At most MAX_POLICIES_QUERY ids; [] for none.
   */
  listRulesForPolicies(policyIds: string[], status?: RuleStatus): Promise<StoredRule[]>;
  /** Several (policy, version) rows in ONE statement (security gate 2 M1(b)); missing ones are absent. */
  getVersions(keys: { policyId: string; version: number }[]): Promise<PolicyVersion[]>;
  /**
   * Active rules of every policy whose scope.projectKey is `projectKey`, ordered by policy id, version, id.
   * Rows that fail to parse never throw: they are returned in `invalid` when their raw projectKey is this
   * project or can't be read, so one bad row can't disable the others.
   */
  listActiveRulesForProject(projectKey: string): Promise<ActiveRules>;
  /** Number of active rules across all policies (health check). */
  countActiveRules(): Promise<number>;
  /**
   * Draft -> staged for the given rule ids of one policy version (only rows that are drafts of exactly that policy
   * and version change; anything else is left alone). Stamps approved_by when given (approved_at is set on
   * activation). Returns the number of rules staged.
   */
  stageRules(policyId: string, version: number, ruleIds: string[], approvedBy?: string): Promise<number>;
  /**
   * Draft -> active in ONE statement for the given rule ids of one policy version, retiring the policy's active rules
   * of OTHER versions (active rules of the same version stay: approving more rules of the live version adds to it).
   * Stamps approved_at/approved_by. Returns how many were activated and retired. Nothing is ever left half-staged.
   */
  activateDrafts(policyId: string, version: number, ruleIds: string[], approvedBy?: string): Promise<{ activated: number; retired: number }>;
  /**
   * Promote the staged rules of the policy version published from `pageVersion` to active and retire the policy's
   * active rules of other versions (active rules of that same version stay active), stamping approved_at and
   * approved_by. An undefined approvedBy keeps the approver stamped at staging: Task 14 (activate on publish) passes
   * undefined so the person who approved in the editor stays on record. Throws if nothing is staged (so a no-op can
   * never retire the live rules).
   */
  activateStaged(policyId: string, pageVersion: number, approvedBy?: string): Promise<{ activated: number; retired: number }>;
  /**
   * Writes a rule's content and status (an edit keeps 'draft'; a removal writes 'retired') ONLY while the stored row
   * (same id, version and policy) is still a draft. Returns false when it isn't (e.g. a concurrent approve won).
   */
  writeDraft(rule: Rule): Promise<boolean>;
  logDecision(d: Decision): Promise<string>;
  listDecisions(filter?: DecisionFilter): Promise<StoredDecision[]>;
  /**
   * The Policies home's 30-day activity (task 16i): only the columns it needs, only decisions of these policies (ONE
   * statement, `policy_id IN (...)`, at most MAX_POLICIES_QUERY ids) with one of `results`, at `at >= from`, newest
   * first, at most `limit` (MAX_DECISIONS_LIMIT). No reason or evidence is read. [] for no ids or no results.
   */
  listActivity(f: { policyIds: string[]; results: DecisionResult[]; from: string; limit?: number }): Promise<ActivityRow[]>;
  /** Policies of this installation ordered by title then id, at most `limit` (default 50, max 200). */
  listPolicies(limit?: number): Promise<Policy[]>;
  /** Figures per policy id (policies with no rules, versions or decisions are absent); decisions counted from `since`. */
  policyStats(since: string): Promise<Record<string, PolicyStats>>;
  /** A rule row by id (its highest version, any status), or null. */
  findRule(id: string): Promise<StoredRule | null>;
  createReplay(r: NewReplay): Promise<Replay>;
  updateReplay(id: string, patch: ReplayPatch): Promise<void>;
  getReplay(id: string): Promise<Replay | null>;
  /**
   * Claims a replay for a consumer run in ONE conditional write: queued -> running, or a running replay whose last
   * update (updated_at, else created_at) is before `staleBefore` -> running again. Sets progress 0 and updated_at.
   * Returns false when the replay is missing, finished, or running and fresh (another run owns it).
   */
  claimReplay(id: string, staleBefore: string): Promise<boolean>;
  /** The caller's newest replay with this input hash (any status), or null. */
  latestReplayFor(createdBy: string, inputHash: string): Promise<Replay | null>;
  /** One row per project_key: re-recording updates pageId/details and keeps the original id and createdAt. */
  recordSample(s: NewSample): Promise<SampleSetup>;
  /**
   * Claims the sample setup's step lease until `until`: one conditional write, true only when no live lease was held
   * (none, or one that ended before `now`). Security gate 2 L6.
   */
  claimSampleLease(id: string, until: string, now: string): Promise<boolean>;
  /** The project's cached workflow transitions when read at or after `notBefore`, else null (N2). */
  getWorkflowCache(projectKey: string, notBefore: string): Promise<WorkflowTransition[] | null>;
  putWorkflowCache(projectKey: string, transitions: WorkflowTransition[], at: string): Promise<void>;
  clearWorkflowCache(projectKey: string): Promise<void>;
  releaseSampleLease(id: string): Promise<void>;
  /** Latest sample setup (optionally for one project). */
  getSample(projectKey?: string): Promise<SampleSetup | null>;
  /** Every sample setup of this installation, newest first (at most 50). */
  listSamples(): Promise<SampleSetup[]>;
  /** Deletes replays older than N days; returns the number deleted. Decisions are never purged. */
  purgeReplays(olderThanDays?: number): Promise<number>;
  /**
   * Limiter counter: adds 1 to the (bucket, windowStart) counter (creating it at 1) and returns the new count.
   * The caller compares it with its limit and refunds its own point when over.
   */
  reserveLimit(bucket: string, windowStart: string): Promise<number>;
  /** Subtracts 1 from the (bucket, windowStart) counter only, never below 0. A missing row is a no-op. */
  refundLimit(bucket: string, windowStart: string): Promise<void>;
  /** Stores a new staging row as given. */
  createStaging(s: Staging): Promise<void>;
  /** The policy's newest staging (any status), or null. */
  latestStaging(policyId: string): Promise<Staging | null>;
  getStaging(id: string): Promise<Staging | null>;
  /** Every still-staged staging of the policy except `exceptId` becomes superseded; returns how many. */
  supersedeStagings(policyId: string, exceptId?: string): Promise<number>;
  /** staged -> withdrawn ("Unstage"); false when it wasn't staged. */
  withdrawStaging(id: string): Promise<boolean>;
  /** Records the published page version whose text differed, only while the staging is still staged. */
  markPublishedDiffers(id: string, pageVersion: number): Promise<void>;
  /**
   * staged -> active in ONE conditional write, stamping the published page version and time. False when it wasn't
   * staged any more (a concurrent delivery won).
   */
  markStagingActive(id: string, pageVersion: number, at: string): Promise<boolean>;
  /**
   * withdrawn -> active with unstaged_late = 1, in one conditional write: the publish activated the rules after the
   * staging was withdrawn. False when it wasn't withdrawn.
   */
  markActiveAfterWithdraw(id: string, pageVersion: number, at: string): Promise<boolean>;
  /** flagged = flagged + 1, in one statement (right after each comment; never overwritten). */
  incrementStagingFlagged(id: string): Promise<void>;
  /** The last flag pass's count of open requests it couldn't check; the pass is over (flaggingSince cleared). */
  setStagingUnchecked(id: string, unchecked: number): Promise<void>;
  /** The flag pass was handed to the flag queue at `at` (flaggingSince), with no count yet. */
  markStagingFlagging(id: string, at: string): Promise<void>;
  /** Staged rule rows of the policy (any version but `exceptVersion`) -> retired; returns how many. */
  retireStagedRules(policyId: string, exceptVersion?: number): Promise<number>;
  /**
   * Claims the one notice of (policy, version, issue): INSERT IGNORE on the primary key, or, when a claim exists with
   * no comment and was made before `staleBefore` (a run killed between claim and comment), takes it over. True only
   * for the claimant, so a redelivered event never comments twice.
   */
  claimNotice(policyId: string, version: number, issueKey: string, staleBefore: string): Promise<boolean>;
  /** Stamps the notice's comment as posted: from then on it can never be claimed again. */
  markNoticeCommented(policyId: string, version: number, issueKey: string): Promise<void>;
  /** Gives a claim back (the comment was refused, so a later delivery may try again). */
  releaseNotice(policyId: string, version: number, issueKey: string): Promise<void>;
  /** Deletes limiter counters whose window started more than N days ago; returns the number deleted. */
  purgeLimits(olderThanDays: number): Promise<number>;
  /**
   * Deletes stagings staged more than N days ago together with their notices (the same policy and version): they copy
   * issue keys and page text (security gate 2 L5). Notices of a (policy, version) that a newer staging still holds are
   * never deleted (task 16p: a reused version number). Returns the number of stagings deleted.
   */
  purgeStagings(olderThanDays: number): Promise<number>;
  /** Stores a user's one feedback row. False when that account already has one (nothing is overwritten). */
  saveFeedback(f: Feedback): Promise<boolean>;
  /** Whether this account has answered or dismissed the feedback prompt. */
  hasFeedback(accountId: string): Promise<boolean>;
  /** Number of feedback answers (dismissals not counted), for the admin Settings tab. */
  countFeedback(): Promise<number>;
}

export type Clock = () => Date;
export const DEFAULT_REPLAY_RETENTION_DAYS = 14;
/**
 * Stagings (and their notices) older than this are purged by the daily job. Far past the 14-day staging expiry and any
 * page-event redelivery, so no staging that can still activate, and no notice that still guards a comment, is lost.
 */
export const STAGING_RETENTION_DAYS = 90;
/** Limiter counters older than this are purged by the daily job (the longest window is one hour). */
export const LIMITS_RETENTION_DAYS = 2;
export const newId = (): string => globalThis.crypto.randomUUID();
export const cutoffIso = (now: Date, days: number): string => new Date(now.getTime() - days * 86_400_000).toISOString();

export type StoreErrorCode = 'POLICY_LINKED' | 'POLICY_CONFLICT' | 'RULE_CAP' | 'NOT_FOUND' | 'DUPLICATE' | 'NO_STAGED' | 'LIMIT_STATE';
export class StoreError extends Error {
  constructor(public readonly code: StoreErrorCode, message: string) {
    super(message);
    this.name = 'StoreError';
  }
}

export const MAX_RULES_PER_POLICY_VERSION = 50;
export const MAX_DECISIONS_LIMIT = 500;
/** Shared by both repos: default and max 500; anything below 1 or non-finite falls back to the default. */
export const normalizeLimit = (limit?: number): number => {
  if (limit === undefined || !Number.isFinite(limit) || limit < 1) return MAX_DECISIONS_LIMIT;
  return Math.min(Math.trunc(limit), MAX_DECISIONS_LIMIT);
};

/** Start (ISO string) of the fixed window of `windowSeconds` that contains `now`; windows are aligned to the epoch. */
export const windowStartIso = (now: Date, windowSeconds: number): string => {
  const ms = windowSeconds * 1000;
  return new Date(Math.floor(now.getTime() / ms) * ms).toISOString();
};

/** projectKey from raw scope JSON (string or object), or undefined when unreadable. Never throws. */
export function rawProjectKey(scope: unknown): string | undefined {
  try {
    const o = typeof scope === 'string' ? JSON.parse(scope) : scope;
    const k = o && typeof o === 'object' ? (o as { projectKey?: unknown }).projectKey : undefined;
    return typeof k === 'string' && k !== '' ? k : undefined;
  } catch {
    return undefined;
  }
}

/** Server-side note for an invalid active rule row whose project can't be read (id and version only, no content). */
export function warnUnreadableProject(id: string, version: number): void {
  console.warn(`rules: invalid active rule row with unreadable project: id=${id} version=${version}`);
}

export const ruleKey = (policyId: string, version: number, id: string): string => `${policyId}|${version}|${id}`;

/** Throws if saving `incoming` on top of `existingKeys` leaves any (policy, version) with more than 50 rules. */
export function assertRuleCap(existingKeys: Iterable<string>, incoming: { id: string; policyId: string; version: number }[]): void {
  const groups = new Map<string, Set<string>>();
  const add = (k: string) => {
    const g = k.split('|').slice(0, 2).join('|');
    if (!groups.has(g)) groups.set(g, new Set());
    groups.get(g)!.add(k);
  };
  for (const k of existingKeys) add(k);
  for (const r of incoming) add(ruleKey(r.policyId, r.version, r.id));
  for (const set of groups.values()) {
    if (set.size > MAX_RULES_PER_POLICY_VERSION) throw new StoreError('RULE_CAP', 'A policy can have at most 50 rules.');
  }
}
