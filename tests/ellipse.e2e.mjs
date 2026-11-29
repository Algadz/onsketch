// Ellipses (O), elliptical arcs (Shift+O) and curves from formulas
// (Shift+F): drawing, relations, dimensions, fill, scissors, mirror,
// saving, an orbit driven by a variable.
// Usage: node tests/ellipse.e2e.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = resolve(new URL('..', import.meta.url).pathname);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  try {
    const body = await readFile(join(root, p));
    res.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(0, r));
const port = server.address().port;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error' && !/umami|Failed to load resource/.test(m.text())) errors.push(m.text()); });
page.route(/umami/, r => r.abort());

let failed = 0;
const check = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) failed++; };
const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol;

await page.addInitScript(() => { try { localStorage.clear(); localStorage.setItem('onsketch:prefs', JSON.stringify({ theme: 'light' })); } catch {} });
await page.goto(`http://localhost:${port}/app/`);
const app = (fn, arg) => page.evaluate(fn, arg);
await app(() => { const a = window._app; a.view.zoom = 8; a.view.panX = 0; a.view.panY = 0; a.requestRender(); });
const scr = (x, y) => app(([x, y]) => { const a = window._app; const p = a.view.worldToScreen({ x, y }); const r = a.canvas.getBoundingClientRect(); return { x: p.x + r.left, y: p.y + r.top }; }, [x, y]);
const click = async (x, y) => { const p = await scr(x, y); await page.mouse.move(p.x, p.y); await page.mouse.click(p.x, p.y); };
const ents = (kind) => app((k) => window._app.activeSketch().entities.filter(e => e.constructor.kind === k).map(e => ({ id: e.id, cx: e.center?.x, cy: e.center?.y, rx: e.rx, ry: e.ry, rot: e.rot, s: e.start && [e.start.x, e.start.y], e: e.end && [e.end.x, e.end.y], n: e.local?.length })), kind);
const kinds = () => app(() => window._app.activeSketch().constraints.map(c => c.kind).sort());
const clear = () => app(() => { const a = window._app; for (const s of a.project.sketches) { for (const e of [...s.entities]) s.removeEntity(e); s.constraints = []; s.fills = []; } a.project.variables = []; a.commit(); a.refreshUI(); });
const solved = () => app(() => document.getElementById('status-solve').textContent);

/* ---------------- Ellipse tool ---------------- */
await page.keyboard.press('o');
check(await app(() => window._app.toolName === 'ellipse'), 'O picks the Ellipse tool');
check(await page.locator('.fwin[data-win="tools"] [data-tool="ellipse"]').count() === 1, 'it is in the Tools window');
await click(0, 0); await click(20, 0); await click(0, 10);
let el = await ents('ellipse');
check(el.length === 1 && near(el[0].rx, 20, 0.2) && near(el[0].ry, 10, 0.2) && near(el[0].rot, 0, 0.02), `an ellipse: rx 20, ry 10 (${JSON.stringify(el[0])})`);
check(near(el[0].cx, 0, 1e-6) && (await kinds()).includes('fix'), 'its centre snapped to the origin (fixed)');

// dimensions from Properties
await page.keyboard.press('Escape');
await page.keyboard.press('s');
await click(20, 0);
check(await page.locator('#sel-body [data-dim="radiusX"]').count() === 1 && await page.locator('#sel-body [data-dim="axisAngle"]').count() === 1, 'Properties offers Radius X, Radius Y and Axis angle');
await app(() => { const a = window._app, s = a.activeSketch(), e = s.entities.find(x => x.constructor.kind === 'ellipse'); a.clearSelection(); a.setSelected(e, true); a.applyDimension('radiusX'); a.tool._commit(25); a.applyDimension('axisAngle'); });
await app(() => { const a = window._app, s = a.activeSketch(), e = s.entities.find(x => x.constructor.kind === 'ellipse'); a.clearSelection(); a.setSelected(e, true); a.applyDimension('axisAngle'); a.tool._commit(30); a.clearSelection(); a.setSelected(e, true); a.applyDimension('radiusY'); a.tool._commit(8); a.setTool('select'); });
el = await ents('ellipse');
check(near(el[0].rx, 25, 1e-6) && near(el[0].ry, 8, 1e-6) && near(el[0].rot, Math.PI / 6, 1e-6), `dimensions drive it (rx ${el[0].rx}, ry ${el[0].ry}, rot ${el[0].rot})`);
await page.waitForFunction(() => document.getElementById('status-state').textContent !== 'Checking...', null, { timeout: 3000 }).catch(() => {});
check(await app(() => document.getElementById('status-state').textContent) === 'Fully defined', `fully defined: ${await app(() => document.getElementById('status-state').textContent)}`);
await page.waitForTimeout(50);
const labels = await app(() => window._app.renderer.lastDimRects.length);
check(labels === 3, `three dimension labels drawn (${labels})`);

// a focus point, by snapping
await page.keyboard.press('p');
const f1 = await app(() => { const e = window._app.activeSketch().entities.find(x => x.constructor.kind === 'ellipse'); const c = Math.sqrt(e.rx ** 2 - e.ry ** 2); return { x: c * Math.cos(e.rot), y: c * Math.sin(e.rot) }; });
await click(f1.x, f1.y);
check((await kinds()).includes('focus'), 'a point clicked on a focus snaps to it (Focus relation)');
// line tangent
await page.keyboard.press('l');
await click(-30, 20); await click(30, 21);
await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
await app(() => { const a = window._app, s = a.activeSketch(); a.clearSelection(); a.setSelected(s.entities.find(x => x.constructor.kind === 'ellipse'), true); a.setSelected(s.entities.find(x => x.constructor.kind === 'line'), true); a.refreshUI(); });
check(await page.locator('#sel-body [data-rel="tangent"]').count() === 1, 'ellipse + line: Tangent offered');
await app(() => window._app.applyConstraint('tangent'));
const tg = await app(() => { const a = window._app, s = a.activeSketch(), e = s.entities.find(x => x.constructor.kind === 'ellipse'), l = s.entities.find(x => x.constructor.kind === 'line'); const c = s.constraints.find(k => k.kind === 'tangentLE'); return { has: !!c, d: c ? c.residuals((id, k) => { const all = new Map(); for (const x of s.entities) { all.set(x.id, x); for (const ch of x.children()) all.set(ch.id, ch); } return all.get(id)?.[k]; })[0] : 1 }; });
check(tg.has && Math.abs(tg.d) < 1e-6, `the line touches the ellipse (${tg.d})`);

// fill inside
await page.keyboard.press('b');
await click(0, 0.5);
check(await app(() => (window._app.activeSketch().fills || []).length === 1), 'Fill paints inside the ellipse');

/* ---------------- Elliptical arc + scissors ---------------- */
await clear();
await page.keyboard.press('Shift+O');
check(await app(() => window._app.toolName === 'ellipseArc'), 'Shift+O picks the Elliptical arc tool');
await click(0, 0); await click(20, 0); await click(0, 10);
let arcs = await ents('ellipseArc');
check(arcs.length === 1 && near(arcs[0].s[0], 20, 1e-6) && near(arcs[0].e[1], 10, 1e-6) && near(arcs[0].ry, 10, 1e-6), 'an elliptical arc from the axis end to the clicked end');
check((await kinds()).filter(k => k === 'pointOnEllipse').length === 2, 'its ends are held on its ellipse');
await page.keyboard.press('l');
await click(20, 0); await click(0, 10);
await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
await page.keyboard.press('b');
await click(12, 7);
check(await app(() => (window._app.activeSketch().fills || []).length === 1), 'arc + line close an area: it fills');
check((await solved()).startsWith('solved'), `solves (${await solved()})`);

await clear();
await page.keyboard.press('o');
await click(0, 0); await click(20, 0); await click(0, 10);
await page.keyboard.press('l');
await click(0, -15); await click(0, 15);
await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
await page.keyboard.press('x');
await click(-20, 0);
arcs = await ents('ellipseArc');
check(arcs.length === 1 && (await ents('ellipse')).length === 0, 'Scissors: trimming an ellipse leaves an elliptical arc');
check(arcs[0] && near(Math.abs(arcs[0].s[1]), 10, 0.2) && near(arcs[0].s[0], 0, 1e-6), 'cut where the line crosses it');

/* ---------------- Mirror ---------------- */
await clear();
await page.keyboard.press('o');
await click(20, 0); await click(30, 5); await click(22, 8);
await page.keyboard.press('l');
await click(0, -20); await click(0, 20);
await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
await app(() => { const a = window._app, s = a.activeSketch(); a.startOperation?.('mirror'); a.operationName = 'mirror'; a.mirrorEntityIds = [s.entities.find(x => x.constructor.kind === 'ellipse').id]; a.mirrorAxisId = s.entities.find(x => x.constructor.kind === 'line').id; a.mirrorSelection(); });
el = await ents('ellipse');
check(el.length === 2 && near(el[1].cx, -20, 1e-6) && near(el[1].rx, el[0].rx, 1e-9), 'Mirror copies an ellipse');
const mrot = Math.atan2(Math.sin(2 * (el[1].rot + el[0].rot - Math.PI)), Math.cos(2 * (el[1].rot + el[0].rot - Math.PI)));
check(near(mrot, 0, 1e-6), 'its axis is reflected');

/* ---------------- Curve from formulas: an orbit driven by a variable ---------------- */
await clear();
await app(() => { const a = window._app; a.project.variables = [{ name: 'A', expr: '30' }, { name: 'T', expr: '0' }]; a.commit(); a.refreshUI(); });
await page.keyboard.press('Shift+F');
check(await app(() => window._app.toolName === 'formula'), 'Shift+F picks Curve from formulas');
await click(0, 0);
await page.waitForSelector('#fd-x');
await page.fill('#fd-x', 'A*cos(t)');
await page.fill('#fd-y', 'A/2*sin(t)');
await page.waitForTimeout(30);
check((await page.textContent('#fd-msg')).includes('points'), 'the dialog checks the formulas');
await page.fill('#fd-x', 'A*cos(t');
await page.waitForTimeout(30);
check(await page.locator('.formula-dialog [data-a="ok"]').isDisabled(), 'a broken formula can\'t be added');
await page.fill('#fd-x', 'A*cos(t)');
await page.click('.formula-dialog [data-a="ok"]');
let fc = await ents('formula');
check(fc.length === 1 && fc[0].n > 100, 'a formula curve is added');
const end0 = await app(() => window._app.activeSketch().entities.find(x => x.constructor.kind === 'formula').points()[0]);
check(near(end0.x, 30, 1e-6) && near(end0.y, 0, 1e-6), 'it is sampled from the variables');
// a planet at t = T
await app(() => { const a = window._app, s = a.activeSketch(); const f = s.entities.find(x => x.constructor.kind === 'formula'); const P = f.origin.constructor; const p = new P(5, 5); s.addEntity(p); const FPC = s.constraints.constructor; void FPC; return import('/app/src/core/constraints.js?v=' + document.querySelector('script[type=importmap]').textContent.match(/core\/constraints\.js\?v=(\w+)/)[1]).then(C => { s.constraints.push(new C.FormulaPointConstraint(p.id, f.id, f.origin.id, 'T')); a.commit(); a.solveAndRender(); }); });
await app(() => { const a = window._app; a.project.variables[1].expr = '90'; a._applyEquations ? a._applyEquations() : null; a.solveAndRender(); });
const planet = await app(() => { const s = window._app.activeSketch(); const c = s.constraints.find(k => k.kind === 'formulaAt'); const all = new Map(); for (const x of s.entities) { all.set(x.id, x); for (const ch of x.children()) all.set(ch.id, ch); } const p = all.get(c.pointId); return { x: p.x, y: p.y }; });
check(near(planet.x, 0, 1e-4) && near(planet.y, 15, 1e-4), `the planet follows T (${planet.x.toFixed(3)}, ${planet.y.toFixed(3)})`);
await app(() => { const a = window._app; a.project.variables[0].expr = '40'; a._applyEquations ? a._applyEquations() : null; a.solveAndRender(); });
const end1 = await app(() => window._app.activeSketch().entities.find(x => x.constructor.kind === 'formula').points()[0]);
check(near(end1.x, 40, 1e-6), 'changing a variable re-draws the curve');
// properties + edit
await app(() => { const a = window._app, s = a.activeSketch(); a.clearSelection(); a.setSelected(s.entities.find(x => x.constructor.kind === 'formula'), true); a.refreshUI(); });
check(await page.locator('#sel-body [data-edit-formula]').count() === 1, 'Properties: Edit formulas…');
// save / load
const saved = await app(() => JSON.stringify(window._app.project.toJSON()));
const back = await app((json) => { const p = window._app.project.constructor.fromJSON(JSON.parse(json)); const f = p.sketches[0].entities.find(e => e.constructor.kind === 'formula'); return f ? f.local.length : 0; }, saved);
check(back > 100, 'formula curves save and load (sampled again)');
const dxf = await app(async () => { const v = document.querySelector('script[type=importmap]').textContent; const D = await import('/app/src/core/dxf.js?v=' + v.match(/core\/dxf\.js\?v=(\w+)/)[1]); return D.toDXF(window._app.project).text; });
check(dxf.includes('POLYLINE'), 'DXF export writes it as a polyline');

check(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
