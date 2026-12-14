import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

// taste-4 ruling 3: at most one meta line per block (Atlaskit stubbed; root vitest can't load its CSS imports).
vi.mock('@atlaskit/section-message', () => ({
  default: ({ children, title }: { children: unknown; title: string }) => <section title={title}>{children as never}</section>,
  SectionMessageAction: ({ children }: { children: unknown }) => <button type="button">{children as never}</button>,
}));

const { versionMeta, coverageLead } = await import('./editorCopy');
const { stagedMessage } = await import('./stageCopy');
const { sentenceDiffItems } = await import('./components/SentenceDiff');
const { NeedsHuman } = await import('./components/NeedsHuman');

type Policy = Parameters<typeof versionMeta>[0];
const policy = (o: Partial<NonNullable<Policy>>) => ({ latestVersion: 1, activeVersion: null, projectKey: 'RFS', ...o }) as NonNullable<Policy>;
const sentences = (text: string) => text.split(/(?<=\.)\s+/).filter(Boolean).length;

describe('editor header: one line', () => {
  it('a first version waiting for approval: "v1 · live once approved · RFS"', () => {
    const p = policy({ latestVersion: 1, activeVersion: null });
    expect(versionMeta(p, true)).toBe(`v${p.latestVersion} · live once approved · ${p.projectKey}`);
  });
  it('a new version over one in force, then the version in force alone (no dates: the rule groups carry them)', () => {
    const p = policy({ latestVersion: 2, activeVersion: 1, activeSince: '2026-11-26T10:00:00Z' } as never);
    expect(versionMeta(p, true)).toBe(`v${p.latestVersion} · live on the next page publish once approved · ${p.projectKey}`);
    const live = policy({ latestVersion: 1, activeVersion: 1 });
    expect(versionMeta(live, false)).toBe(`v${live.activeVersion} · ${live.projectKey}`);
    expect(versionMeta(live, false)).not.toMatch(/since|drafted/);
  });
  it('the coverage figure moves to the needs-a-human line, counted from the state', () => {
    const c = { version: 2, mapped: 2, total: 8, needsHuman: 1, text: '' };
    expect(coverageLead(c, 1)).toBe(`v${c.version}: ${c.mapped} of ${c.total} sentences mapped`);
    expect(coverageLead({ ...c, version: 1 }, 1)).toBe(`${c.mapped} of ${c.total} sentences mapped`);
    const items = ['"Refunds for customers in a billing dispute…": relies on judgment.'];
    const html = renderToStaticMarkup(<NeedsHuman items={items} collapsed coverage={coverageLead(c, 1)} />);
    expect(html).toContain(`${coverageLead(c, 1)} · ${items.length} sentence needs a human`);
    // no items: the figure alone, no warning
    expect(renderToStaticMarkup(<NeedsHuman items={[]} collapsed coverage="8 of 8 sentences mapped" />)).toContain('8 of 8 sentences mapped');
  });
});

describe('staged banner: one short sentence', () => {
  it('its title is the waiting state; the sentence says it moves on by itself and the open requests it comments on', () => {
    const staging = { version: 2, state: 'staged' as const, stagedAt: '2026-12-10T10:00:00Z', notPreviewed: 1, openAffected: 3 };
    const m = stagedMessage(staging);
    // round-2 fix 7: the explicit waiting state
    expect(m.title).toBe(`Staged as v${staging.version} · waiting for the page to be published with this text`);
    expect(m.body).toMatch(/^This updates on its own when the publish lands/);
    expect(sentences(m.body)).toBe(1);
    expect(m.body).toContain(`${staging.openAffected} open requests`);
    expect(sentences(stagedMessage({ ...staging, openAffected: 0 }).body)).toBe(1);
  });
});

describe('preview diff: no "Previewed as a rule change" line', () => {
  it('a previewed sentence has no note; one not previewed keeps its reason', () => {
    const [changed, added] = sentenceDiffItems(
      [
        { kind: 'changed', before: 'Refunds over $500 need Finance approval.', after: 'Refunds over $300 need Finance approval.', preview: 'previewed' },
        { kind: 'added', after: 'New cards should be checked where appropriate.', preview: 'not_previewed', reason: 'needs a human; not previewed' },
      ],
      [],
    );
    expect(changed.note).toBeUndefined();
    expect(String(added.note)).toMatch(/^Added · Not previewed: needs a human$/);
  });
});
