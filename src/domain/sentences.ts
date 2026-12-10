import { createHash } from 'node:crypto';

export type Sentence = { id: string; index: number; text: string };
export type SentenceDiff = {
  kind: 'same' | 'changed' | 'added' | 'removed' | 'moved';
  prevId?: string;
  nextId?: string;
  before?: string;
  after?: string;
};

export const MAX_SENTENCES = 200;
export const MAX_BODY_BYTES = 60 * 1024;
export const SIMILARITY_THRESHOLD = 0.6;

export class PolicyTooLargeError extends Error {
  constructor(
    public readonly reason: 'bytes' | 'sentences',
    message: string,
  ) {
    super(message);
    this.name = 'PolicyTooLargeError';
  }
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function normalizeSentence(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim().replace(/\.$/, '');
}

export function sentenceId(text: string): string {
  return createHash('sha1').update(normalizeSentence(text)).digest('hex').slice(0, 10);
}

/**
 * THE normaliser for comparing agent or editor text with page text (security gate 2 H1): whitespace runs collapsed, the
 * ends trimmed, NFKC and case folded. Used by the needsHuman quote check and the condition value check alike.
 */
export function normalizeText(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * THE definition of "the same text" (security gate 2 §7), used by preview reuse, staging and activation alike: the
 * same sentences in the same order. A sentence is its id (a hash of its normalised text: case, whitespace and a final
 * period aside), so moving a sentence makes a different text.
 */
export function textKey(sentences: Pick<Sentence, 'id'>[]): string[] {
  return sentences.map((s) => s.id);
}
export function sameText(a: Pick<Sentence, 'id'>[], b: Pick<Sentence, 'id'>[] | string[]): boolean {
  const x = textKey(a);
  const y = b.map((s) => (typeof s === 'string' ? s : s.id));
  return x.length === y.length && x.every((id, i) => id === y[i]);
}

const ABBREVIATIONS = new Set([
  'e.g', 'i.e', 'approx', 'inc', 'ltd', 'co', 'corp', 'vs', 'mr', 'mrs', 'ms', 'dr', 'st', 'est', 'dept', 'incl', 'cf', 'fig',
]);
const LONE_MARKER = /^(\d{1,3}|[a-z])[.)]$/i;

/**
 * Split one line after . ! ? followed by whitespace. "$1,500.00" and "5.5%" never split (no whitespace
 * after the dot); known abbreviations ("e.g.", "approx.") and lone list markers ("1.") do not end a sentence.
 */
function splitLine(line: string): string[] {
  const parts: string[] = [];
  let start = 0;
  const re = /[.!?]+["')\]]*\s+/g;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    const end = m.index + m[0].trimEnd().length;
    if (m[0][0] === '.') {
      // Inspect only the token just before the match; never re-slice the whole segment.
      let t = m.index;
      while (t > start && !/\s/.test(line[t - 1])) t--;
      const token = line.slice(t, end).toLowerCase().replace(/^[("']+/, '');
      if (ABBREVIATIONS.has(token.replace(/\.+$/, ''))) continue;
      if (end - start <= 6 && LONE_MARKER.test(line.slice(start, end).trim())) continue;
    }
    parts.push(line.slice(start, end));
    start = m.index + m[0].length;
  }
  parts.push(line.slice(start));
  return parts;
}

export function splitSentences(storageXhtml: string): Sentence[] {
  if (Buffer.byteLength(storageXhtml, 'utf8') > MAX_BODY_BYTES) {
    throw new PolicyTooLargeError('bytes', `Policy page body exceeds ${MAX_BODY_BYTES / 1024} KB`);
  }
  const plain = decodeEntities(
    storageXhtml
      .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, ' ')
      .replace(/<\/?(p|li|ul|ol|h[1-6]|div|br|tr|td|th|table|blockquote|pre)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  );
  const out: Sentence[] = [];
  for (const line of plain.split('\n')) {
    for (const part of splitLine(line)) {
      const text = part.replace(/\s+/g, ' ').trim();
      if (!/[\p{L}\p{N}]/u.test(text)) continue;
      out.push({ id: sentenceId(text), index: out.length, text });
      if (out.length > MAX_SENTENCES) {
        throw new PolicyTooLargeError('sentences', `Policy page has more than ${MAX_SENTENCES} sentences`);
      }
    }
  }
  return out;
}

function tokens(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/\$?\d+(?:\.\d+)?|\p{L}+/gu) ?? []);
}

export function similarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 && tb.size === 0) return 1;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

/** Positions (into `seq`) of one longest strictly increasing subsequence. */
function lisPositions(seq: number[]): Set<number> {
  const tails: number[] = [];
  const prev: number[] = new Array(seq.length).fill(-1);
  for (let i = 0; i < seq.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (seq[tails[mid]] < seq[i]) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const keep = new Set<number>();
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) keep.add(k);
  return keep;
}

/**
 * Diff two sentence lists. Output is in `next` order, with removals appended.
 * Exact id matches are same (or moved when they fall outside the longest in-order run);
 * leftovers pair up as changed when token Jaccard >= 0.6, otherwise removed/added.
 */
export function matchSentences(prev: Sentence[], next: Sentence[]): SentenceDiff[] {
  const nextByIdPos = new Map<string, number>();
  next.forEach((s, n) => {
    if (!nextByIdPos.has(s.id)) nextByIdPos.set(s.id, n);
  });
  const usedPrev = new Set<number>();
  const usedNext = new Set<number>();
  const pairs: { p: number; n: number }[] = [];
  prev.forEach((s, p) => {
    const n = nextByIdPos.get(s.id);
    if (n !== undefined && !usedNext.has(n)) {
      pairs.push({ p, n });
      usedPrev.add(p);
      usedNext.add(n);
    }
  });
  const inOrder = lisPositions(pairs.map((x) => x.n));

  const byNext = new Map<number, SentenceDiff>();
  pairs.forEach((x, i) => {
    byNext.set(x.n, {
      kind: inOrder.has(i) ? 'same' : 'moved',
      prevId: prev[x.p].id,
      nextId: next[x.n].id,
      before: prev[x.p].text,
      after: next[x.n].text,
    });
  });

  const cands: { p: number; n: number; sim: number }[] = [];
  prev.forEach((ps, p) => {
    if (usedPrev.has(p)) return;
    next.forEach((ns, n) => {
      if (usedNext.has(n)) return;
      const sim = similarity(ps.text, ns.text);
      if (sim >= SIMILARITY_THRESHOLD) cands.push({ p, n, sim });
    });
  });
  cands.sort((a, b) => b.sim - a.sim || a.p - b.p || a.n - b.n);
  for (const c of cands) {
    if (usedPrev.has(c.p) || usedNext.has(c.n)) continue;
    usedPrev.add(c.p);
    usedNext.add(c.n);
    byNext.set(c.n, {
      kind: 'changed',
      prevId: prev[c.p].id,
      nextId: next[c.n].id,
      before: prev[c.p].text,
      after: next[c.n].text,
    });
  }

  const diffs: SentenceDiff[] = next.map((s, n) => byNext.get(n) ?? { kind: 'added', nextId: s.id, after: s.text });
  prev.forEach((s, p) => {
    if (!usedPrev.has(p)) diffs.push({ kind: 'removed', prevId: s.id, before: s.text });
  });
  return diffs;
}
