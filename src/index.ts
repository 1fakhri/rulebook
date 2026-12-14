import { flagEventOf, replayEventOf } from './queue/events';
import Resolver from '@forge/resolver';
import { getAppContext } from '@forge/api';
import { Queue } from '@forge/events';
import {
  getAdminProjects, getDateFieldId, getFieldCatalog, getGroupNames, getIssueTypeCatalog, getProjectName, getSpaceKey, getTransitionCatalog,
  getWorkflowTransitions,
} from './platform/catalogs';
import { canCreatePageIn, canUserReadPage, canViewPage, createPage, getPageStorage, listSpaces, pageTitleTaken } from './platform/confluence';
import {
  bulkChangelogs, countIssues, getIssue, getIssueProjectKey, getMyDisplayName, getRequestTypeFieldIdCached, getTransitionsHistory,
  addIssueLabel, getUserDisplayNames, getUserGroups, postApprovalRequest, postNeedsActionComment, recentApprovalRequests, searchIssuesPage,
  visibleIssueKeys,
  visibleIssues,
  getUsers,
  siteHostOf,
} from './platform/jira';
import { getApprovals } from './platform/jsm';
import {
  approveRules, draftWithoutRovo, editorResolver, getDraftStatus, getPolicyState, listAdminProjects, removeRule, updateRule, type EditorDeps,
} from './resolvers/editor';
import {
  getIssueGovernance, getPolicyRules, homeResolver, listDecisions, listPolicies, requestApproval, type HomeDeps,
} from './resolvers/home';
import { checkPolicy, readPolicyPage, rovoAction, saveDraftRules, type RovoDeps } from './rovo/actions';
import { userCheckDeps } from './rovo/checkDeps';
import { REPLAY_QUEUE, runReplay, type ConsumerDeps } from './queue/replayConsumer';
import { getReplay, startReplay, type ReplayDeps } from './resolvers/replay';
import { feedbackPrompt, feedbackResolver, saveFeedback, type FeedbackDeps } from './resolvers/feedback';
import { stageChange, unstageChange, type StageDeps } from './resolvers/stage';
import {
  createPolicyFromSentence, draftFromSentence, listCreatableSpaces, listTryTransitions, type TryDeps,
} from './resolvers/tryOwn';
import { FLAG_QUEUE, onPageUpdated, runFlags, type ActivationDeps, type PageUpdatedDeps } from './triggers/pageUpdated';
import { dailyPurge } from './triggers/purge';
import { request } from './platform/http';
import { sampleResolver, sampleStart, sampleStatus, sampleStep, type SampleDeps } from './sample/setup';
import { assertCanEditPage, assertCanViewIssue, assertProjectAdmin, assertSiteAdmin, callerFrom, isSiteAdmin } from './security/authz';
import { guarded } from './security/limits';
import { SqlRepo, ensureSchema, storeEverReady } from './store/sqlRepo';
import { isStoreWarming, sqlErrorTag } from './store/warming';
import { validateTransition, type ValidatorPayload, type ValidatorResult } from './validator/governedTransition';

const resolver = new Resolver();

// Resolver registry: later tasks add `resolver.define(name, handler)` entries here.
resolver.define('ping', async () => ({ ok: true }));

/**
 * Health check: proves Forge SQL works live. Jira admins (global ADMINISTER, asked as the caller) get the active rule
 * count, the number of preview feedback answers (count only) and the app version; anyone else gets only `{ok: true}` and nothing touches the store (security review M1(d)).
 */
resolver.define('health', async (req) => {
  const caller = callerFrom(req.context);
  if (!(await isSiteAdmin(caller.accountId))) return { ok: true };
  await ensureSchema();
  const repo = new SqlRepo();
  return { ok: true, rulesActive: await repo.countActiveRules(), feedbackAnswers: await repo.countFeedback(), ...appVersionOf() };
});

/** The deployed app version and environment type from the Forge context ({} outside Forge). */
function appVersionOf(): { appVersion?: string; environment?: string } {
  try {
    const ctx = getAppContext();
    return { appVersion: ctx.appVersion, environment: ctx.environmentType };
  } catch {
    return {};
  }
}


/** Rulebook's app id from the Forge context, or undefined outside Forge. */
function appIdOf(): string | undefined {
  try {
    return getAppContext().appAri?.appId;
  } catch {
    return undefined;
  }
}

/** Forge `jira:workflowValidator` function (manifest key `validate`, handler `index.validate`). */
export const validate = async (payload: ValidatorPayload): Promise<ValidatorResult> =>
  validateTransition(payload, {
    repo: new SqlRepo(),
    prepare: ensureSchema,
    getIssue: (key, fields) => getIssue(key, 'app', fields),
    getTransitionsHistory,
    getApprovals,
    getUserGroups,
    getRequestTypeFieldId: getRequestTypeFieldIdCached,
    canUserViewPage: canUserReadPage,
    now: () => new Date(),
  });

/** Production wiring of the Rovo actions: reads that decide access run as the caller; catalogs per catalogs.ts. */
const rovoDeps = (): RovoDeps => ({
  repo: new SqlRepo(),
  prepare: ensureSchema,
  storeReady: storeEverReady,
  guarded,
  assertCanEditPage,
  assertProjectAdmin,
  assertCanViewIssue,
  getPage: (pageId) => getPageStorage(pageId, { as: 'user' }),
  getSpaceKey: (spaceId) => getSpaceKey(spaceId, 'user'),
  getFields: () => getFieldCatalog('user'),
  getTransitions: (projectKey) => getTransitionCatalog(projectKey),
  getIssueTypes: (projectKey) => getIssueTypeCatalog(projectKey),
  getGroups: getGroupNames,
  canViewPage: (pageId) => canViewPage(pageId, 'user'),
  getIssueProject: (issueKey) => getIssueProjectKey(issueKey, 'user'),
  check: {
    getIssue: (key, fields) => getIssue(key, 'app', fields),
    getTransitionsHistory,
    getApprovals,
    getUserGroups,
    getRequestTypeFieldId: getRequestTypeFieldIdCached,
  },
  now: () => new Date(),
  // UI gate 2 J-B1: does the workflow run Rulebook's check? (as the app; callers are checked as project admins first)
  getWorkflowTransitions,
  appId: appIdOf(),
});

/** Editor and byline resolvers (src/resolvers/editor.ts): same production wiring, plus the admin project picker. */
const editorDeps = (): EditorDeps => ({
  ...rovoDeps(),
  listAdminProjects: getAdminProjects,
  getDraftPage: (pageId) => getPageStorage(pageId, { draft: true, as: 'user' }),
});
resolver.define('getPolicyState', editorResolver(getPolicyState, editorDeps));
resolver.define('getDraftStatus', editorResolver(getDraftStatus, editorDeps));
resolver.define('listAdminProjects', editorResolver(listAdminProjects, editorDeps));
resolver.define('updateRule', editorResolver(updateRule, editorDeps));
resolver.define('removeRule', editorResolver(removeRule, editorDeps));
resolver.define('approveRules', editorResolver(approveRules, editorDeps));
resolver.define('draftWithoutRovo', editorResolver(draftWithoutRovo, editorDeps));

/**
 * Replay (src/resolvers/replay.ts): the draft page is read as the caller; the window count, as the app (the consumer
 * reads as the app too); row visibility, as the caller. startReplay pushes one event to the replay queue.
 */
const replayDeps = (context?: unknown): ReplayDeps => ({
  ...editorDeps(),
  getDraftPage: (pageId) => getPageStorage(pageId, { draft: true, as: 'user' }),
  countIssues: (jql) => countIssues(jql, 'app'),
  getDateFieldId,
  pushReplay: async (replayId) => {
    await new Queue({ key: REPLAY_QUEUE }).push({ body: { replayId } });
  },
  visibleIssueKeys,
  // Issue-type icons only from this installation's own site (S16k-1).
  visibleIssues: (keys) => visibleIssues(keys, siteHostOf(context)),
});
resolver.define('startReplay', editorResolver(startReplay, replayDeps));
resolver.define('getReplay', editorResolver(getReplay, replayDeps));

/**
 * "Stage change" (src/resolvers/stage.ts): checks and catalogs as the caller; when the published page already has the
 * previewed text it activates at once, and the open requests are flagged as the app (comment + label).
 */
/** Flagging after an activation runs in the flag consumer (120 s), never in a resolver call or the page trigger. */
const pushFlags = async (stagingId: string, pageVersion: number) => {
  await new Queue({ key: FLAG_QUEUE }).push({ body: { stagingId, pageVersion } });
};
const stageDeps = (): StageDeps => ({
  ...editorDeps(),
  postComment: postNeedsActionComment,
  addLabel: addIssueLabel,
  pushFlags: (stagingId, pageVersion) => pushFlags(stagingId, pageVersion),
});
resolver.define('stageChange', editorResolver(stageChange, stageDeps));
resolver.define('unstageChange', editorResolver(unstageChange, stageDeps));

/**
 * Try your own sentence (src/resolvers/tryOwn.ts, Rulebook home): project admin as the caller; the catalogs per
 * catalogs.ts; the space list, the create permission and the new policy page all as the caller.
 */
const tryDeps = (): TryDeps => ({
  ...editorDeps(),
  getProjectName,
  listSpaces: () => listSpaces('user'),
  canCreatePageIn: (spaceId) => canCreatePageIn(spaceId, 'user'),
  pageTitleTaken: (spaceId, title) => pageTitleTaken(spaceId, title, 'user'),
  createPage: (spaceId, title, storage) => createPage(spaceId, title, storage, 'user'),
});
resolver.define('listTryTransitions', editorResolver(listTryTransitions, tryDeps));
resolver.define('draftFromSentence', editorResolver(draftFromSentence, tryDeps));
resolver.define('listCreatableSpaces', editorResolver(listCreatableSpaces, tryDeps));
resolver.define('createPolicyFromSentence', editorResolver(createPolicyFromSentence, tryDeps));

/** The impact preview's one-question feedback prompt (src/resolvers/feedback.ts): once per user, limited. */
const feedbackDeps = (): FeedbackDeps => ({ repo: new SqlRepo(), prepare: ensureSchema, storeReady: storeEverReady, guarded, now: () => new Date() });
resolver.define('feedbackPrompt', feedbackResolver(feedbackPrompt, feedbackDeps));
resolver.define('saveFeedback', feedbackResolver(saveFeedback, feedbackDeps));

/** Issue panel and home (src/resolvers/home.ts): visibility checks and comments run as the caller. */
const homeDeps = (context?: unknown): HomeDeps => ({
  ...rovoDeps(),
  visibleIssueKeys,
  // Issue-type icons and avatars only from this installation's own site or the avatar hosts (S16k-1).
  visibleIssues: (keys) => visibleIssues(keys, siteHostOf(context)),
  getMyDisplayName,
  getUserDisplayNames,
  getUsers: (ids) => getUsers(ids, siteHostOf(context)),
  recentApprovalRequests,
  postApprovalRequest,
});
resolver.define('getIssueGovernance', homeResolver(getIssueGovernance, homeDeps));
resolver.define('requestApproval', homeResolver(requestApproval, homeDeps));
resolver.define('listPolicies', homeResolver(listPolicies, homeDeps));
resolver.define('getPolicyRules', homeResolver(getPolicyRules, homeDeps));
resolver.define('listDecisions', homeResolver(listDecisions, homeDeps));

/** Sample setup (src/sample/setup.ts): resumable steps run as the caller; issue creation as the app. */
const sampleDeps = (): SampleDeps => ({
  repo: new SqlRepo(),
  prepare: ensureSchema,
  storeReady: storeEverReady,
  guarded,
  assertSiteAdmin,
  call: request,
  appId: appIdOf(),
  now: () => new Date(),
});
resolver.define('sampleStart', sampleResolver(sampleStart, sampleDeps));
resolver.define('sampleStep', sampleResolver(sampleStep, sampleDeps));
resolver.define('sampleStatus', sampleResolver(sampleStatus, sampleDeps));

export const handler = resolver.getDefinitions();

/** Replay consumer (manifest `consumer` on queue rulebook-replay; function replay-consumer, 900 s): reads as the app. */
const consumerDeps = (): ConsumerDeps => ({
  repo: new SqlRepo(),
  prepare: ensureSchema,
  searchPage: (jql, fields, token) => searchIssuesPage(jql, fields, token, 'app'),
  bulkChangelogs,
  getApprovals,
  getUserGroups,
  getRequestTypeFieldId: getRequestTypeFieldIdCached,
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});
/** @forge/events v2+ consumer: the manifest names this function directly; the event is `{ body: { replayId } }`. */
export const replayConsumer = async (event: unknown): Promise<void> => {
  const e = replayEventOf(event);
  if (!e) return;
  await runReplay(e.replayId, consumerDeps());
};

/**
 * check-policy is also an MCP tool (manifest `rovo:mcp`, Task 16j): its dry run reads as the caller, so the action uses
 * no app-identity call at all (src/rovo/checkDeps.ts). The issue panel and the validator keep their app reads.
 */
export const rovoCheckDeps = (): RovoDeps => ({ ...rovoDeps(), check: userCheckDeps() });

/** Rovo `action` functions (manifest keys rovo-read-policy-page, rovo-save-draft-rules, rovo-check-policy). */
export const rovoReadPolicyPage = rovoAction(readPolicyPage, rovoDeps);
export const rovoSaveDraftRules = rovoAction(saveDraftRules, rovoDeps);
export const rovoCheckPolicy = rovoAction(checkPolicy, rovoCheckDeps);

/**
 * Confluence `avi:confluence:updated:page` trigger (manifest `trigger` rulebook-page-updated): a publish with exactly
 * the staged text activates the staged rules and flags the preview's open requests (src/triggers/pageUpdated.ts).
 * Everything runs as the app; an event carries no user token. Never throws to the platform: a failure is logged.
 */
/** Issue reads, comments and labels as the app (an event carries no user token). */
const activationDeps = (startedAt: number): ActivationDeps => ({
  repo: new SqlRepo(),
  check: {
    getIssue: (key, fields) => getIssue(key, 'app', fields),
    getTransitionsHistory,
    getApprovals,
    getUserGroups,
    getRequestTypeFieldId: getRequestTypeFieldIdCached,
  },
  postComment: postNeedsActionComment,
  addLabel: addIssueLabel,
  now: () => new Date(),
  startedAt,
});
const pageUpdatedDeps = (startedAt: number): PageUpdatedDeps => ({
  ...activationDeps(startedAt),
  prepare: ensureSchema,
  getPublishedPage: (pageId) => getPageStorage(pageId, { as: 'app' }),
  pushFlags, // the trigger has the default timeout: flagging runs in the flag consumer
});
const flagSummary = (f: { flagged: string[]; skipped: string[]; already: string[]; failed: string[]; unchecked: string[] } | null) =>
  f ? `flagged ${f.flagged.length}, skipped ${f.skipped.length}, already ${f.already.length}, failed ${f.failed.length}, unchecked ${f.unchecked.length}` : 'flags queued';
export const pageUpdated = async (event: unknown): Promise<void> => {
  const startedAt = Date.now();
  try {
    const out = await onPageUpdated(event, pageUpdatedDeps(startedAt));
    if (out.kind === 'activated') {
      console.log(`page published: v${out.version} active (${out.activated} rules, ${out.retired} retired); ${flagSummary(out.flags)}`);
    } else if (out.kind === 'differs') console.log(`page published: v${out.version} stays staged (published text differs)`);
    else if (out.kind === 'expired') console.log(`page published: v${out.version} not activated (staged more than 14 days ago)`);
  } catch (e) {
    console.error(`page updated trigger failed (${e instanceof Error ? e.name : 'UnknownError'})`);
  }
};

/** Flag consumer (manifest `consumer` on queue rulebook-flags; function flag-consumer, 120 s): stageChange's activations. */
export const flagConsumer = async (event: unknown): Promise<void> => {
  const startedAt = Date.now();
  const e = flagEventOf(event);
  if (!e) return;
  const out = await runFlags(e.stagingId, e.pageVersion, { ...activationDeps(startedAt), prepare: ensureSchema });
  console.log(`flag consumer: ${flagSummary(out)}`);
};

/** Daily scheduled trigger (manifest `scheduledTrigger` rulebook-daily-purge): old replays and limiter counters. */
export const purgeDaily = async (): Promise<void> => {
  const out = await dailyPurge({ repo: new SqlRepo(), prepare: ensureSchema });
  console.log(`daily purge: ${out.replays} replays, ${out.limits} limit counters, ${out.stagings} stagings`);
};

/**
 * Install and upgrade lifecycle trigger (manifest `trigger` rulebook-lifecycle: avi:forge:installed:app and
 * avi:forge:upgraded:app): sets the schema up right after install, before the first page load (Task 16d). Best effort:
 * every resolver still runs ensureSchema first, so a failure here is logged by class and left to that path.
 */
export const appLifecycle = async (_event?: unknown): Promise<void> => {
  try {
    await ensureSchema();
    console.log('lifecycle: schema ready');
  } catch (e) {
    // Right after install the database itself may still be provisioning (Task 16n): not an error, the resolvers'
    // own setup finishes it once the store answers.
    if (isStoreWarming(e, storeEverReady())) console.info(`lifecycle: store not ready yet (${sqlErrorTag(e)}); the first page load sets the schema up`);
    else console.error(`lifecycle schema setup failed (${e instanceof Error ? e.name : 'UnknownError'})`);
  }
};
