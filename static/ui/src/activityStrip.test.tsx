import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActivityStrip, activityFigure, daySegments, dayTitle } from './components/ActivityStrip';
import type { ActivityCounts, PolicyActivity } from './types';

const zero = (): ActivityCounts => ({ blocked: 0, passed: 0, notChecked: 0 });
function activityFrom(days: ActivityCounts[]): PolicyActivity {
  const sum = (k: keyof ActivityCounts) => days.reduce((n, d) => n + d[k], 0);
  return { blocked: sum('blocked'), passed: sum('passed'), notChecked: sum('notChecked'), days };
}

describe('the Policies home decision strip (taste-2 ruling 5)', () => {
  const days = Array.from({ length: 30 }, (_, i) => ({ blocked: i % 4 === 0 ? 1 : 0, passed: (i * 3) % 5, notChecked: i === 17 ? 2 : 0 }));
  const a = activityFrom(days);

  it('the figure says blocked and passed always, not checked only when there are any', () => {
    expect(activityFigure(a)).toBe(`${a.blocked} blocked · ${a.passed} passed · ${a.notChecked} not checked`);
    expect(activityFigure({ blocked: 0, passed: 1200, notChecked: 0 })).toBe('0 blocked · 1,200 passed');
  });

  it('stacks each day bottom-up (blocked, not checked, passed), scaled to the busiest day, within 20 px', () => {
    const segs = daySegments(days);
    const busiest = Math.max(...days.map((d) => d.blocked + d.passed + d.notChecked));
    const unit = Math.min(4, 20 / busiest);
    days.forEach((d, i) => {
      const kinds = (['blocked', 'notChecked', 'passed'] as const).filter((k) => d[k] > 0);
      expect(segs[i].map((s) => s.kind)).toEqual(kinds);
      let y = 20;
      for (const s of segs[i]) {
        const h = Math.max(1, Math.round(d[s.kind] * unit));
        y -= h;
        expect(s).toEqual({ kind: s.kind, y, h });
      }
      expect(y).toBeGreaterThanOrEqual(0);
    });
  });

  it('a busy day still fits in 20 px, and every non-empty segment shows', () => {
    const busy = [{ blocked: 1, passed: 400, notChecked: 1 }, zero()];
    const [day] = daySegments(busy);
    // blocked and not checked keep their 1 px; passed takes what is left of the 20 px
    const STACK = 20;
    expect(day.map((s) => s.h)).toEqual([1, 1, STACK - 2]);
    expect(day.map((s) => s.y)).toEqual([STACK - 1, STACK - 2, 0]);
  });

  it('each day has a title with its date and counts; the text summary is the figure', () => {
    const since = '2026-11-13T12:00:00.000Z';
    const html = renderToStaticMarkup(<ActivityStrip activity={a} since={since} />);
    expect(html).toContain(`<title>${dayTitle(days[17], Date.parse(since), 17)}</title>`);
    expect(dayTitle(days[17], Date.parse(since), 17)).toBe(`Nov 30: ${days[17].blocked ? `${days[17].blocked} blocked, ` : ''}2 not checked${days[17].passed ? `, ${days[17].passed} passed` : ''}`);
    expect(dayTitle(zero(), Date.parse(since), 0)).toBe('Nov 13: no checks');
    expect((html.match(/<title>/g) ?? []).length).toBe(30);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain(`Last 30 days: </span>${activityFigure(a)}`);
  });

  it('no decisions: "No checks yet"; unknown (the visibility check failed): a dash', () => {
    expect(renderToStaticMarkup(<ActivityStrip activity={activityFrom(Array.from({ length: 30 }, zero))} />)).toContain('No checks yet');
    expect(renderToStaticMarkup(<ActivityStrip activity={undefined} />)).toContain('–');
  });
});
