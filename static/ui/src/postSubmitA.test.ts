import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { UNPUBLISHED_EDIT_LINE, bylineMeta } from './bylineCopy';
import type { PolicyState } from './types';

const stateOf = async (view: string, name: string): Promise<PolicyState> => {
  const { SCENARIOS } = await import('../dev/fixtures');
  const r = SCENARIOS.find((s) => s.view === view && s.name === name)!.responses.getPolicyState as { ok: true; data: PolicyState };
  return r.data;
};

// post-submit fix A3: with an unpublished edit, the byline says what is in force, and the edit on its own line.
describe('byline with an unpublished edit', () => {
  it('the header says what is in force, never "Unpublished edit"', async () => {
    const s = await stateOf('byline', 'page-draft');
    expect(s.pageDraftDiffers).toBe(true);
    const meta = bylineMeta(s);
    expect(meta.startsWith(`In force · v${s.policy!.activeVersion} since `)).toBe(true);
    expect(meta).not.toContain('Unpublished');
    expect(meta).toContain(`Project ${s.policy!.projectKey}`);
  });
  it('the edit is said apart, naming the action that previews it', () => {
    expect(UNPUBLISHED_EDIT_LINE).toBe('You have an unpublished edit. Preview impact shows what it would change.');
  });
  it('no unpublished edit: the line is as before', async () => {
    const s = await stateOf('byline', 'rules');
    expect(s.pageDraftDiffers).toBeFalsy();
    expect(bylineMeta(s)).toMatch(new RegExp(`^v${s.policy!.activeVersion} since [^·]+ · Project ${s.policy!.projectKey}$`));
  });
  it('the byline view shows the line only with an unpublished edit, beside the Preview impact action', () => {
    const src = readFileSync(fileURLToPath(new URL('./views/Byline.tsx', import.meta.url)), 'utf8');
    expect(src).toContain("const unpublishedEdit = !!state.pageDraftDiffers && !staged;");
    expect(src).toMatch(/\{unpublishedEdit && <p className="rb-p">\{UNPUBLISHED_EDIT_LINE\}<\/p>\}\s*<div className="rb-row">\s*\{primary &&/);
    expect(src).toContain("{ label: 'Preview impact', run: () => toEditor({ view: 'preview' }), busy: 'open' as const }");
  });
});

// post-submit fix A2: the coach mark is in the flow (it pushes the sentences down), never laid over text or rules.
describe('coach mark placement', () => {
  const css = readFileSync(fileURLToPath(new URL('./styles.css', import.meta.url)), 'utf8');
  const rule = (selector: string): Record<string, string> => {
    const m = new RegExp(`(?:^|\\n)${selector.replace(/[.>]/g, (c) => `\\${c}`)} \\{([^}]*)\\}`).exec(css);
    if (!m) throw new Error(`no rule for ${selector}`);
    return Object.fromEntries(m[1].split(';').map((d) => d.split(/:(.*)/s).slice(0, 2).map((x) => x.trim())).filter((d) => d.length === 2 && d[0]));
  };
  it('wide and narrow: not absolutely positioned, no z-index, no offsets', () => {
    for (const sel of ['.rb-coach', '.rb-pair > .rb-coach']) {
      const r = rule(sel);
      expect(r.position ?? 'relative', sel).toBe('relative');
      expect(r['z-index'], sel).toBeUndefined();
      expect(r.top, sel).toBeUndefined();
      expect(r.left, sel).toBeUndefined();
    }
    // only its arrow (::before) is positioned, inside the mark
    expect(css).not.toMatch(/\.rb-coach(?![-:\w])[^{,]*\{[^}]*position:\s*(absolute|fixed|sticky)/);
  });
  it('same copy and dismissal', () => {
    const src = readFileSync(fileURLToPath(new URL('./components/CoachMark.tsx', import.meta.url)), 'utf8');
    expect(src).toContain('Every rule cites its sentence');
    expect(src).toContain("e.key === 'Escape'");
    expect(src).toContain('Got it');
  });
});
