import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@forge/bridge', () => ({ invoke }));

import { GENERIC_ERROR, call } from './api';
import { isConsentRejection } from './consent';

beforeEach(() => invoke.mockReset());

describe('resolver calls and the consent flow', () => {
  it('passes results through and maps transport failures to the generic error', async () => {
    invoke.mockResolvedValueOnce({ ok: true, data: 1 });
    expect(await call('x')).toEqual({ ok: true, data: 1 });
    invoke.mockResolvedValueOnce(undefined);
    expect(await call('x')).toEqual({ ok: false, error: GENERIC_ERROR });
    invoke.mockRejectedValueOnce(new Error('network down'));
    expect(await call('x')).toEqual({ ok: false, error: GENERIC_ERROR });
  });

  it("rethrows Forge's consent error instead of masking it", async () => {
    const consent = Object.assign(new Error('needs consent'), { name: 'NEEDS_AUTHENTICATION_ERR' });
    invoke.mockRejectedValueOnce(consent);
    await expect(call('x')).rejects.toBe(consent);
    invoke.mockRejectedValueOnce(new Error('Error invoking function: NEEDS_AUTHENTICATION_ERR'));
    await expect(call('x')).rejects.toThrow(/NEEDS_AUTHENTICATION_ERR/);
  });

  it('recognises the consent error by name, code or message only', () => {
    expect(isConsentRejection({ code: 'NEEDS_AUTHENTICATION_ERR' })).toBe(true);
    expect(isConsentRejection('NEEDS_AUTHENTICATION_ERR')).toBe(true);
    expect(isConsentRejection(new Error('Forbidden'))).toBe(false);
    expect(isConsentRejection(null)).toBe(false);
  });
});
