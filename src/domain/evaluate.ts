import type { Condition, Evidence, Rule } from './rules';

export type EvalResult = { result: 'pass' | 'block' | 'not_applicable' | 'indeterminate'; reason: string; missing?: string };

/*
 * Plain wording for conditions, shared by the validator refusal and the evaluator reasons.
 * - Number comparisons read as a noun phrase: "amounts over $500", "refund amounts at least $5,000", "days open under 3".
 *   An amount field (its name contains "amount") is formatted as dollars.
 * - Everything else reads as a clause: "Customer plan is Enterprise", "Region is one of EU, UK".
 */
const NUMERIC_TEXT: Partial<Record<Condition['op'], string>> = { '>': 'over', '>=': 'at least', '<': 'under', '<=': 'at most' };
const CLAUSE_TEXT: Record<Condition['op'], string> = {
  '>': 'is over',
  '>=': 'is at least',
  '<': 'is under',
  '<=': 'is at most',
  '=': 'is',
  '!=': 'is not',
  in: 'is one of',
};
/** Last words that are countable nouns, so the phrase can be plural ("amounts over $500"). */
const PLURAL_NOUNS = new Set(['amount', 'total', 'cost', 'value', 'price', 'fee', 'payment', 'refund', 'invoice', 'expense', 'claim', 'request']);

const isAmountField = (name: string) => /\bamount\b/i.test(name);

// One formatter for every call: toLocaleString builds a new Intl formatter each time, which is slow in hot loops.
const NUMBER_FORMAT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

function formatNumber(n: number, money: boolean): string {
  const text = NUMBER_FORMAT.format(n);
  return money ? `$${text}` : text;
}

function formatValue(c: Condition): string {
  const one = (v: unknown) => (typeof v === 'number' ? formatNumber(v, isAmountField(c.fieldName)) : String(v));
  return Array.isArray(c.value) ? c.value.map(one).join(', ') : one(c.value);
}

/** "Refund amount" -> "refund amounts"; acronyms and mixed-case words keep their case ("SLA hours"). */
function nounPhrase(fieldName: string): string {
  const words = fieldName.trim().split(/\s+/).map((w) => (/^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : w));
  const last = words[words.length - 1] ?? '';
  if (PLURAL_NOUNS.has(last.toLowerCase())) words[words.length - 1] = `${last}s`;
  return words.join(' ');
}

/** A condition as a clause: "Customer plan is Enterprise", "Amount is over $500". */
function describe(c: Condition): string {
  return `${c.fieldName} ${CLAUSE_TEXT[c.op]} ${formatValue(c)}`;
}

/**
 * The rule's conditions as the object of "for": "amounts over $500", "amounts over $500 where Customer plan is
 * Enterprise", "requests where Customer plan is Enterprise"; '' when the rule has no conditions.
 */
export function describeConditions(rule: Pick<Rule, 'conditions'>): string {
  const numeric: string[] = [];
  const clauses: string[] = [];
  for (const c of rule.conditions) {
    const word = NUMERIC_TEXT[c.op];
    if (word && typeof c.value === 'number') numeric.push(`${nounPhrase(c.fieldName)} ${word} ${formatValue(c)}`);
    else clauses.push(describe(c));
  }
  const where = clauses.length ? ` where ${clauses.join(' and ')}` : '';
  if (numeric.length) return `${numeric.join(' and ')}${where}`;
  return clauses.length ? `requests${where}` : '';
}

function scalarEq(a: unknown, b: unknown): boolean {
  if (typeof b === 'number' || typeof a === 'number') {
    const na = toNumber(a);
    const nb = toNumber(b);
    return na !== undefined && nb !== undefined && na === nb;
  }
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

function toNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/** Jira option/user/object values to scalars: {value} -> value, {name} -> name, {accountId} -> accountId. */
function toScalar(v: unknown): unknown {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if (o.value !== undefined) return o.value;
    if (o.name !== undefined) return o.name;
    if (o.accountId !== undefined) return o.accountId;
  }
  return v;
}

/** Normalized values of a field; empty array when missing or empty. */
function valuesOf(fields: Record<string, unknown>, fieldId: string): unknown[] {
  const raw = fields[fieldId];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map(toScalar).filter((v) => v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === ''));
}

/** Condition outcome for a field that has values. */
function matchesValues(c: Condition, vals: unknown[]): boolean {
  switch (c.op) {
    case 'in': {
      const set = Array.isArray(c.value) ? c.value : [String(c.value)];
      return vals.some((v) => set.some((s) => scalarEq(v, s)));
    }
    case '=':
      return vals.some((v) => scalarEq(v, c.value));
    case '!=':
      return !vals.some((v) => scalarEq(v, c.value));
    default: {
      if (Array.isArray(c.value)) return false;
      const target = toNumber(c.value);
      if (target === undefined) return false;
      return vals.some((v) => {
        const n = toNumber(v);
        if (n === undefined) return false;
        return c.op === '>' ? n > target : c.op === '>=' ? n >= target : c.op === '<' ? n < target : n <= target;
      });
    }
  }
}

const NUMERIC = ['>', '>=', '<', '<='];

/** Why a condition cannot be evaluated against the evidence, if so. */
function indeterminate(c: Condition, fields: Record<string, unknown>): EvalResult | undefined {
  const vals = valuesOf(fields, c.fieldId);
  if (vals.length === 0) {
    return { result: 'indeterminate', reason: `${c.fieldName} is empty`, missing: c.fieldName };
  }
  if (NUMERIC.includes(c.op) && !vals.some((v) => toNumber(v) !== undefined)) {
    return { result: 'indeterminate', reason: `${c.fieldName} is not a number`, missing: c.fieldName };
  }
  return undefined;
}

/** Exceptions: a missing or unusable field simply does not exempt. */
function exceptionMatches(c: Condition, fields: Record<string, unknown>): boolean {
  const vals = valuesOf(fields, c.fieldId);
  return vals.length > 0 && matchesValues(c, vals);
}

export function evaluateRule(rule: Rule, ev: Evidence): EvalResult {
  // Pass 1: a condition with usable values that is definitely unmet makes the rule inapplicable.
  const unmet = rule.conditions.find(
    (c) => !indeterminate(c, ev.fields) && !matchesValues(c, valuesOf(ev.fields, c.fieldId)),
  );
  if (unmet) {
    return {
      result: 'not_applicable',
      reason: `The rule does not apply because the condition "${describe(unmet)}" is not met.`,
    };
  }
  // Pass 2: otherwise an unusable condition field means we cannot tell.
  for (const c of rule.conditions) {
    const unknown = indeterminate(c, ev.fields);
    if (unknown) return unknown;
  }
  const exempt = rule.exceptions.find((c) => exceptionMatches(c, ev.fields));
  if (exempt) {
    return {
      result: 'not_applicable',
      reason: `The rule does not apply because of the exception "${describe(exempt)}".`,
    };
  }

  const { group, minCount } = rule.requirement;
  const cond = describeConditions(rule);
  const lead = cond ? `For ${cond}, ` : 'This rule always applies: ';
  const at = Date.parse(ev.transitionAt);
  const wanted = group.toLowerCase();
  // Per approver, only the latest decision at or before the transition counts.
  const latest = new Map<string, { t: number; a: Evidence['approvals'][number] }>();
  for (const a of ev.approvals) {
    const t = Date.parse(a.at);
    if (!Number.isFinite(t) || !Number.isFinite(at) || t > at) continue;
    const cur = latest.get(a.accountId);
    if (!cur || t >= cur.t) latest.set(a.accountId, { t, a });
  }
  const counted = new Set<string>();
  for (const { a } of latest.values()) {
    if (a.decision !== 'approved') continue;
    if (a.accountId === ev.requesterAccountId) continue;
    if (!a.groups.some((g) => g.toLowerCase() === wanted)) continue;
    counted.add(a.accountId);
  }
  const need = `${minCount} ${group} approval${minCount > 1 ? 's' : ''} before ${rule.scope.transitionName}`;
  if (counted.size >= minCount) {
    return { result: 'pass', reason: `${lead}${need} is required, and it was given.` };
  }
  return {
    result: 'block',
    reason: `${lead}${need} is required, but only ${counted.size} valid approval${counted.size === 1 ? ' was' : 's were'} found.`,
    missing: `No ${group} approval before ${rule.scope.transitionName}` + (minCount > 1 ? ` (${minCount - counted.size} more needed)` : ''),
  };
}
