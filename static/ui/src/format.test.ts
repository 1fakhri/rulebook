import { describe, expect, it } from 'vitest';
import { ruleSentence } from '../../../src/domain/ruleWords';
import { RESULT_APPEARANCE, RESULT_CATEGORIES, RESULT_LABEL, STATUS_APPEARANCE, STATUS_LABEL, citation, citeLabel, decisionRules, policyCiteLabel, resultCounts, shortReason } from './format';
import { wordDiff } from './textDiff';
import { NOT_CHECKED_INTERNAL } from '../../../src/domain/ruleWords';
import type { DecisionResultView, DecisionView, RuleView } from './types';

const rule: RuleView = {
  id: 'r1', version: 1, status: 'active', sentenceIds: ['a', 'b'],
  cites: [{ sentenceId: 'a', n: 3, text: '', changed: false }, { sentenceId: 'b', n: null, text: '', changed: true }],
  scope: { projectKey: 'RFS', transitionId: '31', transitionName: 'Pay refund', toStatusId: '1' },
  conditions: [{ fieldId: 'f', fieldName: 'Amount', op: '>', value: 5000 }],
  exceptions: [{ fieldId: 'p', fieldName: 'Customer plan', op: '!=', value: 'Enterprise' }],
  requirement: { group: 'Finance', minCount: 2 },
};

describe('rule copy', () => {
  it('the UI reads the shared rule sentence (one wording)', () => {
    expect(ruleSentence(rule)).toBe('When Amount is over $5,000, unless Customer plan is not Enterprise, require 2 Finance approvals before Pay refund.');
    expect(ruleSentence({ ...rule, conditions: [], exceptions: [], requirement: { group: 'Legal', minCount: 1 } })).toBe(
      'For every request, require 1 Legal approval before Pay refund.',
    );
  });
  it('cites sentence numbers, with a dash for one no longer on the page; every sentence in a citation', () => {
    expect(citeLabel(rule)).toBe('§3 §–');
    expect(citation({ version: 2, n: 2, ns: [2, 3] })).toBe('v2 §2 §3');
    expect(citation({ version: 1, n: null })).toBe('v1 §?');
  });
  it('UI gate 2 J-M10: a refused, unchecked transition is a danger "Refused" lozenge; the headline counts by filter category', () => {
    expect(RESULT_APPEARANCE.indeterminate).toBe(RESULT_APPEARANCE.block);
    expect(RESULT_LABEL.indeterminate).toMatch(/^Refused/);
    // taste-4 ruling 4: short lozenges; the reason text carries the rest
    expect(RESULT_LABEL.indeterminate).toBe('Refused');
    expect(RESULT_LABEL.not_checked).toBe('Not checked');
    for (const label of Object.values(RESULT_LABEL)) expect(label.split(' ').length, label).toBeLessThanOrEqual(2);
    // the byline's "Active" is ADS success
    expect(STATUS_LABEL.active).toBe('Active');
    expect(STATUS_APPEARANCE.active).toBe('success');
    expect(RESULT_APPEARANCE.not_checked).toBe('warning');
    // Every filter category's label is the lozenge its rows show.
    for (const c of RESULT_CATEGORIES) expect(c.label).toBe(RESULT_LABEL[c.result]);
    const rows: DecisionResultView[] = ['block', 'pass', 'pass', 'indeterminate', 'not_checked', 'not_checked'];
    const counts = resultCounts(rows);
    for (const c of RESULT_CATEGORIES) {
      const expected = rows.filter((r) => r === c.result).length;
      expect(counts.find((x) => x.result === c.result)?.count ?? 0).toBe(expected);
    }
    // A refused row is never counted with the ones let through.
    expect(counts.find((x) => x.result === 'not_checked')?.count).toBe(rows.filter((r) => r === 'not_checked').length);
    expect(resultCounts(['pass']).map((c) => c.result)).toEqual(['block', 'pass']);
  });
});

describe('wordDiff', () => {
  it('marks only the changed words', () => {
    const parts = wordDiff('Refunds over $500 require Finance approval.', 'Refunds over $300 require Finance approval.');
    expect(parts.filter((p) => p.kind === 'del').map((p) => p.text)).toEqual(['$500']);
    expect(parts.filter((p) => p.kind === 'ins').map((p) => p.text)).toEqual(['$300']);
    expect(parts.map((p) => (p.kind === 'del' ? '' : p.text)).join('')).toBe('Refunds over $300 require Finance approval.');
  });
  it('identical text is one unchanged part', () => {
    expect(wordDiff('Same text.', 'Same text.')).toEqual([{ kind: 'same', text: 'Same text.' }]);
  });
});

describe('the panel policy link (brand gate minor 7)', () => {
  const cite = { visible: true, policy: 'Refund & Payments Policy', version: 2, n: 2, ns: [2, 3] };
  it('drops the section numbers when the § chips carry them', () => {
    expect(policyCiteLabel(cite, true)).toBe(`${cite.policy} v${cite.version}`);
    expect(policyCiteLabel(cite, true)).not.toContain('§');
  });
  it('keeps them without chips, and for a page the user cannot see', () => {
    expect(policyCiteLabel(cite, false)).toBe(`${cite.policy} ${citation(cite)}`);
    expect(policyCiteLabel({ ...cite, visible: false }, true)).toBe(`A Rulebook policy (${citation(cite)})`);
  });
});

describe('Decisions: each rule once, one line per row (taste-1 ruling 1)', () => {
  const words = { conditions: rule.conditions, exceptions: [], requirement: rule.requirement, scope: { transitionName: 'Pay refund' } };
  const cite = { policyId: 'p1', policy: 'Refund policy', visible: true, version: 2, n: 2, sentence: 'x', ns: [2], sentences: ['x'] };
  const row = (id: string, over: Partial<DecisionView> = {}): DecisionView => ({
    id, issueKey: `RFS-${id}`, at: '2026-12-12T10:00:00Z', result: 'pass', reason: 'Finance approval found.', rule: words, ruleId: 'r1', cite,
    approvals: [], fieldValues: [], ...over,
  });
  it('one rule line per policy version and rule, in first-seen order, with the rows that share it', () => {
    const rules = decisionRules([
      row('1'),
      row('2', { ruleId: 'r9', cite: { ...cite, policyId: 'p2', policy: 'Vendor policy', version: 1, n: 3, ns: [3, 4] } }),
      row('3'),
      row('4', { rule: undefined, cite: { ...cite, visible: false } }),
      row('5', { rule: undefined, cite: undefined, ruleId: undefined }),
    ]);
    expect(rules.map((r) => [r.chip, r.policy, r.version, r.ids])).toEqual([
      ['§2', 'Refund policy', 2, ['1', '3']],
      ['§3 §4', 'Vendor policy', 1, ['2']],
    ]);
    expect(new Set(rules.map((r) => r.domId)).size).toBe(2);
  });
  it('the same rule in another version is another line', () => {
    expect(decisionRules([row('1'), row('2', { cite: { ...cite, version: 1 } })])).toHaveLength(2);
  });
  it('a row\'s short reason drops the "Not checked: " the lozenge already says', () => {
    expect(shortReason('Not checked: Amount is empty, so Rulebook refused the transition.')).toBe('Amount is empty, so Rulebook refused the transition.');
    // taste-4 ruling 4: a "Refused" row keeps the full reason (the lozenge is short); a "Not checked" row drops the lead
    const refused = 'Not checked: Amount is empty, so Rulebook refused the transition.';
    expect(shortReason(refused, 'indeterminate')).toBe(refused);
    expect(shortReason(NOT_CHECKED_INTERNAL, 'not_checked')).toBe(NOT_CHECKED_INTERNAL.replace(/^Not checked: (.)/, (_, c: string) => c.toUpperCase()));
    expect(shortReason('No Finance approval found.')).toBe('No Finance approval found.');
    expect(shortReason('Blocked by a Rulebook policy (v1 §3).')).toBe('Blocked by a Rulebook policy (v1 §3).');
  });
});
