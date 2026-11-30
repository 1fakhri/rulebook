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
  /** `?view=` on the editor URL ('preview' for the impact preview placeholder). */
  viewParam?: string;
  localId?: string;
  siteUrl?: string;
  /** The host's colour mode from the context, when it gives one. */
  colorMode?: ColorMode;
};

const PAGE_ID = /^\d{1,20}$/;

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
  return { extensionType, pageId, viewParam, localId: ctx.localId, siteUrl: ctx.siteUrl, colorMode: hostColorMode(ctx.theme) };
}

/** `ari:cloud:ecosystem::extension/<appId>/<envId>/static/<moduleKey>` -> the editor's global page path. */
function editorPathFromLocalId(localId?: string): string | null {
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

export const rovoPrompt = (pageId: string, projectKey: string) => `Turn page ${pageId} into Rulebook rules for project ${projectKey}`;

/**
 * Hands the page to the Rulebook agent in Rovo chat. 'unavailable' when Rovo is off for the site, the host
 * doesn't support Rovo chat here, or the bridge call fails: the caller then offers "Draft without Rovo".
 */
export async function openRovo(pageId: string, projectKey: string): Promise<'opened' | 'unavailable'> {
  let enabled = true;
  try {
    enabled = await rovo.isEnabled();
  } catch {
    enabled = true; // isEnabled unsupported in this module: let open() decide
  }
  if (!enabled) return 'unavailable';
  try {
    await rovo.open({ type: 'forge', agentKey: ROVO_AGENT.key, agentName: ROVO_AGENT.name, prompt: rovoPrompt(pageId, projectKey) });
    return 'opened';
  } catch {
    return 'unavailable';
  }
}
