import { beforeEach, describe, expect, it, vi } from 'vitest';

// post-submit fix A1: no Rovo on the site -> the no-Rovo draft runs at once; a real bridge error keeps the warning.
const bridge = vi.hoisted(() => ({ isEnabled: vi.fn(), open: vi.fn() }));
vi.mock('@forge/bridge', () => ({ router: {}, view: {}, rovo: bridge }));

import { openRovo, openRovoSentence } from './host';
import { NO_ROVO_NOTE, turnIntoRulesFlow } from './rovoFallback';

/** @forge/bridge 7.4's error when the host answers false to openRovo. */
const NOT_HERE = 'Unable to open Rovo Chat due to usage in an unsupported product. Only Confluence, Jira and some Jira Service Management modules are supported at this point.';

describe('openRovo tells "Rovo isn\'t here" from a real bridge error', () => {
  beforeEach(() => {
    bridge.isEnabled.mockReset();
    bridge.open.mockReset();
  });
  it('opened', async () => {
    bridge.isEnabled.mockResolvedValue(true);
    bridge.open.mockResolvedValue(undefined);
    expect(await openRovo('1', 'RFS')).toBe('opened');
  });
  it('Rovo off for the site: unavailable, and Rovo is never opened', async () => {
    bridge.isEnabled.mockResolvedValue(false);
    expect(await openRovo('1', 'RFS')).toBe('unavailable');
    expect(bridge.open).not.toHaveBeenCalled();
  });
  it("the host says Rovo chat can't open here: unavailable", async () => {
    bridge.isEnabled.mockResolvedValue(true);
    bridge.open.mockRejectedValue(new Error(NOT_HERE));
    expect(await openRovo('1', 'RFS')).toBe('unavailable');
  });
  it('isEnabled unsupported, then the host says no: unavailable', async () => {
    bridge.isEnabled.mockRejectedValue(new Error('not supported'));
    bridge.open.mockRejectedValue(new Error(NOT_HERE));
    expect(await openRovo('1', 'RFS')).toBe('unavailable');
  });
  it('any other bridge failure: error (today\'s warning and button)', async () => {
    bridge.isEnabled.mockResolvedValue(true);
    bridge.open.mockRejectedValue(new Error('bridge timed out'));
    expect(await openRovo('1', 'RFS')).toBe('error');
    bridge.open.mockRejectedValue('weird');
    expect(await openRovo('1', 'RFS')).toBe('error');
  });
  it('Try your own keeps its two answers', async () => {
    bridge.isEnabled.mockResolvedValue(true);
    bridge.open.mockRejectedValue(new Error('bridge timed out'));
    expect(await openRovoSentence('s', 'RFS')).toBe('unavailable');
    bridge.open.mockResolvedValue(undefined);
    expect(await openRovoSentence('s', 'RFS')).toBe('opened');
  });
});

describe('Turn into rules: one click without Rovo', () => {
  const drafted = { saved: 2, needsHuman: 1, policyVersion: 1, message: 'Drafted 2 rules.' };
  it('Rovo opened: no draft', async () => {
    const draft = vi.fn();
    expect(await turnIntoRulesFlow(async () => 'opened', draft)).toEqual({ kind: 'opened' });
    expect(draft).not.toHaveBeenCalled();
  });
  it('Rovo unavailable: drafts at once and returns the result', async () => {
    const draft = vi.fn(async () => ({ ok: true as const, data: drafted }));
    expect(await turnIntoRulesFlow(async () => 'unavailable', draft)).toEqual({ kind: 'drafted', data: drafted });
    expect(draft).toHaveBeenCalledTimes(1);
  });
  it('the no-Rovo draft fails: its error, for the existing error handling', async () => {
    const out = await turnIntoRulesFlow(async () => 'unavailable', async () => ({ ok: false as const, error: 'No project access.' }));
    expect(out).toEqual({ kind: 'draft-failed', error: 'No project access.' });
  });
  it('a real bridge error: no draft, today\'s warning', async () => {
    const draft = vi.fn();
    expect(await turnIntoRulesFlow(async () => 'error', draft)).toEqual({ kind: 'rovo-error' });
    expect(draft).not.toHaveBeenCalled();
  });
  it('the note is quiet and plain', () => {
    expect(NO_ROVO_NOTE).toBe("Rovo isn't on this site, so Rulebook drafted these with its built-in reader.");
  });
});
