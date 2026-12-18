/**
 * "Try your own sentence" (Rulebook home): the limits and copy shared by the resolvers (src/resolvers/tryOwn.ts) and
 * the Custom UI (static/ui/src/views/TryYourOwn.tsx). Pure: no server-only imports, so the UI bundles it.
 */

/** At most this many characters (Unicode code points, as the counter shows them). Longer text is refused, never cut. */
export const MAX_TRY_CHARS = 500;

/** Characters as a person counts them (code points, so an emoji or an accented letter counts once). */
export const tryLength = (text: string): number => Array.from(text).length;

export const TRY_EMPTY_MESSAGE = 'Paste a sentence from your policy first.';
export const tryTooLongMessage = (n: number) =>
  `This sentence is ${n} characters. Rulebook reads at most ${MAX_TRY_CHARS}: shorten it, nothing is cut for you.`;
export const tryManyMessage = (n: number) => `This text reads as ${n} sentences. Paste one sentence at a time.`;

/** The sentence the first-run hint offers (click to fill), and the phrasing tip under a needs-a-human result. */
export const TRY_EXAMPLE = 'Refunds over $500 require Finance approval before Pay refund.';
export const TRY_TIP = `Try: ${TRY_EXAMPLE}`;
/** A rule on a field value rather than an amount (post-submit task B): Jira's Priority, on the sample's own step. */
export const TRY_PRIORITY_EXAMPLE = 'High priority requests require Finance approval before Pay refund.';

/** "Policy: <project name> (Rulebook)", then " 2", " 3" when that title is taken in the space. */
export const policyTitle = (projectName: string, n = 1) => `Policy: ${projectName} (Rulebook)${n > 1 ? ` ${n}` : ''}`;

/**
 * One paragraph of plain text: line breaks and tabs become spaces; control characters, lone surrogate halves and the
 * noncharacters U+FFFE / U+FFFF go (Confluence storage and the Jira refusal can't carry them).
 */
export const plainSentence = (text: string): string =>
  text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Confluence storage format for the sentence: one escaped paragraph. */
export const sentenceStorage = (text: string): string =>
  `<p>${plainSentence(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`;

/** Adds "before <transition>" to a sentence that names no step: "Refunds over $500 require Finance approval." */
export const withTransition = (text: string, transitionName: string): string => {
  const t = plainSentence(text);
  const m = /^(.*?)([.!]*)$/.exec(t)!;
  return `${m[1]} before ${transitionName}${m[2] || '.'}`;
};
