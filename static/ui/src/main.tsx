import { createRoot } from 'react-dom/client';
import { setGlobalTheme } from '@atlaskit/tokens/set-global-theme';
import { view } from '@forge/bridge';
import { App } from './App';

void setGlobalTheme({ colorMode: 'auto' });

view
  .getContext()
  .then((ctx) => createRoot(document.getElementById('root')!).render(<App extensionType={ctx.extension.type as string} />))
  .catch(() => createRoot(document.getElementById('root')!).render(<App extensionType="unknown" />));
