import { evaluateRule, type EvalResult } from './evaluate';
import { buildEvidence, type BuiltEvidence } from './evidence';
import type { FieldCatalog } from './parseFallback';
import type { Evidence, Rule } from './rules';
import { inTypeScope } from './scope';
import type { HistoryEntry, JiraIssue } from '../platform/jira';
import type { JsmApprovals } from '../platform/jsm';

/**
 * The as-of replay: "which of these real requests would the new rules have stopped, judged on the field values and
 * approvals AS THEY WERE at each request's governed transition, and which open requests would now need action?"
 *
 * Pure: the consumer (src/queue/replayConsumer.ts) reads Jira and hands each issue's data to `itemFromIssue`, then
 * runs `replayRules` over the items. evaluateRule is the only evaluator; buildEvidence is the validator's evidence path.
 *
 * Counting: a request is "stopped" when the rules block it or can't check it (indeterminate), because the validator
 * refuses both. blockedBefore/blockedAfter/newlyBlocked/newlyAllowed count past requests only; open requests count
 * in openAffected (stopped under the new rules, not under the old ones).
 */

export type Verdict = EvalResult['result'];

/** The brief's single-rule item: evidenceAtTransition null = not yet transitioned (open; current evidence decides). */
export type ReplayItem = { key: string; evidenceAtTransition: Evidence | null; currentEvidence: Evidence };
export type ReplayRow = { key: string; open: boolean; before: Verdict; after: Verdict; reason: string; ruleId?: string };
export type ReplaySummary = {
  total: number;
  blockedBefore: number;
  blockedAfter: number;
  newlyBlocked: string[];
  newlyAllowed: string[];
  openAffected: string[];
};
export type ReplayResult = ReplaySummary & { perItem: ReplayRow[] };

/** A request in a rule-set replay: the evidence each rule is judged on (null = that rule doesn't govern it). */
export type PolicyItem = { key: string; open: boolean; evidenceFor(rule: Rule): Evidence | null };

export const NO_RULE_REASON = 'No rule governs this request.';
export const stops = (v: Verdict): boolean => v === 'block' || v === 'indeterminate';

const RANK: Record<Verdict, number> = { block: 3, indeterminate: 2, pass: 1, not_applicable: 0 };

/** The rules' combined outcome for one request: the strongest single outcome (block > indeterminate > pass > n/a). */
export function evaluateRules(rules: Rule[], item: PolicyItem): { result: Verdict; reason: string; ruleId?: string } {
  let best: (EvalResult & { ruleId: string }) | null = null;
  for (const rule of rules) {
    const ev = item.evidenceFor(rule);
    if (!ev) continue;
    const res = evaluateRule(rule, ev);
    if (!best || RANK[res.result] > RANK[best.result]) best = { ...res, ruleId: rule.id };
  }
  return best ? { result: best.result, reason: best.reason, ruleId: best.ruleId } : { result: 'not_applicable', reason: NO_RULE_REASON };
}

/** Totals over rows (getReplay recomputes them over the rows the caller may see). */
export function summarize(rows: ReplayRow[]): ReplaySummary {
  const past = rows.filter((r) => !r.open);
  const open = rows.filter((r) => r.open);
  return {
    total: rows.length,
    blockedBefore: past.filter((r) => stops(r.before)).length,
    blockedAfter: past.filter((r) => stops(r.after)).length,
    newlyBlocked: past.filter((r) => stops(r.after) && !stops(r.before)).map((r) => r.key),
    newlyAllowed: past.filter((r) => stops(r.before) && !stops(r.after)).map((r) => r.key),
    openAffected: open.filter((r) => stops(r.after) && !stops(r.before)).map((r) => r.key),
  };
}

/** Old rule set vs new rule set over the same requests. The row's reason is the new rules' (THE ruleWords wording). */
export function replayRules(oldRules: Rule[], newRules: Rule[], items: PolicyItem[]): ReplayResult {
  const perItem = items.map((item): ReplayRow => {
    const before = evaluateRules(oldRules, item);
    const after = evaluateRules(newRules, item);
    return { key: item.key, open: item.open, before: before.result, after: after.result, reason: after.reason, ...(after.ruleId ? { ruleId: after.ruleId } : {}) };
  });
  return { ...summarize(perItem), perItem };
}

/** The brief's form: one old rule (or none) against one new rule. */
export function replay(oldRule: Rule | null, newRule: Rule, items: ReplayItem[]): ReplayResult {
  return replayRules(
    oldRule ? [oldRule] : [],
    [newRule],
    items.map((i) => ({ key: i.key, open: i.evidenceAtTransition === null, evidenceFor: () => i.evidenceAtTransition ?? i.currentEvidence })),
  );
}

// ---------------------------------------------------------------------------------------------------------------
// As-of field values

export type ChangeItem = { fieldId: string; from: string | null; fromString: string | null; to: string | null; toString: string | null };
/** One changelog entry (Jira's change history), time normalised to ISO. */
export type ChangeHistory = { at: string; accountId: string; displayName: string; items: ChangeItem[] };
export type FieldSpec = FieldCatalog[number];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The issue type, read as of the transition when a rule is limited to one (inTypeScope compares `issuetype.name`). */
export const ISSUE_TYPE_FIELD = 'issuetype';

/** A changelog string back to the shape Jira returns for the field (what evaluateRule and inTypeScope read). */
function valueFrom(fieldId: string, id: string | null, text: string | null, type: FieldSpec['type'] | undefined, current: unknown): unknown {
  if (text === null || text === undefined || text.trim() === '') return null;
  // The issue type changelog carries ids in from/to and names in fromString/toString.
  if (fieldId === ISSUE_TYPE_FIELD) return { name: text, ...(id ? { id } : {}) };
  const kind = type ?? (typeof current === 'number' ? 'number' : isObj(current) || Array.isArray(current) ? 'option' : 'text');
  if (kind === 'number') {
    const n = Number(text.replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : text;
  }
  if (kind === 'option') {
    if (Array.isArray(current)) {
      return text.replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean).map((value) => ({ value }));
    }
    return { value: text, ...(id ? { id } : {}) };
  }
  return text;
}

/**
 * Field values as they were at `at`: start from the current values and undo, newest first, every change made after
 * `at` to the given fields (all fields in the changelog when none are given). Returns only those fields; a field the
 * changelog shows was empty at `at` is null.
 */
export function reconstructAsOf(issue: JiraIssue, changelog: ChangeHistory[], at: string, fields?: Pick<FieldSpec, 'id' | 'type'>[]): Record<string, unknown> {
  const limit = Date.parse(at);
  const specs = fields ?? [...new Set(changelog.flatMap((h) => h.items.map((i) => i.fieldId)).filter((f) => f && f !== 'status'))].map((id) => ({ id, type: undefined }));
  const types = new Map(specs.map((s) => [s.id, s.type as FieldSpec['type'] | undefined]));
  const out: Record<string, unknown> = {};
  for (const s of specs) if (Object.prototype.hasOwnProperty.call(issue.fields, s.id)) out[s.id] = issue.fields[s.id];
  const after = changelog.filter((h) => Date.parse(h.at) > limit).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  for (const h of after) {
    for (const it of h.items) {
      if (!types.has(it.fieldId)) continue;
      out[it.fieldId] = valueFrom(it.fieldId, it.from, it.fromString, types.get(it.fieldId), issue.fields[it.fieldId]);
    }
  }
  return out;
}

/** Status changes of a changelog, oldest first, in the validator's HistoryEntry shape. */
export function statusHistory(changelog: ChangeHistory[]): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  for (const h of changelog) {
    for (const it of h.items) {
      if (it.fieldId !== 'status') continue;
      out.push({ to: it.to ?? '', toName: it.toString ?? '', at: h.at, accountId: h.accountId, displayName: h.displayName });
    }
  }
  return out.filter((h) => h.at !== '').sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Accounts whose groups the evidence needs: JSM approvers, else whoever moved the issue into "Approved". */
export function approverIdsOf(data: Pick<IssueData, 'changelog' | 'jsm'>): string[] {
  const ids = new Set<string>();
  if (data.jsm.present) {
    for (const a of data.jsm.entries) if (a.accountId) ids.add(a.accountId);
  } else {
    for (const h of statusHistory(data.changelog)) if (h.toName.trim().toLowerCase() === 'approved' && h.accountId) ids.add(h.accountId);
  }
  return [...ids];
}

// ---------------------------------------------------------------------------------------------------------------
// Items from Jira data

export type IssueData = {
  issue: JiraIssue;
  changelog: ChangeHistory[];
  jsm: JsmApprovals;
  /** The issue's status category is Done. */
  done: boolean;
};

export type ItemContext = {
  /** Every rule the replay evaluates (new rules first: the row details come from the first rule that governs it). */
  rules: Rule[];
  /** The fields the rules use, with their types (number, option, text). */
  fields: FieldSpec[];
  groupsByUser: Record<string, string[]>;
  /**
   * Past requests count when their row date is in the window: the Request date (a day from start's day to end's day)
   * when the issue has one, else when their governed transition FIRST happened in [start, end].
   */
  window: { start: string; end: string };
  /** Open requests are judged as if the transition happened now. */
  now: string;
  /** Open requests created before this are left out (ruling R1 as amended: the last 90 days). */
  openSince?: string;
  requestTypeFieldId?: string;
  /** A date field named "Request date": the row's date when the issue has it (R1), else the transition date. The row date decides the window. */
  requestDateFieldId?: string;
};

export type RowDetails = {
  /** YYYY-MM-DD */
  date: string;
  dateSource: 'request' | 'transition' | 'created' | 'now';
  transitionAt?: string;
  /** Value of the first number condition field, as judged. */
  amount?: number;
  amountField?: string;
  /** The other fields the rules use, as judged. */
  values: { field: string; value: string }[];
  /** Approvals Rulebook saw (late = given after the transition). */
  approvers: { name: string; at: string; decision: 'approved' | 'declined'; late?: boolean }[];
};

export type BuiltItem = PolicyItem & { details: RowDetails };

const NUMERIC = ['>', '>=', '<', '<='];

function display(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map(display).filter(Boolean).join(', ');
  if (isObj(v)) {
    for (const k of ['value', 'name', 'displayName', 'key', 'id']) if (typeof v[k] === 'string' || typeof v[k] === 'number') return String(v[k]);
    return '';
  }
  return String(v);
}

function toNumber(v: unknown): number | undefined {
  const x = isObj(v) ? v.value : v;
  if (typeof x === 'number') return Number.isFinite(x) ? x : undefined;
  if (typeof x === 'string' && x.trim() !== '') {
    const n = Number(x);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/** The fields the rules use (conditions and exceptions), typed from the catalog; unknown ids typed from the op. */
export function fieldsUsed(rules: Rule[], catalog: FieldSpec[]): FieldSpec[] {
  const out = new Map<string, FieldSpec>();
  for (const r of rules) {
    for (const c of [...r.conditions, ...r.exceptions]) {
      if (out.has(c.fieldId)) continue;
      const known = catalog.find((f) => f.id === c.fieldId);
      out.set(c.fieldId, known ?? { id: c.fieldId, name: c.fieldName, type: NUMERIC.includes(c.op) ? 'number' : 'option' });
    }
  }
  return [...out.values()];
}

/** Created at or after `since` (always true without `since`; an issue without a readable created date is left out). */
function createdSince(issue: JiraIssue, since?: string): boolean {
  if (!since) return true;
  const created = Date.parse(typeof issue.fields.created === 'string' ? issue.fields.created : '');
  return Number.isFinite(created) && created >= Date.parse(since);
}

/** The issue's Request date as YYYY-MM-DD (a valid calendar day), or undefined. */
export function requestDayOf(issue: JiraIssue, fieldId?: string): string | undefined {
  const raw = fieldId ? issue.fields[fieldId] : undefined;
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(raw)) return undefined;
  const day = raw.slice(0, 10);
  return Number.isFinite(Date.parse(`${day}T00:00:00Z`)) ? day : undefined;
}

/**
 * One issue as a replay item, or null when it isn't in the replay: past when it went through a governed transition and
 * its row date is inside the window (the Request date when it has one, a calendar day of the window; else its FIRST
 * governed transition, inside the exact window); open when it never entered one, isn't Done and (with `openSince`) was created since then; anything else (first entered before the window, closed
 * without the governed transition) is left out.
 */
export function itemFromIssue(data: IssueData, ctx: ItemContext): BuiltItem | null {
  const { issue, changelog } = data;
  const history = statusHistory(changelog);
  const statuses = [...new Set(ctx.rules.map((r) => r.scope.toStatusId))];
  const first = new Map<string, string>();
  for (const s of statuses) {
    const hit = history.find((h) => h.to === s);
    if (hit) first.set(s, hit.at);
  }
  // THE row date (task 16e): the Request date when the issue has one, else the day it went through the transition. It
  // decides both whether a past request is in the window and where it sits on the strip, so every count and every mark
  // reads the same rows. A Request date is a calendar day: in the window when it falls on one of the window's days.
  const requestDay = requestDayOf(data.issue, ctx.requestDateFieldId);
  const start = Date.parse(ctx.window.start);
  const end = Date.parse(ctx.window.end);
  const inWindow = (at: string) => {
    if (requestDay) return requestDay >= ctx.window.start.slice(0, 10) && requestDay <= ctx.window.end.slice(0, 10);
    const t = Date.parse(at);
    return t >= start && t <= end;
  };
  const past = statuses.filter((s) => first.has(s) && inWindow(first.get(s)!));
  let open: boolean;
  if (past.length) open = false;
  else if (first.size === 0 && !data.done && createdSince(issue, ctx.openSince)) open = true;
  else return null;

  const specs = fieldsUsed(ctx.rules, ctx.fields);
  // Fields read as of the transition: the rules' fields, plus the issue type when a rule is limited to one.
  const asOfSpecs = ctx.rules.some((r) => r.scope.issueTypeOrRequestType)
    ? [...specs, { id: ISSUE_TYPE_FIELD, name: 'Issue type', type: 'text' as const }]
    : specs;
  const fieldsAt = new Map<string, Record<string, unknown>>();
  const evidenceCache = new Map<string, BuiltEvidence | null>();
  const fieldsFor = (status: string): Record<string, unknown> => {
    if (open) return issue.fields;
    if (!fieldsAt.has(status)) fieldsAt.set(status, { ...issue.fields, ...reconstructAsOf(issue, changelog, first.get(status)!, asOfSpecs) });
    return fieldsAt.get(status)!;
  };
  const evidenceAt = (status: string): BuiltEvidence | null => {
    if (!open && !past.includes(status)) return null;
    if (!evidenceCache.has(status)) {
      const asOf: JiraIssue = { ...issue, fields: fieldsFor(status) as JiraIssue['fields'] };
      const governed = open ? { toStatusId: status, at: ctx.now } : { toStatusId: status };
      evidenceCache.set(status, buildEvidence(asOf, history, data.jsm, ctx.groupsByUser, governed));
    }
    return evidenceCache.get(status)!;
  };
  const evidenceFor = (rule: Rule): Evidence | null => {
    const ev = evidenceAt(rule.scope.toStatusId);
    if (!ev) return null;
    return inTypeScope(rule, ev.fields, ctx.requestTypeFieldId) ? ev : null;
  };

  // Row details from the first rule that governs the request (else its first governed status).
  const lead = ctx.rules.find((r) => evidenceFor(r)) ?? null;
  const ev = (lead ? evidenceAt(lead.scope.toStatusId) : evidenceAt(open ? statuses[0] : past[0]))!;
  const amountCond = ctx.rules.flatMap((r) => r.conditions).find((c) => NUMERIC.includes(c.op));
  const created = typeof issue.fields.created === 'string' ? issue.fields.created : '';
  const [date, dateSource]: [string, RowDetails['dateSource']] =
    requestDay ? [requestDay, 'request']
    : !open && ev.transitionAt ? [ev.transitionAt.slice(0, 10), 'transition']
    : created && !Number.isNaN(Date.parse(created)) ? [new Date(created).toISOString().slice(0, 10), 'created']
    : [ctx.now.slice(0, 10), 'now'];
  const amount = amountCond ? toNumber(ev.fields[amountCond.fieldId]) : undefined;
  const details: RowDetails = {
    date,
    dateSource,
    ...(!open && ev.transitionAt ? { transitionAt: ev.transitionAt } : {}),
    ...(amount !== undefined ? { amount, amountField: amountCond!.fieldName } : {}),
    values: specs
      .filter((s) => s.id !== amountCond?.fieldId)
      .map((s) => ({ field: s.name, value: display(ev.fields[s.id]) })),
    approvers: ev.approvals.map((a) => ({
      name: a.displayName || 'Someone', at: a.at, decision: a.decision, ...(a.late ? { late: true } : {}),
    })),
  };
  return { key: issue.key, open, evidenceFor, details };
}
