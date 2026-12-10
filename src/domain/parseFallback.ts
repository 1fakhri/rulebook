import type { Condition, Rule } from './rules';
import type { Sentence } from './sentences';

/** `options`: the field's allowed values, when the catalog knows them (a condition value may be one of them). */
export type FieldCatalog = { id: string; name: string; type: 'number' | 'option' | 'text'; options?: string[] }[];
export type TransitionCatalog = { id: string; name: string; toStatusId: string }[];
export type ParsedRule = Omit<Rule, 'id' | 'policyId' | 'version' | 'status'>;
export type ParseResult = { rule?: ParsedRule; needsHuman?: string };
export type ParseOptions = { groups?: string[]; projectKey?: string };
/** The reason when a sentence names no step ("before <transition>"); Try your own then adds the picked transition. */
export const NO_TRANSITION_REASON = 'no "before <transition>" found, so the step this applies to is unclear';

/*
 * STRICT WHITELIST TEMPLATE. A sentence becomes a rule only when, after removing the recognised pieces
 * (one threshold, one approval clause, one "before <transition>", one simple "unless" exception), nothing
 * but a short subject noun phrase and allowed filler remains. Everything else fails closed to needsHuman.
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
  return { cond: { fieldId: field.id, fieldName: field.name, op: '=', value } };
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
  if (thresholds.length === 0) return human('no amount threshold (e.g. "over $500") found');
  if (thresholds.length > 1) return human('more than one amount threshold in one sentence');
  const th = thresholds[0];

  // 2. Unless clause: at most one, simple, last.
  const unlessAt = [...raw.matchAll(/\bunless\b/gi)].map((m) => m.index!);
  if (unlessAt.length > 1) return human('more than one "unless" in one sentence');
  const unlessStart = unlessAt.length ? unlessAt[0] : raw.length;
  if (th.start >= unlessStart) return human('the amount threshold sits inside the "unless" part');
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
  // Group names compare word by word, so "Finance (sample)" matches the sentence's "Finance (sample)".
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
      conditions: [{ fieldId: field.id, fieldName: field.name, op: th.op, value: th.value }],
      exceptions: exception ? [exception] : [],
      requirement: { type: 'approval', group, minCount: minCount ?? 1, timing: 'before_transition' },
    },
  };
}
