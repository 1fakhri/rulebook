import { describe, expect, it } from 'vitest';
import { matchSentences, sentenceId, splitSentences, PolicyTooLargeError, MAX_SENTENCES } from '../../src/domain/sentences';
import { POLICY_XHTML, THRESHOLD } from '../fixtures/policies';

const plainOf = (xhtml: string) => splitSentences(xhtml).map((s) => s.text);

describe('splitSentences', () => {
  it('splits storage XHTML into sentences ignoring markup', () => {
    const texts = plainOf(POLICY_XHTML);
    expect(texts).toEqual([
      'Refund policy',
      `Refunds above $${THRESHOLD} require Finance approval before the refund is paid.`,
      'Enterprise customers are exempt from this rule.',
      'Refunds up to $1.5k are logged weekly!',
      'Questions go to support.',
      'Is that clear?',
    ]);
    expect(texts.join('')).not.toMatch(/[<>]/);
    expect(splitSentences(POLICY_XHTML).map((s) => s.index)).toEqual(texts.map((_, i) => i));
  });

  it('stable id for same text after whitespace/case changes', () => {
    const base = 'Refunds above $500 require Finance approval.';
    const variant = '  refunds   ABOVE $500\n require finance approval  ';
    expect(sentenceId(variant)).toBe(sentenceId(base));
    expect(sentenceId(base)).toMatch(/^[0-9a-f]{10}$/);
    expect(sentenceId('Refunds above $300 require Finance approval.')).not.toBe(sentenceId(base));
  });

  it('throws a typed error over 200 sentences or 60 KB', () => {
    const many = Array.from({ length: MAX_SENTENCES + 1 }, (_, i) => `<p>Sentence number ${i}.</p>`).join('');
    expect(() => splitSentences(many)).toThrow(PolicyTooLargeError);
    expect(() => splitSentences('<p>' + 'a'.repeat(61 * 1024) + '</p>')).toThrow(PolicyTooLargeError);
    const ok = Array.from({ length: MAX_SENTENCES }, (_, i) => `<p>Sentence number ${i}.</p>`).join('');
    expect(splitSentences(ok)).toHaveLength(MAX_SENTENCES);
  });
});

describe('matchSentences', () => {
  it('matchSentences marks $500→$300 as changed, reorder as moved, split as removed+added', () => {
    const s = (xs: string[]) => splitSentences(xs.map((x) => `<p>${x}</p>`).join(''));
    const a = 'Refunds above $500 require Finance approval before the refund is paid.';
    const a2 = a.replace('$500', '$300');
    const b = 'Enterprise customers are exempt from this rule.';
    const c = 'Escalations go to the duty manager and the incident channel must be notified.';
    const cPart1 = 'Escalations go to the duty manager.';
    const cPart2 = 'The incident channel must be notified.';

    const changed = matchSentences(s([a, b]), s([a2, b]));
    expect(changed.map((d) => d.kind)).toEqual(['changed', 'same']);
    expect(changed[0].before).toBe(a);
    expect(changed[0].after).toBe(a2);

    const moved = matchSentences(s([a, b, c]), s([b, c, a]));
    expect(moved.filter((d) => d.kind === 'moved')).toHaveLength(1);
    expect(moved.filter((d) => d.kind === 'moved')[0].after).toBe(a);
    expect(moved.filter((d) => d.kind === 'same')).toHaveLength(2);

    const split = matchSentences(s([a, c]), s([a, cPart1, cPart2]));
    expect(split.filter((d) => d.kind === 'removed').map((d) => d.before)).toEqual([c]);
    expect(split.filter((d) => d.kind === 'added').map((d) => d.after)).toEqual([cPart1, cPart2]);
    expect(split.filter((d) => d.kind === 'same')).toHaveLength(1);
  });
});
