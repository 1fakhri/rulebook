import type { IconTileAppearance } from '@atlaskit/icon/types';

/**
 * Pure parts of the native objects (components/NativeObjects.tsx; taste-3 ruling 2), kept free of ADS components so
 * they can be tested in Node.
 */

export type GlyphKey = 'bug' | 'story' | 'epic' | 'subtask' | 'task' | 'work-item';

/** The ADS object glyph and colour for an issue type by its name (Jira's own pairs); anything else is a work item. */
const GLYPHS: { test: RegExp; key: GlyphKey; appearance: IconTileAppearance }[] = [
  { test: /^bug$/i, key: 'bug', appearance: 'redBold' },
  { test: /^story$/i, key: 'story', appearance: 'greenBold' },
  { test: /^epic$/i, key: 'epic', appearance: 'purpleBold' },
  { test: /^sub-?task$/i, key: 'subtask', appearance: 'blueBold' },
  { test: /^task$/i, key: 'task', appearance: 'blueBold' },
];
export function glyphOf(name?: string): { key: GlyphKey; appearance: IconTileAppearance } {
  const hit = GLYPHS.find((g) => name && g.test.test(name.trim()));
  return hit ? { key: hit.key, appearance: hit.appearance } : { key: 'work-item', appearance: 'grayBold' };
}

/** "Sam Okafor" -> "SO"; one name -> its first two letters. */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = [...parts[0]][0] ?? '';
  const last = parts.length > 1 ? ([...parts[parts.length - 1]][0] ?? '') : ([...parts[0]][1] ?? '');
  return (first + last).toUpperCase();
}
