import { router, rovo, view } from '@forge/bridge';
import { hostColorMode, type ColorMode } from './theme';

/**
 * Host integration: where the page id comes from, how to move between Rulebook surfaces, and the Rovo hand-off.
 *
 * - Byline (`confluence:contentBylineItem`): the page id is `extension.content.id` from `view.getContext()`.
 * - Editor (`confluence:globalPage`, route `rulebook`): the page id is the `?pageId=` query of the global page URL.
 *   `extension.location` is the full host URL; `view.createHistory()` (the in-app history) is the fallback.
 */

export const EDITOR_MODULE_KEY = 'rulebook-editor';
export const ROVO_AGENT = { key: 'rulebook-agent', name: 'Rulebook' };

export type Host = {
  extensionType: string;
  pageId?: string;
  /** `?view=` on the editor URL ('preview' opens the impact preview). */
  viewParam?: string;
  localId?: string;
  siteUrl?: string;
  /** The host's colour mode from the context, when it gives one. */
  colorMode?: ColorMode;
  /** Jira issue panel: the issue key from the context. */
  issueKey?: string;
  /** Jira global page: the rule id of a `#rule=<id>` deep link (the validator refusal's "View rule"). */
  ruleParam?: string;
};

const PAGE_ID = /^\d{1,20}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,9}-\d{1,12}$/;
const RULE_ID = /^[A-Za-z0-9-]{1,64}$/;

/** `rule=<id>` from a URL hash or query ("#rule=abc", "?rule=abc"), validated. */
export function ruleIdFrom(...sources: (string | undefined | null)[]): string | undefined {
  for (const s of sources) {
    if (!s) continue;
    const m = /[#?&]rule=([^&#]+)/.exec(s.startsWith('#') || s.startsWith('?') ? s : `#${s.split('#')[1] ?? ''}`);
    let id: string | undefined;
    try {
      id = m ? decodeURIComponent(m[1]) : undefined;
    } catch {
      id = undefined; // malformed escape ("%E0%A4%A"): no focus, never a crash
    }
    if (id && RULE_ID.test(id)) return id;
  }
  return undefined;
}

function paramsOf(url: unknown): URLSearchParams | null {
  if (typeof url !== 'string' || url === '') return null;
  try {
    return new URL(url, 'https://host.invalid').searchParams;
  } catch {
    return null;
  }
}

async function historyParams(): Promise<URLSearchParams | null> {
  try {
    const history = await view.createHistory();
    return new URLSearchParams(history.location.search ?? '');
  } catch {
    return null;
  }
}

export async function readHost(): Promise<Host> {
  const ctx = await view.getContext();
  const ext = (ctx.extension ?? {}) as Record<string, any>;
  const extensionType = String(ext.type ?? 'unknown');
  let pageId: string | undefined = ext.content?.id !== undefined ? String(ext.content.id) : undefined;
  let viewParam: string | undefined;
  if (extensionType === 'confluence:globalPage') {
    // The host URL first; the in-app history when the host URL carries no page id.
    let params = paramsOf(ext.location);
    if (!params?.get('pageId')) params = (await historyParams()) ?? params;
    pageId ??= params?.get('pageId') ?? undefined;
    viewParam = params?.get('view') ?? undefined;
  }
  if (pageId && !PAGE_ID.test(pageId)) pageId = undefined;
  let issueKey: string | undefined;
  let ruleParam: string | undefined;
  if (extensionType === 'jira:issuePanel') {
    const k = String(ext.issue?.key ?? '');
    issueKey = ISSUE_KEY.test(k) ? k : undefined;
  }
  if (extensionType === 'jira:globalPage') {
    // The deep link: the host URL's hash when the context carries it, else the in-app history, else this frame.
    let historyHash: string | undefined;
    try {
      const history = await view.createHistory();
      historyHash = `${history.location.hash ?? ''}${history.location.search ? `#${history.location.search.slice(1)}` : ''}`;
    } catch {
      historyHash = undefined;
    }
    const loc = typeof ext.location === 'string' ? ext.location : undefined;
    ruleParam = ruleIdFrom(loc && loc.includes('#') ? `#${loc.split('#')[1]}` : undefined, historyHash, window.location.hash);
  }
  return {
    extensionType, pageId, viewParam, localId: ctx.localId, siteUrl: ctx.siteUrl, colorMode: hostColorMode(ctx.theme), issueKey, ruleParam,
  };
}

/** `ari:cloud:ecosystem::extension/<appId>/<envId>/static/<moduleKey>` -> the editor's global page path. */
export function editorPathFromLocalId(localId?: string): string | null {
  const m = /extension\/([0-9a-f-]{36})\/([0-9a-f-]{36})\//i.exec(localId ?? '');
  return m ? `/wiki/apps/${m[1]}/${m[2]}/rulebook` : null;
}

/** Opens the rule editor for a page (`?pageId=`, plus `&view=preview` for the impact preview). */
export async function openEditor(host: Host, pageId: string, extra: Record<string, string> = {}): Promise<void> {
  const query = new URLSearchParams({ pageId, ...extra }).toString();
  try {
    await router.navigate({ target: 'module', moduleKey: EDITOR_MODULE_KEY, path: `?${query}` });
  } catch {
    const path = editorPathFromLocalId(host.localId);
    if (path) await router.navigate(`${path}?${query}`);
    else throw new Error('Rulebook could not open the editor.');
  }
}

export async function openPage(pageId: string, edit = false): Promise<void> {
  await router.navigate(edit ? { target: 'contentEdit', contentId: pageId } : { target: 'contentView', contentId: pageId });
}

/** Keeps the editor URL in step with an in-app view change (best effort: the host may not expose history). */
export async function setEditorView(pageId: string, viewName?: string): Promise<void> {
  try {
    const history = await view.createHistory();
    const q = new URLSearchParams({ pageId, ...(viewName ? { view: viewName } : {}) });
    history.push({ search: `?${q.toString()}` });
  } catch {
    // no history in this host: the in-app state still changes
  }
}

/** The longest page title the Rovo prompt quotes (code points, the ellipsis included). */
export const ROVO_TITLE_MAX = 80;

/**
 * A page title as the Rovo prompt quotes it (task 16p bug 4, review fix S1): page text, so nothing in it may pass for a
 * machine value or close the quote. NFKC first (fullwidth forms become plain), format and default-ignorable
 * characters removed (zero-width, bidi controls, soft hyphen), then only letters, digits, spaces and & , . : / - kept;
 * one line, at most ROVO_TITLE_MAX code points. Words are never removed: the ids lead the prompt in a fixed form.
 */
export function rovoTitle(title?: string): string {
  const cleaned = (title ?? '')
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
    .replace(/[^\p{L}\p{N} &,.:/-]+/gu, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
  const cps = [...cleaned];
  return cps.length > ROVO_TITLE_MAX ? `${cps.slice(0, ROVO_TITLE_MAX - 1).join('').trimEnd()}…` : cleaned;
}

/**
 * The message "Turn into rules" opens Rovo chat with. Rovo's open-chat bridge takes only a visible `prompt` (no hidden
 * context), so the ids are in it: FIRST, in a fixed form the agent reads them from, then the title LAST as quoted data
 * after a fixed delimiter: Turn page 8585510 into Rulebook rules for project RFS. Page title, for reference only:
 * "Refund & Payments Policy". A crafted title can't change the page or the project (prompt.md, H1).
 */
export function rovoPrompt(pageId: string, projectKey: string, title?: string): string {
  const fixed = `Turn page ${pageId} into Rulebook rules for project ${projectKey}.`;
  const shown = rovoTitle(title);
  return shown ? `${fixed} Page title, for reference only: "${shown}"` : fixed;
}

/**
 * The bridge's refusal when Rovo chat can't open here (@forge/bridge's OPEN_ROVO_BRIDGE_ERROR_MESSAGE, "Unable to open
 * Rovo Chat due to usage in an unsupported product…", thrown when the host answers false). Not exported by the bridge.
 */
const ROVO_NOT_HERE = /^Unable to open Rovo Chat\b/;

/**
 * What opening Rovo chat did: 'opened'; 'unavailable' when Rovo isn't on the site (isEnabled false) or the host says
 * Rovo chat can't open here; 'error' for any other bridge failure (the caller keeps the warning and its "Draft without
 * Rovo" button, since Rovo may well be there).
 */
export type RovoOpen = 'opened' | 'unavailable' | 'error';

async function tryOpenRovo(prompt: string): Promise<RovoOpen> {
  let enabled = true;
  try {
    enabled = await rovo.isEnabled();
  } catch {
    enabled = true; // isEnabled unsupported in this module: let open() decide
  }
  if (!enabled) return 'unavailable';
  try {
    await rovo.open({ type: 'forge', agentKey: ROVO_AGENT.key, agentName: ROVO_AGENT.name, prompt });
    return 'opened';
  } catch (e) {
    const message = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
    return ROVO_NOT_HERE.test(message) ? 'unavailable' : 'error';
  }
}

/**
 * Hands the page to the Rulebook agent in Rovo chat. 'unavailable' (Rovo isn't on this site): the caller drafts
 * without Rovo at once; 'error': the caller offers "Draft without Rovo" (rovoFallback.ts).
 */
export function openRovo(pageId: string, projectKey: string, title?: string): Promise<RovoOpen> {
  return tryOpenRovo(rovoPrompt(pageId, projectKey, title));
}

export const rovoSentencePrompt = (sentence: string, projectKey: string, transitionName?: string) =>
  `Explain the Rulebook rule this policy sentence would become in project ${projectKey}` +
  `${transitionName ? `, at the "${transitionName}" transition` : ''} (there is no policy page yet): "${sentence}"`;

/** Try your own: hands one sentence and the project to the Rulebook agent. 'unavailable' when it didn't open, for any reason. */
export async function openRovoSentence(sentence: string, projectKey: string, transitionName?: string): Promise<'opened' | 'unavailable'> {
  return (await tryOpenRovo(rovoSentencePrompt(sentence, projectKey, transitionName))) === 'opened' ? 'opened' : 'unavailable';
}

/** Opens a Confluence page in a new tab from Jira (the policy page link on the home and issue panel). */
export async function openConfluencePage(host: Pick<Host, 'siteUrl'>, pageId: string): Promise<void> {
  const path = `/wiki/pages/viewpage.action?pageId=${encodeURIComponent(pageId)}`;
  await router.open(host.siteUrl ? `${host.siteUrl}${path}` : path);
}

/** The rule editor's full URL for a page (the hand-off link for a project admin), or null when the module path is unknown. */
export function editorLink(host: Pick<Host, 'siteUrl' | 'localId'>, pageId: string): string | null {
  const base = editorPathFromLocalId(host.localId);
  if (!base) return null;
  const path = `${base}?pageId=${encodeURIComponent(pageId)}`;
  return host.siteUrl ? `${host.siteUrl}${path}` : path;
}

/** Opens the rule editor (Confluence global page) for a policy page from Jira, in a new tab. */
export async function openEditorFromJira(host: Pick<Host, 'siteUrl' | 'localId'>, pageId: string): Promise<void> {
  const link = editorLink(host, pageId);
  if (!link) return openConfluencePage(host, pageId);
  await router.open(link);
}

/** Opens a Jira issue (from the home's audit table). */
export async function openIssue(issueKey: string): Promise<void> {
  await router.navigate(`/browse/${encodeURIComponent(issueKey)}`);
}

/** Opens a Jira project's issues (from the home's Policies table). */
export async function openProject(projectKey: string): Promise<void> {
  await router.navigate(`/browse/${encodeURIComponent(projectKey)}`);
}
