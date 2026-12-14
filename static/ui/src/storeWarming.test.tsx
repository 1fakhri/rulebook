import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

// Task 16n: the calm state (Atlaskit stubbed; root vitest can't load its CSS imports).
vi.mock('@atlaskit/spinner', () => ({ default: ({ label }: { label?: string }) => <span data-spinner="" aria-label={label} /> }));
const { StoreWarming } = await import('./components/StoreWarming');

describe('the "Setting up Rulebook" state (Task 16n)', () => {
  it('is an ADS spinner with the copy, announced politely, never an error message', () => {
    const html = renderToStaticMarkup(<StoreWarming />);
    expect(html).toContain('data-spinner');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('Setting up Rulebook on this site…');
    expect(html).toContain('This takes up to a minute after install.');
    expect(html).not.toMatch(/didn't load|error|Try again/i);
  });
});
