// UI REVIEW ONLY. Shared by capture.mjs and contrast.mjs: serves the harness build and the production build under a
// strict Forge-like CSP (no inline styles or scripts), builds the production stand-in bridge, lists harness states.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const UI = path.resolve(here, '../../static/ui');
const require = createRequire(import.meta.url);
/** Playwright: PW=<path to the playwright package> (e.g. an npx cache), else a normal resolve. */
export const { chromium } = require(process.env.PW || 'playwright');

export const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'";
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json' };

/** The stand-in bridge for the production bundle, bundled with esbuild from static/ui's own dependencies. */
export function buildStandin() {
  const out = path.join(here, '.standin.js');
  const bin = path.join(UI, 'node_modules', 'esbuild', 'bin', 'esbuild');
  execFileSync(process.execPath, [bin, path.join(here, 'standin.ts'), '--bundle', '--format=iife', `--outfile=${out}`, '--log-level=warning'], { stdio: 'inherit' });
  return out;
}

/** Serves `root` under the CSP; with `standin`, the production index.html loads it first (a same-origin script). */
export function serve(root, port, standin) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, resp) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (standin && p === '/standin.js') {
        resp.writeHead(200, { 'Content-Type': 'text/javascript', 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' });
        return resp.end(fs.readFileSync(standin));
      }
      if (p === '/') p = '/index.html';
      const f = path.join(root, p);
      if (!f.startsWith(path.resolve(root)) || !fs.existsSync(f)) { resp.writeHead(404); return resp.end(); }
      let body = fs.readFileSync(f);
      if (standin && p === '/index.html') body = Buffer.from(String(body).replace('<head>', '<head><script src="/standin.js"></script>'));
      resp.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] ?? 'application/octet-stream', 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' });
      resp.end(body);
    });
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}

/** Every harness state, from the harness's own list page: [{view, state}]. */
export async function listStates(browser, base) {
  const page = await browser.newPage();
  await page.goto(`${base}/`);
  await page.waitForSelector('main li a');
  const states = await page.$$eval('main li a', (as) =>
    as.map((a) => new URL(a.href)).filter((u) => !u.searchParams.get('theme')).map((u) => ({ view: u.searchParams.get('view'), state: u.searchParams.get('state') })),
  );
  await page.close();
  return states;
}

/** Real widths per surface: [primary, narrow]. */
export const WIDTHS = { byline: [416], editor: [1440, 390], panel: [600, 390], home: [1440, 390], brand: [720] };

/** Opens a state, records CSP violations and page errors, waits for the harness's ready marker. */
export async function openState(browser, base, s, { width, dark = false, height = 900, motion = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, reducedMotion: motion ? 'no-preference' : 'reduce', colorScheme: dark ? 'dark' : 'light', deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`.slice(0, 200)));
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await page.goto(`${base}/?view=${s.view}&state=${s.state}${dark ? '&theme=dark' : ''}`);
  await page.waitForSelector('body[data-harness-ready="1"]', { timeout: 30000 }).catch(() => errors.push('not ready in 30 s'));
  await page.waitForTimeout(500);
  return { ctx, page, errors };
}
