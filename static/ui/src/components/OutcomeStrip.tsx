import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { valueWords } from '../../../../src/domain/ruleWords';
import { RESULT_LABEL, plural, shortDate } from '../format';
import { browserEnv, startEntrance } from '../countUp';
import {
  DAY_STRIP, OUTCOME_LABEL, TICK_HEIGHT, dayLabel, layoutDays, layoutStrip, nearestTick, outcomeCounts, rowOutcome, stripDate, tickHeights, unreadSpan,
  type DayColumn, type Outcome, type RowRules, type StripTick,
} from '../previewModel';
import type { ReplayRowView, ReplayVerdict } from '../types';

/**
 * THE chart of the impact preview (design direction, "The outcome strip"): one tick per past request at its request
 * date, coloured by the validated data palette (styles.css .rb-tick--*), heights 24 / 36 / 48 px from a 900px strip and
 * 12 / 18 / 24 px below (still passes / already blocked / newly blocked, with a caret above), newly allowed drawn
 * with a hollow top. Below 600px one stacked mark per day, always one row (UI gate 2 C-M2), titled "Requests per day"
 * (taste-5 ruling 7). A partial result draws a
 * hatched "not read" band (C-M3). Week labels only,
 * no y-axis. A legend is always shown. Hover or keyboard focus shows a tooltip per tick; the hit target is the whole
 * column. The strip is one focusable group: Left/Right move between requests, Home/End jump, Esc closes. Its
 * aria-label is the headline sentence and the tabs below are its table. Ticks fade in left to right (≤ 800 ms) unless
 * reduced motion is preferred.
 */

const CARET = 4;
const GAP = 2;
const baseOf = (heights: Record<Outcome, number>) => CARET + GAP + heights.newly_blocked;
const LABELS_H = 22; // axis and week labels under the baseline
const LEGEND_ORDER: Outcome[] = ['newly_blocked', 'blocked', 'unchanged', 'newly_allowed'];
/** Day mode: the tallest day's stack (px). */
const DAY_STACK = 40;
/** Day mode: the caret's clearance above its bar, space.050 (taste-2 ruling 6). */
const DAY_CARET_GAP = 4;

const verdictWord = (v: ReplayVerdict) => RESULT_LABEL[v];
/** Day mode's visible title (below 600px). */
export const DAY_MODE_TITLE = 'Requests per day';

export { rowOutcome };

export function tickSummary(r: ReplayRowView, rules?: RowRules): string {
  const amount = r.amount !== undefined ? `, ${valueWords(r.amount, r.amountField ?? 'Amount')}` : '';
  return `${r.key}, ${shortDate(`${stripDate(r)}T12:00:00Z`)}${amount}: ${verdictWord(r.before)} under the rules in force, ${verdictWord(r.after).toLowerCase()} under the edit. ${rowOutcome(r, rules)}`;
}

function TickMark({ outcome, x, w, pitch, heights = TICK_HEIGHT, base = baseOf(TICK_HEIGHT) }: {
  outcome: Outcome; x: number; w: number; pitch: number; heights?: Record<Outcome, number>; base?: number;
}) {
  const BASE = base;
  const h = heights[outcome];
  const stem = heights.unchanged;
  const left = x - w / 2;
  if (outcome === 'newly_allowed') {
    // a solid stem with a hollow top (non-colour cue)
    return (
      <g className={`rb-tick rb-tick--${outcome}`}>
        <rect x={left} y={BASE - stem} width={w} height={stem} />
        <rect className="rb-tick-hollow" x={left + 0.5} y={BASE - h + 0.5} width={Math.max(0, w - 1)} height={h - stem - 1} />
      </g>
    );
  }
  return (
    <g className={`rb-tick rb-tick--${outcome}`}>
      <rect x={left} y={BASE - h} width={w} height={h} />
      {outcome === 'newly_blocked' && (
        <polygon className="rb-tick-caret" points={`${x - Math.max(2.5, pitch / 2)},0 ${x + Math.max(2.5, pitch / 2)},0 ${x},${CARET}`} />
      )}
    </g>
  );
}

/** The legend's glyph: the mark at the small heights, bottom-aligned with the label (no caret sticking up). */
export function LegendGlyph({ outcome }: { outcome: Outcome }) {
  const h = TICK_HEIGHT[outcome];
  return (
    <svg className="rb-legend-glyph" width={5} height={TICK_HEIGHT.newly_blocked} viewBox={`0 0 5 ${TICK_HEIGHT.newly_blocked}`} aria-hidden="true" focusable="false">
      <TickMark outcome={outcome} x={2.5} w={3} pitch={5} base={TICK_HEIGHT.newly_blocked} />
    </svg>
  );
}

export function StripLegend({ rows, notRead = 0 }: { rows: ReplayRowView[]; notRead?: number }) {
  const counts = outcomeCounts(rows);
  return (
    <ul className="rb-legend rb-legend--strip" aria-label="Legend">
      {LEGEND_ORDER.filter((o) => o !== 'newly_allowed' || counts.newly_allowed > 0).map((o) => (
        <li key={o} className="rb-legend-item">
          <LegendGlyph outcome={o} />
          <span>{OUTCOME_LABEL[o]}</span>
          <span className="rb-legend-count">{counts[o].toLocaleString('en-US')}</span>
        </li>
      ))}
      {notRead > 0 && (
        <li className="rb-legend-item">
          <svg className="rb-legend-glyph" width={14} height={12} viewBox="0 0 14 12" aria-hidden="true" focusable="false">
            <rect className="rb-strip-unread" x={0.5} y={0.5} width={13} height={11} />
          </svg>
          <span>Not read</span>
          <span className="rb-legend-count">{notRead.toLocaleString('en-US')}</span>
        </li>
      )}
    </ul>
  );
}

function Tooltip({ tick, left, top, rules }: { tick: StripTick; left: number; top: number; rules?: RowRules }) {
  const r = tick.row;
  const plan = r.values[0];
  const approvers = r.approvers.filter((a) => a.decision === 'approved' && !a.late).map((a) => a.name);
  return (
    <div className="rb-strip-tip" style={{ left, top }} aria-hidden="true">
      <p className="rb-strip-tip-head">
        <strong>{r.key}</strong>
        <span className="rb-subtle"> · {shortDate(`${stripDate(r)}T12:00:00Z`)}</span>
      </p>
      <p className="rb-strip-tip-line">
        {[r.amount !== undefined ? valueWords(r.amount, r.amountField ?? 'Amount') : null, plan ? `${plan.field} ${plan.value}` : null]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <p className="rb-strip-tip-line">
        <span className="rb-subtle">In force:</span> {verdictWord(r.before)} <span aria-hidden="true">→</span>{' '}
        <span className="rb-subtle">under the edit:</span> <strong>{verdictWord(r.after)}</strong>
      </p>
      <p className="rb-strip-tip-line rb-subtle">{approvers.length ? `Approved by ${approvers.join(', ')}` : 'No approval at the time'}</p>
      <p className="rb-strip-tip-reason">{rowOutcome(r, rules)}</p>
    </div>
  );
}

/** Day mode's tooltip: the day, and its requests by outcome. */
function DayTooltip({ col, start, left, top }: { col: DayColumn; start: number; left: number; top: number }) {
  return (
    <div className="rb-strip-tip" style={{ left, top }} aria-hidden="true">
      <p className="rb-strip-tip-head">
        <strong>{dayLabel(start + col.day * 86_400_000)}</strong>
        <span className="rb-subtle"> · {plural(col.rows.length, 'request')}</span>
      </p>
      {LEGEND_ORDER.filter((o) => col.counts[o] > 0).map((o) => (
        <p key={o} className="rb-strip-tip-line">
          {OUTCOME_LABEL[o]}: <strong>{col.counts[o]}</strong>
        </p>
      ))}
      {col.counts.newly_blocked > 0 && (
        <p className="rb-strip-tip-reason">
          Newly blocked: {col.rows.filter((r) => outcomeOfRow(r) === 'newly_blocked').map((r) => r.key).join(', ')}
        </p>
      )}
    </div>
  );
}

const outcomeOfRow = (r: ReplayRowView): Outcome => {
  const stop = (v: ReplayVerdict) => v === 'block' || v === 'indeterminate';
  if (stop(r.after) && !stop(r.before)) return 'newly_blocked';
  if (stop(r.before) && !stop(r.after)) return 'newly_allowed';
  return stop(r.after) ? 'blocked' : 'unchanged';
};

const dayText = (col: DayColumn, start: number) => {
  const parts = LEGEND_ORDER.filter((o) => col.counts[o] > 0).map((o) => `${col.counts[o]} ${OUTCOME_LABEL[o].toLowerCase()}`);
  return `${dayLabel(start + col.day * 86_400_000)}: ${plural(col.rows.length, 'request')}, ${parts.join(', ')}.`;
};

/** Below 600px (C-M2): one stacked mark per day, one row, a label every 7 days. Left/Right move between days. */
function DayStrip({ rows, windowStart, windowEnd, width, label, notRead, hintId }: {
  rows: ReplayRowView[]; windowStart: string; windowEnd: string; width: number; label: string; notRead: number; hintId: string;
}) {
  const layout = useMemo(() => layoutDays(rows, windowStart, windowEnd, width), [rows, windowStart, windowEnd, width]);
  const band = useMemo(() => unreadSpan(rows, windowStart, windowEnd, notRead), [rows, windowStart, windowEnd, notRead]);
  const [active, setActive] = useState(-1);
  const [keyboard, setKeyboard] = useState(false);
  const cols = layout.columns;
  const max = Math.max(1, ...cols.map((c) => c.rows.length));
  const unit = Math.max(2, Math.min(8, Math.floor(DAY_STACK / max)));
  const base = CARET + DAY_CARET_GAP + unit * max;
  const h = base + LABELS_H;
  const barW = Math.max(3, Math.min(10, Math.floor(layout.dayWidth * 0.6)));
  const col = active >= 0 ? cols[active] : undefined;
  const nearest = (x: number) => cols.reduce((best, c, i) => (best < 0 || Math.abs(c.x - x) < Math.abs(cols[best].x - x) ? i : best), -1);
  return (
    <div
      className={`rb-strip-plot${keyboard && col ? ' is-keyboard' : ''}`}
      role="group"
      aria-roledescription="outcome strip"
      aria-label={label}
      aria-describedby={hintId}
      tabIndex={0}
      onMouseMove={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        setKeyboard(false);
        setActive(nearest(e.clientX - box.left));
      }}
      onMouseLeave={() => setActive(-1)}
      onFocus={() => {
        if (active < 0 && cols.length) {
          const first = cols.findIndex((c) => c.counts.newly_blocked > 0);
          setKeyboard(true);
          setActive(first >= 0 ? first : 0);
        }
      }}
      onBlur={() => setActive(-1)}
      onKeyDown={(e) => {
        if (!cols.length) return;
        const next: Record<string, number | undefined> = {
          ArrowRight: Math.min(cols.length - 1, active + 1), ArrowLeft: Math.max(0, active - 1), Home: 0, End: cols.length - 1,
        };
        if (e.key === 'Escape') return setActive(-1);
        if (next[e.key] === undefined) return;
        e.preventDefault();
        setKeyboard(true);
        setActive(next[e.key]!);
      }}
    >
      <svg className="rb-strip-line" width={width} height={h} viewBox={`0 0 ${width} ${h}`} aria-hidden="true" focusable="false">
        <defs>
          <pattern id="rb-unread-hatch" width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line className="rb-strip-hatch" x1={0} y1={0} x2={0} y2={6} />
          </pattern>
        </defs>
        {band && (
          <rect className="rb-strip-unread" fill="url(#rb-unread-hatch)" x={band.from * layout.dayWidth} y={CARET} width={(band.to - band.from + 1) * layout.dayWidth} height={base - CARET} />
        )}
        {col && <rect className="rb-strip-col" x={col.x - layout.dayWidth / 2} y={0} width={layout.dayWidth} height={base + 1} />}
        <line className="rb-strip-axis" x1={0} x2={width} y1={base + 0.5} y2={base + 0.5} />
        {layout.labels.map((l) => (
          <g key={l.x} className="rb-strip-week">
            <line x1={l.x + 0.5} x2={l.x + 0.5} y1={base + 1} y2={base + 5} />
            <text x={Math.min(l.x, width - 44)} y={base + 18}>
              {l.label}
            </text>
          </g>
        ))}
        {cols.map((c, i) => {
          let y = base;
          return (
            <g key={c.day}>
              {(['unchanged', 'blocked', 'newly_allowed', 'newly_blocked'] as Outcome[]).map((o) => {
                if (!c.counts[o]) return null;
                const segH = c.counts[o] * unit;
                y -= segH;
                return <rect key={o} className={`rb-tick rb-tick--${o}`} x={c.x - barW / 2} y={y} width={barW} height={Math.max(1, segH - 1)} />;
              })}
              {c.counts.newly_blocked > 0 && (
                <polygon className="rb-tick-caret rb-tick--newly_blocked" points={`${c.x - 3},${y - CARET - DAY_CARET_GAP} ${c.x + 3},${y - CARET - DAY_CARET_GAP} ${c.x},${y - DAY_CARET_GAP}`} />
              )}
              {i === active && keyboard && <rect className="rb-strip-focus" x={c.x - barW / 2 - 2} y={0} width={barW + 4} height={base + 2} />}
            </g>
          );
        })}
      </svg>
      {col && <DayTooltip col={col} start={layout.start} left={Math.max(0, Math.min(width - 300, col.x - 150))} top={h + 4} />}
      <p className="rb-visually-hidden" aria-live="polite">
        {col && keyboard ? dayText(col, layout.start) : ''}
      </p>
    </div>
  );
}

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function OutcomeStrip({ rows, windowStart, windowEnd, label, notRead = 0, rules, tabs = true, oneRow = false }: {
  rows: ReplayRowView[]; windowStart: string; windowEnd: string; label: string; notRead?: number;
  /** The result's rules by id: each row's clause reads its deciding rule's requirement (review fix round 1). */
  rules?: RowRules;
  /** The tabs below list every request (the preview); false for a strip shown alone (the first run's example). */
  tabs?: boolean;
  /** Always one row of per-request marks (thinner marks rather than a second line): the first run's example (taste-5 ruling 1). */
  oneRow?: boolean;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  /** The strip's own box, measured in both layouts (the plot element differs between them). */
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState(-1);
  const [keyboard, setKeyboard] = useState(false);
  // The marks fade in once, then the class comes off (countUp.ts startEntrance): marks never stay invisible because
  // frames stopped (a background tab, an offscreen iframe), and none fade in while the page is hidden (task 16e).
  const [animate, setAnimate] = useState(() => !reducedMotion() && !browserEnv().hidden());
  useEffect(() => {
    const e = startEntrance(reducedMotion(), () => setAnimate(false), browserEnv());
    if (!e.animate) setAnimate(false);
    return e.cancel;
  }, []);
  const hintId = useId();

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => setWidth(Math.floor(el.getBoundingClientRect().width));
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const dayMode = width > 0 && width < DAY_STRIP;
  const layout = useMemo(() => (width > 0 && !dayMode ? layoutStrip(rows, windowStart, windowEnd, width, oneRow ? 1 : undefined) : null), [rows, windowStart, windowEnd, width, dayMode, oneRow]);
  const heights = tickHeights(width);
  const BASE = baseOf(heights);
  const LINE_H = BASE + LABELS_H;
  const band = useMemo(() => unreadSpan(rows, windowStart, windowEnd, notRead), [rows, windowStart, windowEnd, notRead]);
  const ticks = layout?.ticks ?? [];
  const tick = active >= 0 ? ticks[active] : undefined;

  const onMove = (e: MouseEvent<HTMLDivElement>) => {
    if (!layout || !wrap.current) return;
    const box = wrap.current.getBoundingClientRect();
    const x = e.clientX - box.left;
    const line = Math.min(layout.lines.length - 1, Math.max(0, Math.floor((e.clientY - box.top) / LINE_H)));
    setKeyboard(false);
    setActive(nearestTick(ticks, line, x));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (ticks.length === 0) return;
    const move: Record<string, number | undefined> = {
      ArrowRight: Math.min(ticks.length - 1, active + 1),
      ArrowDown: Math.min(ticks.length - 1, active + 1),
      ArrowLeft: Math.max(0, active < 0 ? 0 : active - 1),
      ArrowUp: Math.max(0, active < 0 ? 0 : active - 1),
      Home: 0,
      End: ticks.length - 1,
    };
    if (e.key === 'Escape') {
      setActive(-1);
      return;
    }
    const next = move[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setKeyboard(true);
    setActive(next);
  };

  const tipLeft = tick && layout ? Math.max(0, Math.min(width - 300, tick.x - 150)) : 0;
  // below the whole plot, so the tooltip never covers other ticks (it may sit over the legend while it shows)
  const tipTop = layout ? layout.lines.length * LINE_H + 4 : 0;
  // fade in left to right by date: ≤ 600 ms of stagger + 200 ms fade
  const delay = (t: StripTick) => (layout && layout.days > 1 ? Math.round((t.day / (layout.days - 1)) * 600) : 0);

  if (dayMode) {
    return (
      <div className="rb-strip" ref={root}>
        {/* the per-day marks are a different chart from the desktop's per-request strip: titled, so the change reads as
            intended (taste-5 ruling 7) */}
        <p className="rb-strip-mode">{DAY_MODE_TITLE}</p>
        <div>
          <DayStrip rows={rows} windowStart={windowStart} windowEnd={windowEnd} width={width} label={label} notRead={notRead} hintId={hintId} />
        </div>
        <p id={hintId} className="rb-visually-hidden">
          One stacked mark per day, split by outcome. Use the left and right arrow keys to read each day.{tabs ? ' The tabs below list every request.' : ''}
        </p>
        <StripLegend rows={rows} notRead={notRead} />
      </div>
    );
  }

  return (
    <div className="rb-strip" ref={root}>
      <div
        ref={wrap}
        className={`rb-strip-plot${keyboard && tick ? ' is-keyboard' : ''}`}
        role="group"
        aria-roledescription="outcome strip"
        aria-label={label}
        aria-describedby={hintId}
        tabIndex={0}
        onMouseMove={onMove}
        onMouseLeave={() => setActive(-1)}
        onKeyDown={onKey}
        onFocus={() => {
          if (active < 0 && ticks.length) {
            const first = ticks.findIndex((t) => t.outcome === 'newly_blocked');
            setKeyboard(true);
            setActive(first >= 0 ? first : 0);
          }
        }}
        onBlur={() => setActive(-1)}
      >
        {layout?.lines.map((line, li) => (
          <svg key={li} className="rb-strip-line" width={width} height={LINE_H} viewBox={`0 0 ${width} ${LINE_H}`} aria-hidden="true" focusable="false">
            {tick && tick.line === li && (
              <rect className="rb-strip-col" x={tick.x - Math.max(layout.pitch, 5) / 2 - 1} y={0} width={Math.max(layout.pitch, 5) + 2} height={BASE + 1} />
            )}
            <defs>
              <pattern id={`rb-unread-hatch-${li}`} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <line className="rb-strip-hatch" x1={0} y1={0} x2={0} y2={6} />
              </pattern>
            </defs>
            {band && band.to >= line.firstDay && band.from <= line.lastDay && (() => {
              const dw = width / (line.lastDay - line.firstDay + 1);
              const from = Math.max(band.from, line.firstDay) - line.firstDay;
              const to = Math.min(band.to, line.lastDay) - line.firstDay;
              return <rect className="rb-strip-unread" fill={`url(#rb-unread-hatch-${li})`} x={from * dw} y={CARET} width={(to - from + 1) * dw} height={BASE - CARET} />;
            })()}
            <line className="rb-strip-axis" x1={0} x2={width} y1={BASE + 0.5} y2={BASE + 0.5} />
            {line.weeks.map((w) => (
              <g key={w.x} className="rb-strip-week">
                <line x1={w.x + 0.5} x2={w.x + 0.5} y1={BASE + 1} y2={BASE + 5} />
                <text x={Math.min(w.x, width - 44)} y={BASE + 18}>
                  {w.label}
                </text>
              </g>
            ))}
            {ticks.map((t, i) =>
              t.line === li ? (
                <g key={t.row.key} className={animate ? 'rb-tick-in' : undefined} style={animate ? { animationDelay: `${delay(t)}ms` } : undefined}>
                  <TickMark outcome={t.outcome} x={t.x} w={layout.tickWidth} pitch={layout.pitch} heights={heights} base={BASE} />
                  {i === active && keyboard && (
                    <rect className="rb-strip-focus" x={t.x - layout.tickWidth / 2 - 2} y={0} width={layout.tickWidth + 4} height={BASE + 2} />
                  )}
                </g>
              ) : null,
            )}
          </svg>
        ))}
        {tick && <Tooltip tick={tick} left={tipLeft} top={tipTop} rules={rules} />}
      </div>
      <p id={hintId} className="rb-visually-hidden">
        One mark per request, on its request date (or the day it was paid, when it has none). Use the left and right arrow keys to read each request.{tabs ? ' The tabs below list them all.' : ''}
      </p>
      {/* read out for keyboard moves only; hovering is visual (the tooltip) and would flood a screen reader */}
      <p className="rb-visually-hidden" aria-live="polite">
        {tick && keyboard ? tickSummary(tick.row, rules) : ''}
      </p>
      <StripLegend rows={rows} notRead={notRead} />
    </div>
  );
}
