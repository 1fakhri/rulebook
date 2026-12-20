import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlatformError, errorTag, failedCallOf } from '../../src/platform/http';
import { EDITOR_GENERIC, editorResolver } from '../../src/resolvers/editor';

// Task C3: a generic failure says which platform call failed and how (its name and HTTP status, nothing else).
afterEach(() => vi.restoreAllMocks());

describe('errorTag and failedCallOf', () => {
  it('a PlatformError gives its call name and status; anything else only its class', () => {
    expect(errorTag(new PlatformError(403, 'getGroupNames'))).toBe('PlatformError getGroupNames 403');
    expect(errorTag(new PlatformError(0, 'bulkChangelogs', 'TRUNCATED'))).toBe('PlatformError bulkChangelogs truncated');
    expect(errorTag(new TypeError('secret 98304 customfield_10050'))).toBe('TypeError');
    expect(errorTag('a string')).toBe('UnknownError');
    expect(failedCallOf(new PlatformError(404, 'getRequestTypeNames'))).toEqual({ what: 'getRequestTypeNames', status: 404 });
    expect(failedCallOf(new Error('x'))).toBeUndefined();
    // a call name that isn't a plain identifier is never passed on
    expect(failedCallOf(new PlatformError(500, 'get /rest/api/3/issue/KAN-1'))).toBeUndefined();
  });
});

describe('editorResolver on a platform failure', () => {
  it('logs "editor resolver failed (PlatformError getGroupNames 403)" and tells the UI which read failed', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await editorResolver(async () => {
      throw new PlatformError(403, 'getGroupNames');
    }, () => ({}) as never)({ payload: {}, context: {} });
    expect(out).toEqual({ ok: false, error: EDITOR_GENERIC, failed: { what: 'getGroupNames', status: 403 } });
    expect(spy).toHaveBeenCalledWith('editor resolver failed (PlatformError getGroupNames 403)');
  });
  it('any other failure: the generic answer, no call named', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await editorResolver(async () => {
      throw new RangeError('boom');
    }, () => ({}) as never)({ payload: {}, context: {} });
    expect(out).toEqual({ ok: false, error: EDITOR_GENERIC });
    expect(spy).toHaveBeenCalledWith('editor resolver failed (RangeError)');
  });
});
