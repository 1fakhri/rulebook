import { parseSentence } from '../domain/parseFallback';
import type { Rule } from '../domain/rules';
import { matchSentences, type Sentence, type SentenceDiff } from '../domain/sentences';
import { NORMATIVE, buildRule, candidateOf, quote, type BuildBase, type Catalogs } from './builder';

/**
 * The rules a replay compares (Task 12 ruling R2): the policy's active rules against the rules the edited text would
 * have. Deterministic, because Rovo can't run server-side:
 *
 * - an unchanged (same or moved) sentence keeps its active rules as they are;
 * - a changed or added sentence is re-parsed by Rulebook's strict parser and built by the shared rule builder (the
 *   same path as "Draft without Rovo"), so a preview rule is validated exactly like a draft;
 * - a changed sentence that doesn't parse is "needs a human; not previewed": its active rules are carried over
 *   unchanged, so the replay shows no effect from that edit rather than a false one; an added sentence that doesn't
 *   parse is listed only when it reads like a requirement;
 * - a removed sentence drops the active rules that cite it.
 */

export type PlanPreview = 'previewed' | 'kept' | 'dropped' | 'not_previewed' | 'no_rule';
export type PlanSentence = {
  kind: Exclude<SentenceDiff['kind'], 'same'>;
  before?: string;
  after?: string;
  preview: PlanPreview;
  reason?: string;
};
export type NotPreviewed = { text: string; reason: string };
export type RulePlan = { oldRules: Rule[]; newRules: Rule[]; sentences: PlanSentence[]; notPreviewed: NotPreviewed[] };

const trimEnd = (s: string) => s.trim().replace(/[.!?]+$/, '');

export function planReplayRules(active: Rule[], base: Sentence[], next: Sentence[], cat: Omit<Catalogs, 'sentences'>, b: BuildBase): RulePlan {
  const diffs = matchSentences(base, next);
  const byPrev = new Map<string, SentenceDiff>();
  for (const d of diffs) if (d.prevId) byPrev.set(d.prevId, d);
  const nextIds = new Set(next.map((s) => s.id));
  const citing = (prevId: string) => active.filter((r) => r.sentenceIds.includes(prevId));
  const catalogs: Catalogs = { ...cat, sentences: new Map(next.map((s) => [s.id, s])) };
  const bySentence = new Map(next.map((s) => [s.id, s]));

  // Changed and added sentences: one parse each, through the shared builder.
  const parsed = new Map<string, { rule?: Rule; reason?: string }>();
  let n = 0;
  for (const d of diffs) {
    if ((d.kind !== 'changed' && d.kind !== 'added') || !d.nextId) continue;
    const s = bySentence.get(d.nextId)!;
    const p = parseSentence(s, cat.fields, cat.transitions, { groups: cat.groups, projectKey: b.projectKey });
    if (!p.rule) {
      parsed.set(d.nextId, { reason: p.needsHuman ?? 'could not be read as a rule' });
      continue;
    }
    const built = buildRule(candidateOf(p.rule), ++n, catalogs, b);
    parsed.set(d.nextId, built.rule ? { rule: built.rule } : { reason: built.problems.map((x) => x.message).join('; ') });
  }

  // A changed sentence whose new text doesn't parse is not previewed: the rules citing it stay as they are.
  const notPreviewedPrev = new Set(
    diffs.filter((d) => d.kind === 'changed' && d.prevId && d.nextId && !parsed.get(d.nextId)?.rule).map((d) => d.prevId!),
  );

  const kept = active.filter((r) =>
    r.sentenceIds.every((id) => {
      const d = byPrev.get(id);
      if (!d) return nextIds.has(id); // cites a sentence the active version doesn't list: kept while the page still has it
      return d.kind === 'same' || d.kind === 'moved' || notPreviewedPrev.has(id);
    }),
  );
  const fresh = [...parsed.values()].flatMap((p) => (p.rule ? [p.rule] : []));

  const sentences: PlanSentence[] = [];
  const notPreviewed: NotPreviewed[] = [];
  for (const d of diffs) {
    if (d.kind === 'same') continue;
    const base = { kind: d.kind, ...(d.before !== undefined ? { before: d.before } : {}), ...(d.after !== undefined ? { after: d.after } : {}) };
    if (d.kind === 'moved') {
      sentences.push({ ...base, preview: citing(d.prevId!).length ? 'kept' : 'no_rule' });
    } else if (d.kind === 'removed') {
      sentences.push({ ...base, preview: citing(d.prevId!).length ? 'dropped' : 'no_rule' });
    } else {
      const p = parsed.get(d.nextId!)!;
      if (p.rule) {
        sentences.push({ ...base, preview: 'previewed' });
        continue;
      }
      const hadRule = d.kind === 'changed' && citing(d.prevId!).length > 0;
      if (hadRule || NORMATIVE.test(d.after ?? '')) {
        const reason = `needs a human (${p.reason}); not previewed`;
        sentences.push({ ...base, preview: 'not_previewed', reason });
        notPreviewed.push({ text: quote(trimEnd(d.after ?? '')), reason });
      } else {
        sentences.push({ ...base, preview: 'no_rule' });
      }
    }
  }
  return { oldRules: active, newRules: [...kept, ...fresh], sentences, notPreviewed };
}
