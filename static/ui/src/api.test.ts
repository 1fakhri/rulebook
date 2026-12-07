import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@forge/bridge', () => ({ invoke }));

import { GENERIC_ERROR, api, call, consentSafe } from './api';
import { NEEDS_ACCESS_COPY, isConsentRejection } from './consent';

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

  it('views catch the consent error: onConsent fires and the call becomes a plain failure, never a rejection', async () => {
    let asked = 0;
    const safe = consentSafe(() => asked++);
    invoke.mockRejectedValueOnce({ code: 'NEEDS_AUTHENTICATION_ERR' });
    expect(await safe(api.getPolicyState('1'))).toEqual({ ok: false, error: NEEDS_ACCESS_COPY });
    expect(asked).toBe(1);
    invoke.mockResolvedValueOnce({ ok: true, data: { pageId: '1' } });
    expect(await safe(api.getPolicyState('1'))).toEqual({ ok: true, data: { pageId: '1' } });
    expect(await safe(Promise.reject(new Error('boom')))).toEqual({ ok: false, error: GENERIC_ERROR });
    expect(asked).toBe(1);
    expect(NEEDS_ACCESS_COPY).toMatch(/^Choose Allow access in the prompt, then Try again\./);
  });

  it('recognises the consent error by name, code or message only', () => {
    expect(isConsentRejection({ code: 'NEEDS_AUTHENTICATION_ERR' })).toBe(true);
    expect(isConsentRejection('NEEDS_AUTHENTICATION_ERR')).toBe(true);
    expect(isConsentRejection(new Error('Forbidden'))).toBe(false);
    expect(isConsentRejection(null)).toBe(false);
  });
});
