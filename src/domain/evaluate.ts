import type { Condition, Evidence, Rule } from './rules';

export type EvalResult = { result: 'pass' | 'block' | 'not_applicable'; reason: string; missing?: string };

const OP_TEXT: Record<Condition['op'], string> = {
  '>': 'is above',
  '>=': 'is at least',
  '<': 'is below',
  '<=': 'is at most',
  '=': 'is',
  '!=': 'is not',
  in: 'is one of',
};

function describe(c: Condition): string {
  const v = Array.isArray(c.value) ? c.value.join(', ') : String(c.value);
  return `${c.fieldName} ${OP_TEXT[c.op]} ${v}`;
}

function scalarEq(a: unknown, b: unknown): boolean {
  if (typeof b === 'number' || typeof a === 'number') {
    const na = Number(a);
    const nb = Number(b);
    return Number.isFinite(na) && Number.isFinite(nb) && na === nb;
  }
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

/** A missing or empty field never matches a condition (including '!='). */
function matches(c: Condition, fields: Record<string, unknown>): boolean {
  const raw = fields[c.fieldId];
  if (raw === undefined || raw === null || raw === '') return false;
  const vals: unknown[] = Array.isArray(raw) ? raw : [raw];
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
      const target = Number(c.value);
      if (!Number.isFinite(target)) return false;
      return vals.some((v) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return false;
        return c.op === '>' ? n > target : c.op === '>=' ? n >= target : c.op === '<' ? n < target : n <= target;
      });
    }
  }
}

export function evaluateRule(rule: Rule, ev: Evidence): EvalResult {
  const unmet = rule.conditions.find((c) => !matches(c, ev.fields));
  if (unmet) {
    return {
      result: 'not_applicable',
      reason: `The rule does not apply because the condition "${describe(unmet)}" is not met.`,
    };
  }
  const exempt = rule.exceptions.find((c) => matches(c, ev.fields));
  if (exempt) {
    return {
      result: 'not_applicable',
      reason: `The rule does not apply because of the exception "${describe(exempt)}".`,
    };
  }

  const { group, minCount } = rule.requirement;
  const cond = rule.conditions.length ? rule.conditions.map(describe).join(' and ') : 'this rule always applies';
  const at = Date.parse(ev.transitionAt);
  const wanted = group.toLowerCase();
  const counted = new Set<string>();
  for (const a of ev.approvals) {
    if (a.decision !== 'approved') continue;
    if (a.accountId === ev.requesterAccountId) continue;
    if (!a.groups.some((g) => g.toLowerCase() === wanted)) continue;
    const t = Date.parse(a.at);
    if (!Number.isFinite(t) || !Number.isFinite(at) || t > at) continue;
    counted.add(a.accountId);
  }
  const need = `${minCount} ${group} approval${minCount > 1 ? 's' : ''} before ${rule.scope.transitionName}`;
  if (counted.size >= minCount) {
    return { result: 'pass', reason: `${cond}, so ${need} is required, and it was given.` };
  }
  return {
    result: 'block',
    reason: `${cond}, so ${need} is required, but only ${counted.size} valid approval${counted.size === 1 ? ' was' : 's were'} found.`,
    missing: `No ${group} approval before ${rule.scope.transitionName}` + (minCount > 1 ? ` (${minCount - counted.size} more needed)` : ''),
  };
}
