/**
 * DEV HARNESS ONLY. Renders any view + state of the Rulebook UI from sample fixtures, for the UI review gate:
 *   /?view=byline|editor&state=<name>[&theme=light|dark]   one state
 *   /?view=brand&state=sheet[&theme=dark]                   the brand layer (glyph sizes, wordmark, icon, accent)
 *   /                                                      the list of all states
 * `@forge/bridge` is aliased to dev/bridgeMock.ts by dev/vite.config.ts; the production build never includes this.
 */
import { createRoot } from 'react-dom/client';
import { BrandSheet } from './BrandSheet';
import { setScenario } from './bridgeMock';
import { SCENARIOS as CONFLUENCE } from './fixtures';
import { JIRA_SCENARIOS } from './fixturesJira';
import { boot } from '../src/boot';
import { applyTheme } from '../src/theme';

const params = new URLSearchParams(window.location.search);
const viewName = params.get('view');
const stateName = params.get('state');
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const root = document.getElementById('root')!;
const SCENARIOS = [...CONFLUENCE, ...JIRA_SCENARIOS];
const GROUP_TITLE = { byline: 'Confluence byline panel', editor: 'Rule editor', panel: 'Jira issue panel', home: 'Rulebook home (Jira)' };

function ListPage() {
  const groups = (['byline', 'editor', 'panel', 'home'] as const).map((v) => ({ v, list: SCENARIOS.filter((s) => s.view === v) }));
  return (
    <main style={{ padding: 'var(--ds-space-400)', maxWidth: 960 }}>
      <h1 style={{ font: 'var(--ds-font-heading-large)', margin: 0 }}>Rulebook UI states</h1>
      <p className="rb-meta" style={{ marginTop: 'var(--ds-space-100)' }}>
        Sample data only (a made-up refund policy, project RFS). Byline at 416px; editor and home at 1440px and 390px; issue panel at 600px and 390px.
      </p>
      {groups.map(({ v, list }) => (
        <section key={v} style={{ marginTop: 'var(--ds-space-400)' }}>
          <h2 style={{ font: 'var(--ds-font-heading-small)' }}>{GROUP_TITLE[v]}</h2>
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
      <section style={{ marginTop: 'var(--ds-space-400)' }}>
        <h2 style={{ font: 'var(--ds-font-heading-small)' }}>Brand layer</h2>
        <ul style={{ paddingLeft: 'var(--ds-space-250)' }}>
          <li style={{ marginTop: 'var(--ds-space-075)' }}>
            <a href="?view=brand&state=sheet" style={{ color: 'var(--ds-link)' }}>
              Brand sheet
            </a>{' '}
            <a href="?view=brand&state=sheet&theme=dark" style={{ color: 'var(--ds-link)' }}>
              (dark)
            </a>
            <span className="rb-meta"> § glyph at 16/24/48, wordmark, product header, app icon, signature accent</span>
          </li>
        </ul>
      </section>
    </main>
  );
}

async function main() {
  if (viewName === 'brand') {
    await import('../src/generated/ads-tokens.css');
    await import('../src/styles.css');
    applyTheme(theme);
    document.title = 'Sample data · Brand layer';
    createRoot(root).render(<BrandSheet />);
    setTimeout(() => document.body.setAttribute('data-harness-ready', '1'), 900);
    return;
  }
  const scenario = SCENARIOS.find((s) => s.view === viewName && s.name === stateName);
  if (!scenario) {
    await import('../src/generated/ads-tokens.css');
    await import('../src/styles.css');
    applyTheme(theme);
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
