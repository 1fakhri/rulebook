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
