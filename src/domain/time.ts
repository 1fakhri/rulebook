/** Normalise any timestamp (including the Jira +0000 form) to ISO-8601 UTC; unparseable gives ''. */
export function iso(x: unknown): string {
  if (typeof x !== 'string' && typeof x !== 'number') return '';
  const t = new Date(x).getTime();
  return Number.isNaN(t) ? '' : new Date(t).toISOString();
}
