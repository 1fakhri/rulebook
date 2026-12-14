import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

// taste-4 ruling 2: plain glyphs at one size (ADS icons stubbed, recording their props; root vitest can't load their CSS).
const icon = (name: string) => ({
  default: ({ size = 'medium', color }: { size?: string; color?: string }) => <svg data-icon={name} data-size={size} data-color={color} />,
});
vi.mock('@atlaskit/icon/core/bug', () => icon('bug'));
vi.mock('@atlaskit/icon/core/epic', () => icon('epic'));
vi.mock('@atlaskit/icon/core/page', () => icon('page'));
vi.mock('@atlaskit/icon/core/story', () => icon('story'));
vi.mock('@atlaskit/icon/core/subtasks', () => icon('subtasks'));
vi.mock('@atlaskit/icon/core/task', () => icon('task'));
vi.mock('@atlaskit/icon/core/work-item', () => icon('work-item'));
vi.mock('@atlaskit/icon/icon-tile', () => ({ default: () => <span data-icon-tile="" /> }));
vi.mock('@atlaskit/avatar', () => ({ default: () => <span />, AvatarContent: () => <span /> }));

const { IssueKey, PageGlyph } = await import('./components/NativeObjects');

describe('native object glyphs', () => {
  it('an issue type without a loaded icon is the plain glyph at 16 px (medium), with no tile', () => {
    for (const [name, glyph] of [['Task', 'task'], ['Bug', 'bug'], ['Refund request', 'work-item']] as const) {
      const html = renderToStaticMarkup(<IssueKey issueKey="RFS-1" type={{ name }} />);
      expect(html, name).toContain(`data-icon="${glyph}" data-size="medium" data-color="currentColor"`);
      expect(html, name).not.toContain('data-icon-tile');
      expect(html, name).toContain('rb-issuetype--glyph');
    }
  });

  it('the page icon is 16 px (medium), as on the buttons', () => {
    expect(renderToStaticMarkup(<PageGlyph />)).toContain('data-icon="page" data-size="medium"');
  });
});
