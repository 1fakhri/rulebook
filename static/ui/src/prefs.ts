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

export type DraftingMarker = { at: number; fromVersion: number };

/** The stored marker, or null when absent or unreadable. */
export function readDrafting(pageId: string): DraftingMarker | null {
  const raw = read(draftingKey(pageId));
  if (!raw) return null;
  try {
    const m = JSON.parse(raw) as { at?: unknown; fromVersion?: unknown };
    return typeof m.at === 'number' && typeof m.fromVersion === 'number' ? { at: m.at, fromVersion: m.fromVersion } : null;
  } catch {
    return null;
  }
}

/**
 * Is Rovo still drafting? Yes while the marker is younger than the TTL and no version newer than the one it started
 * from has been saved, whatever the current rule count.
 */
export function draftingActive(m: DraftingMarker | null, latestVersion: number, now = Date.now()): boolean {
  return !!m && now - m.at <= DRAFTING_TTL_MS && latestVersion <= m.fromVersion;
}
