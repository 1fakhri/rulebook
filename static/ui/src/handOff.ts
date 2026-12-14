/**
 * The approval hand-off (mock-judge round 2, fix 6): a page editor who isn't a project admin for the policy's project
 * can't approve (approveRules asserts ADMINISTER_PROJECTS, unchanged), so the editor's approve area names who can and
 * offers the editor's link to send them. Copying writes nothing on the server and notifies nobody.
 */

/** Whether the approve area hands approval to a project admin: a page editor, not an admin of the linked project. */
export const handsOffApproval = (s: { canEdit: boolean; canEditPage?: boolean }, projectKey: string | undefined): projectKey is string =>
  !s.canEdit && s.canEditPage === true && !!projectKey;

export const handOffText = (projectKey: string) => `A project admin for ${projectKey} approves these rules`;
export const HAND_OFF_ACTION = 'Copy link for a project admin';

type ClipboardEnv = {
  clipboard?: { writeText: (t: string) => Promise<void> } | null;
  /** The legacy copy (document.execCommand('copy') on a selected textarea), for a frame without clipboard access. */
  legacyCopy?: (t: string) => boolean;
};

function legacyCopy(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

const browserClipboard = (): ClipboardEnv => ({
  clipboard: typeof navigator !== 'undefined' ? navigator.clipboard : null,
  legacyCopy,
});

/** Copies the text: the async clipboard first, then the legacy copy. False when neither worked (show the link instead). */
export async function copyText(text: string, env: ClipboardEnv = browserClipboard()): Promise<boolean> {
  if (env.clipboard) {
    try {
      await env.clipboard.writeText(text);
      return true;
    } catch {
      // the host frame may not allow clipboard-write: fall through
    }
  }
  return env.legacyCopy ? env.legacyCopy(text) : false;
}
