import { MAX_TRY_CHARS, tryLength, tryTooLongMessage } from '../../../src/domain/trySentence';

/**
 * Try your own: the live character counter. Over the limit the text is kept as typed (never cut), the counter turns
 * to the danger colour with the plain error, and Draft is disabled. `announce` is what the polite live region says: only
 * when the limit is crossed (one announcement), never on every keystroke.
 */
export type CounterState = { count: number; max: number; over: boolean; label: string; error: string | null; announce: string };

export function counterState(text: string): CounterState {
  const count = tryLength(text);
  const over = count > MAX_TRY_CHARS;
  return {
    count,
    max: MAX_TRY_CHARS,
    over,
    label: `${count} / ${MAX_TRY_CHARS}`,
    error: over ? tryTooLongMessage(count) : null,
    announce: over ? `${count - MAX_TRY_CHARS} characters over the ${MAX_TRY_CHARS} limit` : '',
  };
}

/** Draft is offered only for a sentence within the limit, with a project and a transition picked. */
export function canDraft(text: string, projectKey: string | null, transitionId: string | null): boolean {
  const c = counterState(text);
  return text.trim() !== '' && !c.over && !!projectKey && !!transitionId;
}

/** A transition the sentence names ("... before Pay refund."), to preselect it; null when none or more than one. */
export function namedTransition(text: string, transitions: { id: string; name: string }[]): string | null {
  const t = ` ${text.toLowerCase().replace(/\s+/g, ' ')} `;
  const hits = transitions.filter((x) => t.includes(` before ${x.name.toLowerCase()}`));
  const ids = [...new Set(hits.map((h) => h.id))];
  return ids.length === 1 ? ids[0] : null;
}

/**
 * The parser's reason as a sentence. Reasons are either about the sentence ("is phrased as a suggestion ...") or name
 * what's missing ("no group named "Legal" in Jira"); straight quotes become typographic ones.
 */
export function needsHumanText(reason: string): string {
  const r = reason.trim().replace(/[.\s]+$/, '').replace(/"([^"]*)"/g, '“$1”');
  if (/^(is|has|contains|relies)\b/.test(r)) return `The sentence ${r}.`;
  return `${r.charAt(0).toUpperCase()}${r.slice(1)}.`;
}
