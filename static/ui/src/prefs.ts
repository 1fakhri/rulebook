/**
 * Per-viewer conveniences in localStorage (never state that must persist): the coach mark dismissal and the
 * "Rovo is drafting" marker the byline leaves for the editor. Every access is guarded: storage can be missing.
 */
const read = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string | null) => {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // storage unavailable: the convenience is simply not remembered
  }
};

export const COACH_KEY = 'rulebook.coach.sentence-chip.dismissed';
export const coachDismissed = () => read(COACH_KEY) === '1';
export const dismissCoach = () => write(COACH_KEY, '1');

/** How long a "Rovo is drafting" marker counts as in progress. */
export const DRAFTING_TTL_MS = 5 * 60 * 1000;
export const draftingKey = (pageId: string) => `rulebook.drafting.${pageId}`;

/** Remember that Rovo was asked to draft this page, from which latest version. */
export const markDrafting = (pageId: string, fromVersion: number) =>
  write(draftingKey(pageId), JSON.stringify({ at: Date.now(), fromVersion }));
export const clearDrafting = (pageId: string) => write(draftingKey(pageId), null);

/** The marker, when it is recent and no newer version has been drafted since. */
export function draftingSince(pageId: string, latestVersion: number): number | null {
  const raw = read(draftingKey(pageId));
  if (!raw) return null;
  try {
    const m = JSON.parse(raw) as { at?: number; fromVersion?: number };
    if (typeof m.at !== 'number' || Date.now() - m.at > DRAFTING_TTL_MS) return null;
    if (typeof m.fromVersion === 'number' && latestVersion > m.fromVersion) return null;
    return m.at;
  } catch {
    return null;
  }
}
