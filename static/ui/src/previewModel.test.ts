import { describe, expect, it } from 'vitest';
import {
  FEEDBACK_MAX, commentCounter, runKey, windowChange,
  TICK_HEIGHT, TICK_PITCH, TICK_WIDTH, editGroup, groupRows, headlineFigures, headlineText, layoutStrip, nearestTick, outcomeCounts, outcomeOf, stripDate,
  progressText,
} from './previewModel';
import type { ReplayRowView, ReplayView, RuleView } from './types';

/**
 * A fixture replay built like the sample: 140 past refunds over 30 days and 9 open ones. The figures the tests expect
 * are computed from the fixture's own amounts and approvals (the $500 -> $300 edit), never typed in.
 */
const START = '2026-11-07T10:00:00.000Z';
const END = '2026-12-07T10:00:00.000Z';
const day = (i: number) => new Date(Date.parse(START) + (i % 31) * 86_400_000).toISOString().slice(0, 10);
const verdict = (blocked: boolean): 'block' | 'pass' => (blocked ? 'block' : 'pass');

function fixture() {
  const rows: (ReplayRowView & { _amount: number; _approved: boolean })[] = [];
  for (let i = 1; i <= 149; i++) {
    const open = i > 140;
    const amount = open ? 301 + ((i * 53) % 400) : 40 + ((i * 97) % 1100);
    const approved = i % 4 === 0;
    rows.push({
      key: `RFS-${i}`, open, date: day(i * 7), dateSource: 'request', amount, amountField: 'Amount',
      values: [{ field: 'Customer plan', value: i % 5 === 0 ? 'Enterprise' : 'Pro' }],
      approvers: approved ? [{ name: 'Dana Lee', at: START, decision: 'approved' }] : [],
      before: verdict(amount > 500 && !approved), after: verdict(amount > 300 && !approved), reason: 'r',
      _amount: amount, _approved: approved,
    });
  }
  return rows;
}

const view = (rows: ReplayRowView[]): Pick<ReplayView, 'result'> => ({
  result: { total: rows.length, blockedBefore: 0, blockedAfter: 0, newlyBlocked: [], newlyAllowed: [], openAffected: [], rows, hidden: 0, failed: [], partial: false },
});

describe('impact preview model', () => {
  const rows = fixture();
  const past = rows.filter((r) => !r.open);
  // independent of outcomeOf: straight from the amounts and approvals
  const expectNewly = past.filter((r) => r._amount > 300 && r._amount <= 500 && !r._approved).length;
  const expectOpen = rows.filter((r) => r.open && r._amount > 300 && r._amount <= 500 && !r._approved).length;
  const expectBoth = past.filter((r) => r._amount > 500 && !r._approved).length;

  it('categorises every past request: newly blocked, blocked either way, unchanged', () => {
    const g = groupRows(rows);
    expect(g.past).toHaveLength(140);
    expect(g.newlyBlocked).toHaveLength(expectNewly);
    expect(g.newlyAllowed).toHaveLength(0);
    expect(g.openAffected).toHaveLength(expectOpen);
    expect(g.unchanged).toHaveLength(140 - expectNewly);
    expect(g.unchanged.filter((r) => outcomeOf(r) === 'blocked')).toHaveLength(expectBoth);
    expect(expectNewly).toBeGreaterThan(0);
    expect(expectOpen).toBeGreaterThan(0);
    // newest first
    expect(g.newlyBlocked.map((r) => r.date)).toEqual([...g.newlyBlocked.map((r) => r.date)].sort().reverse());
    // Unchanged lists the requests blocked under both rules first, then the passing ones
    const firstPassing = g.unchanged.findIndex((r) => outcomeOf(r) === 'unchanged');
    expect(firstPassing).toBe(expectBoth);
    expect(g.unchanged.slice(0, expectBoth).every((r) => outcomeOf(r) === 'blocked')).toBe(true);
    expect(outcomeCounts(rows)).toEqual({ unchanged: 140 - expectNewly - expectBoth, blocked: expectBoth, newly_blocked: expectNewly, newly_allowed: 0 });
  });

  it('counts indeterminate as stopped, like the validator', () => {
    expect(outcomeOf({ before: 'pass', after: 'indeterminate' })).toBe('newly_blocked');
    expect(outcomeOf({ before: 'indeterminate', after: 'not_applicable' })).toBe('newly_allowed');
    expect(outcomeOf({ before: 'block', after: 'indeterminate' })).toBe('blocked');
    expect(outcomeOf({ before: 'not_applicable', after: 'pass' })).toBe('unchanged');
  });

  it('writes the headline from the result', () => {
    const f = headlineFigures(view(rows), 30, 'Finance')!;
    expect(f).toEqual({ newlyBlocked: expectNewly, pastTotal: 140, openAffected: expectOpen, newlyAllowed: 0, windowDays: 30, group: 'Finance' });
    expect(headlineText(f)).toBe(
      `${expectNewly} of the last 30 days' 140 requests would have been newly blocked by the edit. ${expectOpen} open requests now need Finance approval.`,
    );
  });

  it('pluralises, says "None", and adds the loosened count', () => {
    const loosened = rows.map((r) => ({ ...r, before: r.after, after: r.before }));
    const f = headlineFigures(view(loosened), 7)!;
    const allowed = past.filter((r) => r._amount > 300 && r._amount <= 500 && !r._approved).length;
    expect(headlineText(f)).toBe(`None of the last 7 days' 140 requests would have been newly blocked by the edit. No open requests need new approval. ${allowed} would no longer be blocked.`);
    const one = [{ ...rows[0], open: false, before: 'pass' as const, after: 'block' as const }, { ...rows[1], open: true, before: 'pass' as const, after: 'block' as const }];
    expect(headlineText(headlineFigures(view(one), 30, 'Finance')!)).toBe(
      "1 of the last 30 days' 1 request would have been newly blocked by the edit. 1 open request now needs Finance approval.",
    );
    expect(headlineText(headlineFigures(view([]), 7)!)).toBe('No requests went through in the last 7 days. No open requests need new approval.');
  });

  it('names the approval group of the rules the edit touches', () => {
    const rule = (group: string, text: string): RuleView => ({
      id: group, version: 1, status: 'active', sentenceIds: [], cites: [{ sentenceId: 's', n: 2, text, changed: false }],
      scope: { projectKey: 'RFS', transitionId: '31', transitionName: 'Pay refund', toStatusId: '1' }, conditions: [], exceptions: [],
      requirement: { group, minCount: 1 },
    });
    const rules = [rule('Finance', 'Refunds over $500 require Finance approval before Pay refund.'), rule('Support leads', 'Every refund over $50 needs Support leads approval.')];
    expect(editGroup(rules, ['Refunds over $500 require Finance approval before Pay refund'])).toBe('Finance');
    expect(editGroup(rules, ['Something unrelated.'])).toBeUndefined();
    expect(editGroup([rules[0]], ['Something unrelated.'])).toBe('Finance');
  });

  it('lays the strip out: one tick per past request, ordered by date, never overlapping, inside the width', () => {
    for (const width of [1300, 358]) {
      const s = layoutStrip(rows, START, END, width);
      expect(s.ticks).toHaveLength(140);
      expect(s.ticks.filter((t) => t.outcome === 'newly_blocked')).toHaveLength(expectNewly);
      expect(s.pitch).toBe(TICK_PITCH);
      expect(s.tickWidth).toBe(TICK_WIDTH);
      for (let i = 1; i < s.ticks.length; i++) {
        const a = s.ticks[i - 1];
        const b = s.ticks[i];
        expect(b.day >= a.day).toBe(true);
        if (a.line === b.line) expect(b.x - a.x).toBeGreaterThanOrEqual(TICK_PITCH - 1e-9);
      }
      for (const t of s.ticks) {
        expect(t.x).toBeGreaterThanOrEqual(0);
        expect(t.x).toBeLessThanOrEqual(width);
      }
      // one line at 1300px; at 358px it wraps (71 ticks a line), each line within its capacity
      if (width === 1300) expect(s.lines).toHaveLength(1);
      else expect(s.lines.length).toBeGreaterThanOrEqual(2);
      for (let l = 0; l < s.lines.length; l++) expect(s.ticks.filter((t) => t.line === l).length).toBeLessThanOrEqual(Math.floor(width / TICK_PITCH));
      expect(s.lines.flatMap((l) => l.weeks)).not.toHaveLength(0);
    }
    expect(TICK_HEIGHT).toEqual({ unchanged: 12, blocked: 18, newly_blocked: 24, newly_allowed: 18 });
  });

  it('keeps a request dated before the window on the axis instead of piling it on the edge', () => {
    const early = [{ ...rows[0], open: false, date: '2026-10-20' }, ...rows.slice(1, 10)];
    const s = layoutStrip(early, START, END, 1300);
    expect(s.days).toBe(Math.round((Date.parse(END.slice(0, 10)) - Date.parse('2026-10-20')) / 86_400_000) + 1);
    expect(s.ticks[0].row.key).toBe('RFS-1');
    expect(s.ticks[0].day).toBe(0);
  });

  it('places a past request on the day it went through the transition: the axis is the window, not the request dates', () => {
    const paid = rows.slice(0, 10).map((r, i) => ({ ...r, open: false, date: '2026-10-20', transitionAt: `${START.slice(0, 10)}T10:00:00.000Z`, key: `RFS-${i + 1}` }));
    const s = layoutStrip(paid, START, END, 1300);
    expect(s.days).toBe(Math.round((Date.parse(END.slice(0, 10)) - Date.parse(START.slice(0, 10))) / 86_400_000) + 1);
    expect(s.ticks.every((t) => t.day === 0)).toBe(true);
    expect(stripDate(paid[0])).toBe(START.slice(0, 10));
    expect(stripDate({ ...paid[0], transitionAt: undefined })).toBe('2026-10-20');
    expect(stripDate({ ...paid[0], open: true })).toBe('2026-10-20');
  });

  it('thins the ticks only when 4 lines cannot hold the window', () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ ...rows[0], key: `RFS-${i + 1}`, open: false, date: day(i) }));
    const s = layoutStrip(many, START, END, 358);
    expect(s.ticks).toHaveLength(1000);
    expect(s.lines.length).toBeLessThanOrEqual(4);
    expect(s.pitch).toBeLessThan(TICK_PITCH);
  });

  it('finds the nearest tick of a line for the hover column', () => {
    const s = layoutStrip(rows, START, END, 1300);
    const t = s.ticks[20];
    expect(nearestTick(s.ticks, 0, t.x + 1)).toBe(20);
    expect(nearestTick(s.ticks, 3, t.x)).toBe(-1);
  });

  it('reads progress against the approximate count', () => {
    expect(progressText(62, 140, 'running')).toBe('Replaying 87 of about 140 requests…');
    expect(progressText(0, 1, 'queued')).toBe('Waiting to start · about 1 request in the window');
  });

  it('re-runs the last source on a window change, also a proposed edit while its box is open; caches per source and window', () => {
    const proposed = { kind: 'proposed' as const, text: 'Refunds over $300 require Finance approval before Pay refund.' };
    expect(windowChange('42', proposed, 7)).toEqual({ rerun: true, payload: { pageId: '42', windowDays: 7, proposedText: proposed.text } });
    expect(windowChange('42', { kind: 'draft' }, 90)).toEqual({ rerun: true, payload: { pageId: '42', windowDays: 90, draft: true } });
    expect(windowChange('42', null, 7)).toEqual({ rerun: false });
    expect(runKey(proposed, 7)).not.toBe(runKey(proposed, 30));
    expect(runKey({ kind: 'draft' }, 30)).not.toBe(runKey(proposed, 30));
    expect(runKey(proposed, 30)).toBe(runKey({ ...proposed }, 30));
  });

  it('never cuts the feedback comment: over 500 the counter is an error', () => {
    expect(commentCounter(FEEDBACK_MAX)).toEqual({ over: false, text: '500 of 500 characters' });
    expect(commentCounter(612)).toEqual({ over: true, text: '612 of 500 characters: shorten it to send' });
  });
});

describe('readableReason', () => {
  it('rewords a stored zero count; other counts stay as the evaluator wrote them', async () => {
    const { readableReason } = await import('./previewModel');
    expect(readableReason('When Amount is over $300, 1 Finance approval before Pay refund is required, but only 0 valid approvals were found.')).toBe(
      'When Amount is over $300, 1 Finance approval before Pay refund is required, but no valid approval was found.',
    );
    expect(readableReason('x is required, but only 1 valid approval was found.')).toBe('x is required, but only 1 valid approval was found.');
    expect(readableReason('Finance approval found.')).toBe('Finance approval found.');
  });
});
