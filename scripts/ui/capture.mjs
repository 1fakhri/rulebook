// UI REVIEW ONLY. Screenshots of every harness state under the strict CSP, at each surface's real widths, plus dark
// captures of the signature screens and -prod captures of the production bundle (static/ui/build) with the stand-in
// bridge. Each capture records CSP violations, page errors and horizontal overflow (capture-report.json).
//
// Usage (from app/): npm --prefix static/ui run build:harness && npm --prefix static/ui run build &&
//   PW=<playwright> node scripts/ui/capture.mjs <outDir>
import fs from 'node:fs';
import path from 'node:path';
import { UI, WIDTHS, buildStandin, chromium, listStates, openState, serve } from './lib.mjs';

const OUT = path.resolve(process.argv[2] ?? path.join(UI, '../../../pitch/screenshots/review-2'));
fs.mkdirSync(OUT, { recursive: true });

/** Signature screens: also captured dark (harness) and from the production bundle. */
const DARK = [
  ['byline', 'rules'], ['byline', 'draft-pending'], ['byline', 'staged'], ['editor', 'drafts'], ['editor', 'staged-change'],
  ['editor', 'preview-draft-diff'], ['editor', 'preview-stage-ready'], ['editor', 'preview-tooltip'], ['editor', 'preview-progress'],
  ['panel', 'governed-block'], ['panel', 'no-decision'], ['home', 'first-run'], ['home', 'policies'], ['home', 'decisions'],
  ['home', 'try-rule'], ['home', 'try-your-own'], ['home', 'admin-settings'], ['brand', 'sheet'],
  // mock-judge round 2 fixes 2, 6 and 7 (task 16o)
  ['home', 'decisions-filtered'], ['panel', 'not-checked-internal'], ['panel', 'not-checked-field'], ['editor', 'handoff'],
  ['editor', 'preview-staged-waiting'],
];
const PROD = [
  ['byline', 'rules'], ['byline', 'draft-pending'], ['editor', 'drafts'], ['editor', 'preview-draft-diff'], ['editor', 'preview-stage-ready'],
  ['panel', 'governed-block'], ['panel', 'no-decision'], ['home', 'first-run'], ['home', 'sample-running'], ['home', 'policies'],
  ['home', 'decisions'], ['home', 'try-rule'], ['home', 'try-created'], ['home', 'admin-settings'],
];
const HEIGHT = { byline: 640, panel: 900 };

const harness = await serve(path.join(UI, 'harness-build'), 5491);
const prod = await serve(path.join(UI, 'build'), 5492, buildStandin());
const browser = await chromium.launch();
const states = await listStates(browser, 'http://127.0.0.1:5491');

const jobs = [];
for (const s of states) for (const w of WIDTHS[s.view]) jobs.push({ ...s, width: w, name: `${s.view}-${s.state}-${w}` });
for (const [view, state] of DARK) for (const w of WIDTHS[view]) jobs.push({ view, state, width: w, dark: true, name: `${view}-${state}-${w}-dark` });
for (const [view, state] of PROD) {
  for (const w of WIDTHS[view]) jobs.push({ view, state, width: w, prod: true, name: `${view}-${state}-${w}-prod` });
  jobs.push({ view, state, width: WIDTHS[view][0], prod: true, dark: true, name: `${view}-${state}-${WIDTHS[view][0]}-dark-prod` });
}
// The Policies table at the width it overflowed live (Jira frame at ~1350 px).
jobs.push({ view: 'home', state: 'policies', width: 1350, name: 'home-policies-1350' });
jobs.push({ view: 'home', state: 'policies', width: 1350, prod: true, name: 'home-policies-1350-prod' });
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;

const report = [];
for (const j of only ? jobs.filter((x) => only.test(x.name)) : jobs) {
  const base = j.prod ? 'http://127.0.0.1:5492' : 'http://127.0.0.1:5491';
  const { ctx, page, errors } = await openState(browser, base, j, { width: j.width, dark: j.dark, height: HEIGHT[j.view] ?? 900 });
  const csp = await page.evaluate(() => window.__csp ?? []);
  const metrics = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    font: getComputedStyle(document.body).fontFamily.split(',')[0].replace(/"/g, ''),
    tokens: getComputedStyle(document.documentElement).getPropertyValue('--ds-space-200').trim() !== '',
    // one H1 per page (brand layer: the product header is not a heading)
    h1: document.querySelectorAll('h1').length,
  }));
  // A sticky footer bar (the preview's stage action) would be drawn over the rows in a full-page shot taken through a
  // shorter viewport: grow the viewport to the page so the bar sits where it rests at the end of the scroll.
  if (await page.$('.rb-stage-bar')) {
    const h = await page.evaluate(() => document.documentElement.scrollHeight);
    if (h > (HEIGHT[j.view] ?? 900)) {
      await page.setViewportSize({ width: j.width, height: h });
      await page.waitForTimeout(200);
    }
  }
  await page.screenshot({ path: path.join(OUT, `${j.name}.png`), fullPage: true });
  report.push({ name: j.name, csp: csp.length, errors: errors.length, ...metrics, detail: [...csp, ...errors] });
  await ctx.close();
  process.stdout.write('.');
}
await browser.close();
harness.close();
prod.close();
fs.writeFileSync(path.join(OUT, 'capture-report.json'), JSON.stringify(report, null, 1));
const bad = report.filter((r) => r.csp || r.errors || r.overflow > 0 || !r.tokens);
console.log(`\n${report.length} shots -> ${OUT}; CSP violations ${report.reduce((n, r) => n + r.csp, 0)}, page errors ${report.reduce((n, r) => n + r.errors, 0)}, overflow ${report.filter((r) => r.overflow > 0).length}, not one H1 ${report.filter((r) => r.h1 !== 1).map((r) => r.name).join(' ') || 0}, missing tokens ${report.filter((r) => !r.tokens).length}`);
if (bad.length) console.log(JSON.stringify(bad, null, 1));
