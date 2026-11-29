/**
 * DEV HARNESS ONLY. Renders any view + state of the Rulebook UI from sample fixtures, for the UI review gate:
 *   /?view=byline|editor&state=<name>[&theme=light|dark]   one state
 *   /                                                      the list of all states
 * `@forge/bridge` is aliased to dev/bridgeMock.ts by dev/vite.config.ts; the production build never includes this.
 */
import { createRoot } from 'react-dom/client';
import { setScenario } from './bridgeMock';
import { SCENARIOS } from './fixtures';
import { boot } from '../src/boot';

const params = new URLSearchParams(window.location.search);
const viewName = params.get('view');
const stateName = params.get('state');
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const root = document.getElementById('root')!;

function ListPage() {
  const groups = (['byline', 'editor'] as const).map((v) => ({ v, list: SCENARIOS.filter((s) => s.view === v) }));
  return (
    <main style={{ padding: 'var(--ds-space-400)', maxWidth: 960 }}>
      <h1 style={{ font: 'var(--ds-font-heading-large)', margin: 0 }}>Rulebook UI states</h1>
      <p className="rb-meta" style={{ marginTop: 'var(--ds-space-100)' }}>
        Sample data only (a made-up refund policy, project RFS). Byline at 400px; editor at 1440px and 390px.
      </p>
      {groups.map(({ v, list }) => (
        <section key={v} style={{ marginTop: 'var(--ds-space-400)' }}>
          <h2 style={{ font: 'var(--ds-font-heading-small)' }}>{v === 'byline' ? 'Confluence byline panel' : 'Rule editor'}</h2>
          <ul style={{ paddingLeft: 'var(--ds-space-250)' }}>
            {list.map((s) => (
              <li key={s.name} style={{ marginTop: 'var(--ds-space-075)' }}>
                <a href={`?view=${v}&state=${s.name}`} style={{ color: 'var(--ds-link)' }}>
                  {s.title}
                </a>{' '}
                <a href={`?view=${v}&state=${s.name}&theme=dark`} style={{ color: 'var(--ds-link)' }}>
                  (dark)
                </a>
                <span className="rb-meta"> {s.note}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}

async function main() {
  const scenario = SCENARIOS.find((s) => s.view === viewName && s.name === stateName);
  if (!scenario) {
    const { setGlobalTheme } = await import('@atlaskit/tokens/set-global-theme');
    await import('../src/styles.css');
    await setGlobalTheme({ colorMode: theme });
    document.title = 'Sample data · Rulebook UI states';
    createRoot(root).render(<ListPage />);
    return;
  }
  document.title = `Sample data · ${scenario.view} · ${scenario.title}`;
  for (const [k, v] of Object.entries(scenario.storage ?? {})) {
    if (v === null) window.localStorage.removeItem(k);
    else window.localStorage.setItem(k, v);
  }
  setScenario(scenario);
  await boot(root, theme);
  if (scenario.after) {
    await new Promise((r) => setTimeout(r, 400));
    await scenario.after(root);
  }
  // Marker for screenshot scripts: the state is ready.
  setTimeout(() => document.body.setAttribute('data-harness-ready', '1'), 900);
}

void main();
