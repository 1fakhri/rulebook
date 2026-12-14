import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApprovalMark, REQUESTER_MARK } from './components/ApprovalMark';

/** Task 16p bug 2: the issue panel's evidence lists a self-approval, marked as the requester's (it never counts). */
describe('an approval in the issue panel evidence', () => {
  const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&#x27;/g, "'");
  it("the requester's own approval reads \"requester: doesn't count\", never the group", () => {
    const html = renderToStaticMarkup(<ApprovalMark a={{ displayName: 'Fakhri', inGroup: true, requester: true }} group="Finance" />);
    expect(REQUESTER_MARK).toBe("requester: doesn't count");
    expect(text(html)).toBe(` · ${REQUESTER_MARK}`);
    expect(html).not.toContain('Finance');
  });
  it('others read as before: the group, or "not in" the group', () => {
    expect(text(renderToStaticMarkup(<ApprovalMark a={{ displayName: 'Dana', inGroup: true, group: 'Finance' }} group="Finance" />))).toBe(' · Finance');
    expect(text(renderToStaticMarkup(<ApprovalMark a={{ displayName: 'Priya', inGroup: false }} group="Finance" />))).toBe(' · not in Finance');
    expect(renderToStaticMarkup(<ApprovalMark a={{ displayName: 'Old' }} />)).toBe('');
  });
});
