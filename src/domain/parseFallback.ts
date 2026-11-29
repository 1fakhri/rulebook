import type { Condition, Rule } from './rules';
import type { Sentence } from './sentences';

export type FieldCatalog = { id: string; name: string; type: 'number' | 'option' | 'text' }[];
export type TransitionCatalog = { id: string; name: string }[];
export type ParsedRule = Omit<Rule, 'id' | 'policyId' | 'version' | 'status'>;
export type ParseResult = { rule?: ParsedRule; needsHuman?: string };
export type ParseOptions = { groups?: string[]; projectKey?: string };

const JUDGMENT =
  /\b(use (your )?judg(e)?ment|where appropriate|as appropriate|case[- ]by[- ]case|at (its|their|our|your) discretion|if needed|when necessary)\b/i;
const AMOUNT = '\\$\\s*(\\d{1,3}(?:,\\d{3})+|\\d+)(\\.\\d+)?';
const num = (m: RegExpMatchArray): number => Number(`${m[1].replace(/,/g, '')}${m[2] ?? ''}`);
const lc = (s: string): string => s.trim().toLowerCase();
const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'for', 'and']);

function findThreshold(text: string): { op: Condition['op']; value: number } | undefined {
  const rules: [RegExp, Condition['op']][] = [
    [new RegExp(`(?:at least|no less than)\\s+${AMOUNT}`, 'i'), '>='],
    [new RegExp(`${AMOUNT}\\s+or (?:more|higher|above)`, 'i'), '>='],
    [new RegExp(`(?:at most|no more than)\\s+${AMOUNT}`, 'i'), '<='],
    [new RegExp(`${AMOUNT}\\s+or (?:less|lower|below|under)`, 'i'), '<='],
    [new RegExp(`(?:over|above|more than|greater than|exceeding|exceeds|exceed)\\s+${AMOUNT}`, 'i'), '>'],
    [new RegExp(`(?:under|below|less than)\\s+${AMOUNT}`, 'i'), '<'],
  ];
  for (const [re, op] of rules) {
    const m = text.match(re);
    if (m) return { op, value: num(m) };
  }
  return undefined;
}

function pickNumberField(text: string, fields: FieldCatalog): FieldCatalog[number] | undefined {
  const numbers = fields.filter((f) => f.type === 'number');
  const named = numbers
    .map((f) => ({ f, at: text.toLowerCase().indexOf(lc(f.name)) }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at)[0];
  return named?.f ?? numbers.find((f) => lc(f.name) === 'amount');
}

function parseException(clause: string, fields: FieldCatalog): { cond?: Condition; reason?: string } {
  const c = clause.replace(/[.\s]+$/, '');
  const options = fields.filter((f) => f.type === 'option');
  const words = (s: string) =>
    lc(s)
      .split(/[^a-z0-9]+/)
      .filter((w) => w && !STOP.has(w));
  const clauseWords = new Set(words(c));
  // Field: every word of its name appears in the clause ("Customer plan" in "the customer is on an Enterprise plan").
  const field = options.find((f) => words(f.name).every((w) => clauseWords.has(w)));
  if (!field) return { reason: `no option field matches the exception "unless ${c}"` };
  const m = c.match(/\b(?:is|are|=)\s+(?:on\s+|in\s+)?(?:an?\s+|the\s+)?(.+)$/i);
  if (!m) return { reason: `could not read a value in the exception "unless ${c}"` };
  const fieldWords = new Set(words(field.name));
  const value = m[1]
    .split(/\s+/)
    .filter((w) => !fieldWords.has(lc(w)))
    .join(' ')
    .replace(/^["']|["']$/g, '')
    .trim();
  if (!value) return { reason: `could not read a value in the exception "unless ${c}"` };
  return { cond: { fieldId: field.id, fieldName: field.name, op: '=', value } };
}

function findTransition(main: string, transitions: TransitionCatalog): { t?: TransitionCatalog[number]; reason?: string } {
  const m = main.match(/\bbefore\s+(?:the\s+|a\s+|an\s+)?([a-z][a-z-]*(?:\s+[a-z][a-z-]*)?)/i);
  if (!m) return { reason: 'no "before <transition>" found, so the step this applies to is unclear' };
  const phrase = lc(m[1]);
  const first = phrase.split(' ')[0];
  const exact = transitions.filter((t) => phrase.includes(lc(t.name)));
  const hits =
    exact.length > 0
      ? exact
      : transitions.filter((t) =>
          lc(t.name)
            .split(/\s+/)
            .some((w) => !STOP.has(w) && w.length >= 3 && first.slice(0, 3) === w.slice(0, 3)),
        );
  if (hits.length === 1) return { t: hits[0] };
  if (hits.length === 0) return { reason: `no transition matching "before ${m[1]}"` };
  return { reason: `"before ${m[1]}" matches more than one transition (${hits.map((h) => h.name).join(', ')})` };
}

export function parseSentence(
  s: Sentence,
  fields: FieldCatalog,
  transitions: TransitionCatalog,
  opts: ParseOptions = {},
): ParseResult {
  const text = s.text;
  if (JUDGMENT.test(text)) {
    return { needsHuman: 'relies on judgment ("use judgment" or similar), which cannot be checked automatically' };
  }

  const [main, ...rest] = text.split(/\bunless\b/i);
  const unlessClause = rest.join(' unless ').trim();
  const cleaned = main.replace(/\bor (?:more|less|higher|lower|above|below|under|equal)\b/gi, '');
  if (/\bor\b/i.test(cleaned)) return { needsHuman: "multiple conditions joined by 'or'" };

  const approval = main.match(
    /\b(?:needs?|requires?|required)\s+(?:approval\s+from\s+)?(?:the\s+)?(.+?)(?:\s+approval|\s+from\s+|\s+before|\s+sign[- ]?off|[.,]|$)/i,
  );
  const threshold = findThreshold(main);
  if (!approval) return { needsHuman: 'no "needs/requires <group> approval" found' };
  if (!threshold) return { needsHuman: 'no amount threshold (e.g. "over $500") found' };

  const named = main.match(
    /\b(?:where|when|if)\s+(?:the\s+)?([A-Za-z][A-Za-z ]*?)\s+(?:is|are)\s+(?:over|above|more than|greater than|exceeding|at least|under|below|less than)\b/i,
  );
  if (named && !fields.some((f) => lc(f.name) === lc(named[1]))) {
    return { needsHuman: `no field named "${named[1].trim()}" in this project` };
  }
  const field = pickNumberField(main, fields);
  if (!field) return { needsHuman: 'no field named "Amount" (or any number field mentioned) in this project' };

  const groupText = approval[1].trim();
  const group = (opts.groups ?? []).find((g) => lc(g) === lc(groupText));
  if (!group) return { needsHuman: `no group named "${groupText}" in Jira` };

  const tr = findTransition(main, transitions);
  if (!tr.t) return { needsHuman: tr.reason };

  const exceptions: Condition[] = [];
  if (unlessClause) {
    const ex = parseException(unlessClause, fields);
    if (!ex.cond) return { needsHuman: ex.reason };
    exceptions.push(ex.cond);
  }

  const minCount = /\b(two|2)\s+(approvers?|approvals?)\b/i.test(text) ? 2 : 1;
  return {
    rule: {
      sentenceIds: [s.id],
      scope: { projectKey: opts.projectKey ?? '', transitionId: tr.t.id, transitionName: tr.t.name },
      conditions: [{ fieldId: field.id, fieldName: field.name, op: threshold.op, value: threshold.value }],
      exceptions,
      requirement: { type: 'approval', group, minCount, timing: 'before_transition' },
    },
  };
}
