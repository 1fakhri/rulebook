/**
 * Theme without inline styles. The token CSS itself is bundled (src/generated/ads-tokens.css, see adsTokensPlugin.ts):
 * Forge's CSP (`style-src 'self'`) refuses the inline <style> elements setGlobalTheme would inject. Here we only set
 * the html attributes those stylesheets key on, which is what setGlobalTheme does besides injecting.
 */

/** `data-theme` for the bundled themes; must match getThemeHtmlAttrs({ colorMode: 'auto' }) (see theme.test.ts). */
export const THEME_ATTR = 'dark:dark light:light motion:motion shape:shape spacing:spacing typography:typography';

export type ColorMode = 'auto' | 'light' | 'dark';

const prefersDark = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;

export function resolvedMode(mode: ColorMode, systemDark = prefersDark()): 'light' | 'dark' {
  if (mode === 'auto') return systemDark ? 'dark' : 'light';
  return mode;
}

let unlisten: (() => void) | null = null;

/** Sets data-theme / data-color-mode on <html>; 'auto' follows the system setting while the page is open. */
export function applyTheme(mode: ColorMode, root: HTMLElement = document.documentElement): void {
  unlisten?.();
  unlisten = null;
  const set = () => {
    root.setAttribute('data-theme', THEME_ATTR);
    root.setAttribute('data-color-mode', resolvedMode(mode));
  };
  set();
  if (mode === 'auto' && typeof window !== 'undefined' && window.matchMedia) {
    const m = window.matchMedia('(prefers-color-scheme: dark)');
    m.addEventListener('change', set);
    unlisten = () => m.removeEventListener('change', set);
  }
}

/** The host's colour mode from the Forge context (`theme.colorMode`), when it gives one. */
export function hostColorMode(theme: unknown): ColorMode | undefined {
  const m = theme && typeof theme === 'object' ? (theme as { colorMode?: unknown }).colorMode : undefined;
  return m === 'light' || m === 'dark' || m === 'auto' ? m : undefined;
}
