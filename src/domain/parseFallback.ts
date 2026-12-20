import type { Condition, Rule } from './rules';
import type { Sentence } from './sentences';

/** `options`: the field's allowed values, when the catalog knows them (a condition value may be one of them). */
export type FieldCatalog = { id: string; name: string; type: 'number' | 'option' | 'text'; options?: string[] }[];
export type TransitionCatalog = { id: string; name: string; toStatusId: string }[];
export type ParsedRule = Omit<Rule, 'id' | 'policyId' | 'version' | 'status'>;
export type ParseResult = { rule?: ParsedRule; needsHuman?: string };
export type ParseOptions = { groups?: string[]; projectKey?: string };
/** The reason when a sentence has neither an amount threshold nor one option-field value (needsHuman.ts: not a requirement). */
export const NO_CONDITION_REASON = 'no amount threshold (e.g. "over $500") or field value (e.g. "with High priority") found';
/** The reason when a sentence names no step ("before <transition>"); Try your own then adds the picked transition. */
export const NO_TRANSITION_REASON = 'no "before <transition>" found, so the step this applies to is unclear';

/*
 * STRICT WHITELIST TEMPLATE. A sentence becomes a rule only when, after removing the recognised pieces
 * (one threshold, one approval clause, one "before <transition>", one simple "unless" exception), nothing
 * but a short subject noun phrase and allowed filler remains. Everything else fails closed to needsHuman.
 * A sentence with no amount threshold may name one option-field value in its place (post-submit task B2), in exactly
 * these shapes: "<subject> with <Value> <Field> require(s) …", "<Value> <Field> <subject> require(s) …",
 * "<subject> where <Field> is <Value> require(s) …" and "When <Field> is <Value>, <subject> require(s) …".
 */

const JUDGMENT =
  /\bjudg(e)?ment\b|\bdiscretion\b|\b(when|if|where|as) (appropriate|needed|necessary|warranted)\b|case[- ]by[- ]case|depending on|common sense|as they see fit/i;
const NEGATION = /\b(not|never|no longer|without|cannot)\b|n['’]t\b/i;
const HEDGE = /\b(may|might|could|should|ought|usually|generally|typically|normally|ideally|recommended|preferably|sometimes|often)\b/i;
const EXCEPTION_WORDS =
  /\b(except|excluding|other than|apart from|aside from|save for|but not|only if|provided that|otherwise)\b/i;

const NUM = '(\\d{1,3}(?:,\\d{3})+|\\d+)(\\.\\d+)?';
const AMOUNT = `\\$\\s*${NUM}(?:(k|m|b)\\b|\\s+(thousand|million|billion)\\b)?`;
const MULT: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9 };
const FILLER = new Set(['a', 'an', 'the', 'all', 'any', 'must', 'will', 'first', 'of']);
const SUBJECT_GENERIC = new Set(['all', 'any', 'every', 'a', 'an', 'the', 'that', 'requests', 'claims']);
const REQUEST_NOUNS = new Set(['refund', 'request', 'expense', 'invoice', 'payment', 'claim', 'reimbursement']);
/** Generic work nouns an option-condition subject may use ("Work items", "Tickets"), besides the request nouns. */
const WORK_NOUNS = new Set(['work', 'item', 'issue', 'ticket', 'request']);
/** Words that are structure, never part of an option value ("<Value> <Field>" at the start of a sentence). */
const NOT_VALUE = new Set(['with', 'where', 'when', 'if', 'is', 'are', 'and', 'or', 'need', 'needs', 'require', 'requires', 'before', 'unless', 'over', 'under', 'above', 'below']);
const VALUE_WORD = /^[\p{L}\p{N}][\p{L}\p{N}'’-]*$/u;
/** Leading words that are never the value ("All High priority requests", "with a High priority"). */
const DETERMINERS = new Set(['a', 'an', 'the', 'all', 'any', 'every', 'each', 'some', 'this', 'that', 'these', 'those']);
const valueWordsOf = (text: string): string[] => {
  const ws = text.trim().split(/\s+/).filter(Boolean);
  while (ws.length && DETERMINERS.has(lc(ws[0]))) ws.shift();
  return ws;
};
/**
 * Words that make an option value a comparison, a negation or a hedge, never a value Rulebook can check with "is"
 * ("Only High", "at least High", "higher than Medium", "no", "non-High"): such a value would never match, so the
 * sentence needs a human (review I1). Applied to every option-field value, conditions and "unless" exceptions alike.
 */
const VALUE_STOP = new Set(['only', 'at', 'least', 'most', 'than', 'higher', 'lower', 'no', 'none', 'any']);
const isValueStop = (w: string): boolean => {
  const x = lc(w);
  return VALUE_STOP.has(x) || /^non(?:[-‐‑]|$)/.test(x);
};
/** The field option a value names (case-insensitively, in the option's own spelling), when the catalog lists them. */
const optionOf = (field: FieldCatalog[number], value: string): string | undefined => field.options?.find((o) => lc(o) === lc(value));
/** A work or request noun is what the rule applies to, never a field value ("Refund priority requests"). */
const isWorkNoun = (w: string): boolean => {
  const x = lc(w).replace(/s$/, '');
  return WORK_NOUNS.has(x) || REQUEST_NOUNS.has(x);
};
const MAX_VALUE_WORDS = 3;
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, both: 2 };
const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'for', 'and']);
const SYNONYMS: Record<string, string> = {
  payment: 'pay', paying: 'pay', paid: 'pay', pay: 'pay',
  approval: 'approve', approving: 'approve', approved: 'approve', approve: 'approve',
  closing: 'close', closure: 'close', closed: 'close', close: 'close',
};

type Span = { start: number; end: number };
type Threshold = Span & { op: Condition['op']; value: number };

const lc = (s: string): string => s.trim().toLowerCase();
const words = (s: string): string[] => lc(s).match(/[a-z0-9]+(?:['’-][a-z0-9]+)*/g) ?? [];
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const quoteList = (ws: string[]): string => ws.map((w) => `"${w}"`).join(', ');

function amountValue(m: RegExpMatchArray, base: number): number {
  const n = Number(`${m[base].replace(/,/g, '')}${m[base + 1] ?? ''}`);
  const suffix = (m[base + 2] ?? m[base + 3])?.toLowerCase();
  return Number((n * (suffix ? MULT[suffix] : 1)).toFixed(2));
}

function findThresholds(text: string): Threshold[] {
  const defs: [string, Condition['op']][] = [
    [`\\bat least\\s+${AMOUNT}`, '>='],
    [`${AMOUNT}\\s+or (?:more|higher|above)\\b`, '>='],
    [`\\bat most\\s+${AMOUNT}`, '<='],
    [`${AMOUNT}\\s+or (?:less|lower|below|under)\\b`, '<='],
    [`\\b(?:over|above|more than|greater than|exceeding|exceeds?)\\s+${AMOUNT}`, '>'],
    [`\\b(?:under|below|less than)\\s+${AMOUNT}`, '<'],
  ];
  const found: Threshold[] = [];
  for (const [src, op] of defs) {
    for (const m of text.matchAll(new RegExp(src, 'gi'))) {
      found.push({ start: m.index!, end: m.index! + m[0].length, op, value: amountValue(m, 1) });
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Threshold[] = [];
  for (const t of found) if (!out.length || t.start >= out[out.length - 1].end) out.push(t);
  return out;
}

function maskSpans(text: string, spans: Span[]): string {
  let out = text;
  for (const s of spans) out = out.slice(0, s.start) + ' '.repeat(s.end - s.start) + out.slice(s.end);
  return out;
}

function parseCount(token: string): number | undefined {
  const t = lc(token);
  const n = /^\d+$/.test(t) ? Number(t) : NUMBER_WORDS[t];
  return n !== undefined && n >= 1 && n <= 5 ? n : undefined;
}

function parseException(clause: string, fields: FieldCatalog): { cond?: Condition; reason?: string } {
  const c = clause.replace(/[.\s]+$/, '').trim();
  if (/\b(or|and|nor|not|but|before|need|needs|require|requires)\b|[,;$]/i.test(c)) {
    return { reason: `the exception "unless ${c}" has more than one part, so it needs a human to read it` };
  }
  const clauseWords = new Set(words(c).filter((w) => !STOP.has(w)));
  const field = fields
    .filter((f) => f.type === 'option')
    .find((f) => words(f.name).filter((w) => !STOP.has(w)).every((w) => clauseWords.has(w)));
  if (!field) return { reason: `no option field matches the exception "unless ${c}"` };
  const m = c.match(/^(.*?)\b(?:is|are|=)\s+(?:on\s+|in\s+)?(?:an?\s+|the\s+)?(.+)$/i);
  if (!m) return { reason: `could not read a value in the exception "unless ${c}"` };
  const fieldWords = new Set(words(field.name));
  const pre = words(m[1]).filter((w) => !STOP.has(w));
  const stray = pre.filter((w) => !fieldWords.has(w));
  if (stray.length) return { reason: `unrecognized words in the exception: ${quoteList(stray)}` };
  const value = m[2]
    .split(/\s+/)
    .filter((w) => !fieldWords.has(lc(w)))
    .join(' ')
    .replace(/^["']|["']$/g, '')
    .trim();
  if (!value || value.split(' ').length > 3) return { reason: `could not read a single value in the exception "unless ${c}"` };
  if (value.split(' ').some(isValueStop)) return { reason: `the exception "unless ${c}" is not a plain value of ${field.name}, so it needs a human to read it` };
  if (field.options?.length) {
    const option = optionOf(field, value);
    if (option === undefined) return { reason: `"${value}" isn't a value of ${field.name}` };
    return { cond: { fieldId: field.id, fieldName: field.name, op: '=', value: option } };
  }
  return { cond: { fieldId: field.id, fieldName: field.name, op: '=', value } };
}

type OptionHit = Span & { field: FieldCatalog[number]; value: string; shape: 'with' | 'prefix' | 'where' | 'when' };

/**
 * The one option-field condition of a sentence without an amount threshold, searched in `head` (the sentence before
 * any "unless"): null when there is none; a reason when one is there but can't be read safely (two of them, a value
 * longer than three words, a value that isn't one of the field's options).
 */
function findOptionCondition(head: string, fields: FieldCatalog): { cond: Condition; span: Span } | { reason: string } | null {
  const hits: OptionHit[] = [];
  for (const f of fields) {
    if (f.type !== 'option') continue;
    const fw = words(f.name);
    if (!fw.length) continue;
    const name = fw.map(escapeRe).join('\\s+');
    const own: OptionHit[] = [];
    const add = (m: RegExpExecArray | null, shape: OptionHit['shape'], end: (m: RegExpExecArray) => number) => {
      if (m) own.push({ start: m.index, end: end(m), field: f, value: m[1], shape });
    };
    add(new RegExp(`\\bwith\\s+(.+?)\\s+${name}\\b`, 'i').exec(head), 'with', (m) => m.index + m[0].length);
    add(new RegExp(`\\bwhere\\s+(?:the\\s+)?${name}\\s+(?:is|are)\\s+(.+?)(?=\\s+(?:needs?|requires?)\\b)`, 'i').exec(head), 'where', (m) => m.index + m[0].length);
    add(new RegExp(`^when\\s+(?:the\\s+)?${name}\\s+(?:is|are)\\s+(.+?)\\s*,`, 'i').exec(head), 'when', (m) => m.index + m[0].length);
    if (!own.length) {
      // "<Value> <Field> <subject>": the value is the sentence's first one to three words, none of them structure
      const m = new RegExp(`^((?:[^\\s,]+\\s+){0,2}[^\\s,]+)\\s+${name}\\b`, 'i').exec(head);
      const lead = m ? valueWordsOf(m[1]) : [];
      if (m && lead.length && !lead.some((w) => NOT_VALUE.has(lc(w)))) add(m, 'prefix', (x) => x.index + x[0].length);
    }
    hits.push(...own);
  }
  if (hits.length === 0) return null;
  const distinct = new Set(hits.map((h) => `${h.start}:${h.end}`));
  if (distinct.size > 1) return { reason: 'more than one field condition in one sentence' };
  const hit = hits[0];
  if (hit.value.trim().split(/\s+/).some(isValueStop)) {
    return { reason: `"${hit.value.trim()}" is not a plain value of ${hit.field.name} (a comparison, a negation or "only"), so it needs a human to read it` };
  }
  const valueWords = valueWordsOf(hit.value);
  if (valueWords.length === 0) return { reason: `could not read a value of ${hit.field.name}` };
  if (valueWords.length > MAX_VALUE_WORDS) return { reason: `the value of ${hit.field.name} has more than three words, so it needs a human to read it` };
  if (!valueWords.every((w) => VALUE_WORD.test(w)) || valueWords.some((w) => NOT_VALUE.has(lc(w)) || isWorkNoun(w))) {
    return { reason: `could not read a single value of ${hit.field.name}` };
  }
  let value = valueWords.join(' ');
  if (hit.field.options?.length) {
    const option = optionOf(hit.field, value);
    if (option === undefined) return { reason: `"${value}" isn't a value of ${hit.field.name}` };
    value = option;
  } else if (valueWords.length > 1) {
    // no list of values to check against (e.g. the priority list couldn't be read): one plain word only (review I1)
    return { reason: `Rulebook can't check "${value}" against the values of ${hit.field.name}, so it reads only a one-word value` };
  }
  return { cond: { fieldId: hit.field.id, fieldName: hit.field.name, op: '=', value }, span: { start: hit.start, end: hit.end } };
}

function transitionKey(w: string): string {
  return SYNONYMS[w] ?? w;
}

function wordMatches(token: string, tw: string): boolean {
  const a = transitionKey(token);
  const b = transitionKey(tw);
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 4 && long.startsWith(short);
}

function findTransition(
  phraseText: string,
  transitions: TransitionCatalog,
): { t?: TransitionCatalog[number]; leftover?: string[]; reason?: string } {
  let toks = words(phraseText);
  if (['the', 'a', 'an'].includes(toks[0])) toks = toks.slice(1);
  if (!toks.length) return { reason: 'nothing follows "before", so the step this applies to is unclear' };
  const full = transitions.filter((t) => {
    const tw = words(t.name);
    return tw.length > 1 && tw.every((w, i) => toks[i] === w);
  });
  if (full.length === 1) return { t: full[0], leftover: toks.slice(words(full[0].name).length) };
  const hits = transitions.filter((t) => words(t.name).some((tw) => wordMatches(toks[0], tw)));
  if (hits.length === 1) return { t: hits[0], leftover: toks.slice(1) };
  if (hits.length === 0) return { reason: `no transition matching "before ${toks[0]}"` };
  return { reason: `"before ${toks[0]}" matches more than one transition (${hits.map((h) => h.name).join(', ')})` };
}

export function parseSentence(
  s: Sentence,
  fields: FieldCatalog,
  transitions: TransitionCatalog,
  opts: ParseOptions = {},
): ParseResult {
  const raw = s.text.replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
  const human = (needsHuman: string): ParseResult => ({ needsHuman });

  if (JUDGMENT.test(raw)) return human('relies on judgment ("use judgment", "where appropriate" or similar), which cannot be checked automatically');
  if (NEGATION.test(raw)) return human('contains a negation ("not", "never", "without" or similar), which cannot be checked automatically');
  if (HEDGE.test(raw)) return human('is phrased as a suggestion ("may", "should", "usually" or similar), not a firm requirement');
  if (EXCEPTION_WORDS.test(raw)) return human('has an exception that is not a simple "unless <field> is <value>"');

  const named = raw.match(
    /\b(?:where|when|if)\s+(?:the\s+)?([A-Za-z][A-Za-z ]*?)\s+(?:is|are)\s+(?:over|above|more than|greater than|exceeding|at least|under|below|less than)\b/i,
  );
  if (named && !fields.some((f) => lc(f.name) === lc(named[1]))) {
    return human(`no field named "${named[1].trim()}" in this project`);
  }

  // 1. Thresholds: exactly one.
  const thresholds = findThresholds(raw);
  if (/\bor\b/i.test(maskSpans(raw, thresholds))) return human("multiple conditions joined by 'or'");
  if (thresholds.length > 1) return human('more than one amount threshold in one sentence');
  // No amount threshold: one option-field value may take its place (post-submit task B2); else, as before, not a rule.
  let optionCond: Condition | undefined;
  let th: Span;
  if (thresholds.length === 0) {
    const firstUnless = raw.search(/\bunless\b/i);
    const found = findOptionCondition(firstUnless >= 0 ? raw.slice(0, firstUnless) : raw, fields);
    if (!found) return human(NO_CONDITION_REASON);
    if ('reason' in found) return human(found.reason);
    optionCond = found.cond;
    th = found.span;
  } else th = thresholds[0];

  // 2. Unless clause: at most one, simple, last.
  const unlessAt = [...raw.matchAll(/\bunless\b/gi)].map((m) => m.index!);
  if (unlessAt.length > 1) return human('more than one "unless" in one sentence');
  const unlessStart = unlessAt.length ? unlessAt[0] : raw.length;
  if (th.start >= unlessStart) return human(`the ${optionCond ? 'field value' : 'amount threshold'} sits inside the "unless" part`);
  const head = raw.slice(0, unlessStart);
  const spans: Span[] = [th];
  let exception: Condition | undefined;
  if (unlessAt.length) {
    const ex = parseException(raw.slice(unlessStart + 'unless'.length), fields);
    if (!ex.cond) return human(ex.reason!);
    exception = ex.cond;
    spans.push({ start: unlessStart, end: raw.length });
  }

  // 3. Approval clause: exactly one, "need(s)/require(s) [N|two|both] <Group> approval(s)".
  const maskedHead = maskSpans(head, [th]);
  const approvals = [...maskedHead.matchAll(/\b(?:needs?|requires?)\s+(.+?)\s+approvals?\b(?:\s+from\s+(\w+)\s+approvers?\b)?/gi)];
  if (approvals.length === 0) return human('no "needs/requires <group> approval" found');
  if (approvals.length > 1) return human('more than one approval requirement in one sentence');
  const am = approvals[0];
  spans.push({ start: am.index!, end: am.index! + am[0].length });
  let phrase = words(am[1]);
  let minCount: number | undefined;
  if (phrase.length > 1 && (/^\d+$/.test(phrase[0]) || Object.hasOwn(NUMBER_WORDS, phrase[0]))) {
    minCount = parseCount(phrase[0]);
    if (minCount === undefined) return human(`approver count "${phrase[0]}" is outside 1 to 5`);
    phrase = phrase.slice(1);
  }
  if (am[2] !== undefined) {
    const c2 = parseCount(am[2]);
    if (c2 === undefined) return human(`could not read the approver count "${am[2]}"`);
    if (minCount !== undefined && minCount !== c2) return human('two different approver counts in one sentence');
    minCount = c2;
  }
  if (['the', 'a', 'an'].includes(phrase[0])) phrase = phrase.slice(1);
  // Group names compare word by word, so "Finance (EU)" matches the sentence's "Finance (EU)".
  const groupText = phrase.join(' ');
  const groupHits = (opts.groups ?? []).filter((g) => words(g).join(' ') === groupText);
  if (groupHits.length > 1) return human(`"${am[1].trim()}" matches more than one group (${groupHits.join(', ')})`);
  const group = groupHits[0];
  if (!group) return human(`no group named "${am[1].trim()}" in Jira`);

  // 4. Optional single "before <transition>", running to the next recognised piece.
  const maskedForBefore = maskSpans(head, spans);
  const befores = [...maskedForBefore.matchAll(/\bbefore\b/gi)];
  if (befores.length > 1) return human('more than one "before" in one sentence');
  let transition: TransitionCatalog[number] | undefined;
  if (befores.length === 1) {
    const bStart = befores[0].index!;
    const next = spans.filter((sp) => sp.start > bStart).map((sp) => sp.start);
    const bEnd = next.length ? Math.min(...next) : head.length;
    const tr = findTransition(head.slice(bStart + 'before'.length, bEnd), transitions);
    if (!tr.t) return human(tr.reason!);
    const extra = (tr.leftover ?? []).filter((w) => !FILLER.has(w));
    if (extra.length) return human(`unrecognized words after "before": ${quoteList(extra)}`);
    transition = tr.t;
    spans.push({ start: bStart, end: bEnd });
  }
  if (!transition) return human(NO_TRANSITION_REASON);

  if (optionCond) return optionRule(s, raw, spans, th, am.index!, optionCond, exception, transition, group, minCount, opts);

  // 5. Leftovers: subject noun phrase before the first piece, filler only anywhere else.
  spans.sort((a, b) => a.start - b.start);
  const subjectText = raw.slice(0, spans[0].start);
  let cursor = spans[0].start;
  const stray: string[] = [];
  for (const sp of spans) {
    if (sp.start < cursor) return human('pieces of the sentence overlap in a way that is not understood');
    stray.push(...words(raw.slice(cursor, sp.start)).filter((w) => !FILLER.has(w)));
    cursor = sp.end;
  }
  stray.push(...words(raw.slice(cursor)).filter((w) => !FILLER.has(w)));
  if (stray.length) return human(`unrecognized words: ${quoteList(stray)}`);
  const subject = words(subjectText).filter((w) => !FILLER.has(w));

  // 6. Field: a number field whose whole-word name appears in the subject, else "Amount" for request-like subjects.
  const numbers = fields.filter((f) => f.type === 'number');
  const subjectLc = subject.join(' ');
  const inSubject = numbers.filter((f) => new RegExp(`\\b${escapeRe(words(f.name).join(' '))}s?\\b`, 'i').test(subjectLc));
  let field: FieldCatalog[number] | undefined;
  if (inSubject.length > 1) return human(`more than one number field is named (${inSubject.map((f) => f.name).join(', ')})`);
  if (inSubject.length === 1) field = inSubject[0];
  else if (subject.some((w) => REQUEST_NOUNS.has(w.replace(/s$/, '')))) {
    field = numbers.find((f) => lc(f.name) === 'amount');
    if (!field) return human('no field named "Amount" in this project');
  } else {
    return human(`no field named "${subject.join(' ') || 'amount'}" in this project`);
  }

  // 7. Subject whitelist: request nouns, the chosen field's own name, generic tokens. Any scope-narrowing modifier -> human.
  const allowed = new Set([...SUBJECT_GENERIC, ...words(field.name)]);
  const modifiers = subject.filter((w) => !allowed.has(w) && !allowed.has(w.replace(/s$/, '')) && !REQUEST_NOUNS.has(w.replace(/s$/, '')));
  if (modifiers.length) return human(`the subject narrows the rule with words that are not understood: ${quoteList(modifiers)}`);

  return {
    rule: {
      sentenceIds: [s.id],
      scope: { projectKey: opts.projectKey ?? '', transitionId: transition.id, transitionName: transition.name, toStatusId: transition.toStatusId },
      conditions: [{ fieldId: field.id, fieldName: field.name, op: thresholds[0].op, value: thresholds[0].value }],
      exceptions: exception ? [exception] : [],
      requirement: { type: 'approval', group, minCount: minCount ?? 1, timing: 'before_transition' },
    },
  };
}

/**
 * Steps 5 to 7 for a rule on an option-field value: the subject is every word before the approval clause outside the
 * recognised pieces ("Work items" before "with High priority", "requests" after "High priority"); it must name work
 * (work item, issue, ticket, request or a request noun) with nothing narrowing it. Filler only after the approval clause.
 */
function optionRule(
  s: Sentence, raw: string, spans: Span[], condSpan: Span, approvalStart: number, cond: Condition, exception: Condition | undefined,
  transition: TransitionCatalog[number], group: string, minCount: number | undefined, opts: ParseOptions,
): ParseResult {
  const human = (needsHuman: string): ParseResult => ({ needsHuman });
  // The condition comes first, then the approval clause, with nothing but the subject between them (review M2).
  if (condSpan.end > approvalStart) return human(`the field value (${cond.fieldName}) must come before "require" or "need"`);
  if (raw.slice(condSpan.end, approvalStart).includes(',')) {
    return human(`a comma between the field value (${cond.fieldName}) and "require" or "need" is not understood`);
  }
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const subject: string[] = [];
  const stray: string[] = [];
  let cursor = 0;
  for (const sp of sorted) {
    if (sp.start < cursor) return human('pieces of the sentence overlap in a way that is not understood');
    const seg = words(raw.slice(cursor, sp.start)).filter((w) => !FILLER.has(w));
    (sp.start <= approvalStart ? subject : stray).push(...seg);
    cursor = sp.end;
  }
  stray.push(...words(raw.slice(cursor)).filter((w) => !FILLER.has(w)));
  if (stray.length) return human(`unrecognized words: ${quoteList(stray)}`);
  const noun = (w: string) => WORK_NOUNS.has(w.replace(/s$/, '')) || REQUEST_NOUNS.has(w.replace(/s$/, '')) || w === 'requests' || w === 'claims';
  const modifiers = subject.filter((w) => !SUBJECT_GENERIC.has(w) && !noun(w));
  if (modifiers.length) return human(`the subject narrows the rule with words that are not understood: ${quoteList(modifiers)}`);
  if (!subject.some(noun)) return human('no subject (such as "Work items" or "Refunds") names what the rule applies to');
  return {
    rule: {
      sentenceIds: [s.id],
      scope: { projectKey: opts.projectKey ?? '', transitionId: transition.id, transitionName: transition.name, toStatusId: transition.toStatusId },
      conditions: [cond],
      exceptions: exception ? [exception] : [],
      requirement: { type: 'approval', group, minCount: minCount ?? 1, timing: 'before_transition' },
    },
  };
}
