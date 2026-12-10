import type { FieldCatalog, ParsedRule, TransitionCatalog } from '../domain/parseFallback';
import { RuleSchema, type Condition, type Rule } from '../domain/rules';
import { normalizeText, type Sentence } from '../domain/sentences';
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
 * `summary` is what a failed candidate stores as a needs-a-human item, shown to every page viewer. It names the page
 * sentence and the catalogs only, never a value from the candidate (security review H1: a drafted rule must not be a
 * way to store free text). `problems` keep the values, for the editor's inline errors to the person editing.
 */
export type Built =
  | { rule: Rule; problems?: undefined; summary?: undefined }
  | { rule?: undefined; problems: BuildProblem[]; summary: string };
export type BuildBase = { policyId: string; version: number; projectKey: string; id?: string };
/**
 * `valuesFromSentence` (the Rovo agent's drafts and the editor's edits; security gate 2 H1): every string condition
 * value must be one of the field's catalog options, or appear in a cited sentence (normalizeText, the needsHuman quote
 * check's normaliser); at most MAX_VALUE_CHARS code points each and MAX_IN_VALUES in a list. Otherwise the candidate
 * needs a human ("value not in the sentence"), and no value is stored.
 */
export type BuildOptions = { valuesFromSentence?: boolean };
export const MAX_VALUE_CHARS = 100;
export const MAX_IN_VALUES = 20;
export const VALUE_NOT_IN_SENTENCE = 'value not in the sentence';

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
export const quote = (s: string) => `"${s.length > 300 ? `${s.slice(0, 297)}...` : s}"`;

/** One candidate (a drafted or edited rule, untrusted) -> a full draft Rule, or its problems. */
export function buildRule(c: unknown, n: number, cat: Catalogs, base: BuildBase, opts: BuildOptions = {}): Built {
  const fail = (path: string, message: string, summary = message): Built => ({ problems: [{ path, message }], summary });
  if (!isObj(c)) return fail('rule', `Rule ${n} is not a rule object.`);
  const ids: unknown[] = Array.isArray(c.sentenceIds) ? c.sentenceIds : [];
  if (ids.length === 0) return fail('sentenceIds', `Rule ${n} doesn't cite a sentence from the page.`);
  if (!ids.every((id) => typeof id === 'string' && cat.sentences.has(id))) return fail('sentenceIds', UNKNOWN_SENTENCE_MESSAGE);
  const sentenceIds = [...new Set(ids as string[])];
  const cited = sentenceIds.map((id) => normalizeText(cat.sentences.get(id)!.text));
  /** Why a condition value can't be used (no value text in the message), or null. */
  const valueProblem = (value: unknown, field: Catalogs['fields'][number]): string | null => {
    if (Array.isArray(value) && value.length > MAX_IN_VALUES) return `a list has more than ${MAX_IN_VALUES} values`;
    const options = new Set((field.options ?? []).map(normalizeText));
    for (const v of Array.isArray(value) ? value : [value]) {
      if (typeof v !== 'string') continue; // numbers are the evaluator's own; anything else fails the schema
      if ([...v].length > MAX_VALUE_CHARS) return `a value is longer than ${MAX_VALUE_CHARS} characters`;
      const t = normalizeText(v);
      if (!t || !(options.has(t) || cited.some((s) => s.includes(t)))) return VALUE_NOT_IN_SENTENCE;
    }
    return null;
  };
  const label = quote(cat.sentences.get(sentenceIds[0])!.text);
  const problems: BuildProblem[] = [];
  const safe: string[] = [];
  const problem = (path: string, message: string, summary = message) => {
    problems.push({ path, message });
    safe.push(summary);
  };

  const scopeIn = isObj(c.scope) ? c.scope : {};
  const transitionId = text(scopeIn.transitionId ?? c.transitionId);
  const matches = cat.transitions.filter((t) => t.id === transitionId);
  const destinations = [...new Set(matches.map((t) => t.toStatusId))];
  if (!transitionId) problem('scope.transitionId', 'no transition was given');
  else if (matches.length === 0) {
    problem('scope.transitionId', `transition ${transitionId} isn't in project ${base.projectKey}'s workflow`, `the transition isn't in project ${base.projectKey}'s workflow`);
  }
  else if (destinations.length > 1) problem('scope.transitionId', `transition ${transitionId} leads to different statuses in different workflows`);
  const typeIn = text(scopeIn.issueTypeOrRequestType);
  const issueType = typeIn ? cat.issueTypes.find((t) => t.toLowerCase() === typeIn.toLowerCase()) : undefined;
  if (typeIn && !issueType) {
    problem(
      'scope.issueTypeOrRequestType', `${quote(typeIn)} isn't an issue type or request type of project ${base.projectKey}`,
      `the issue type isn't an issue type or request type of project ${base.projectKey}`,
    );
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
        problem(`${what}.${i}.fieldId`, `field ${fieldId || '(none)'} isn't one of this project's fields`, `a field isn't one of this project's fields`);
        return;
      }
      if (NUMERIC_OPS.includes(raw.op) && field.type !== 'number') {
        problem(`${what}.${i}.op`, `${field.name} is not a number field, so "${raw.op}" can't be used`);
        return;
      }
      if (opts.valuesFromSentence) {
        const bad = valueProblem(raw.value, field);
        if (bad) {
          problem(`${what}.${i}.value`, bad);
          return;
        }
      }
      out.push({ fieldId: field.id, fieldName: field.name, op: raw.op, value: raw.value } as Condition);
    });
    return out;
  };
  const conditions = conditionsOf(c.conditions, 'conditions');
  const exceptions = conditionsOf(c.exceptions, 'exceptions');

  const req = isObj(c.requirement) ? c.requirement : {};
  const groupIn = text(req.group);
  const group = cat.groups.find((g) => g.toLowerCase() === groupIn.toLowerCase());
  if (!group) problem('requirement.group', `group ${groupIn ? quote(groupIn) : '(none)'} isn't a Jira group`, "the group isn't a Jira group");
  const minCount = req.minCount === undefined ? 1 : Number(req.minCount);
  if (!Number.isInteger(minCount) || minCount < 1 || minCount > MAX_APPROVER_COUNT) {
    problem(
      'requirement.minCount', `approver count ${String(req.minCount).slice(0, 20)} is not between 1 and ${MAX_APPROVER_COUNT}`,
      `the approver count is not between 1 and ${MAX_APPROVER_COUNT}`,
    );
  }
  if (req.type !== undefined && req.type !== 'approval') problem('requirement', 'only approval requirements are supported');
  if (req.timing !== undefined && req.timing !== 'before_transition') problem('requirement', 'approvals must come before the transition');

  if (problems.length) return { problems, summary: `${label}: ${[...new Set(safe)].join('; ')}.` };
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
    return { problems: [{ path, message }], summary: `${label}: the drafted rule isn't valid.` };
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
