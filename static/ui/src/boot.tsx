import { createRoot } from 'react-dom/client';
import { setGlobalTheme } from '@atlaskit/tokens/set-global-theme';
import { App } from './App';
import { readHost } from './host';
import './styles.css';

/** Boots the app for the host module this iframe was opened by (theme follows the host: light or dark). */
export async function boot(rootEl: HTMLElement, colorMode: 'auto' | 'light' | 'dark' = 'auto'): Promise<void> {
  await setGlobalTheme({ colorMode }).catch(() => undefined);
  const host = await readHost().catch(() => ({ extensionType: 'unknown' }));
  createRoot(rootEl).render(<App host={host} />);
}
