import type { Rule } from '../domain/rules';

export type Policy = {
  id: string;
  pageId: string;
  spaceKey: string;
  title: string;
  currentVersion: number;
  ownerAccountId: string;
  createdAt: string;
};

export type PolicyVersion = {
  id: string;
  policyId: string;
  version: number;
  pageVersion: number;
  sentences: unknown[];
  publishedAt: string;
};

export type RuleStatus = 'draft' | 'staged' | 'active' | 'retired';
export type RuleMeta = { createdBy?: string };
/** A rule row as stored: the domain Rule plus audit columns. */
export type StoredRule = Rule & { createdBy?: string; approvedBy?: string; approvedAt?: string };

export type DecisionResult = 'pass' | 'block' | 'not_applicable' | 'indeterminate' | 'not_checked' | 'override';

/** Minimal evidence kept per decision: field values used, approver accountIds, timestamps. */
export type DecisionEvidence = {
  fieldValues?: Record<string, unknown>;
  approverAccountIds?: string[];
  timestamps?: Record<string, string>;
};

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

export type DecisionFilter = {
  policyId?: string;
  issueKey?: string;
  ruleId?: string;
  result?: DecisionResult;
  limit?: number;
};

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
};
export type NewReplay = Omit<Replay, 'createdAt' | 'progress' | 'status'> & Partial<Pick<Replay, 'createdAt' | 'progress' | 'status'>>;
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
  upsertPolicy(p: Policy): Promise<void>;
  getPolicyByPage(pageId: string): Promise<Policy | null>;
  saveVersion(v: PolicyVersion): Promise<void>;
  saveRules(rules: Rule[], meta?: RuleMeta): Promise<void>;
  listRules(policyId: string, status?: RuleStatus): Promise<StoredRule[]>;
  /**
   * Retire the policy's active rules and promote the staged rules of the policy version published
   * from `pageVersion` to active, stamping approved_at/approved_by. Throws if nothing is staged
   * (so a no-op can never retire the live rules).
   */
  activateStaged(policyId: string, pageVersion: number, approvedBy?: string): Promise<{ activated: number; retired: number }>;
  logDecision(d: Decision): Promise<string>;
  listDecisions(filter?: DecisionFilter): Promise<StoredDecision[]>;
  createReplay(r: NewReplay): Promise<Replay>;
  updateReplay(id: string, patch: ReplayPatch): Promise<void>;
  getReplay(id: string): Promise<Replay | null>;
  recordSample(s: NewSample): Promise<SampleSetup>;
  /** Latest sample setup (optionally for one project). */
  getSample(projectKey?: string): Promise<SampleSetup | null>;
  /** Deletes replays older than N days; returns the number deleted. Decisions are never purged. */
  purgeReplays(olderThanDays?: number): Promise<number>;
}

export type Clock = () => Date;
export const DEFAULT_REPLAY_RETENTION_DAYS = 14;
export const newId = (): string => globalThis.crypto.randomUUID();
export const cutoffIso = (now: Date, days: number): string => new Date(now.getTime() - days * 86_400_000).toISOString();
