import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/bridge', () => ({ router: {}, rovo: {}, view: {} }));

import { ruleIdFrom } from './host';

describe('ruleIdFrom (the #rule=<id> deep link)', () => {
  it('reads a valid id from a hash, a query or a full URL', () => {
    expect(ruleIdFrom('#rule=r-refund-50-v2')).toBe('r-refund-50-v2');
    expect(ruleIdFrom('?x=1&rule=abc')).toBe('abc');
    expect(ruleIdFrom('https://x.atlassian.net/jira/apps/a/b#rule=abc')).toBe('abc');
  });

  it('a malformed escape means no focus, never a crash, and the next source is still read', () => {
    expect(() => ruleIdFrom('#rule=%E0%A4%A')).not.toThrow();
    expect(ruleIdFrom('#rule=%E0%A4%A')).toBeUndefined();
    expect(ruleIdFrom('#rule=%', '#rule=ok-1')).toBe('ok-1');
  });

  it('refuses ids outside the allowed shape', () => {
    expect(ruleIdFrom("#rule=x'%20OR%201=1")).toBeUndefined();
    expect(ruleIdFrom(undefined, null, '')).toBeUndefined();
  });
});
