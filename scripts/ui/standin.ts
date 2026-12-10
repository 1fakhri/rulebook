/**
 * UI REVIEW ONLY. A stand-in for the Forge host bridge (`window.__bridge`), so the PRODUCTION bundle
 * (static/ui/build) renders the harness's sample-data states under the strict CSP. Built to standin.js by lib.mjs
 * (esbuild); never part of the app.
 */
import { invoke, rovo, router, setScenario, showFlag, view } from '../../static/ui/dev/bridgeMock';
import { SCENARIOS } from '../../static/ui/dev/fixtures';
import { JIRA_SCENARIOS } from '../../static/ui/dev/fixturesJira';

const params = new URLSearchParams(location.search);
const sc = [...SCENARIOS, ...JIRA_SCENARIOS].find((s) => s.view === params.get('view') && s.name === params.get('state'));
if (!sc) throw new Error('stand-in: no scenario');
for (const [k, v] of Object.entries(sc.storage ?? {})) {
  if (v === null) localStorage.removeItem(k);
  else localStorage.setItem(k, v);
}
setScenario(sc);
const colorMode = params.get('theme') === 'dark' ? 'dark' : 'light';
(globalThis as any).__bridge = {
  callBridge: async (cmd: string, p: any) => {
    switch (cmd) {
      case 'invoke': return invoke(p.functionKey, p.payload);
      case 'getContext': return { ...(await view.getContext()), theme: { colorMode } };
      case 'createHistory': return view.createHistory();
      case 'navigate': return router.navigate(p);
      case 'isRovoEnabled': return rovo.isEnabled();
      case 'openRovo': return rovo.open(p);
      case 'showFlag': return showFlag(p);
      default: return undefined;
    }
  },
};
window.addEventListener('load', () => {
  setTimeout(async () => {
    if (sc.after) await sc.after(document.getElementById('root')!);
    setTimeout(() => document.body.setAttribute('data-harness-ready', '1'), 900);
  }, 1200);
});
