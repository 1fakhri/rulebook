import { describe, expect, it, vi } from 'vitest';

// errorCopy is pure; the component's design-system import (CSS-in-JS) is not needed here.
vi.mock('@atlaskit/section-message', () => ({ default: () => null, SectionMessageAction: () => null }));
import { errorCopy } from './components/LoadError';
import { LIMIT_MESSAGE } from '../../../src/security/limits';

describe('errorCopy (security gate 2 M1(a): browse refusals)', () => {
  it("shows the limiter's own copy, with retry, in the view's usual error", () => {
    for (const [what, where] of [['the decisions', 'Jira'], ['this policy', 'Confluence'], ['Rulebook for this request', 'Jira']]) {
      const c = errorCopy(LIMIT_MESSAGE, what, where);
      expect(c.body).toBe(LIMIT_MESSAGE);
      expect(c.retry).toBe(true);
      expect(c.title).toBe(`${what.charAt(0).toUpperCase()}${what.slice(1)} didn't load`);
    }
  });
});
