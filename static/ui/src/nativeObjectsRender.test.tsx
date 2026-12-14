import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

// taste-4 ruling 2 and taste-5 ruling 6: icons at one size, no stand-in glyph (ADS icons stubbed, recording their props; root vitest can't load their CSS).
const icon = (name: string) => ({
  default: ({ size = 'medium', color }: { size?: string; color?: string }) => <svg data-icon={name} data-size={size} data-color={color} />,
});
vi.mock('@atlaskit/icon/core/page', () => icon('page'));
vi.mock('@atlaskit/icon/icon-tile', () => ({ default: () => <span data-icon-tile="" /> }));
vi.mock('@atlaskit/avatar', () => ({ default: () => <span />, AvatarContent: () => <span /> }));

const { IssueKey, PageGlyph } = await import('./components/NativeObjects');

describe('native object glyphs', () => {
  // taste-5 ruling 6: ADS's task and work-item glyphs are a tick in a box, which read as checkboxes
  it('an issue type without its own icon shows no glyph: the key stands alone, the type is still read out', () => {
    for (const name of ['Task', 'Bug', 'Refund request']) {
      const html = renderToStaticMarkup(<IssueKey issueKey="RFS-1" type={{ name }} />);
      expect(html, name).not.toMatch(/<svg|data-icon|data-icon-tile|rb-issuetype/);
      expect(html, name).toContain(`<span class="rb-visually-hidden">${name} </span><span class="rb-num">RFS-1</span>`);
    }
    expect(renderToStaticMarkup(<IssueKey issueKey="RFS-2" />)).toBe('<span class="rb-issue-key"><span class="rb-num">RFS-2</span></span>');
  });

  it("Jira's own icon, while it loads, holds its 16 px place (decorative), so the key doesn't shift", () => {
    const html = renderToStaticMarkup(<IssueKey issueKey="RFS-3" type={{ name: 'Task', iconUrl: 'https://example.atlassian.net/icon.svg' }} />);
    expect(html).toContain('<span class="rb-issuetype" aria-hidden="true"></span>');
    expect(html).not.toMatch(/<svg|data-icon/);
  });

  it('the page icon is 16 px (medium), as on the buttons', () => {
    expect(renderToStaticMarkup(<PageGlyph />)).toContain('data-icon="page" data-size="medium"');
  });
});
