/**
 * The impact preview's figures, computed from a replay result (never literals): outcome categories, the headline
 * sentence, tab lists and the outcome strip's layout. Pure functions, unit-tested in previewModel.test.ts.
 */
import type { ReplayRowView, ReplayVerdict, ReplayView, RuleView } from './types';

export type Outcome = 'unchanged' | 'blocked' | 'newly_blocked' | 'newly_allowed';

/** The validator refuses a block and an indeterminate alike, so both count as "stopped" (as the replay engine does). */
export const stops = (v: ReplayVerdict) => v === 'block' || v === 'indeterminate';

export function outcomeOf(row: Pick<ReplayRowView, 'before' | 'after'>): Outcome {
  const before = stops(row.before);
  const after = stops(row.after);
  if (after && !before) return 'newly_blocked';
  if (before && !after) return 'newly_allowed';
  return after ? 'blocked' : 'unchanged';
}

export const OUTCOME_LABEL: Record<Outcome, string> = {
  unchanged: 'Passes either way',
  blocked: 'Blocked now and under the edit',
  newly_blocked: 'Newly blocked by the edit',
  newly_allowed: 'No longer blocked under the edit',
};

export type PreviewGroups = {
  past: ReplayRowView[];
  newlyBlocked: ReplayRowView[];
  newlyAllowed: ReplayRowView[];
  /** Past requests whose outcome the edit doesn't change (passing, or blocked, either way). */
  unchanged: ReplayRowView[];
  openAffected: ReplayRowView[];
};

/** Newest first; ties by key number. */
const byDateDesc = (a: ReplayRowView, b: ReplayRowView) => b.date.localeCompare(a.date) || keyNumber(b.key) - keyNumber(a.key);
const keyNumber = (key: string) => Number(/-(\d+)$/.exec(key)?.[1] ?? 0);

export function groupRows(rows: ReplayRowView[]): PreviewGroups {
  const past = rows.filter((r) => !r.open);
  const open = rows.filter((r) => r.open);
  return {
    past,
    newlyBlocked: past.filter((r) => outcomeOf(r) === 'newly_blocked').sort(byDateDesc),
    newlyAllowed: past.filter((r) => outcomeOf(r) === 'newly_allowed').sort(byDateDesc),
    // blocked under both rules first (they still need approval), then the ones that pass either way
    unchanged: past
      .filter((r) => outcomeOf(r) === 'unchanged' || outcomeOf(r) === 'blocked')
      .sort((a, b) => Number(outcomeOf(b) === 'blocked') - Number(outcomeOf(a) === 'blocked') || byDateDesc(a, b)),
    openAffected: open.filter((r) => outcomeOf(r) === 'newly_blocked').sort(byDateDesc),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Headline

export type HeadlineFigures = {
  newlyBlocked: number;
  pastTotal: number;
  openAffected: number;
  newlyAllowed: number;
  windowDays: number;
  /** The approval group the edit's rules require, when there is exactly one. */
  group?: string;
};

/** A headline piece: plain text, or a figure (bold, counted up). */
export type HeadlinePart = string | { figure: number };

export function headlineFigures(view: Pick<ReplayView, 'result'>, windowDays: number, group?: string): HeadlineFigures | null {
  if (!view.result) return null;
  const g = groupRows(view.result.rows);
  return {
    newlyBlocked: g.newlyBlocked.length,
    pastTotal: g.past.length,
    openAffected: g.openAffected.length,
    newlyAllowed: g.newlyAllowed.length,
    windowDays,
    ...(group ? { group } : {}),
  };
}

const req = (n: number) => (n === 1 ? 'request' : 'requests');

/**
 * "12 of the last 30 days' 140 requests would have been newly blocked by the edit. 3 open requests now need Finance
 * approval." ("newly": requests blocked under both rules are not counted here) (+ "2 would no longer be blocked." when the edit loosens anything).
 */
export function headlineParts(f: HeadlineFigures): HeadlinePart[] {
  const parts: HeadlinePart[] = [];
  if (f.pastTotal === 0) {
    parts.push(`No requests went through in the last ${f.windowDays} days.`);
  } else {
    if (f.newlyBlocked === 0) parts.push('None');
    else parts.push({ figure: f.newlyBlocked });
    parts.push(` of the last ${f.windowDays} days' `, { figure: f.pastTotal }, ` ${req(f.pastTotal)} would have been newly blocked by the edit.`);
  }
  const approval = f.group ? `${f.group} approval` : 'approval';
  if (f.openAffected > 0) {
    parts.push(' ', { figure: f.openAffected }, ` open ${f.openAffected === 1 ? 'request now needs' : 'requests now need'} ${approval}.`);
  } else {
    parts.push(' No open requests need new approval.');
  }
  if (f.newlyAllowed > 0) parts.push(' ', { figure: f.newlyAllowed }, ' would no longer be blocked.');
  return parts;
}

export const headlineText = (f: HeadlineFigures) => headlineParts(f).map((p) => (typeof p === 'string' ? p : String(p.figure))).join('');

/**
 * The approval group the edit is about: the group of the rules citing a changed or removed sentence when that is one
 * group, else the one group every rule shares, else undefined ("now need approval").
 */
export function editGroup(rules: RuleView[], changedTexts: string[]): string | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  const changed = new Set(changedTexts.map(norm));
  const one = (list: RuleView[]) => {
    const groups = [...new Set(list.map((r) => r.requirement.group))];
    return groups.length === 1 ? groups[0] : undefined;
  };
  const citing = rules.filter((r) => r.cites.some((c) => changed.has(norm(c.text))));
  return one(citing) ?? (citing.length === 0 ? one(rules) : undefined);
}

// ---------------------------------------------------------------------------------------------------------------
// Outcome strip layout

export const TICK_PITCH = 5; // 3px tick + 2px gap
export const TICK_WIDTH = 3;
export const TICK_HEIGHT: Record<Outcome, number> = { unchanged: 12, blocked: 18, newly_blocked: 24, newly_allowed: 18 };
const MAX_ROWS = 4;
const DAY = 86_400_000;

export type StripTick = { row: ReplayRowView; outcome: Outcome; line: number; x: number; day: number };
export type StripLine = { firstDay: number; lastDay: number; weeks: { x: number; label: string }[] };
export type StripLayout = {
  ticks: StripTick[];
  lines: StripLine[];
  pitch: number;
  tickWidth: number;
  days: number;
  /** Day 0 of the axis (UTC midnight, ms). */
  start: number;
};

const dayOf = (iso: string) => {
  const t = Date.parse(iso.length <= 10 ? `${iso}T00:00:00Z` : iso);
  return Number.isFinite(t) ? Math.floor(t / DAY) * DAY : NaN;
};
const LABEL = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
export const dayLabel = (ms: number) => LABEL.format(new Date(ms));

/** Greedy packing of consecutive days into spans of at most `load` ticks. */
function pack(counts: number[], load: number): [number, number][] {
  const spans: [number, number][] = [];
  let from = 0;
  let acc = 0;
  for (let d = 0; d < counts.length; d++) {
    if (acc > 0 && acc + counts[d] > load) {
      spans.push([from, d - 1]);
      from = d;
      acc = 0;
    }
    acc += counts[d];
  }
  spans.push([from, counts.length - 1]);
  return spans;
}

/**
 * Splits per-day counts into the fewest consecutive spans (at most `maxLines`) of at most `capacity` ticks each, as
 * evenly as the day boundaries allow (the smallest largest-span load, by binary search); null if impossible.
 */
function splitDays(counts: number[], capacity: number, maxLines: number): [number, number][] | null {
  if (counts.some((c) => c > capacity)) return null;
  if (pack(counts, capacity).length > maxLines) return null;
  const lines = pack(counts, capacity).length;
  let lo = Math.max(1, ...counts);
  let hi = capacity;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (pack(counts, mid).length <= lines) hi = mid;
    else lo = mid + 1;
  }
  return pack(counts, lo);
}

/**
 * The day a past request sits on in the strip: the day it went through the transition (the day it was judged), which is
 * what the window counts, so the strip's axis is the window. A request date can fall before the window. Falls back to
 * the row's own date.
 */
export function stripDate(r: ReplayRowView): string {
  return !r.open && r.transitionAt && /^\d{4}-\d{2}-\d{2}/.test(r.transitionAt) ? r.transitionAt.slice(0, 10) : r.date;
}

/**
 * One tick per past request on the day it went through the transition (stripDate). Ticks of a day sit side by side around the day's centre, 3px wide
 * with a 2px gap; neighbours are nudged apart so none overlap (order by date is kept). When the window holds more
 * ticks than one line can, it wraps into up to 4 lines of consecutive days; past that, ticks get thinner.
 */
export function layoutStrip(rows: ReplayRowView[], windowStart: string, windowEnd: string, width: number): StripLayout {
  const past = rows.filter((r) => !r.open);
  let start = dayOf(windowStart);
  let end = dayOf(windowEnd);
  for (const r of past) {
    const d = dayOf(stripDate(r));
    if (!Number.isFinite(d)) continue;
    if (!Number.isFinite(start) || d < start) start = d;
    if (!Number.isFinite(end) || d > end) end = d;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    start = end = Math.floor(Date.now() / DAY) * DAY;
  }
  const days = Math.round((end - start) / DAY) + 1;
  const dated = past
    .map((row) => ({ row, day: Number.isFinite(dayOf(stripDate(row))) ? Math.round((dayOf(stripDate(row)) - start) / DAY) : 0 }))
    .sort((a, b) => a.day - b.day || keyNumber(a.row.key) - keyNumber(b.row.key));
  const counts = new Array<number>(days).fill(0);
  for (const t of dated) counts[t.day]++;

  const usable = Math.max(40, width);
  let pitch = TICK_PITCH;
  let spans = splitDays(counts, Math.floor(usable / pitch), MAX_ROWS);
  while (!spans && pitch > 1) {
    pitch = Math.max(1, pitch * 0.8);
    spans = splitDays(counts, Math.floor(usable / pitch), MAX_ROWS);
  }
  spans ??= [[0, days - 1]];
  const tickWidth = pitch >= TICK_PITCH ? TICK_WIDTH : Math.max(1, pitch * 0.6);

  const ticks: StripTick[] = [];
  const lines: StripLine[] = spans.map(([firstDay, lastDay], line) => {
    const spanDays = lastDay - firstDay + 1;
    const dayWidth = usable / spanDays;
    const inLine = dated.filter((t) => t.day >= firstDay && t.day <= lastDay);
    // ideal positions: each day's ticks centred on the day
    const xs: number[] = [];
    for (let i = 0; i < inLine.length; ) {
      let j = i;
      while (j < inLine.length && inLine[j].day === inLine[i].day) j++;
      const k = j - i;
      const centre = (inLine[i].day - firstDay + 0.5) * dayWidth;
      for (let n = 0; n < k; n++) xs.push(centre + (n - (k - 1) / 2) * pitch);
      i = j;
    }
    // nudge apart: forward, then back from the right edge
    const half = pitch / 2;
    for (let i = 0; i < xs.length; i++) xs[i] = Math.max(xs[i], i === 0 ? half : xs[i - 1] + pitch);
    for (let i = xs.length - 1; i >= 0; i--) xs[i] = Math.min(xs[i], i === xs.length - 1 ? usable - half : xs[i + 1] - pitch);
    inLine.forEach((t, i) => ticks.push({ row: t.row, outcome: outcomeOf(t.row), line, x: xs[i], day: t.day }));
    const weeks: StripLine['weeks'] = [];
    for (let d = firstDay; d <= lastDay; d++) {
      if (d % 7 === 0) weeks.push({ x: (d - firstDay) * dayWidth, label: dayLabel(start + d * DAY) });
    }
    return { firstDay, lastDay, weeks };
  });
  return { ticks, lines, pitch, tickWidth, days, start };
}

/** Index of the tick nearest to x on a line (the hit target is the whole column, not the 3px mark), or -1. */
export function nearestTick(ticks: StripTick[], line: number, x: number): number {
  let best = -1;
  let dist = Infinity;
  ticks.forEach((t, i) => {
    if (t.line !== line) return;
    const d = Math.abs(t.x - x);
    if (d < dist) {
      dist = d;
      best = i;
    }
  });
  return best;
}

/** Counts per outcome over the strip's ticks (the legend's figures). */
export function outcomeCounts(rows: ReplayRowView[]): Record<Outcome, number> {
  const out: Record<Outcome, number> = { unchanged: 0, blocked: 0, newly_blocked: 0, newly_allowed: 0 };
  for (const r of rows) if (!r.open) out[outcomeOf(r)]++;
  return out;
}

/** "Replaying 87 of about 140 requests…": the progress percent read against the approximate window count. */
export function progressText(progress: number, expected: number, status: ReplayView['status']): string {
  if (status === 'queued') return `Waiting to start · about ${expected.toLocaleString('en-US')} ${req(expected)} in the window`;
  const done = Math.min(expected, Math.round((Math.max(0, Math.min(100, progress)) / 100) * expected));
  return `Replaying ${done.toLocaleString('en-US')} of about ${expected.toLocaleString('en-US')} ${req(expected)}…`;
}

// ---------------------------------------------------------------------------------------------------------------
// Runs and the feedback comment

/** What a preview replays: the page draft, or a proposed text. */
export type PreviewSource = { kind: 'draft' } | { kind: 'proposed'; text: string };

/** One cache key per source and window: switching back to a window reuses its replay. */
export const runKey = (src: PreviewSource, days: number) => `${src.kind === 'draft' ? 'draft' : `proposed:${src.text}`}|${days}`;

/** The startReplay payload for a source and a window. */
export const startPayload = (pageId: string, src: PreviewSource, days: number) => ({
  pageId,
  windowDays: days,
  ...(src.kind === 'draft' ? { draft: true } : { proposedText: src.text }),
});

/**
 * A window change (the control, or a refusal's "Try the last 7 days"): re-run the last source with the new window,
 * also while the edit box is open; with nothing run yet, only the selection changes.
 */
export function windowChange(pageId: string, source: PreviewSource | null, days: number) {
  return source ? { rerun: true as const, payload: startPayload(pageId, source, days) } : { rerun: false as const };
}

export const FEEDBACK_MAX = 500;
/** The comment counter: over the cap it is an error and Send is off (the text is never cut). */
export function commentCounter(length: number): { over: boolean; text: string } {
  return length > FEEDBACK_MAX
    ? { over: true, text: `${length} of ${FEEDBACK_MAX} characters: shorten it to send` }
    : { over: false, text: `${length} of ${FEEDBACK_MAX} characters` };
}

/**
 * A replayed request's reason as the evaluator words it now: previews stored before the wording change (kept 14 days)
 * say "but only 0 valid approvals were found."; that reads "but no valid approval was found.".
 */
export function readableReason(reason: string): string {
  return reason.replace(/but only 0 valid approvals were found\./, 'but no valid approval was found.');
}
