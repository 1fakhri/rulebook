import type { Sentence } from './sentences';

/**
 * "Needs a human" items (security gate 2 re-check 2, H1 reason channel). A reason is a server-side code; the stored and
 * displayed text is always the server's own copy below, never text from the agent (or any other writer). An item reads
 * `"<page sentence>": <copy>.`, or `<copy>.` when it cites no sentence.
 */
export const NEEDS_HUMAN_REASONS = {
  judgment: "Relies on someone's judgment",
  or: "Joins requirements with 'or'",
  no_field: 'No matching Jira field',
  no_group: 'No matching approval group',
  no_transition: 'No matching workflow step',
  soft: 'Soft wording (should, may)',
  not_requirement: 'Not a requirement',
  value_not_in_sentence: "A value isn't written in the sentence",
  other: 'Needs a person to write this rule',
} as const;
export type ReasonCode = keyof typeof NEEDS_HUMAN_REASONS;
export const REASON_CODES = Object.keys(NEEDS_HUMAN_REASONS) as ReasonCode[];
export const isReasonCode = (v: unknown): v is ReasonCode => typeof v === 'string' && Object.prototype.hasOwnProperty.call(NEEDS_HUMAN_REASONS, v);

/** A sentence as quoted in Rulebook's own text: at most 300 characters. */
export const quote = (s: string) => `"${s.length > 300 ? `${s.slice(0, 297)}...` : s}"`;
const headOf = (s: Pick<Sentence, 'text'>) => quote(s.text.trim().replace(/[.!?]+$/, ''));

/** THE stored and displayed form of one item. */
export function needsHumanItem(sentence: Pick<Sentence, 'text'> | null | undefined, code: ReasonCode): string {
  const copy = `${NEEDS_HUMAN_REASONS[code]}.`;
  return sentence ? `${headOf(sentence)}: ${copy}` : copy;
}

/** The code for one of Rulebook's own parser reasons (the strict sentence parser, the preview's re-parse). */
export function codeForParserReason(reason: string): ReasonCode {
  const r = reason.toLowerCase();
  if (/judgment/.test(r)) return 'judgment';
  if (/suggestion|"may"|"should"|"usually"/.test(r)) return 'soft';
  if (/'or'|joined by "or"/.test(r)) return 'or';
  if (/no "needs\/requires|no amount threshold|not a firm requirement/.test(r)) return 'not_requirement';
  if (/no field|number field|field named/.test(r)) return 'no_field';
  if (/group/.test(r)) return 'no_group';
  if (/transition|workflow|\bstep\b|"before"/.test(r)) return 'no_transition';
  if (/value not in the sentence|value isn't written/.test(r)) return 'value_not_in_sentence';
  return 'other';
}

/** The code for the builder's problems with a candidate (by the input each problem is about). */
export function codeForProblems(problems: { path: string; message: string }[]): ReasonCode {
  const p = problems[0];
  if (!p) return 'other';
  if (/\.value$/.test(p.path)) return 'value_not_in_sentence';
  if (/\.fieldId$/.test(p.path)) return 'no_field';
  if (p.path === 'requirement.group') return 'no_group';
  if (p.path === 'scope.transitionId') return 'no_transition';
  return 'other';
}

/**
 * Stored items as they may be shown (map on read). An item is shown as stored only when it is exactly Rulebook's own
 * form: a quoted sentence of this version (or none) and one of the copies. Anything else, including free text stored
 * before this change, is shown as the `other` copy, after its sentence when its quote is a sentence of this version.
 */
export function shownNeedsHuman(stored: unknown, sentences: Pick<Sentence, 'text'>[]): string[] {
  if (!Array.isArray(stored)) return [];
  const copies = new Set(REASON_CODES.map((c) => `${NEEDS_HUMAN_REASONS[c]}.`));
  const heads = sentences.flatMap((s) => [`${headOf(s)}: `, `${quote(s.text)}: `].map((p, i) => ({ p, s, own: i === 0 })));
  return stored.map((item) => {
    if (typeof item !== 'string') return needsHumanItem(null, 'other');
    const hit = heads.find((h) => item.startsWith(h.p));
    if (!hit) return copies.has(item) ? item : needsHumanItem(null, 'other');
    const rest = item.slice(hit.p.length);
    return hit.own && copies.has(rest) ? item : needsHumanItem(hit.s, copies.has(rest) ? codeOfCopy(rest) : 'other');
  });
}

const codeOfCopy = (copy: string): ReasonCode => REASON_CODES.find((c) => `${NEEDS_HUMAN_REASONS[c]}.` === copy) ?? 'other';

/**
 * Which code wins when two items cite the same sentence: the more specific first. The builder's catalog findings
 * (a value, a field, a group, a step) come before the readings of the wording, and `other` comes last. A fixed order, so
 * the result never depends on which writer's item came first.
 */
export const CODE_SPECIFICITY: ReasonCode[] = [
  'value_not_in_sentence', 'no_field', 'no_group', 'no_transition', 'or', 'judgment', 'soft', 'not_requirement', 'other',
];

/**
 * Items as stored (Task 16d, the selection channel): sorted by the cited sentence's place on the page, at most one per
 * sentence (the more specific code, CODE_SPECIFICITY), then at most one item that cites no sentence. Items are read back
 * from their stored form (needsHumanItem): the longest quoted sentence that is followed by exactly one of the copies.
 * Anything else counts as the sentence-less `other` item.
 */
export function orderNeedsHuman(items: string[], sentences: Pick<Sentence, 'text'>[]): string[] {
  const copies = new Map<string, ReasonCode>(REASON_CODES.map((c) => [`${NEEDS_HUMAN_REASONS[c]}.`, c]));
  const heads = sentences.map((s, i) => ({ p: `${headOf(s)}: `, s, i })).sort((a, b) => b.p.length - a.p.length || a.i - b.i);
  const rank = (c: ReasonCode) => CODE_SPECIFICITY.indexOf(c);
  const best = new Map<number, { s: Pick<Sentence, 'text'>; code: ReasonCode }>();
  let loose: ReasonCode | null = null;
  for (const item of items) {
    let hit: { s: Pick<Sentence, 'text'>; i: number; code: ReasonCode } | undefined;
    for (const h of heads) {
      const code = item.startsWith(h.p) ? copies.get(item.slice(h.p.length)) : undefined;
      if (code) {
        // the same text may be on the page twice: its first place
        const i = sentences.findIndex((x) => headOf(x) === headOf(h.s));
        hit = { s: h.s, i, code };
        break;
      }
    }
    if (!hit) {
      const code = copies.get(item) ?? 'other';
      if (loose === null || rank(code) < rank(loose)) loose = code;
      continue;
    }
    const prev = best.get(hit.i);
    if (!prev || rank(hit.code) < rank(prev.code)) best.set(hit.i, { s: hit.s, code: hit.code });
  }
  const out = [...best.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => needsHumanItem(v.s, v.code));
  return loose === null ? out : [...out, needsHumanItem(null, loose)];
}

// ---------------------------------------------------------------------------------------------------------------
// Sentences that need no human (judge fix 3): built in, or not a requirement

/**
 * The status of a sentence that states the one rule Rulebook applies on every check: an approval by the requester
 * (the issue's reporter or creator) never counts (src/domain/evidence.ts drops it before any rule is read).
 */
export const ALWAYS_ENFORCED_SELF_APPROVAL = "Always enforced: Rulebook never counts the requester's own approval";
/** The status of a sentence that states no requirement (it describes the page, or what a request holds). */
export const NOT_A_REQUIREMENT = 'Not a requirement';

/** What a sentence with no rule is, when it isn't something a person must write a rule for. */
export type SentenceRole = 'built_in' | 'not_requirement';

const APPROVAL = /\bapprov(?:al|als|e|es|ed|er|ers|ing)\b|\bsign[- ]?offs?\b/;
const SELF = new RegExp(
  [
    "\\b(?:requesters?|requestors?|submitters?|reporters?|applicants?|claimants?)\\b(?!'s)",
    '\\b(?:person|people|employee|employees|user|users|someone|agent|individual|staff member|one)\\s+who\\s+(?:requested|raised|submitted|created|filed|opened|reported|logged|made|asked for)\\b',
    '\\b(?:their|his|her|your) own (?:request|refund|claim|expense|ticket|purchase|payment)s?\\b',
    "\\b(?:requester|requestor|submitter|reporter)'s own\\b",
    '\\bself[- ]?approv',
  ].join('|'),
);
/**
 * The negation of the approval counting. "not allowed", "prohibited" and the like only when they end the sentence
 * ("Self-approval is not allowed."), so "Requesters are not allowed to skip approval" (a real requirement) is not one.
 */
const NEGATED = new RegExp(
  [
    "\\b(?:does not|doesn't|do not|don't|will not|won't|shall not|must not|cannot|can't|can not|may not|is not|isn't|are not|aren't|never)\\s+(?:count|counts|be counted|valid|be valid|accepted|be accepted|qualify|approve|be approved|satisfy)\\b",
    '\\bnot (?:valid|counted|accepted)\\b',
    '\\b(?:is |are )?(?:not allowed|not permitted|invalid|disallowed|prohibited|forbidden)\\s*[.!]?\\s*$',
  ].join('|'),
);
/**
 * Anything that makes the sentence more than the built-in rule, tested on the sentence WITHOUT its negation phrase:
 * an exception or condition, a second requirement or obligation (must, shall, should, only, need, require), a contrast
 * (but), a list (and, or), a second clause (; or :), an amount or a count.
 */
const MORE = /\b(?:unless|except|other than|if|or|and|but|only|must|shall|should|requires?|required|needs?|before|after)\b|[$\d;:]/;

/**
 * Whether the sentence states exactly the rule Rulebook always applies, the requester's own approval never counting
 * (judge fix 3). Conservative: it must name an approval, the requester and a negation ("does not count", "cannot
 * approve"), and nothing more once that negation is taken out (no exception, condition, amount, second clause or
 * second requirement). Anything else is not built in, and stays with a human.
 */
export function statesSelfApproval(text: string): boolean {
  const t = text.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
  const neg = t.match(NEGATED);
  if (!neg || !APPROVAL.test(t) || !SELF.test(t)) return false;
  const rest = `${t.slice(0, neg.index)} ${t.slice(neg.index! + neg[0].length)}`;
  return !MORE.test(rest);
}

/** An item read back from its stored form: its sentence (null when it cites none) and its code. */
function readItem(item: string, sentences: Pick<Sentence, 'text'>[]): { s: Pick<Sentence, 'text'> | null; code: ReasonCode } {
  const copies = new Map<string, ReasonCode>(REASON_CODES.map((c) => [`${NEEDS_HUMAN_REASONS[c]}.`, c]));
  const heads = sentences.map((s) => ({ p: `${headOf(s)}: `, s })).sort((a, b) => b.p.length - a.p.length);
  for (const h of heads) {
    const code = item.startsWith(h.p) ? copies.get(item.slice(h.p.length)) : undefined;
    if (code) return { s: h.s, code };
  }
  return { s: null, code: copies.get(item) ?? 'other' };
}

/**
 * Shown items (shownNeedsHuman's output) split by what they really are (judge fix 3): an item whose sentence states the
 * built-in rule (statesSelfApproval) and an item coded not_requirement need no human, so they leave the list and their
 * sentences are returned instead. Every other item stays, in order.
 */
export function splitNeedsHuman(
  items: string[], sentences: Pick<Sentence, 'text'>[],
): { needsHuman: string[]; builtIn: string[]; notRequirement: string[] } {
  const out = { needsHuman: [] as string[], builtIn: [] as string[], notRequirement: [] as string[] };
  for (const item of items) {
    const { s, code } = readItem(item, sentences);
    if (s && statesSelfApproval(s.text)) out.builtIn.push(s.text);
    else if (code === 'not_requirement') {
      if (s) out.notRequirement.push(s.text);
    } else out.needsHuman.push(item);
  }
  return out;
}

/**
 * A sentence's role (judge fix 3), given the split items of its version: built in when it states the self-approval
 * rule; not a requirement when its item says so, or when it reads like no requirement at all (`requirementLike` false)
 * and no item says it needs a human. Undefined otherwise (a rule, a needs-a-human item, or not drafted yet).
 */
export function sentenceRole(
  text: string, split: { needsHuman: string[]; notRequirement: string[] }, requirementLike: boolean,
): SentenceRole | undefined {
  if (statesSelfApproval(text)) return 'built_in';
  if (split.needsHuman.some((item) => item.startsWith(`${headOf({ text })}: `))) return undefined;
  if (!requirementLike || split.notRequirement.some((t) => headOf({ text: t }) === headOf({ text }))) return 'not_requirement';
  return undefined;
}
