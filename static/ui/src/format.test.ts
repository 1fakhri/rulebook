import { describe, expect, it } from 'vitest';
import { ruleSentence } from '../../../src/domain/ruleWords';
import { RESULT_LABEL, citation, citeLabel } from './format';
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
  it('one "Not checked" label for both unchecked results', () => {
    expect(RESULT_LABEL.indeterminate).toBe('Not checked');
    expect(RESULT_LABEL.not_checked).toBe('Not checked');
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
