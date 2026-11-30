import { describe, expect, it } from 'vitest';
import { citeLabel, ruleLine } from './format';
import { wordDiff } from './textDiff';
import type { RuleView } from './types';

const rule: RuleView = {
  id: 'r1', version: 1, status: 'active', sentenceIds: ['a', 'b'],
  cites: [{ sentenceId: 'a', n: 3, text: '', changed: false }, { sentenceId: 'b', n: null, text: '', changed: true }],
  scope: { projectKey: 'RFS', transitionId: '31', transitionName: 'Pay refund', toStatusId: '1' },
  conditions: [{ fieldId: 'f', fieldName: 'Amount', op: '>', value: 5000 }],
  exceptions: [{ fieldId: 'p', fieldName: 'Customer plan', op: '!=', value: 'Enterprise' }],
  requirement: { group: 'Finance', minCount: 2 },
};

describe('rule copy', () => {
  it('reads as one line with the requirement', () => {
    expect(ruleLine(rule)).toBe('Amount > $5,000, unless Customer plan ≠ Enterprise → 2 Finance approvals before Pay refund');
    expect(ruleLine({ ...rule, conditions: [], exceptions: [], requirement: { group: 'Legal', minCount: 1 } })).toBe(
      'Every request → Legal approval before Pay refund',
    );
  });
  it('formats amounts as dollars, other numbers plainly', () => {
    expect(ruleLine({ ...rule, conditions: [{ fieldId: 'd', fieldName: 'Days open', op: '>', value: 1500 }], exceptions: [] })).toMatch(/^Days open > 1,500 /);
  });
  it('cites sentence numbers, with a dash for one no longer on the page', () => {
    expect(citeLabel(rule)).toBe('§3 §–');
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
