import { MAX_TRY_CHARS, TRY_EXAMPLE, TRY_PRIORITY_EXAMPLE, tryLength, tryTooLongMessage } from '../../../src/domain/trySentence';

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
 * "Sentences to try" (taste-4 ruling 7): one-click examples, the sample's own domain first, then other domains. Each
 * is one Rulebook's strict reader drafts (an amount threshold, one approval clause, a known request noun), so it works
 * on any project with an Amount field; the second is a rule on a field value instead (post-submit task B: Jira's
 * Priority, which every project has). `steps` are the transition names that fit it; the step is picked only when the
 * project has one of those names, otherwise it is left for the person (and the page then carries the one they pick).
 */
export type TrySentence = { text: string; steps: string[] };
export const TRY_SENTENCES: TrySentence[] = [
  { text: TRY_EXAMPLE, steps: ['Pay refund'] },
  { text: TRY_PRIORITY_EXAMPLE, steps: ['Pay refund'] },
  { text: 'Invoices over $5,000 require two Finance approvals.', steps: ['Pay invoice', 'Pay vendor'] },
  { text: 'Expense claims over $250 require Finance approval.', steps: ['Reimburse', 'Pay expense', 'Approve expense'] },
  { text: 'Payments over $10,000 require two Finance approvals.', steps: ['Send payment', 'Release payment'] },
];

/** The transition to pick for an example: the one it names, else the first of its steps the project has; else null. */
export function exampleTransition(ex: TrySentence, transitions: { id: string; name: string }[]): string | null {
  const named = namedTransition(ex.text, transitions);
  if (named) return named;
  const norm = (x: string) => x.trim().toLowerCase().replace(/\s+/g, ' ');
  for (const step of ex.steps) {
    const ids = [...new Set(transitions.filter((t) => norm(t.name) === norm(step)).map((t) => t.id))];
    if (ids.length === 1) return ids[0];
  }
  return null;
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

/** Why Draft rule is disabled, beside the buttons (UI gate 2 J-M4); null when it isn't, or the counter already says why. */
export function draftHint(text: string, projectKey: string | null, transitionId: string | null): string | null {
  if (counterState(text).over) return null;
  const missing = [text.trim() === '' && 'a sentence', !projectKey && 'a project', !transitionId && 'a transition'].filter((x): x is string => !!x);
  if (missing.length === 0) return null;
  const list = missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}`;
  return `${text.trim() === '' ? 'Add' : 'Choose'} ${list} to draft.`;
}

/**
 * A sentence that named no step is completed with " before <transition>" (and the policy page carries it). The quote
 * shows what was written, with the added words as an insertion (UI gate 2 J-M7). Null when nothing was added.
 */
export function addedStep(written: string, sentence: string): { written: string; added: string } | null {
  const strip = (s: string) => s.trim().replace(/[.!]+$/, '');
  const w = strip(written);
  const s = strip(sentence);
  if (s === w || !s.startsWith(w)) return null;
  const added = s.slice(w.length).trim();
  return added ? { written: w, added } : null;
}

const PERMISSION = "You don't have permission for this.";
const GENERIC = /couldn't do that right now/i;

/** A read the server says failed (task C3): its call name and HTTP status (src/platform/http.ts failedCallOf). */
export type FailedRead = { what: string; status: number };

/** Known reads, in plain words, and the product that answered. */
const READS: Record<string, (key: string) => [string, 'Jira' | 'Confluence']> = {
  getFieldCatalog: () => ["Jira's field list", 'Jira'],
  getProject: (k) => [`the project ${k}`, 'Jira'],
  getTransitionCatalog: (k) => [`${k}'s workflow`, 'Jira'],
  getWorkflowProjectUsages: (k) => [`${k}'s workflow`, 'Jira'],
  getRequestTypeNames: (k) => [`${k}'s request types`, 'Jira'],
  getGroupNames: () => ["Jira's groups", 'Jira'],
  getAdminProjects: () => ['the projects you administer', 'Jira'],
  listSpaces: () => ['your Confluence spaces', 'Confluence'],
  findPageByTitle: () => ['the Confluence space’s pages', 'Confluence'],
  createPage: () => ['the new Confluence page', 'Confluence'],
};

/**
 * "Rulebook couldn't read KAN's workflow (Jira answered 403)." when the server named the failed read; null otherwise.
 * Only the call name and the status ever reach the screen (an unknown call is named as it is).
 */
export function failedReadText(failed: FailedRead | undefined, projectKey: string | null): string | null {
  if (!failed || !/^[A-Za-z]{1,40}$/.test(failed.what)) return null;
  const known = READS[failed.what]?.(projectKey ?? 'the project');
  const answer = (who: string) => (failed.status > 0 ? `${who} answered ${failed.status}` : `${who} gave an unexpected answer`);
  if (known) return `Rulebook couldn't read ${known[0]} (${answer(known[1])}).`;
  return `Rulebook couldn't finish a read (${failed.what}: ${answer('the site')}).`;
}

/** A failed draft names what failed and says the sentence is kept (UI gate 2 J-M13; task C3: which read, when known). */
export function tryErrorCopy(error: string, projectKey: string | null, failed?: FailedRead) {
  const title = "Rulebook couldn't draft this sentence";
  if (error.trim() === PERMISSION) {
    return { title, body: `You need Administer projects on ${projectKey ?? 'the project'} to draft against it. Your sentence is kept.`, retry: false, tone: 'warning' as const };
  }
  const read = failedReadText(failed, projectKey);
  if (read) return { title, body: `${read} Your sentence is kept.`, retry: true, tone: 'error' as const };
  if (GENERIC.test(error)) {
    return { title, body: `Jira didn't answer while Rulebook read ${projectKey ? `${projectKey}'s` : 'the project’s'} fields, groups and transitions. Your sentence is kept.`, retry: true, tone: 'error' as const };
  }
  return { title, body: `${error.trim().replace(/\.?$/, '.')} Your sentence is kept.`, retry: true, tone: 'error' as const };
}
