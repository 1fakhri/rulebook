import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/resolver', () => ({
  default: class {
    define() {}
    getDefinitions() {
      return () => ({});
    }
  },
}));

describe('validator stub', () => {
  it('allows every transition', async () => {
    const { validate } = await import('./index');
    expect(await validate()).toEqual({ result: true });
  });
});
