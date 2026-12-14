import { dayLabel } from '../previewModel';
import type { ActivityCounts, PolicyActivity } from '../types';

/**
 * The Policies home's per-policy decision strip (taste-2 ruling 5): a small version of the preview strip over the last
 * 30 days, one stacked mark per day, coloured from the validated outcome palette (blocked red, passed neutral, not
 * checked the warning lozenge's yellow, taste-5 ruling 4; styles.css .rb-act--*). Besides colour, each kind keeps its
 * place in the stack (blocked at the base, then not checked, then passed). The marks are decorative (aria-hidden); the figure beside them is the text
 * summary ("3 blocked · 12 passed"), and each day's title says its counts on hover. No checks: "No checks yet".
 */

const DAY_W = 4; // a 3px mark and a 1px gap
const MARK_W = 3;
const STACK_H = 20;
const ORDER: (keyof ActivityCounts)[] = ['blocked', 'notChecked', 'passed'];
const WORD: Record<keyof ActivityCounts, string> = { blocked: 'blocked', passed: 'passed', notChecked: 'not checked' };
const CLASS: Record<keyof ActivityCounts, string> = { blocked: 'rb-act--blocked', passed: 'rb-act--passed', notChecked: 'rb-act--not-checked' };

const total = (c: ActivityCounts) => c.blocked + c.passed + c.notChecked;

/** "3 blocked · 12 passed", plus "· 1 not checked" when there are any. */
export function activityFigure(a: ActivityCounts): string {
  const parts = [`${a.blocked.toLocaleString('en-US')} blocked`, `${a.passed.toLocaleString('en-US')} passed`];
  if (a.notChecked) parts.push(`${a.notChecked.toLocaleString('en-US')} not checked`);
  return parts.join(' · ');
}

/** One day's title: "Dec 12: 2 blocked, 5 passed" or "Dec 12: no checks". */
export function dayTitle(c: ActivityCounts, startMs: number, i: number): string {
  const parts = ORDER.filter((k) => c[k] > 0).map((k) => `${c[k]} ${WORD[k]}`);
  return `${dayLabel(startMs + i * 86_400_000)}: ${parts.length ? parts.join(', ') : 'no checks'}`;
}

/** Each day's segments bottom-up (blocked, not checked, passed), heights scaled to the busiest day; at least 1 px each, 20 px in all at most. */
export function daySegments(days: ActivityCounts[]): { kind: keyof ActivityCounts; y: number; h: number }[][] {
  const max = Math.max(1, ...days.map(total));
  const unit = Math.min(4, STACK_H / max);
  return days.map((d) => {
    const kinds = ORDER.filter((k) => d[k] > 0);
    const hs = kinds.map((k) => Math.max(1, Math.round(d[k] * unit)));
    // the 1 px minimums and rounding can overshoot: the tallest segment gives the excess back
    const over = hs.reduce((n, h) => n + h, 0) - STACK_H;
    if (over > 0) hs[hs.indexOf(Math.max(...hs))] -= over;
    let y = STACK_H;
    return kinds.map((kind, i) => {
      y -= hs[i];
      return { kind, y, h: hs[i] };
    });
  });
}

export function ActivityStrip({ activity, since }: { activity: PolicyActivity | undefined; since?: string }) {
  if (!activity) return <span className="rb-subtlest">–</span>;
  if (total(activity) === 0) return <span className="rb-meta-inline">No checks yet</span>;
  const startMs = since ? Date.parse(since) : Date.now() - activity.days.length * 86_400_000;
  const width = activity.days.length * DAY_W;
  const segs = daySegments(activity.days);
  return (
    <span className="rb-activity">
      <svg className="rb-activity-strip" width={width} height={STACK_H + 1} viewBox={`0 0 ${width} ${STACK_H + 1}`} aria-hidden="true" focusable="false">
        <line className="rb-activity-axis" x1={0} x2={width} y1={STACK_H + 0.5} y2={STACK_H + 0.5} />
        {activity.days.map((d, i) => (
          <g key={i}>
            <title>{dayTitle(d, startMs, i)}</title>
            {/* the whole column is the hover target */}
            <rect className="rb-activity-hit" x={i * DAY_W} y={0} width={DAY_W} height={STACK_H + 1} />
            {segs[i].map((s) => (
              <rect key={s.kind} className={CLASS[s.kind]} x={i * DAY_W} y={s.y} width={MARK_W} height={s.h} />
            ))}
          </g>
        ))}
      </svg>
      <span className="rb-activity-figure">
        <span className="rb-visually-hidden">Last 30 days: </span>
        {activityFigure(activity)}
      </span>
    </span>
  );
}

/**
 * The strip's legend. In the column header (taste-3 ruling 4) it is decorative: the header stays "Last 30 days" for
 * screen readers, and every cell says its counts in words.
 */
export function ActivityLegend({ inHeader = false }: { inHeader?: boolean }) {
  return (
    <ul
      className={`rb-legend rb-activity-legend${inHeader ? ' rb-legend--header' : ''}`}
      {...(inHeader ? { 'aria-hidden': true } : { 'aria-label': 'Last 30 days legend' })}
    >
      {ORDER.map((k) => (
        <li key={k} className="rb-legend-item">
          <svg className="rb-legend-glyph" width={MARK_W} height={10} viewBox={`0 0 ${MARK_W} 10`} aria-hidden="true" focusable="false">
            <rect className={CLASS[k]} x={0} y={0} width={MARK_W} height={10} />
          </svg>
          <span>{k === 'notChecked' ? 'Not checked' : k === 'blocked' ? 'Blocked' : 'Passed'}</span>
        </li>
      ))}
    </ul>
  );
}

export const activityTotal = total;
