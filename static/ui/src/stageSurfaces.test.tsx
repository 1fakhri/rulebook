import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

// UI gate 2 C-B1a: the rendered surfaces (Atlaskit stubbed as plain elements; root vitest can't load its CSS imports).
vi.mock('@atlaskit/lozenge', () => ({ default: ({ children }: { children: unknown }) => <span data-lozenge="">{children as never}</span> }));

const { StagingStatus } = await import('./components/StagingStatus');
const { stageCard } = await import('./stageCopy');

describe('staged change surfaces render the same version and count', () => {
  const staging = { version: 2, state: 'staged' as const, stagedAt: '2026-12-10T10:00:00Z', notPreviewed: 0, openAffected: 3 };
  it('byline / editor line, then the active line', () => {
    expect(renderToStaticMarkup(<StagingStatus staging={staging} />)).toContain('v2 staged · goes live on publish');
    const live = renderToStaticMarkup(<StagingStatus staging={{ ...staging, state: 'active', flagged: 3 }} />);
    expect(live).toContain('v2 active · 3 requests flagged');
    const expired = renderToStaticMarkup(<StagingStatus staging={{ ...staging, expired: true }} />);
    expect(expired).toContain('Expired');
    expect(expired).not.toContain('>Staged<');
  });
  it('the stage card', () => {
    const c = stageCard(2, 3);
    expect(c.title).toBe('Stage this change as v2');
    expect(c.help).toContain('3 open requests');
  });
});
