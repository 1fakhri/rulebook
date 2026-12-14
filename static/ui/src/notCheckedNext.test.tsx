import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NOT_CHECKED_INTERNAL, NOT_CHECKED_INVALID, notCheckedField } from '../../../src/domain/ruleWords';
import { NOT_CHECKED_NEXT, outcomeClause } from '../../../src/domain/outcome';
import { notCheckedNext, shortReason } from './format';
import type { DecisionView } from './types';

// round-2 fix 2: a "Not checked" decision says why in plain words and the one next step, wherever a decision shows
vi.mock('@atlaskit/lozenge', () => ({ default: ({ children }: { children: unknown }) => <span data-lozenge="">{children as never}</span> }));
vi.mock('@forge/bridge', () => ({ router: {}, rovo: {}, view: {}, invoke: vi.fn(), requestJira: vi.fn() }));
vi.mock('@atlaskit/icon/core/page', () => ({ default: () => <svg /> }));
vi.mock('@atlaskit/avatar', () => ({ default: () => <span />, AvatarContent: () => <span /> }));
const { DecisionOutcome } = await import('./components/NotCheckedNext');
const { DecisionTable } = await import('./components/DecisionTable');

const row = (over: Partial<DecisionView>): DecisionView => ({
  id: 'r1', issueKey: 'RFS-138', at: '2026-12-01T10:00:00.000Z', result: 'not_checked', reason: NOT_CHECKED_INTERNAL,
  approvals: [], fieldValues: [], ...over,
});
const escape = (t: string) => t.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

describe('the not-checked next step', () => {
  it('the copy: one category and one action per kind', () => {
    expect(NOT_CHECKED_NEXT.internal).toEqual({
      category: 'Internal error', action: "Rulebook couldn't run this check. Try the move again; if it repeats, see Settings → Health.",
    });
    expect(NOT_CHECKED_NEXT.field).toEqual({ category: 'Missing field', action: "The rule's field isn't on this request. Check the rule in the editor." });
  });

  it("each kind the validator stores reaches its next step through the server's outcome clause", () => {
    const cases: [string, keyof typeof NOT_CHECKED_NEXT][] = [
      [NOT_CHECKED_INTERNAL, 'internal'],
      ["Couldn't match the transition.", 'internal'],
      ["Couldn't check: TypeError.", 'internal'],
      ['Field Amount was not found on this issue.', 'field'],
      [NOT_CHECKED_INVALID, 'invalid'],
    ];
    for (const [stored, kind] of cases) {
      const reason = outcomeClause({ result: 'not_checked', reason: stored });
      expect(notCheckedNext({ result: 'not_checked', reason }), stored).toEqual(NOT_CHECKED_NEXT[kind]);
    }
    expect(outcomeClause({ result: 'not_checked', reason: 'Field Amount was not found on this issue.' })).toBe(notCheckedField('Amount'));
  });

  it('only a let-through decision gets one: refused, blocked, passed and hidden-policy rows keep their reason', () => {
    expect(notCheckedNext({ result: 'indeterminate', reason: 'Not checked: Amount is empty, so Rulebook refused the transition.' })).toBeNull();
    expect(notCheckedNext({ result: 'block', reason: NOT_CHECKED_INTERNAL })).toBeNull();
    expect(notCheckedNext({ result: 'pass', reason: 'Finance approval found.' })).toBeNull();
    expect(notCheckedNext({ result: 'not_checked', reason: "Let through: a Rulebook policy (v1 §3) couldn't be checked." })).toBeNull();
  });

  it('renders the category emphasised, then the action; other outcomes render their short reason', () => {
    const { category, action } = NOT_CHECKED_NEXT.internal;
    expect(renderToStaticMarkup(<DecisionOutcome d={row({})} />)).toBe(
      `<span class="rb-next"><span class="rb-strong">${category}.</span> ${escape(action)}</span>`,
    );
    const hidden = "Let through: a Rulebook policy (v1 §3) couldn't be checked.";
    expect(renderToStaticMarkup(<DecisionOutcome d={row({ reason: hidden })} />)).toBe(escape(shortReason(hidden, 'not_checked')));
    expect(renderToStaticMarkup(<DecisionOutcome d={row({ result: 'block', reason: 'No Finance approval found.' })} />)).toBe('No Finance approval found.');
  });

  it('the Decisions rows (and the Policies home\'s Recent decisions) carry it in the Outcome cell', () => {
    const rows = [row({}), row({ id: 'r2', issueKey: 'RFS-135', reason: notCheckedField('Amount') }), row({ id: 'r3', issueKey: 'RFS-144', result: 'block', reason: 'No Finance approval found.' })];
    const html = renderToStaticMarkup(<DecisionTable rows={rows} rules={[]} />);
    const cells = [...html.matchAll(/<td data-label="Outcome" class="rb-dec-reason">(.*?)<\/td>/g)].map((m) => m[1].replace(/<!--.*?-->/g, ''));
    expect(cells).toEqual([
      renderToStaticMarkup(<DecisionOutcome d={rows[0]} />),
      renderToStaticMarkup(<DecisionOutcome d={rows[1]} />),
      'No Finance approval found.',
    ]);
    expect(cells[1]).toContain(`${NOT_CHECKED_NEXT.field.category}.`);
  });
});
