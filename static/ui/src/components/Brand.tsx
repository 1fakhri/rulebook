import type { ReactNode } from 'react';

/**
 * The brand layer (design direction, "Brand layer", 2026-12-12): one light signature on top of ADS-native chrome.
 * - SectionGlyph: a typographic § drawn as two stroked S-curves. Ink is `currentColor`, so the signature accent
 *   (`color.icon.accent.teal`, set in CSS; the app icon's ink is its light value) applies; legible at 16, 24 and 48 px.
 * - Wordmark: "§ Rulebook", the glyph plus "Rulebook" in the ADS heading font, semibold. Never a page title.
 * - ProductHeader: every full page opens with it: the wordmark, the page context, and the page's own actions.
 * The app icon (static/icons/rulebook.svg, manifest) draws the 16 px cut of the same path: brand.test.tsx keeps them in step.
 */

/** The § in a 24 × 24 box: the upper S (top hook into the loop's right side), then the lower S (mirrored). */
export const SECTION_GLYPH_PATH =
  'M15.6 6.2C15.1 4.5 13.8 3.5 12 3.5C9.9 3.5 8.4 4.7 8.4 6.4C8.4 8.2 9.9 8.9 12.1 9.6C14.3 10.3 15.6 11.1 15.6 12.8C15.6 14 14.6 14.6 13.1 14.85' +
  'M8.4 17.8C8.9 19.5 10.2 20.5 12 20.5C14.1 20.5 15.6 19.3 15.6 17.6C15.6 15.8 14.1 15.1 11.9 14.4C9.7 13.7 8.4 12.9 8.4 11.2C8.4 10 9.4 9.4 10.9 9.15';

/** Stroke width in the 24-unit box: about 1.8 px at 20 px, 2 px at 24 px. */
export const SECTION_GLYPH_STROKE = 2.2;

/**
 * The 16 px drawing (brand gate minor 6): at 16 px the regular § is thin (1.5 px strokes, under 5 px wide), so the app
 * icon and every 16 px glyph use a heavier cut: the same curves 12% larger about the box centre, with a 3-unit stroke
 * (2 px at 16 px). The loops stay open. No container: the glyph alone.
 */
export const SECTION_GLYPH_16_SCALE = 1.12;
export const SECTION_GLYPH_16_STROKE = 3;

/** Scales every coordinate of a path about the 24-unit box's centre, to two decimals. */
export function scaleGlyphPath(d: string, k: number): string {
  return d.replace(/\d+(?:\.\d+)?/g, (v) => String(Math.round((12 + (Number(v) - 12) * k) * 100) / 100));
}

export const SECTION_GLYPH_16_PATH = scaleGlyphPath(SECTION_GLYPH_PATH, SECTION_GLYPH_16_SCALE);

export function SectionGlyph({ size = 16, className }: { size?: number; className?: string }) {
  const small = size <= 16;
  return (
    <svg
      className={['rb-glyph', className].filter(Boolean).join(' ')}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d={small ? SECTION_GLYPH_16_PATH : SECTION_GLYPH_PATH}
        stroke="currentColor"
        strokeWidth={small ? SECTION_GLYPH_16_STROKE : SECTION_GLYPH_STROKE}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** "§ Rulebook". `compact` is the byline popup's smaller size. The glyph is decorative: the name is the text. */
export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className={`rb-wordmark${compact ? ' rb-wordmark--compact' : ''}`}>
      <SectionGlyph size={compact ? 16 : 20} />
      <span className="rb-wordmark-name">Rulebook</span>
    </span>
  );
}

/** One step back in the product header's breadcrumb: a page the user came from, and how to go back to it. */
export type Crumb = { label: string; onClick: () => void };

/**
 * The shared product header: wordmark, then the page context in `color.text.subtle` ("Policy rules", "Impact
 * preview", "Settings"), then the page's own actions on the right. It is not a heading: each page keeps its one H1.
 * With `trail`, the context is a breadcrumb ("Policy rules › Impact preview"): the earlier steps are buttons back, the
 * context is the current page (brand gate minor 3).
 */
export function ProductHeader({ context, actions, trail }: { context?: ReactNode; actions?: ReactNode; trail?: Crumb[] }) {
  return (
    <div className="rb-product-header">
      <div className="rb-product-id">
        <Wordmark />
        {context && (
          <>
            <span className="rb-product-sep" aria-hidden="true" />
            {trail?.length ? (
              <nav className="rb-product-context" aria-label="Breadcrumb">
                <ol className="rb-crumbs">
                  {trail.map((c) => (
                    <li key={c.label}>
                      <button type="button" className="rb-crumb-link" onClick={c.onClick}>
                        {c.label}
                      </button>
                      <span className="rb-crumb-sep" aria-hidden="true">
                        ›
                      </span>
                    </li>
                  ))}
                  <li aria-current="page">{context}</li>
                </ol>
              </nav>
            ) : (
              <span className="rb-product-context">{context}</span>
            )}
          </>
        )}
      </div>
      {actions && <div className="rb-row rb-product-actions">{actions}</div>}
    </div>
  );
}
