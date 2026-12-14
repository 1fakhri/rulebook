import { codeForParserReason, needsHumanItem, orderNeedsHuman, quote } from '../domain/needsHuman';
import type { Rule } from '../domain/rules';
import { matchSentences, sameText, textKey } from '../domain/sentences';
import { storedOpenAffected, type ReplayInput, type StoredReplayResult } from '../queue/replayConsumer';
import { readPage, type Input } from '../rovo/actions';
import { buildRule, candidateOf, type Catalogs } from '../rules/builder';
import { AuthzError, callerFrom } from '../security/authz';
import { charged } from '../security/limits';
import { DEFAULT_REPLAY_RETENTION_DAYS, StoreError, newId } from '../store/repo';
import { settlePublished, type ActivationDeps } from '../triggers/pageUpdated';
import { EditorInputError, asSentences, nextVersionOf, ownedPolicy, stripMeta, type EditorDeps } from './editor';
import type { StageResult } from './editorTypes';
import { PREVIEW_EXPIRED, ruleHash } from './replay';

/**
 * "Stage change" (Task 14): turns a finished impact preview into the policy's next version, staged until the page is
 * published with exactly the previewed text (src/triggers/pageUpdated.ts activates it).
 *
 * Checks, in order: caller from the context; the replay is the caller's (any other: the same plain refusal); the
 * caller can edit the page and administer its linked project NOW (ownedPolicy); the replay hasn't expired (14 days)
 * and is done; it carries the previewed text (replays from before Task 14 don't); the rules in force are still the
 * ones it was compared with.
 *
 * The staged set is the replay's new rule set: rules of unchanged sentences carried over, rules of changed or added
 * sentences as the preview re-parsed them, every one rebuilt through the shared builder against today's catalogs
 * (a field, transition or group that disappeared refuses with "Preview again"). A changed sentence the preview
 * couldn't read keeps its rule as it was (that is what the preview showed), now citing the sentence's new text, and
 * is listed as not previewed. Re-staging replaces an earlier staged set of the policy.
 */

export type StageDeps = EditorDeps & Omit<ActivationDeps, 'repo' | 'now' | 'check'> & {
  /** Pushes `{stagingId, pageVersion}` to the flag queue (the consumer flags the open requests). */
  pushFlags(stagingId: string, pageVersion: number): Promise<void>;
};

export const STAGE_NOT_DONE = 'Wait for the preview to finish, then stage it.';
export const STAGE_OLD_PREVIEW = 'This preview was made before staging existed. Preview again, then stage it.';
export const STAGE_RULES_CHANGED = 'The rules in force changed since this preview. Preview again, then stage it.';
export const STAGE_CATALOG_CHANGED = "The project's fields, workflow or groups changed since this preview. Preview again, then stage it.";
export const STAGE_NOTHING = 'This edit leaves no rules to stage. Keep at least one rule, or retire the policy instead.';
export const STAGE_RACED = 'Another change was staged for this policy just now. Reload, then preview again.';
export const STAGE_ALREADY = (v: number) => `This preview is already staged as v${v}. Publish the page, or preview a different edit.`;
export const UNSTAGE_NOTHING = 'There is no staged change to unstage. Reload to see the current rules.';
const REPLAY_ID = /^[A-Za-z0-9-]{1,64}$/;

export async function stageChange(input: Input, context: unknown, deps: StageDeps): Promise<StageResult> {
  const caller = callerFrom(context as Record<string, any>);
  const replayId = input?.replayId;
  if (typeof replayId !== 'string' || !REPLAY_ID.test(replayId)) throw new AuthzError();
  await deps.prepare?.();
  const replay = await deps.repo.getReplay(replayId);
  if (!replay || !replay.createdBy || replay.createdBy !== caller.accountId) throw new AuthzError();
  const policy = await deps.repo.getPolicy(replay.policyId);
  if (!policy) throw new AuthzError();
  const o = await ownedPolicy({ pageId: policy.pageId }, context, deps); // page editor, then project admin, now
  if (o.policy.id !== replay.policyId) throw new AuthzError();

  const now = deps.now();
  if (Date.parse(replay.createdAt) < now.getTime() - DEFAULT_REPLAY_RETENTION_DAYS * 86_400_000) {
    throw new EditorInputError(PREVIEW_EXPIRED, 'PREVIEW_EXPIRED');
  }
  if (replay.status !== 'done') throw new EditorInputError(STAGE_NOT_DONE, 'PREVIEW_NOT_DONE');
  const current = await deps.repo.latestStaging(o.policy.id);
  if (current?.status === 'staged' && current.replayId === replayId) throw new EditorInputError(STAGE_ALREADY(current.version));
  const ri = (replay.input ?? {}) as Partial<ReplayInput>;
  if (!Array.isArray(ri.draftSentences) || !Array.isArray(ri.newRules) || !Array.isArray(ri.oldRules)) {
    throw new EditorInputError(STAGE_OLD_PREVIEW, 'PREVIEW_AGAIN');
  }
  const active = (await deps.repo.listRules(o.policy.id, 'active')).map(stripMeta);
  if (ruleHash(active) !== ruleHash(ri.oldRules)) throw new EditorInputError(STAGE_RULES_CHANGED, 'PREVIEW_AGAIN');
  const activeVersion = active.length ? Math.max(...active.map((r) => r.version)) : null;

  // The previewed text, and how its sentences map from the version in force (for rules carried over unchanged).
  const draft = asSentences(ri.draftSentences);
  const draftIds = new Set(draft.map((s) => s.id));
  const base = activeVersion ? asSentences((await deps.repo.getVersion(o.policy.id, activeVersion))?.sentences ?? []) : [];
  const renamed = new Map<string, string>();
  for (const d of matchSentences(base, draft)) if (d.kind === 'changed' && d.prevId && d.nextId) renamed.set(d.prevId, d.nextId);

  const projectKey = o.policy.projectKey;
  const newRules = ri.newRules;
  const oldIds = new Set(ri.oldRules.map((r) => r.id));
  const version = nextVersionOf(o.latest, activeVersion);
  const notPreviewed = Array.isArray(ri.notPreviewed) ? ri.notPreviewed : [];
  const openAffected = storedOpenAffected(replay.result as Partial<StoredReplayResult> | undefined);
  const stagingId = newId();
  // A staged set this one replaces, and the version row it owns, read while it is staged (reclaimVersion pins it by id).
  const replaced = current?.status === 'staged' && current.version !== version ? current : null;
  const replacedRow = replaced ? await deps.repo.getVersion(o.policy.id, replaced.version) : null;

  /** Rebuilds the previewed rules against today's catalogs, reads the published page, then writes the staged set. */
  const stage = async () => {
    const [fields, transitions, issueTypes, groups] = await Promise.all([
      deps.getFields(), deps.getTransitions(projectKey), deps.getIssueTypes(projectKey), deps.getGroups(),
    ]);
    const cat: Catalogs = { sentences: new Map(draft.map((s) => [s.id, s])), fields, transitions, issueTypes, groups };
    const rules: Rule[] = [];
    newRules.forEach((r, i) => {
      const sentenceIds = r.sentenceIds.map((id) => (draftIds.has(id) ? id : renamed.get(id) ?? id));
      const built = buildRule(candidateOf({ ...r, sentenceIds }), i + 1, cat, { policyId: o.policy.id, version, projectKey, id: r.id });
      if (!built.rule) throw new EditorInputError(STAGE_CATALOG_CHANGED, 'PREVIEW_AGAIN');
      rules.push(built.rule);
    });
    if (rules.length === 0) throw new EditorInputError(STAGE_NOTHING);
    const changedRuleIds = rules.filter((r) => !oldIds.has(r.id)).map((r) => r.id);

    // The published page as it is now (as the caller): later publishes are compared with this version.
    const { page, sentences: published } = await readPage(deps, o.pageId);
    // Additive writes first. createVersion is a plain insert, so a second staging racing for the same version number
    // fails here, before anything destructive; an earlier staged set is retired only once the new one is complete.
    try {
      await deps.repo.createVersion({
        id: newId(), policyId: o.policy.id, version, pageVersion: 0, sentences: draft, publishedAt: now.toISOString(),
        // The server's copy for each sentence the preview couldn't read (security gate 2 re-check 2, H1).
        // In page order, one per sentence (Task 16d).
        needsHuman: orderNeedsHuman(
          notPreviewed.map((n) => needsHumanItem(draft.find((x) => quote(x.text.trim().replace(/[.!?]+$/, '')) === n.text), codeForParserReason(n.reason))),
          draft,
        ),
      });
    } catch (e) {
      if (e instanceof StoreError && e.code === 'DUPLICATE') throw new EditorInputError(STAGE_RACED, 'PREVIEW_AGAIN');
      throw e;
    }
    let staged = 0;
    try {
      await deps.repo.saveRules(rules, { createdBy: caller.accountId });
      staged = await deps.repo.stageRules(o.policy.id, version, rules.map((r) => r.id), caller.accountId);
      await deps.repo.createStaging({
        id: stagingId, policyId: o.policy.id, version, replayId, stagedBy: caller.accountId, stagedAt: now.toISOString(),
        basePageVersion: page.version.number, expected: textKey(draft), openAffected, changedRuleIds, notPreviewed, status: 'staged',
      });
    } catch (e) {
      // Roll the half-written version back; the earlier staged set was never touched.
      await rollback(deps, o.policy.id, version, rules);
      throw e;
    }
    // Re-staging replaces an earlier staged set (everything but the new one).
    await deps.repo.retireStagedRules(o.policy.id, version);
    await deps.repo.supersedeStagings(o.policy.id, stagingId);
    // The replaced set never went live: its number is free again (task 16p), its staging row stays on record.
    if (replaced && replacedRow && (await deps.repo.getStaging(replaced.id))?.status === 'superseded') {
      await freeNumber(deps, o.policy.id, replaced.version, replacedRow.id, replaced.id);
    }
    return { staged, page, published };
  };
  // One 'draft' point, reserved before the catalog and page reads (security gate 2 L7). It never refuses before them.
  const { staged, page, published } = await charged(deps.guarded, { user: caller.accountId }, 'draft', stage);

  const out: StageResult = { version, staged, notPreviewed: notPreviewed.length, openAffected: openAffected.length };
  // The page may already say exactly this (published before previewing): it goes live now, and the open requests are
  // flagged by the flag consumer (never inside this call).
  if (sameText(published, draft)) {
    const settled = await settlePublished(o.policy, { version: page.version.number, sentences: published }, {
      repo: deps.repo, check: deps.check, postComment: deps.postComment, addLabel: deps.addLabel, now: deps.now,
    }, { atStage: true, deferFlags: deps.pushFlags });
    if (settled.kind === 'activated') out.activated = { checking: new Set(openAffected).size };
  }
  return out;
}

/**
 * A discarded version gives its number back (task 16p), best-effort: when the reclaim refuses (it went live, a decision
 * cites it) or fails, the number simply stays taken.
 */
async function freeNumber(deps: StageDeps, policyId: string, version: number, rowId: string, stagingId: string) {
  await deps.repo.reclaimVersion(policyId, version, rowId, stagingId).catch((e) => console.warn(`stage: version number not freed (${e instanceof Error ? e.name : 'UnknownError'})`));
}

/** Undoes a staging that failed half-way: its own rules retired, its version row deleted. Best-effort. */
async function rollback(deps: StageDeps, policyId: string, version: number, rules: Rule[]) {
  await deps.repo.saveRules(rules.map((r) => ({ ...r, status: 'retired' as const })), {}).catch(() => {});
  await deps.repo.deleteVersion(policyId, version).catch(() => {});
}

/**
 * "Unstage": the staged change is withdrawn and its rules retired. Nothing is restored (the rules in force never
 * changed). Same checks as stageChange's: page editor and admin of the linked project, now.
 */
export async function unstageChange(input: Input, context: unknown, deps: StageDeps): Promise<{ version: number }> {
  const o = await ownedPolicy(input, context, deps);
  const staging = await deps.repo.latestStaging(o.policy.id);
  const staged = await deps.repo.listRules(o.policy.id, 'staged');
  // A retry after a half-done unstage (withdrawn, rules still staged) carries on; so does a later version approved in
  // the editor, whose staged rules have no staging row (security gate 2 L9: it may have expired).
  const waits = staging?.status === 'staged';
  if (!waits && staged.length === 0) throw new EditorInputError(UNSTAGE_NOTHING);
  // The version row this staging owns, read while it is still staged (reclaimVersion pins it by id).
  const row = waits ? await deps.repo.getVersion(o.policy.id, staging!.version) : null;
  // Rules first: if retiring fails, nothing is withdrawn and the change stays staged as it was.
  if (staged.length > 0) await deps.repo.retireStagedRules(o.policy.id);
  const withdrawn = waits ? await deps.repo.withdrawStaging(staging!.id) : false; // false: a publish activated it meanwhile
  // Never live: its number is free again (task 16p). The withdrawn staging stays on record.
  if (withdrawn && row) await freeNumber(deps, o.policy.id, staging!.version, row.id, staging!.id);
  return { version: waits ? staging!.version : Math.max(...staged.map((r) => r.version)) };
}
