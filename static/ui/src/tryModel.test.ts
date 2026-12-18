import { describe, expect, it } from 'vitest';
import { MAX_TRY_CHARS, TRY_EXAMPLE } from '../../../src/domain/trySentence';
import { canDraft, counterState, namedTransition, needsHumanText, draftHint, addedStep, tryErrorCopy } from './tryModel';

describe('Try your own counter', () => {
  it('counts live and stays within the limit at exactly 500', () => {
    expect(counterState('')).toMatchObject({ count: 0, over: false, label: '0 / 500', error: null, announce: '' });
    expect(counterState(TRY_EXAMPLE)).toMatchObject({ count: TRY_EXAMPLE.length, over: false, label: `${TRY_EXAMPLE.length} / 500` });
    expect(counterState('a'.repeat(MAX_TRY_CHARS))).toMatchObject({ count: 500, over: false, error: null });
  });

  it('over 500: an error, Draft disabled, nothing cut', () => {
    const text = 'a'.repeat(MAX_TRY_CHARS + 12);
    const c = counterState(text);
    expect(c).toMatchObject({ count: 512, over: true, label: '512 / 500', announce: '12 characters over the 500 limit' });
    expect(c.error).toBe('This sentence is 512 characters. Rulebook reads at most 500: shorten it, nothing is cut for you.');
    expect(canDraft(text, 'PAY', '31')).toBe(false);
    expect(text.length).toBe(512);
  });

  it('counts characters as people do (an emoji once)', () => {
    expect(counterState('😀é').count).toBe(2);
  });

  it('Draft needs a sentence, a project and a transition', () => {
    expect(canDraft(TRY_EXAMPLE, 'PAY', '31')).toBe(true);
    expect(canDraft('   ', 'PAY', '31')).toBe(false);
    expect(canDraft(TRY_EXAMPLE, null, '31')).toBe(false);
    expect(canDraft(TRY_EXAMPLE, 'PAY', null)).toBe(false);
  });

  it('preselects the transition the sentence names', () => {
    const ts = [{ id: '31', name: 'Pay refund' }, { id: '21', name: 'Approve refund' }];
    expect(namedTransition(TRY_EXAMPLE, ts)).toBe('31');
    expect(namedTransition('Refunds over $500 require Finance approval.', ts)).toBeNull();
  });
});

describe('Try your own needs-a-human copy', () => {
  it('reads as a sentence either way', () => {
    expect(needsHumanText('is phrased as a suggestion ("may", "should", "usually" or similar), not a firm requirement')).toBe(
      'The sentence is phrased as a suggestion (“may”, “should”, “usually” or similar), not a firm requirement.',
    );
    expect(needsHumanText('no group named "Legal" in Jira')).toBe('No group named “Legal” in Jira.');
    expect(needsHumanText('it names the step “Pay refund”, but you picked “Approve refund”. Pick that transition, or change the sentence')).toMatch(
      /^It names the step .* change the sentence\.$/,
    );
  });
});

describe('Try your own (UI gate 2 J-M4, J-M7, J-M13)', () => {
  it('says why Draft is disabled', () => {
    expect(draftHint('', null, null)).toBe('Add a sentence, a project and a transition to draft.');
    expect(draftHint('Refunds over $500 need Finance approval.', 'RFS', null)).toBe('Choose a transition to draft.');
    expect(draftHint('Refunds over $500 need Finance approval.', null, null)).toBe('Choose a project and a transition to draft.');
    expect(draftHint('x', 'RFS', '31')).toBeNull();
    expect(draftHint('x'.repeat(501), 'RFS', '31')).toBeNull();
  });
  it('splits a completed sentence into what was written and what Rulebook added', () => {
    const sentence = 'Every refund over $50 needs Support leads approval before Approve refund.';
    expect(addedStep('Every refund over $50 needs Support leads approval.', sentence)).toEqual({
      written: 'Every refund over $50 needs Support leads approval',
      added: 'before Approve refund',
    });
    expect(addedStep(sentence, sentence)).toBeNull();
  });
  it('names what failed and keeps the sentence', () => {
    const generic = tryErrorCopy("Rulebook couldn't do that right now. Try again in a moment.", 'RFS');
    expect(generic).toEqual({
      title: "Rulebook couldn't draft this sentence",
      body: "Jira didn't answer while Rulebook read RFS's fields, groups and transitions. Your sentence is kept.",
      retry: true,
      tone: 'error',
    });
    expect(tryErrorCopy("You don't have permission for this.", 'RFS')).toMatchObject({ retry: false, tone: 'warning' });
    expect(tryErrorCopy('No group named Legal.', 'RFS').body).toBe('No group named Legal. Your sentence is kept.');
  });
});

// taste-4 ruling 7: "Sentences to try".
describe('sentences to try', async () => {
  const { TRY_SENTENCES, exampleTransition } = await import('./tryModel');
  const { draftSentence } = await import('../../../src/resolvers/tryOwn');
  const { TRY_EXAMPLE: EXAMPLE, TRY_PRIORITY_EXAMPLE } = await import('../../../src/domain/trySentence');
  const ts = [{ id: '31', name: 'Pay refund' }, { id: '21', name: 'Approve refund' }, { id: '41', name: 'Close request' }];

  it('3 to 5 one-click sentences: the sample domain first (an amount, then a field value), then other domains', () => {
    expect(TRY_SENTENCES.length).toBeGreaterThanOrEqual(3);
    expect(TRY_SENTENCES.length).toBeLessThanOrEqual(5);
    expect(TRY_SENTENCES[0].text).toBe(EXAMPLE);
    expect(TRY_SENTENCES[1].text).toBe('High priority requests require Finance approval before Pay refund.');
    expect(TRY_SENTENCES[1].text).toBe(TRY_PRIORITY_EXAMPLE);
    expect(TRY_SENTENCES.slice(2).every((x) => !/refund/i.test(x.text))).toBe(true);
  });

  it('picks a transition only when the project has one whose name fits; otherwise none', () => {
    expect(exampleTransition(TRY_SENTENCES[0], ts)).toBe('31');
    expect(exampleTransition(TRY_SENTENCES[1], ts)).toBe('31');
    for (const ex of TRY_SENTENCES.slice(2)) expect(exampleTransition(ex, ts), ex.text).toBeNull();
    const invoices = TRY_SENTENCES.find((x) => x.steps.includes('Pay vendor'))!;
    expect(exampleTransition(invoices, [...ts, { id: '77', name: 'pay  vendor' }])).toBe('77');
    // two transitions of the same name: ambiguous, left for the person
    expect(exampleTransition(invoices, [{ id: '1', name: 'Pay vendor' }, { id: '2', name: 'Pay vendor' }])).toBeNull();
  });

  it("each draft on a project without its step once a transition is picked (Rulebook's strict reader)", () => {
    const fields = [{ id: 'amount', name: 'Amount', type: 'number' as const }, { id: 'priority', name: 'Priority', type: 'option' as const }];
    const transitions = ts.map((t) => ({ ...t, toStatusId: `s${t.id}` }));
    for (const ex of TRY_SENTENCES) {
      const d = draftSentence({ id: 'x', index: 0, text: ex.text } as never, { fields, transitions, groups: ['Finance'] } as never, 'RFS', '31');
      expect(d.candidate, `${ex.text}: ${d.reason ?? ''}`).toBeDefined();
    }
  });
});
