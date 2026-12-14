/**
 * Pure parts of the native objects (components/NativeObjects.tsx; taste-3 ruling 2), kept free of ADS components so
 * they can be tested in Node.
 */

/** "Sam Okafor" -> "SO"; one name -> its first two letters. */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = [...parts[0]][0] ?? '';
  const last = parts.length > 1 ? ([...parts[parts.length - 1]][0] ?? '') : ([...parts[0]][1] ?? '');
  return (first + last).toUpperCase();
}
