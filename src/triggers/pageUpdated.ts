import { needsActionNotice } from '../domain/ruleWords';
import { PolicyTooLargeError, splitSentences, type Sentence } from '../domain/sentences';
import type { PageStorage } from '../platform/confluence';
import { NEEDS_ACTION_LABEL } from '../platform/jira';
import { asSentences } from '../resolvers/editor';
import { StoreError, type Policy, type Repo, type Staging, type StoredRule } from '../store/repo';
import { checkIssueAgainstRules, type CheckDeps } from '../validator/governedTransition';

/**
 * Stage -> publish (Task 14). A staged rule set goes live only when its page is PUBLISHED with exactly the text that
 * was staged (ordered sentence ids; ids are hashes of the normalised sentence).
 *
 * - "Stage change" (src/resolvers/stage.ts) stores the previewed text's sentence ids as `expected`, with the published
 *   page version at that moment (`basePageVersion`).
 * - On `avi:confluence:updated:page` the PUBLISHED body is read as the app. A published version that isn't newer than
 *   the base is not a publish since staging (a draft save, or a redelivered older event): nothing happens. A newer
 *   one with the same sentences activates the staged rules (activateStaged, keeping the stager as approver) and then
 *   flags the preview's open requests that the new rules still stop; different sentences keep the set staged and
 *   record `publishedDiffers`.
 * - Rules staged from the editor (approveRules on a later version, no staging row) expect their version's sentences.
 *   They activate the same way; no requests are flagged (there was no preview).
 *
 * Flagging: each open request of the preview is re-read now (as the app) and re-checked with the validator's own
 * matching and evaluation (checkIssueAgainstRules). Closed requests, requests already past the governed transition and
 * requests that now pass are skipped. The rest get the label `rulebook-needs-action` and ONE comment, guarded by a
 * notice row per (policy, version, issue) claimed before the comment: a redelivered event never comments twice.
 * Never throws for one request: its failure is recorded and the others carry on.
 */

export const FLAG_BUDGET_MS = 18_000;
export const MAX_FLAGS = 50;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,9}-\d{1,9}$/;
const PAGE_ID = /^\d{1,20}$/;

export type ActivationDeps = {
  repo: Repo;
  /** Issue reads for the re-check, as the app (the validator's own wiring). */
  check: CheckDeps;
  /** Comment on an issue, as the app, marked with the policy and version. */
  postComment(key: string, text: string, mark: { policyId: string; version: number }): Promise<void>;
  addLabel(key: string, label: string): Promise<void>;
  now(): Date;
  /** Test hook: time budget for flagging (default FLAG_BUDGET_MS). */
  budgetMs?: number;
};

export type PageUpdatedDeps = ActivationDeps & {
  prepare?: () => Promise<void>;
  /** The published page with its storage body, as the app. */
  getPublishedPage(pageId: string): Promise<PageStorage>;
};

export type PublishedPage = { version: number; title: string; sentences: Sentence[] | null };

export type FlagReport = {
  flagged: string[];
  /** Already flagged for this version (a redelivery). */
  already: string[];
  /** Not flagged: closed, past the transition, now passing, or in another project. */
  skipped: string[];
  failed: string[];
  /** Left unchecked when the time budget ran out. */
  unchecked: string[];
};

export type PublishOutcome =
  | { kind: 'ignored' }
  | { kind: 'nothing-staged' }
  | { kind: 'not-newer'; pageVersion: number }
  | { kind: 'differs'; pageVersion: number; version: number }
  | { kind: 'activated'; pageVersion: number; version: number; activated: number; retired: number; flags: FlagReport };

const emptyFlags = (): FlagReport => ({ flagged: [], already: [], skipped: [], failed: [], unchecked: [] });
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const errName = (e: unknown) => (e instanceof Error ? e.name : 'UnknownError');

/** The sentences of a storage body, or null when it can't be read as a policy (too large): never "the same". */
export function sentencesOf(body: string): Sentence[] | null {
  try {
    return splitSentences(body);
  } catch (e) {
    if (e instanceof PolicyTooLargeError) return null;
    throw e;
  }
}

/** The staged set waiting on this policy, with the text it expects and the page version it was staged against. */
async function waiting(repo: Repo, policy: Policy, staging: Staging | null, staged: StoredRule[]) {
  if (staged.length === 0) return null;
  const version = Math.max(...staged.map((r) => r.version));
  if (staging && staging.status === 'staged' && staging.version === version) {
    return { version, expected: staging.expected, base: staging.basePageVersion, staging };
  }
  const v = await repo.getVersion(policy.id, version);
  if (!v) return null;
  return { version, expected: asSentences(v.sentences).map((s) => s.id), base: v.pageVersion, staging: null };
}

/**
 * Decides what a published page means for the policy's staged set, and acts on it. `atStage`: called by stageChange
 * when the published page already says what was staged (the base version itself may activate).
 */
export async function settlePublished(policy: Policy, page: PublishedPage, deps: ActivationDeps, opts: { atStage?: boolean } = {}): Promise<PublishOutcome> {
  const { repo } = deps;
  const staging = await repo.latestStaging(policy.id);
  // A redelivered event for the publish that already activated this staging: finish the flags (idempotent).
  if (staging?.status === 'active' && staging.activatedPageVersion === page.version) {
    const flags = await flagOpenAffected(policy, staging, page, deps);
    if (flags.flagged.length) await repo.setStagingFlagged(staging.id, (staging.flagged ?? 0) + flags.flagged.length);
    return { kind: 'activated', pageVersion: page.version, version: staging.version, activated: 0, retired: 0, flags };
  }
  const staged = await repo.listRules(policy.id, 'staged');
  const w = await waiting(repo, policy, staging, staged);
  if (!w) return { kind: 'nothing-staged' };
  if (opts.atStage ? page.version < w.base : page.version <= w.base) return { kind: 'not-newer', pageVersion: page.version };

  const ids = page.sentences?.map((s) => s.id);
  if (!ids || !sameList(ids, w.expected)) {
    if (w.staging) await repo.markPublishedDiffers(w.staging.id, page.version);
    return { kind: 'differs', pageVersion: page.version, version: w.version };
  }

  // Exact match: the version now belongs to this published page version, then staged -> active in one statement.
  const v = await repo.getVersion(policy.id, w.version);
  if (v && v.pageVersion !== page.version) await repo.saveVersion({ ...v, pageVersion: page.version });
  let counts = { activated: 0, retired: 0 };
  try {
    counts = await repo.activateStaged(policy.id, page.version, undefined); // keeps the approver stamped at staging
  } catch (e) {
    // A concurrent delivery activated it first: carry on to the (idempotent) flags.
    if (!(e instanceof StoreError && e.code === 'NO_STAGED')) throw e;
  }
  const at = deps.now().toISOString();
  let flags = emptyFlags();
  if (w.staging) {
    await repo.markStagingActive(w.staging.id, page.version, at);
    flags = await flagOpenAffected(policy, w.staging, page, deps);
    await repo.setStagingFlagged(w.staging.id, flags.flagged.length);
  }
  return { kind: 'activated', pageVersion: page.version, version: w.version, ...counts, flags };
}

/** Flags the preview's open requests that the newly active version still stops (see the module comment). */
export async function flagOpenAffected(policy: Policy, staging: Staging, page: PublishedPage, deps: ActivationDeps): Promise<FlagReport> {
  const out = emptyFlags();
  const projectKey = policy.projectKey;
  if (!projectKey || staging.openAffected.length === 0) return out;
  const active = (await deps.repo.listRules(policy.id, 'active')).filter((r) => r.version === staging.version);
  if (active.length === 0) return out;
  // The rules that changed decide the notice; when none are left, any rule of the version may.
  const changed = active.filter((r) => staging.changedRuleIds.includes(r.id));
  const deciding = changed.length ? changed : active;
  const targets = [...new Map(deciding.map((r) => [`${r.scope.toStatusId}|${r.scope.transitionId}`, r.scope])).values()];
  const governed = new Set(active.map((r) => r.scope.toStatusId));
  const started = Date.now();
  const budget = deps.budgetMs ?? FLAG_BUDGET_MS;
  const keys = [...new Set(staging.openAffected)].filter((k) => ISSUE_KEY.test(k));
  out.unchecked.push(...keys.slice(MAX_FLAGS));

  for (const [i, key] of keys.slice(0, MAX_FLAGS).entries()) {
    if (Date.now() - started > budget) {
      out.unchecked.push(...keys.slice(i, MAX_FLAGS));
      break;
    }
    try {
      const issue = await deps.check.getIssue(key, ['status', 'project']);
      const f = issue.fields ?? {};
      const status = f.status as { id?: unknown; statusCategory?: { key?: unknown } } | undefined;
      const issueProject = (f.project as { key?: unknown } | undefined)?.key;
      if (issueProject !== projectKey || status?.statusCategory?.key === 'done' || governed.has(String(status?.id ?? ''))) {
        out.skipped.push(key);
        continue;
      }
      let blocking: StoredRule | undefined;
      for (const t of targets) {
        const rules = deciding.filter((r) => r.scope.toStatusId === t.toStatusId && r.scope.transitionId === t.transitionId);
        const res = await checkIssueAgainstRules(
          key, projectKey, { rules, invalid: [] }, { toStatusId: t.toStatusId, transitionId: t.transitionId, at: deps.now().toISOString() }, deps.check,
        );
        blocking = res.outcomes.find((o) => o.result === 'block' && o.rule)?.rule;
        if (blocking) break;
      }
      if (!blocking) {
        out.skipped.push(key);
        continue;
      }
      if (!(await deps.repo.claimNotice(policy.id, staging.version, key))) {
        out.already.push(key);
        continue;
      }
      const n = staging.expected.indexOf(blocking.sentenceIds[0]);
      const text = needsActionNotice(staging.version, n >= 0 ? n + 1 : null, blocking);
      try {
        await deps.postComment(key, text, { policyId: policy.id, version: staging.version });
      } catch (e) {
        await deps.repo.releaseNotice(policy.id, staging.version, key).catch(() => {});
        throw e;
      }
      await deps.addLabel(key, NEEDS_ACTION_LABEL).catch((e) => console.warn(`activation: label not added on an issue (${errName(e)})`));
      out.flagged.push(key);
    } catch (e) {
      console.warn(`activation: an open request couldn't be flagged (${errName(e)})`);
      out.failed.push(key);
    }
  }
  return out;
}

/** The Forge `avi:confluence:updated:page` trigger. Ignores anything that isn't a current page Rulebook governs. */
export async function onPageUpdated(event: unknown, deps: PageUpdatedDeps): Promise<PublishOutcome> {
  const content = (event as { content?: { id?: unknown; type?: unknown; status?: unknown; version?: { number?: unknown } } } | null)?.content;
  const pageId = content?.id === undefined || content?.id === null ? '' : String(content.id);
  if (!PAGE_ID.test(pageId)) return { kind: 'ignored' };
  if (content?.type !== undefined && content.type !== 'page') return { kind: 'ignored' };
  if (content?.status !== undefined && content.status !== 'current') return { kind: 'ignored' }; // a draft save
  await deps.prepare?.();
  const policy = await deps.repo.getPolicyByPage(pageId);
  if (!policy?.projectKey) return { kind: 'ignored' };
  // Cheap gate before reading the page: something staged, or an activation a redelivery may need to finish.
  const staging = await deps.repo.latestStaging(policy.id);
  const staged = await deps.repo.listRules(policy.id, 'staged');
  if (staged.length === 0) {
    // Only a redelivery of the publish that activated the latest staging has anything left to do.
    const eventVersion = Number(content?.version?.number);
    if (staging?.status !== 'active') return { kind: 'nothing-staged' };
    if (Number.isFinite(eventVersion) && eventVersion !== staging.activatedPageVersion) return { kind: 'nothing-staged' };
  }
  const page = await deps.getPublishedPage(pageId); // never the draft
  return settlePublished(policy, { version: page.version.number, title: page.title, sentences: sentencesOf(page.body?.storage?.value ?? '') }, deps);
}
