import { createRoot } from 'react-dom/client';
import { App } from './App';
import { readHost } from './host';
import { applyTheme, type ColorMode } from './theme';
// Design tokens as a bundled stylesheet (generated at build by adsTokensPlugin.ts): Forge's CSP refuses the inline
// <style> elements setGlobalTheme would inject, which left every --ds-* variable undefined in production.
import './generated/ads-tokens.css';
import './styles.css';

/** Boots the app for the host module this iframe was opened by (colour mode: explicit, else the host's, else the system's). */
export async function boot(rootEl: HTMLElement, colorMode?: ColorMode): Promise<void> {
  applyTheme(colorMode ?? 'auto');
  const host = await readHost().catch(() => ({ extensionType: 'unknown' as string }));
  if (!colorMode && 'colorMode' in host && host.colorMode) applyTheme(host.colorMode);
  createRoot(rootEl).render(<App host={host} />);
}
