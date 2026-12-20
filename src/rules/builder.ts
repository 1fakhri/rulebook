import type { FieldCatalog, ParsedRule, TransitionCatalog } from '../domain/parseFallback';
import { RuleSchema, type Condition, type Rule } from '../domain/rules';
import { normalizeText, type Sentence } from '../domain/sentences';
import { codeForProblems, needsHumanItem, quote, type ReasonCode } from '../domain/needsHuman';
import { newId } from '../store/repo';

/**
 * The one server-side rule builder. Every rule that reaches the store as a draft goes through `buildRule`:
 * Rovo's save-draft-rules, the editor's draft-without-Rovo, and the editor's inline edits (updateRule).
 * Server-owned fields (id, policyId, version, status, scope.projectKey/transitionName/toStatusId and
 * condition fieldNames) are always filled or overridden from the catalogs; anything not in a catalog is a problem.
 */

export const UNKNOWN_SENTENCE_MESSAGE = "Rule cites a sentence that isn't on the page.";
export const MAX_APPROVER_COUNT = 20;
/** Sentences that read like a requirement: the only unmapped ones listed as needing a human (draft without Rovo, replay). */
export const NORMATIVE = /\b(must|shall|requires?|required|needs?|approv\w*|only|before|after|never|prohibited|may not)\b/i;
const NUMERIC_OPS = ['>', '>=', '<', '<='];
/** Jira's system Priority field: its options are the site's priority names when the catalog could read them. */
const PRIORITY_FIELD_ID = 'priority';

export type Catalogs = {
  sentences: Map<string, Sentence>;
  fields: FieldCatalog;
  transitions: TransitionCatalog;
  issueTypes: string[];
  groups: string[];
};

/**
 * One problem with a candidate. `path` names the input the problem is about (for inline errors in the editor):
 * `sentenceIds`, `scope.transitionId`, `scope.issueTypeOrRequestType`, `conditions.<i>.fieldId`,
 * `conditions.<i>.op`, `exceptions.<i>.fieldId`, `requirement.group`, `requirement.minCount`, `requirement`, `rule`.
 */
export type BuildProblem = { path: string; message: string };
/**
 * `summary` is what a failed candidate stores as a needs-a-human item, shown to every page viewer: the cited page
 * sentence and the server's copy for `code` (src/domain/needsHuman.ts), never a value from the candidate (security
 * review H1). `problems` keep the values, for the editor's inline errors to the person editing.
 */
export type Built =
  | { rule: Rule; problems?: undefined; summary?: undefined }
  | { rule?: undefined; problems: BuildProblem[]; summary: string; code: ReasonCode };
export type BuildBase = { policyId: string; version: number; projectKey: string; id?: string };
/**
 * Where condition values may come from (security gate 2 H1, tightened after review):
 * - `agent` (the Rovo agent's drafts): a string value must, after the shared fold (normalizeText: NFKC, case,
 *   whitespace), equal a whole field option, or be a run of whole tokens of a cited sentence (word-bounded on both sides,
 *   at least 2 characters). It is stored canonically (the option's own spelling, or the exact slice of the page
 *   sentence), never as sent. A number must appear in a cited sentence as a number ("5000", "5,000", "$5,000").
 * - `editor` (a person's edit in the editor): numbers are free; a string is an option (stored in its spelling) or plain
 *   text of at most 100 code points (whitespace collapsed).
 * Both: no control, zero-width or bidi characters and nothing NFKC would change; at most 100 code points a value, 20 in
 * a list, 5 conditions and exceptions in a rule. Otherwise the candidate needs a human, and no value is stored.
 */
export type BuildOptions = { values?: 'agent' | 'editor' };
export const MAX_VALUE_CHARS = 100;
export const MAX_IN_VALUES = 20;
export const MAX_CONDITIONS = 5;
export const MIN_SENTENCE_VALUE_CHARS = 2;
export const VALUE_NOT_IN_SENTENCE = 'value not in the sentence';
/**
 * Characters no value may hold: C0 and C1 controls except tab, newline and carriage return (whitespace, collapsed), and
 * every Default_Ignorable_Code_Point and format (Cf) character: zero-width, bidi, tag characters, variation selectors,
 * invisible fillers (Task 16d, security gate 2 L-a; the explicit list it replaces is a subset).
 */
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Default_Ignorable_Code_Point}\p{Cf}]/u;
/** At most this many distinct sentences a rule cites (Task 16d: stored in page order, never in the writer's order). */
export const MAX_SENTENCE_IDS = 5;
/** Number words an approver count may be written as (re-check 2 hardening), two to twenty. */
const NUMBER_WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
  'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const WORD = '[\\p{L}\\p{N}]';
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The numbers written in a sentence: "5000", "5,000", "$5,000", "1.5". */
export function sentenceNumbers(text: string): Set<number> {
  const out = new Set<number>();
  for (const m of text.matchAll(/\$?\d{1,3}(?:,\d{3})+(?:\.\d+)?|\$?\d+(?:\.\d+)?/g)) out.add(Number(m[0].replace(/[$,]/g, '')));
  return out;
}

type ValueCheck = { value: unknown } | { problem: string };
/** One condition value checked and made canonical (see BuildOptions). */
function checkValue(
  value: unknown, numeric: boolean, field: { id?: string; name?: string; options?: string[] }, mode: 'agent' | 'editor' | undefined, cited: string[], numbers: Set<number>,
): ValueCheck {
  const inList = Array.isArray(value);
  const one = (v: unknown): ValueCheck => {
    if (typeof v === 'number' || (numeric && typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v.replace(/[$,]/g, ''))))) {
      const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,]/g, ''));
      if (!Number.isFinite(n)) return { problem: VALUE_NOT_IN_SENTENCE };
      if (mode === 'agent' && !numbers.has(n)) return { problem: VALUE_NOT_IN_SENTENCE };
      // An `in` list holds strings (the schema; the evaluator compares numbers numerically): its canonical "5000".
      return { value: inList ? String(n) : n };
    }
    if (typeof v !== 'string') return { value: v }; // the schema refuses it
    if (FORBIDDEN.test(v) || v.normalize('NFKC') !== v) return { problem: "a value has characters Rulebook can't accept" };
    if ([...v].length > MAX_VALUE_CHARS) return { problem: `a value is longer than ${MAX_VALUE_CHARS} characters` };
    const folded = normalizeText(v);
    const option = (field.options ?? []).find((o) => normalizeText(o) === folded);
    if (option !== undefined) return { value: option };
    // Jira's Priority with the site's priority list (task C4): only a real priority, in every mode. Anything else
    // ("Only High", a typo) would be a rule that never blocks.
    if (field.id === PRIORITY_FIELD_ID && field.options?.length) return { problem: `${quote(v.trim())} isn't one of this site's priorities` };
    const plain = v.replace(/\s+/g, ' ').trim();
    if (mode === 'editor') return plain ? { value: plain } : { problem: 'a value is empty' };
    // A run of whole tokens of a cited sentence: starts and ends on a letter or digit, word-bounded on both sides.
    if ([...plain].length < MIN_SENTENCE_VALUE_CHARS || !new RegExp(`^${WORD}(.*${WORD})?$`, 'u').test(plain)) return { problem: VALUE_NOT_IN_SENTENCE };
    const re = new RegExp(`(?<!${WORD})${escapeRe(plain)}(?!${WORD})`, 'iu');
    for (const s of cited) {
      const m = re.exec(s);
      if (m) return { value: m[0] }; // the exact slice of the page sentence
    }
    return { problem: VALUE_NOT_IN_SENTENCE };
  };
  if (Array.isArray(value)) {
    if (value.length > MAX_IN_VALUES) return { problem: `a list has more than ${MAX_IN_VALUES} values` };
    const out: unknown[] = [];
    const seen = new Set<string>();
    for (const v of value) {
      const r = one(v);
      if ('problem' in r) return r;
      // Stored deduped (the shared fold) and sorted: numbers in numeric order, text alphabetically (re-check 2).
      const key = typeof r.value === 'string' ? normalizeText(r.value) : String(r.value);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r.value);
    }
    const numeric = out.every((x) => typeof x === 'string' && x.trim() !== '' && Number.isFinite(Number(x)));
    out.sort((a, b) => (numeric ? Number(a) - Number(b) : String(a).localeCompare(String(b), 'en')));
    return { value: out };
  }
  return one(value);
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
export { quote } from '../domain/needsHuman';

/** One candidate (a drafted or edited rule, untrusted) -> a full draft Rule, or its problems. */
export function buildRule(c: unknown, n: number, cat: Catalogs, base: BuildBase, opts: BuildOptions = {}): Built {
  // A candidate that cites no sentence of the page: its item names no sentence (security gate 2 re-check 2, H1).
  const fail = (path: string, message: string): Built => ({ problems: [{ path, message }], summary: needsHumanItem(null, 'other'), code: 'other' });
  if (!isObj(c)) return fail('rule', `Rule ${n} is not a rule object.`);
  const ids: unknown[] = Array.isArray(c.sentenceIds) ? c.sentenceIds : [];
  if (ids.length === 0) return fail('sentenceIds', `Rule ${n} doesn't cite a sentence from the page.`);
  if (!ids.every((id) => typeof id === 'string' && cat.sentences.has(id))) return fail('sentenceIds', UNKNOWN_SENTENCE_MESSAGE);
  // Deduped and in page order (Task 16d: the writer's choice of order carries nothing), at most MAX_SENTENCE_IDS.
  const order = new Map([...cat.sentences.keys()].map((id, i) => [id, i]));
  const sentenceIds = [...new Set(ids as string[])].sort((a, b) => order.get(a)! - order.get(b)!);
  if (sentenceIds.length > MAX_SENTENCE_IDS) {
    return {
      problems: [{ path: 'sentenceIds', message: `Rule ${n} cites more than ${MAX_SENTENCE_IDS} sentences.` }],
      summary: needsHumanItem(cat.sentences.get(sentenceIds[0])!, 'other'),
      code: 'other',
    };
  }
  // The cited sentences, for the agent's value check (their page text, and the numbers written in them).
  const citedTexts = sentenceIds.map((id) => cat.sentences.get(id)!.text);
  const citedNumbers = new Set(citedTexts.flatMap((t) => [...sentenceNumbers(t)]));
  const first = cat.sentences.get(sentenceIds[0])!;
  const problems: BuildProblem[] = [];
  const problem = (path: string, message: string) => {
    problems.push({ path, message });
  };

  const scopeIn = isObj(c.scope) ? c.scope : {};
  const transitionId = text(scopeIn.transitionId ?? c.transitionId);
  const matches = cat.transitions.filter((t) => t.id === transitionId);
  const destinations = [...new Set(matches.map((t) => t.toStatusId))];
  if (!transitionId) problem('scope.transitionId', 'no transition was given');
  else if (matches.length === 0) {
    problem('scope.transitionId', `transition ${transitionId} isn't in project ${base.projectKey}'s workflow`);
  }
  else if (destinations.length > 1) problem('scope.transitionId', `transition ${transitionId} leads to different statuses in different workflows`);
  const typeIn = text(scopeIn.issueTypeOrRequestType);
  const issueType = typeIn ? cat.issueTypes.find((t) => t.toLowerCase() === typeIn.toLowerCase()) : undefined;
  if (typeIn && !issueType) {
    problem('scope.issueTypeOrRequestType', `${quote(typeIn)} isn't an issue type or request type of project ${base.projectKey}`);
  }

  const conditionsOf = (list: unknown, what: 'conditions' | 'exceptions'): Condition[] => {
    if (list === undefined || list === null) return [];
    if (!Array.isArray(list)) {
      problem(what, `the ${what} are not a list`);
      return [];
    }
    const out: Condition[] = [];
    list.forEach((raw, i) => {
      if (!isObj(raw)) {
        problem(`${what}.${i}`, `a ${what.replace(/s$/, '')} is not an object`);
        return;
      }
      const fieldId = text(raw.fieldId);
      const field = cat.fields.find((f) => f.id === fieldId);
      if (!field) {
        problem(`${what}.${i}.fieldId`, `field ${fieldId || '(none)'} isn't one of this project's fields`);
        return;
      }
      if (NUMERIC_OPS.includes(raw.op) && field.type !== 'number') {
        problem(`${what}.${i}.op`, `${field.name} is not a number field, so "${raw.op}" can't be used`);
        return;
      }
      let value: unknown = raw.value;
      if (opts.values) {
        const r = checkValue(raw.value, NUMERIC_OPS.includes(raw.op) || field.type === 'number', field, opts.values, citedTexts, citedNumbers);
        if ('problem' in r) {
          problem(`${what}.${i}.value`, r.problem);
          return;
        }
        value = r.value;
      } else if (field.id === PRIORITY_FIELD_ID && field.options?.length) {
        // without a value mode (the no-Rovo reader, Try your own): still only real priorities (task C4)
        const list = Array.isArray(raw.value) ? raw.value : [raw.value];
        const canon = list.map((v: unknown) => (typeof v === 'string' ? field.options!.find((o) => normalizeText(o) === normalizeText(v)) : undefined));
        const badAt = canon.findIndex((x: string | undefined) => x === undefined);
        if (badAt >= 0) {
          problem(`${what}.${i}.value`, `${quote(String(list[badAt]).trim())} isn't one of this site's priorities`);
          return;
        }
        value = Array.isArray(raw.value) ? canon : canon[0];
      }
      out.push({ fieldId: field.id, fieldName: field.name, op: raw.op, value } as Condition);
    });
    return out;
  };
  const conditions = conditionsOf(c.conditions, 'conditions');
  const exceptions = conditionsOf(c.exceptions, 'exceptions');
  if (opts.values && (Array.isArray(c.conditions) ? c.conditions.length : 0) + (Array.isArray(c.exceptions) ? c.exceptions.length : 0) > MAX_CONDITIONS) {
    problem('rule', `a rule has more than ${MAX_CONDITIONS} conditions and exceptions`);
  }

  const req = isObj(c.requirement) ? c.requirement : {};
  const groupIn = text(req.group);
  const group = cat.groups.find((g) => g.toLowerCase() === groupIn.toLowerCase());
  if (!group) problem('requirement.group', `group ${groupIn ? quote(groupIn) : '(none)'} isn't a Jira group`);
  const minCount = req.minCount === undefined ? 1 : Number(req.minCount);
  // The agent's approver count over 1 must be written in a cited sentence, as a digit or a word (re-check 2).
  const countWritten = (n: number) =>
    citedNumbers.has(n) || (NUMBER_WORDS[n] !== undefined && citedTexts.some((t) => new RegExp(`(?<!${WORD})${NUMBER_WORDS[n]}(?!${WORD})`, 'iu').test(t)));
  if (opts.values === 'agent' && Number.isInteger(minCount) && minCount > 1 && minCount <= MAX_APPROVER_COUNT && !countWritten(minCount)) {
    problem('requirement.minCount', 'the approver count is not written in the sentence');
  }
  if (!Number.isInteger(minCount) || minCount < 1 || minCount > MAX_APPROVER_COUNT) {
    problem('requirement.minCount', `approver count ${String(req.minCount).slice(0, 20)} is not between 1 and ${MAX_APPROVER_COUNT}`);
  }
  if (req.type !== undefined && req.type !== 'approval') problem('requirement', 'only approval requirements are supported');
  if (req.timing !== undefined && req.timing !== 'before_transition') problem('requirement', 'approvals must come before the transition');

  if (problems.length) {
    // The stored item is the cited sentence and the server's copy for the first problem's code (never input values).
    const code = codeForProblems(problems);
    return { problems, summary: needsHumanItem(first, code), code };
  }
  const t = matches[0];
  const parsed = RuleSchema.safeParse({
    id: base.id ?? newId(),
    policyId: base.policyId,
    version: base.version,
    status: 'draft',
    sentenceIds,
    scope: {
      projectKey: base.projectKey,
      ...(issueType ? { issueTypeOrRequestType: issueType } : {}),
      transitionId: t.id,
      transitionName: t.name,
      toStatusId: t.toStatusId,
    },
    conditions,
    exceptions,
    requirement: { type: 'approval', group, minCount, timing: 'before_transition' },
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const message = `the drafted rule isn't valid (${issue?.message ?? 'invalid'})`;
    const path = issue?.path?.length ? issue.path.join('.') : 'rule';
    return { problems: [{ path, message }], summary: needsHumanItem(first, 'other'), code: 'other' };
  }
  return { rule: parsed.data };
}

/** A rule as the editor edits it: only the inputs a person may change, in the candidate shape. */
export function candidateOf(r: Pick<Rule, 'sentenceIds' | 'scope' | 'conditions' | 'exceptions' | 'requirement'> | ParsedRule) {
  return {
    sentenceIds: r.sentenceIds,
    scope: { transitionId: r.scope.transitionId, ...(r.scope.issueTypeOrRequestType ? { issueTypeOrRequestType: r.scope.issueTypeOrRequestType } : {}) },
    conditions: r.conditions.map((c) => ({ fieldId: c.fieldId, op: c.op, value: c.value })),
    exceptions: r.exceptions.map((c) => ({ fieldId: c.fieldId, op: c.op, value: c.value })),
    requirement: { type: 'approval', group: r.requirement.group, minCount: r.requirement.minCount, timing: 'before_transition' },
  };
}
