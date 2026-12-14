/**
 * Pure parts of the native objects (components/NativeObjects.tsx; taste-3 ruling 2), kept free of ADS components so
 * they can be tested in Node.
 */

export type GlyphKey = 'bug' | 'story' | 'epic' | 'subtask' | 'task' | 'work-item';

/**
 * The ADS object glyph for an issue type by its name (Jira's own types); anything else is a work item. Drawn plain, at
 * 16 px, with no tile or tint (taste-4 ruling 2): a live site shows Jira's own icon instead.
 */
const GLYPHS: { test: RegExp; key: GlyphKey }[] = [
  { test: /^bug$/i, key: 'bug' },
  { test: /^story$/i, key: 'story' },
  { test: /^epic$/i, key: 'epic' },
  { test: /^sub-?task$/i, key: 'subtask' },
  { test: /^task$/i, key: 'task' },
];
export function glyphOf(name?: string): GlyphKey {
  return GLYPHS.find((g) => name && g.test.test(name.trim()))?.key ?? 'work-item';
}

/** "Sam Okafor" -> "SO"; one name -> its first two letters. */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = [...parts[0]][0] ?? '';
  const last = parts.length > 1 ? ([...parts[parts.length - 1]][0] ?? '') : ([...parts[0]][1] ?? '');
  return (first + last).toUpperCase();
}
