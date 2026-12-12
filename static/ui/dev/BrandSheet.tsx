/**
 * DEV HARNESS ONLY. The brand layer on one sheet (/?view=brand&state=sheet): the § glyph at 16, 24 and 48 px, the
 * wordmark (full and compact), the product header with an action, the § chips and quote rule, an inserted-text
 * underline, and the manifest's app icon (static/icons/rulebook.svg, the file Forge serves) on light and dark grounds.
 */
import Button from '@atlaskit/button/new';
import iconUrl from '../../icons/rulebook.svg?url';
import { ProductHeader, SectionGlyph, Wordmark } from '../src/components/Brand';
import { PolicyQuote } from '../src/components/PolicyQuote';

const row = { display: 'flex', alignItems: 'center', gap: 'var(--ds-space-300)', flexWrap: 'wrap' as const };
const label = 'rb-meta';

export function BrandSheet() {
  return (
    <main className="rb-editor rb-stack-300" style={{ paddingBottom: 'var(--ds-space-400)' }}>
      <ProductHeader context="Impact preview" actions={<Button>View page</Button>} />
      <section className="rb-stack-100" aria-label="Glyph sizes">
        <p className={label}>§ glyph, color.text.accent.teal, at 16, 24 and 48 px</p>
        <div style={row}>
          <SectionGlyph size={16} />
          <SectionGlyph size={24} />
          <SectionGlyph size={48} />
        </div>
      </section>
      <section className="rb-stack-100" aria-label="Wordmark">
        <p className={label}>Wordmark, full and compact (byline popup)</p>
        <div style={row}>
          <Wordmark />
          <Wordmark compact />
        </div>
      </section>
      <section className="rb-stack-100" aria-label="App icon">
        <p className={label}>App icon (manifest resource icons;rulebook.svg) at 16, 24 and 48 px, on light and dark grounds</p>
        <div style={row}>
          {(['#FFFFFF', '#1F1F21'] as const).map((bg) => (
            <div key={bg} style={{ ...row, background: bg, padding: 'var(--ds-space-150)', borderRadius: 'var(--ds-radius-small)' }}>
              {[16, 24, 48].map((s) => (
                <img key={s} src={iconUrl} width={s} height={s} alt="" />
              ))}
            </div>
          ))}
        </div>
      </section>
      <section className="rb-stack-100" aria-label="Signature accent">
        <p className={label}>Signature accent: § chips, the policy-quote rule, the inserted-text underline</p>
        <PolicyQuote
          items={[
            { key: 's2', n: 2, text: 'Refunds over $500 require Finance approval before Pay refund.' },
            {
              key: 's3',
              n: 3,
              text: (
                <>
                  Refunds over <del className="rb-del">$500</del>
                  <ins className="rb-ins">$300</ins> to Enterprise customers need a second approver.
                </>
              ),
            },
          ]}
          label="Sample sentences"
        />
      </section>
    </main>
  );
}
