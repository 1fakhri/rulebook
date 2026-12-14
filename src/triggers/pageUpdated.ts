import { queueErrorText } from '../queue/queueError';
import { needsActionNotice } from '../domain/ruleWords';
import { PolicyTooLargeError, sameText, splitSentences, textKey, type Sentence } from '../domain/sentences';
import type { PageStorage } from '../platform/confluence';
import { NEEDS_ACTION_LABEL } from '../platform/jira';
import { asSentences } from '../resolvers/editor';
import { NOTICE_RECLAIM_MS, StoreError, stagingExpired, versionExpired, type Policy, type Repo, type Staging, type StoredRule } from '../store/repo';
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

/**
 * Flagging stops this long after the FUNCTION started (the flag consumer runs with a 120 s timeout), leaving time to
 * record what wasn't checked. The page trigger itself can't have a custom timeout, so in production it only activates
 * and pushes the flagging to the flag queue (PageUpdatedDeps.pushFlags).
 */
export const FLAG_BUDGET_MS = 90_000;
export const FLAG_QUEUE = 'rulebook-flags';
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
  /** When the function started (ms since epoch); the flagging budget counts from here. Default: when flagging starts. */
  startedAt?: number;
  /** Test hook: time budget for flagging (default FLAG_BUDGET_MS). */
  budgetMs?: number;
  /** Test hook: the clock the budget is measured on (default Date.now). */
  clock?: () => number;
};

export type PageUpdatedDeps = ActivationDeps & {
  prepare?: () => Promise<void>;
  /** The published page with its storage body, as the app. */
  getPublishedPage(pageId: string): Promise<PageStorage>;
  /**
   * Pushes `{stagingId, pageVersion}` to the flag queue: production always sets it (the trigger has the default
   * timeout). Without it the trigger flags inline (tests of the flag pass itself).
   */
  pushFlags?: (stagingId: string, pageVersion: number) => Promise<void>;
};

export type PublishedPage = { version: number; sentences: Sentence[] | null };
export type SettleOptions = {
  /** stageChange: the published page already has the staged text, so its base version itself may activate. */
  atStage?: boolean;
  /** stageChange: activate now but flag in the background (never inside a resolver call). */
  deferFlags?: (stagingId: string, pageVersion: number) => Promise<void>;
};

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
  /** The staging waited longer than 14 days: never activated (preview again). */
  | { kind: 'expired'; version: number }
  /**
   * `flags` is null when the flagging was handed to the flag queue, nothing was staged from a preview, or the staging
   * was unstaged while the publish activated it (`unstagedLate`: the activation stands, nobody is flagged).
   */
  | { kind: 'activated'; pageVersion: number; version: number; activated: number; retired: number; flags: FlagReport | null; unstagedLate?: boolean };

export { stagingExpired };

const emptyFlags = (): FlagReport => ({ flagged: [], already: [], skipped: [], failed: [], unchecked: [] });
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
    return { version, expected: staging.expected, base: staging.basePageVersion, staging, publishedAt: staging.stagedAt };
  }
  const v = await repo.getVersion(policy.id, version);
  if (!v) return null;
  return { version, expected: textKey(asSentences(v.sentences)), base: v.pageVersion, staging: null, publishedAt: v.publishedAt };
}

/**
 * Flags now (recording what couldn't be checked), or hands the flagging to the flag queue. `first`: this delivery made
 * the activation, so the flag pass is marked as running (flaggingSince) until the consumer records its count: the open
 * requests are being flagged, not "not checked" (task 16p). A redelivery leaves the last pass's state alone. A queue
 * that refuses the event means nobody will check them: that is recorded as not checked at once.
 */
async function finish(policy: Policy, staging: Staging, pageVersion: number, deps: ActivationDeps, opts: SettleOptions, first: boolean): Promise<FlagReport | null> {
  if (staging.unstagedLate) return null; // activated after an unstage: nobody is flagged
  if (opts.deferFlags) {
    if (first) await deps.repo.markStagingFlagging(staging.id, deps.now().toISOString());
    try {
      await opts.deferFlags(staging.id, pageVersion);
    } catch (e) {
      console.error(`activation: flag queue refused (${queueErrorText(e)})`);
      if (first) await deps.repo.setStagingUnchecked(staging.id, new Set(staging.openAffected).size);
    }
    return null;
  }
  const flags = await flagOpenAffected(policy, staging, deps);
  await deps.repo.setStagingUnchecked(staging.id, flags.unchecked.length + flags.failed.length);
  return flags;
}

/**
 * Decides what a published page means for the policy's staged set, and acts on it (see the module comment).
 * Recovery: a run killed between activateStaged and markStagingActive left the staging 'staged' with its rules active
 * and its version stamped with this page version; a redelivery marks it active and finishes the flags.
 */
export async function settlePublished(policy: Policy, page: PublishedPage, deps: ActivationDeps, opts: SettleOptions = {}): Promise<PublishOutcome> {
  const { repo } = deps;
  const staging = await repo.latestStaging(policy.id);
  const done = (st: Staging, counts: { activated: number; retired: number }, flags: FlagReport | null): PublishOutcome => ({
    kind: 'activated', pageVersion: page.version, version: st.version, ...counts, flags,
  });
  const none = { activated: 0, retired: 0 };
  /**
   * staged -> active after the rules went live. When the conditional write loses: a concurrent delivery activated it
   * (carry on, flags are idempotent), or someone unstaged it meanwhile. The rules were published with exactly the
   * staged text, so that activation stands; it is recorded as such ("unstage came too late") and nobody is flagged.
   */
  const markActive = async (st: Staging, counts: { activated: number; retired: number }): Promise<PublishOutcome> => {
    const at = deps.now().toISOString();
    if (await repo.markStagingActive(st.id, page.version, at)) return done(st, counts, await finish(policy, st, page.version, deps, opts, true));
    const now = await repo.getStaging(st.id);
    if (now?.status === 'active' && now.activatedPageVersion === page.version) {
      return done(now, counts, await finish(policy, now, page.version, deps, opts, false));
    }
    if (now?.status === 'withdrawn') await repo.markActiveAfterWithdraw(st.id, page.version, at);
    console.warn(`activation: v${st.version} went live but its staging was ${now?.status ?? 'gone'} meanwhile; nobody flagged`);
    return { kind: 'activated', pageVersion: page.version, version: st.version, ...counts, flags: null, unstagedLate: true };
  };

  if (staging?.status === 'staged') {
    const v = await repo.getVersion(policy.id, staging.version);
    if (v && v.pageVersion > 0 && v.pageVersion === page.version) {
      const live = (await repo.listRules(policy.id, 'active')).some((r) => r.version === staging.version);
      if (live) return markActive(staging, none);
    }
  }
  // A redelivered event for the publish that already activated this staging: finish the flags (idempotent).
  if (staging?.status === 'active' && staging.activatedPageVersion === page.version) {
    return done(staging, none, await finish(policy, staging, page.version, deps, opts, false));
  }
  const staged = await repo.listRules(policy.id, 'staged');
  const w = await waiting(repo, policy, staging, staged);
  if (!w) return { kind: 'nothing-staged' };
  if (w.staging ? stagingExpired(w.staging, deps.now()) : versionExpired(w.publishedAt ?? '', deps.now())) return { kind: 'expired', version: w.version };
  if (opts.atStage ? page.version < w.base : page.version <= w.base) return { kind: 'not-newer', pageVersion: page.version };

  if (!page.sentences || !sameText(page.sentences, w.expected)) {
    if (w.staging) await repo.markPublishedDiffers(w.staging.id, page.version);
    return { kind: 'differs', pageVersion: page.version, version: w.version };
  }

  // Exact match: the version now belongs to this published page version, then staged -> active in one statement.
  // Only the row whose OWN text is the published text, stamped by a compare-and-set on its id and the page version
  // read (review fix S4): a number reused meanwhile (discarded, then staged again with other text) is never stamped.
  const v = await repo.getVersion(policy.id, w.version);
  if (!v || !sameText(page.sentences, textKey(asSentences(v.sentences)))) return { kind: 'nothing-staged' };
  if (v.pageVersion !== page.version && !(await repo.stampVersion(policy.id, w.version, v.id, v.pageVersion, page.version))) {
    return { kind: 'nothing-staged' };
  }
  let counts = none;
  try {
    counts = await repo.activateStaged(policy.id, page.version, undefined); // keeps the approver stamped at staging
  } catch (e) {
    // A concurrent delivery activated it first: carry on to the (idempotent) flags.
    if (!(e instanceof StoreError && e.code === 'NO_STAGED')) throw e;
  }
  // Nothing went live (unstaged between our read and the activation, which then found nothing staged): stop here.
  const live = (await repo.listRules(policy.id, 'active')).some((r) => r.version === w.version);
  if (!live) return { kind: 'nothing-staged' };
  if (!w.staging) return { kind: 'activated', pageVersion: page.version, version: w.version, ...counts, flags: null };
  return markActive(w.staging, counts);
}

/** The flag consumer (queue rulebook-flags): finishes the flags of an activation stageChange made. Never throws. */
export async function runFlags(stagingId: string, pageVersion: number, deps: ActivationDeps & { prepare?: () => Promise<void> }): Promise<FlagReport | null> {
  try {
    await deps.prepare?.();
    const staging = await deps.repo.getStaging(stagingId);
    if (!staging || staging.status !== 'active' || staging.activatedPageVersion !== pageVersion) return null;
    const policy = await deps.repo.getPolicy(staging.policyId);
    if (!policy) return null;
    return await finish(policy, staging, pageVersion, deps, {}, false);
  } catch (e) {
    console.error(`flag consumer failed (${errName(e)})`);
    return null;
  }
}

/** Flags the preview's open requests that the newly active version still stops (see the module comment). */
export async function flagOpenAffected(policy: Policy, staging: Staging, deps: ActivationDeps): Promise<FlagReport> {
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
  const clock = deps.clock ?? Date.now;
  const deadline = (deps.startedAt ?? clock()) + (deps.budgetMs ?? FLAG_BUDGET_MS);
  const keys = [...new Set(staging.openAffected)].filter((k) => ISSUE_KEY.test(k));
  out.unchecked.push(...keys.slice(MAX_FLAGS));

  for (const [i, key] of keys.slice(0, MAX_FLAGS).entries()) {
    if (clock() > deadline) {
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
      const staleBefore = new Date(deps.now().getTime() - NOTICE_RECLAIM_MS).toISOString();
      if (!(await deps.repo.claimNotice(policy.id, staging.version, key, staleBefore))) {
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
      // Recorded right after the comment: a run killed later never re-comments, and the count is never overwritten.
      await deps.repo.markNoticeCommented(policy.id, staging.version, key);
      await deps.repo.incrementStagingFlagged(staging.id);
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
    // Nothing waits, except: a redelivery of the publish that activated the latest staging (flags to finish), or a
    // staging still 'staged' whose rules already went live (a run killed before markStagingActive).
    const eventVersion = Number(content?.version?.number);
    if (staging?.status === 'active') {
      if (Number.isFinite(eventVersion) && eventVersion !== staging.activatedPageVersion) return { kind: 'nothing-staged' };
    } else if (staging?.status !== 'staged') return { kind: 'nothing-staged' };
  }
  const page = await deps.getPublishedPage(pageId); // never the draft
  return settlePublished(policy, { version: page.version.number, sentences: sentencesOf(page.body?.storage?.value ?? '') }, deps,
    deps.pushFlags ? { deferFlags: deps.pushFlags } : {});
}
