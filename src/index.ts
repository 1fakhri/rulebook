import Resolver from '@forge/resolver';
import { getAppContext } from '@forge/api';
import { getIssue, getRequestTypeFieldIdCached, getTransitionsHistory, getUserGroups } from './platform/jira';
import { getApprovals } from './platform/jsm';
import { callerFrom } from './security/authz';
import { SqlRepo, ensureSchema } from './store/sqlRepo';
import { validateTransition, type ValidatorPayload, type ValidatorResult } from './validator/governedTransition';

const resolver = new Resolver();

// Resolver registry: later tasks add `resolver.define(name, handler)` entries here.
resolver.define('ping', async () => ({ ok: true }));

/** Health check: proves Forge SQL works live. Returns only a count, no content. */
resolver.define('health', async (req) => {
  callerFrom(req.context);
  await ensureSchema();
  return { ok: true, rulesActive: await new SqlRepo().countActiveRules() };
});

export const handler = resolver.getDefinitions();

/** Relative URL of the Jira global page (`/jira/apps/<appId>/<environmentId>`), or undefined outside Forge. */
export function homeUrl(): string | undefined {
  try {
    const ctx = getAppContext();
    const appId = ctx.appAri?.appId;
    const envId = ctx.environmentAri?.environmentId;
    return appId && envId ? `/jira/apps/${appId}/${envId}` : undefined;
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
    now: () => new Date(),
    homeUrl,
  });
