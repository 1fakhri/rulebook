// UI REVIEW ONLY. Computed-style contrast sweep over every harness state, light and dark, served under the strict CSP.
// For every visible text node: its colour against the background it actually sits on (ancestor backgrounds alpha
// composited, ancestor opacity applied); for every enabled control with a border: the border against that background.
// Thresholds (WCAG 2.2 AA): text 4.5:1, large text (>= 24px, or >= 18.66px bold) 3:1, UI component boundaries 3:1.
// Exempt, as WCAG allows: disabled controls, visually hidden text, text inside skeletons (no text there anyway).
//
// Usage (from app/): npm --prefix static/ui run build:harness && PW=<playwright> node scripts/ui/contrast.mjs [outDir]
// ONLY=<regex> limits the sweep to the states whose "<view>-<state>" name matches (as capture.mjs does).
// Output: <outDir>/contrast.json (every measurement under threshold + per-state minimum) and <outDir>/summary.md.
import fs from 'node:fs';
import path from 'node:path';
import { UI, WIDTHS, chromium, listStates, openState, serve } from './lib.mjs';

const OUT = path.resolve(process.argv[2] ?? path.join(UI, '../../../pitch/screenshots/contrast'));
fs.mkdirSync(OUT, { recursive: true });
const PORT = 5391;
const srv = await serve(path.join(UI, 'harness-build'), PORT);
const base = `http://127.0.0.1:${PORT}`;
const browser = await chromium.launch();
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const states = (await listStates(browser, base)).filter((s) => !only || only.test(`${s.view}-${s.state}`));

function measure() {
  const parse = (c) => {
    const m = (c.match(/[\d.]+/g) ?? ['0', '0', '0', '0']).map(Number);
    if (/^color\(srgb/.test(c)) return { r: m[0] * 255, g: m[1] * 255, b: m[2] * 255, a: m.length > 3 ? m[3] : 1 };
    return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 };
  };
  const over = (top, bottom) => ({
    r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1,
  });
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => { const L1 = lum(a), L2 = lum(b); return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05); };
  const hex = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const rootStyle = getComputedStyle(document.documentElement);
  const surface = parse(rootStyle.getPropertyValue('--ds-surface').trim() || 'rgb(255,255,255)');
  /** The colour an element's content sits on, and the product of ancestor opacities. */
  const backdrop = (el) => {
    const layers = [];
    let opacity = 1;
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      opacity *= Number(cs.opacity);
      const c = parse(cs.backgroundColor);
      if (c.a > 0) layers.push(c);
      if (c.a >= 1) break;
    }
    let acc = layers.length && layers[layers.length - 1].a >= 1 ? layers.pop() : surface;
    for (let i = layers.length - 1; i >= 0; i--) acc = over(layers[i], acc);
    return { bg: acc, opacity };
  };
  const hidden = (el) => !!el.closest('.rb-visually-hidden,[aria-hidden="true"]') || el.getClientRects().length === 0;
  const disabled = (el) => !!el.closest('[disabled],[aria-disabled="true"]');
  const visible = (el) => {
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const results = [];
  // Text
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const el = n.parentElement;
    if (!el || seen.has(el) || el.closest('script,style,noscript,svg')) continue;
    seen.add(el);
    if (hidden(el) || !visible(el) || disabled(el)) continue;
    const cs = getComputedStyle(el);
    const { bg, opacity } = backdrop(el);
    let fg = parse(cs.color);
    fg = { ...fg, a: fg.a * opacity };
    const shown = fg.a < 1 ? over(fg, bg) : fg;
    const size = parseFloat(cs.fontSize);
    const weight = Number(cs.fontWeight) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const r = ratio(shown, bg);
    results.push({ kind: large ? 'large text' : 'text', ratio: r, need: large ? 3 : 4.5, text: text.slice(0, 60), fg: hex(shown), bg: hex(bg), size, tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 60) });
  }
  // Control boundaries: enabled inputs, textareas and select controls with a visible border.
  for (const el of document.querySelectorAll('input:not([type=hidden]),textarea,[class*="control"],[role="combobox"]')) {
    if (hidden(el) || !visible(el) || disabled(el)) continue;
    const box = el.matches('input,textarea') ? (el.closest('[data-ds--text-field--container],[data-ds--text-area--container]') ?? el) : el;
    const cs = getComputedStyle(box);
    const w = parseFloat(cs.borderTopWidth) || 0;
    const bc = parse(cs.borderTopColor);
    if (w === 0 || bc.a === 0) continue;
    const outer = backdrop(box.parentElement ?? box).bg;
    const r = ratio(bc.a < 1 ? over(bc, outer) : bc, outer);
    results.push({ kind: 'control border', ratio: r, need: 3, text: el.getAttribute('aria-label') || el.id || box.className.toString().slice(0, 40), fg: hex(bc), bg: hex(outer), size: w, tag: box.tagName.toLowerCase(), cls: String(box.className).slice(0, 60) });
  }
  return results;
}

const all = [];
for (const theme of ['light', 'dark']) {
  for (const s of states) {
    const width = WIDTHS[s.view]?.[0] ?? 1440;
    const { ctx, page, errors } = await openState(browser, base, s, { width, dark: theme === 'dark' });
    const rows = await page.evaluate(measure);
    const min = rows.reduce((m, r) => (r.ratio / r.need < m.ratio / m.need ? r : m), { ratio: 99, need: 1 });
    all.push({ theme, view: s.view, state: s.state, width, measured: rows.length, min: rows.length ? { ...min, ratio: Number(min.ratio.toFixed(2)) } : null, fails: rows.filter((r) => r.ratio < r.need).map((r) => ({ ...r, ratio: Number(r.ratio.toFixed(2)) })), errors });
    await ctx.close();
    process.stdout.write('.');
  }
}
await browser.close();
srv.close();

const fails = all.flatMap((s) => s.fails.map((f) => ({ ...f, at: `${s.view}/${s.state} (${s.theme})` })));
const minText = Math.min(...all.flatMap((s) => (s.min && s.min.kind === 'text' ? [s.min.ratio] : [99])));
fs.writeFileSync(path.join(OUT, 'contrast.json'), JSON.stringify({ when: new Date().toISOString(), states: all.length, fails, perState: all }, null, 1));
const lines = [
  '# Contrast sweep',
  '',
  `${new Date().toISOString().slice(0, 10)}. ${states.length} harness states x light and dark = ${all.length} renders, served under the strict CSP (harness build), at each surface's primary width.`,
  `Measured: every visible text node against its composited background; enabled control borders against theirs. Thresholds: text 4.5:1, large text 3:1, control borders 3:1.`,
  '',
  `- Measurements: ${all.reduce((n, s) => n + s.measured, 0).toLocaleString('en-US')}`,
  `- Under threshold: ${fails.length}`,
  `- Lowest body-text ratio found: ${minText}:1`,
  `- Page errors or not ready: ${all.filter((s) => s.errors.length).length}`,
  '',
  '| Theme | State | Lowest (kind) | Under threshold |',
  '|---|---|---|---|',
  ...all.map((s) => `| ${s.theme} | ${s.view}/${s.state} | ${s.min ? `${s.min.ratio}:1 (${s.min.kind}, "${s.min.text.replace(/\|/g, '/')}")` : '-'} | ${s.fails.length} |`),
  '',
  ...(fails.length ? ['## Under threshold', '', '| Where | Kind | Ratio | Need | fg / bg | Text |', '|---|---|---|---|---|---|', ...fails.map((f) => `| ${f.at} | ${f.kind} | ${f.ratio} | ${f.need} | ${f.fg} / ${f.bg} | ${f.text.replace(/\|/g, '/')} |`)] : []),
];
fs.writeFileSync(path.join(OUT, 'summary.md'), lines.join('\n') + '\n');
console.log(`\n${all.length} renders, ${fails.length} under threshold, lowest text ${minText}:1 -> ${OUT}`);
