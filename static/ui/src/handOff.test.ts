import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/bridge', () => ({ router: {}, rovo: {}, view: {} }));
const { HAND_OFF_ACTION, copyText, handOffText, handsOffApproval } = await import('./handOff');
const { editorLink, editorPathFromLocalId } = await import('./host');

// round-2 fix 6: a finance lead who edits the page but isn't a Jira admin hands approval to a project admin
describe('the approval hand-off', () => {
  it('only a page editor who is not an admin of the linked project gets it', () => {
    const cases: [{ canEdit: boolean; canEditPage?: boolean }, string | undefined, boolean][] = [
      [{ canEdit: false, canEditPage: true }, 'RFS', true],
      [{ canEdit: true, canEditPage: true }, 'RFS', false], // an admin approves
      [{ canEdit: false, canEditPage: false }, 'RFS', false], // a viewer: "You can read these rules"
      [{ canEdit: false }, 'RFS', false], // an older server: no hand-off
      [{ canEdit: false, canEditPage: true }, undefined, false], // unlinked: no project to name
    ];
    for (const [s, key, want] of cases) expect(handsOffApproval(s, key), JSON.stringify([s, key])).toBe(want);
  });

  it('the words name the project; the action is the one button', () => {
    for (const key of ['RFS', 'FIN']) expect(handOffText(key)).toBe(`A project admin for ${key} approves these rules`);
    expect(HAND_OFF_ACTION).toBe('Copy link for a project admin');
  });

  it("the link is the editor's URL for this page", () => {
    const appId = '00000000-0000-4000-8000-000000000000';
    const envId = '00000000-0000-4000-8000-000000000001';
    const host = { siteUrl: 'https://sample.atlassian.net', localId: `ari:cloud:ecosystem::extension/${appId}/${envId}/static/rulebook-editor` };
    const pageId = '424242';
    expect(editorLink(host, pageId)).toBe(`${host.siteUrl}${editorPathFromLocalId(host.localId)}?pageId=${pageId}`);
    expect(editorLink(host, pageId)).toBe(`${host.siteUrl}/wiki/apps/${appId}/${envId}/rulebook?pageId=${pageId}`);
    expect(editorLink({ localId: 'not-an-ari' }, pageId)).toBeNull();
  });

  it('copies with the clipboard, else the legacy copy, else says it failed (the link is then shown)', async () => {
    const link = 'https://sample.atlassian.net/wiki/apps/a/b/rulebook?pageId=1';
    const writes: string[] = [];
    const ok = { writeText: async (t: string) => void writes.push(t) };
    const denied = { writeText: async () => { throw new Error('NotAllowedError'); } };
    const legacy = vi.fn(() => true);
    expect(await copyText(link, { clipboard: ok, legacyCopy: legacy })).toBe(true);
    expect(writes).toEqual([link]);
    expect(legacy).not.toHaveBeenCalled();
    expect(await copyText(link, { clipboard: denied, legacyCopy: legacy })).toBe(true);
    expect(legacy).toHaveBeenCalledWith(link);
    expect(await copyText(link, { clipboard: denied, legacyCopy: () => false })).toBe(false);
    expect(await copyText(link, { clipboard: null })).toBe(false);
  });
});
