import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { valueWords } from '../../../../src/domain/ruleWords';
import { RESULT_LABEL, shortDate } from '../format';
import {
  OUTCOME_LABEL, TICK_HEIGHT, layoutStrip, nearestTick, outcomeCounts, readableReason, stripDate, type Outcome, type StripTick,
} from '../previewModel';
import type { ReplayRowView, ReplayVerdict } from '../types';

/**
 * THE chart of the impact preview (design direction, "The outcome strip"): one tick per past request at its request
 * date, coloured by the validated data palette (styles.css .rb-tick--*), heights 12 / 18 / 24 px (passes either way /
 * blocked either way / newly blocked, with a caret above), newly allowed drawn with a hollow top. Week labels only,
 * no y-axis. A legend is always shown. Hover or keyboard focus shows a tooltip per tick; the hit target is the whole
 * column. The strip is one focusable group: Left/Right move between requests, Home/End jump, Esc closes. Its
 * aria-label is the headline sentence and the tabs below are its table. Ticks fade in left to right (≤ 800 ms) unless
 * reduced motion is preferred.
 */

const CARET = 4;
const GAP = 2;
const BASE = CARET + GAP + TICK_HEIGHT.newly_blocked; // baseline y = 30
const LINE_H = BASE + 22; // + axis and week labels
const LEGEND_ORDER: Outcome[] = ['newly_blocked', 'blocked', 'unchanged', 'newly_allowed'];

const verdictWord = (v: ReplayVerdict) => RESULT_LABEL[v];

export function tickSummary(r: ReplayRowView): string {
  const amount = r.amount !== undefined ? `, ${valueWords(r.amount, r.amountField ?? 'Amount')}` : '';
  return `${r.key}, ${shortDate(`${stripDate(r)}T12:00:00Z`)}${amount}: ${verdictWord(r.before)} under the rules in force, ${verdictWord(r.after).toLowerCase()} under the edit. ${readableReason(r.reason)}`;
}

function TickMark({ outcome, x, w, pitch }: { outcome: Outcome; x: number; w: number; pitch: number }) {
  const h = TICK_HEIGHT[outcome];
  const left = x - w / 2;
  if (outcome === 'newly_allowed') {
    // a solid stem with a hollow top (non-colour cue)
    return (
      <g className={`rb-tick rb-tick--${outcome}`}>
        <rect x={left} y={BASE - 12} width={w} height={12} />
        <rect className="rb-tick-hollow" x={left + 0.5} y={BASE - h + 0.5} width={Math.max(0, w - 1)} height={h - 12 - 1} />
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

export function LegendGlyph({ outcome }: { outcome: Outcome }) {
  return (
    <svg className="rb-legend-glyph" width={9} height={BASE} viewBox={`0 0 9 ${BASE}`} aria-hidden="true" focusable="false">
      <TickMark outcome={outcome} x={4.5} w={3} pitch={5} />
    </svg>
  );
}

export function StripLegend({ rows }: { rows: ReplayRowView[] }) {
  const counts = outcomeCounts(rows);
  return (
    <ul className="rb-legend" aria-label="Legend">
      {LEGEND_ORDER.filter((o) => o !== 'newly_allowed' || counts.newly_allowed > 0).map((o) => (
        <li key={o} className="rb-legend-item">
          <LegendGlyph outcome={o} />
          <span>{OUTCOME_LABEL[o]}</span>
          <span className="rb-legend-count">{counts[o].toLocaleString('en-US')}</span>
        </li>
      ))}
    </ul>
  );
}

function Tooltip({ tick, left, top }: { tick: StripTick; left: number; top: number }) {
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
      <p className="rb-strip-tip-reason">{readableReason(r.reason)}</p>
    </div>
  );
}

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function OutcomeStrip({ rows, windowStart, windowEnd, label }: { rows: ReplayRowView[]; windowStart: string; windowEnd: string; label: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState(-1);
  const [keyboard, setKeyboard] = useState(false);
  const [animate] = useState(() => !reducedMotion());
  const hintId = useId();

  useEffect(() => {
    const el = wrap.current;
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

  const layout = useMemo(() => (width > 0 ? layoutStrip(rows, windowStart, windowEnd, width) : null), [rows, windowStart, windowEnd, width]);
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

  return (
    <div className="rb-strip">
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
                  <TickMark outcome={t.outcome} x={t.x} w={layout.tickWidth} pitch={layout.pitch} />
                  {i === active && keyboard && (
                    <rect className="rb-strip-focus" x={t.x - layout.tickWidth / 2 - 2} y={0} width={layout.tickWidth + 4} height={BASE + 2} />
                  )}
                </g>
              ) : null,
            )}
          </svg>
        ))}
        {tick && <Tooltip tick={tick} left={tipLeft} top={tipTop} />}
      </div>
      <p id={hintId} className="rb-visually-hidden">
        One mark per request, on the day it went through the transition. Use the left and right arrow keys to read each request. The tabs below list them all.
      </p>
      {/* read out for keyboard moves only; hovering is visual (the tooltip) and would flood a screen reader */}
      <p className="rb-visually-hidden" aria-live="polite">
        {tick && keyboard ? tickSummary(tick.row) : ''}
      </p>
      <StripLegend rows={rows} />
    </div>
  );
}
