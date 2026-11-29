import { Arc } from './entities.js';
import { Solver } from './solver.js';
import { evaluate } from './expr.js';
import { allDimensions, internalValue, solveEquations, userValue, measureDrivenDimensions } from './equations.js';
import { placePatternCopies, patternCopyCount, syncPattern, PATTERN_MAX_COPIES } from './patterns.js';
import { isOutlineShape, reconcileRegions, referenceRegions } from './regions.js';
import { anchorLookup, syncLinks } from './ink-links.js';

/* =============== A SKETCH AT OTHER VALUES ========================
   Set variables, re-apply the equations (dimensions and pattern
   formulas) and solve, as the editor does when a slider moves; or sweep
   one variable over a range, solving step by step from the previous
   position (the way a slider is dragged), to see a mechanism move. The
   sketch is always put back as it was. Used by the sketch format's swept
   traces and by the MCP server's check_sketch.
   ============================================================ */

/** Every parameter's value and every variable's formula, to put back. */
export function snapshotSketch(project) {
  const sketch = project.active();
  const params = [], seen = new Set();
  const walk = (e) => { if (seen.has(e)) return; seen.add(e); for (const k of e.paramKeys()) params.push([e, k, e[k]]); for (const c of e.children()) walk(c); };
  for (const e of sketch.entities) walk(e);
  return {
    params,
    vars: (project.variables || []).map(v => [v, v.expr]),
    dims: allDimensions(project).map(c => [c, c.value, c.pairs ? c.pairs.map(p => p.value) : null]),
    entities: sketch.entities.slice(),
    constraints: sketch.constraints.slice(),
    patterns: sketch.constraints.filter(c => c.kind === 'pattern').map(c => [c, JSON.stringify(c.params), JSON.stringify(c.instances)]),
    fills: (sketch.fills || []).map(f => [f, { ...f.seed }]),
    strokes: (sketch.strokes || []).map(st => [st, JSON.stringify(st)]),
  };
}
export function restoreSketch(project, snap) {
  const sketch = project.active();
  sketch.entities = snap.entities.slice();
  sketch.constraints = snap.constraints.slice();
  for (const [c, params, inst] of snap.patterns) { c.params = JSON.parse(params); c.instances = JSON.parse(inst); }
  for (const [e, k, v] of snap.params) e[k] = v;
  for (const [v, expr] of snap.vars) v.expr = expr;
  for (const [c, value, pairs] of snap.dims) { c.value = value; if (pairs) c.pairs.forEach((p, i) => { p.value = pairs[i]; }); }
  if (snap.fills) sketch.fills = snap.fills.map(([f, seed]) => { f.seed = { ...seed }; return f; });
  if (snap.strokes) sketch.strokes = snap.strokes.map(([st, json]) => { for (const k of Object.keys(st)) delete st[k]; return Object.assign(st, JSON.parse(json)); });
  for (const e of sketch.entities) if (e instanceof Arc) e.syncEnds();
  solveEquations(project, () => {});      // variable values and curves from formulas as they were
}

/** Fills colour areas found by a point inside them (their seed). When parts
 *  move, each fill follows its area (matched by the shapes around it, as in
 *  the editor) and its seed moves inside. @returns a function to call after
 *  the motion. */
export function carryFills(project) {
  const sketch = project.active();
  const fills = sketch.fills || [];
  if (!fills.length) return () => {};
  const shapesOf = (layerId) => sketch.entities.filter(e => !e.construction && e.layerId === layerId && isOutlineShape(e));
  const refs = new Map();
  for (const layerId of new Set(fills.map(f => f.layerId))) refs.set(layerId, referenceRegions(fills.filter(f => f.layerId === layerId), shapesOf(layerId)));
  return () => {
    for (const [layerId, ref] of refs) {
      const res = reconcileRegions(ref, shapesOf(layerId), () => 'tmp');
      const seen = new Set();
      for (const r of res.fills) {
        const f = fills.find(x => x.id === r.id);
        if (f && !seen.has(f) && r.seed) { f.seed = { x: r.seed.x, y: r.seed.y }; seen.add(f); }
      }
    }
  };
}

/** Re-applies variables and formulas to the dimensions and patterns.
 *  @returns {string[]} problems (formula errors) */
export function applyEquations(project) {
  const problems = [];
  solveEquations(project, (c, v) => {
    if (c.kind === 'offsetDistance') { c.value = Math.abs(v); for (const p of c.pairs) p.value = (p.value < 0 ? -1 : 1) * Math.abs(v); }
    else c.value = internalValue(c, v);
  });
  const values = new Map();
  for (const v of project.variables || []) {
    if (v.error) problems.push(`${v.name}: ${v.error}`);
    else values.set(v.name, v.value);
    delete v.value; delete v.error;
  }
  for (const c of allDimensions(project)) {
    if (c.exprError) problems.push(`${c.name}: ${c.exprError}`);
    if (c.name && c.value != null) values.set(c.name, userValue(c));
    delete c.exprError;
  }
  const sketch = project.active();
  for (const c of sketch.constraints) {
    if (c.kind !== 'pattern' || !c.params.exprs) continue;
    let structural = false;
    for (const [path, expr] of Object.entries(c.params.exprs)) {
      let v;
      try { v = evaluate(expr, (n) => values.get(n)); } catch (e) { problems.push(`pattern ${path}: ${e.message}`); continue; }
      const [a, b] = path.split('.');
      const target = b ? c.params[a] : c.params, key = b || a;
      if (/count/.test(key)) { v = Math.max(1, Math.round(v)); if (v !== target[key]) structural = true; }
      target[key] = v;
    }
    if (structural && patternCopyCount(c.type, c.params) <= PATTERN_MAX_COPIES) syncPattern(sketch, c);
    placePatternCopies(sketch, c);
  }
  return problems;
}

/** Solves the sketch as it is now. @returns {{ ok, residual, state, dof, result }} */
export function solveNow(project) {
  const sketch = project.active();
  const r = new Solver().solve(sketch, [sketch], [], { diagnostics: true });
  for (const e of sketch.entities) if (e instanceof Arc) e.syncEnds();
  measureDrivenDimensions(sketch);
  const ok = r.ok && r.residual <= 1e-6 && !(r.collapsed?.size);
  return { ok, residual: r.residual, state: r.state, dof: r.dof, result: r };
}

const TAU = Math.PI * 2;
const wrapAngle = (a) => { a = (a + Math.PI) % TAU; if (a < 0) a += TAU; return a - Math.PI; };

/** Dimension values now: [constraint, value, pair values] (pass to
 *  solveContinuously after changing them). */
export function dimensionValues(project) {
  return allDimensions(project).map(c => [c, c.value, c.pairs ? c.pairs.map(p => p.value) : null]);
}
function setDim(c, v, pairsFrom, pairsTo, t) {
  c.value = v;
  if (c.pairs && pairsFrom && pairsTo) c.pairs.forEach((p, i) => { if (pairsFrom[i] != null && pairsTo[i] != null) p.value = pairsFrom[i] + (pairsTo[i] - pairsFrom[i]) * t; });
}
/** How many substeps a change of dimensions needs: angles by 2°, lengths
 *  by 2 % of their size (small enough for the predictor to stay on the
 *  branch through toggle positions), at most `maxSteps`. */
function stepsFor(changes, maxSteps) {
  let n = 1;
  for (const { c, from, to } of changes) {
    const angular = c.kind === 'angle' || c.kind === 'directedAngle';
    const d = angular ? Math.abs(c.kind === 'directedAngle' ? wrapAngle(to - from) : to - from) / (2 * Math.PI / 180)
      : Math.abs(to - from) / Math.max(0.02 * Math.max(Math.abs(from), Math.abs(to)), 1e-9);
    n = Math.max(n, Math.ceil(d - 1e-9));
  }
  return Math.min(maxSteps, n);
}
function quickSolve(project) {
  const sketch = project.active();
  const r = new Solver().solve(sketch, [sketch], [], { diagnostics: false });
  for (const e of sketch.entities) if (e instanceof Arc) e.syncEnds();
  return r.ok && r.residual <= 1e-6 && !(r.collapsed?.size);
}

/**
 * Takes dimensions from their values `before` (dimValues) to their values
 * now, solving at small steps on the way (and smaller ones where a step
 * fails), so the shapes move continuously instead of jumping (and maybe
 * landing on a mirror-image solution). Signed angles take the short way
 * round. If a value can't be reached, the geometry stays at the last one
 * that solved. @returns {{ ok: boolean, reached: number }} reached: 0..1
 */
export function solveContinuously(project, before, { maxSteps = 200, history = null } = {}) {
  const changes = [];
  for (const [c, from, pairs] of before) {
    if (c.driven || from == null || c.value == null || Math.abs(c.value - from) < 1e-12) continue;
    const to = c.kind === 'directedAngle' ? from + wrapAngle(c.value - from) : c.value;
    changes.push({ c, from, to, final: c.value, pairsFrom: pairs, pairsTo: c.pairs ? c.pairs.map(p => p.value) : null });
  }
  if (!changes.length) return { ok: quickSolve(project), reached: 1 };
  const sketch = project.active();
  const n = stepsFor(changes, maxSteps);
  const at = (t) => { for (const ch of changes) setDim(ch.c, ch.from + (ch.to - ch.from) * t, ch.pairsFrom, ch.pairsTo, t); };
  let last = snapshotGeometry(sketch), tOk = 0;
  const reach = (t, depth) => {
    at(t);
    if (quickSolve(project)) { last = snapshotGeometry(sketch); tOk = t; return true; }
    if (depth >= 5) return false;
    restoreGeometry(last);
    const mid = (tOk + t) / 2;
    return reach(mid, depth + 1) && reach(t, depth + 1);
  };
  // `history` (a sweep's): the last two substeps of the previous call, so
  // the predictor carries on across calls (scaled to this substep's size).
  const step = (changes[0].to - changes[0].from) / n;
  let ok = true, prev2 = null, scale = 1;
  // only while the geometry is still where that call left it (not after a drag)
  if (history?.a && history?.b && history.step && Math.sign(history.step) === Math.sign(step) && sameGeometry(history.b, last)) {
    prev2 = history.a; last = history.b; scale = step / history.step;
  }
  for (let k = 1; k <= n && ok; k++) {
    // predictor: start where the motion is heading (from the last two
    // substeps), so the solve stays on the same branch through toggle points
    const prev1 = last;
    if (prev2) predict(prev2, prev1, k === 1 ? scale : 1);
    ok = reach(k / n, 0);
    prev2 = prev1;
  }
  if (history) { history.step = step; history.a = prev2; history.b = last; }
  if (!ok) restoreGeometry(last);
  for (const ch of changes) { ch.c.value = ch.final; if (ch.pairsTo) ch.c.pairs.forEach((p, i) => { p.value = ch.pairsTo[i]; }); }
  return { ok, reached: ok ? 1 : tOk };
}
/** Sets the geometry to b + s·(b − a) (a, b: snapshots of the same
 *  shapes; s: this step's size over the last one's). */
function predict(a, b, s = 1) {
  if (a.length !== b.length) return;
  for (let i = 0; i < b.length; i++) {
    const [e, k, v] = b[i];
    if (a[i][0] !== e || a[i][1] !== k) return;
    let x = v + s * (v - a[i][2]);
    if (k === 'r') x = Math.max(x, v * 0.5);
    e[k] = x;
  }
  for (const [e] of b) if (e instanceof Arc) e.syncEnds();
}
function sameGeometry(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1] || Math.abs(a[i][2] - b[i][2]) > 1e-9) return false;
  return true;
}
function snapshotGeometry(sketch) {
  const out = [], seen = new Set();
  const walk = (e) => { if (seen.has(e)) return; seen.add(e); for (const k of e.paramKeys()) out.push([e, k, e[k]]); for (const c of e.children()) walk(c); };
  for (const e of sketch.entities) walk(e);
  return out;
}
function restoreGeometry(snap) {
  for (const [e, k, v] of snap) e[k] = v;
  for (const [e] of snap) if (e instanceof Arc) e.syncEnds();
}

/** Sets variables (name → number) and solves there continuously from
 *  where the sketch is. @returns {{ ok, reached, problems }} */
export function moveVariables(project, values, opts = {}) {   // opts: { history, maxSteps }
  const carry = carryFills(project);
  const r = moveVariablesOnly(project, values, opts);
  carry();
  // drawing items attached to shapes (labels, arrows, paint on a bar) follow them
  const sketch = project.active();
  if (sketch.strokes?.length) syncLinks(sketch.strokes, anchorLookup(project.sketches));
  return r;
}
function moveVariablesOnly(project, values, opts) {
  const before = dimensionValues(project);
  const problems = setVariables(project, values);
  if (problems.length) return { ok: false, reached: 0, problems };
  const eq = applyEquations(project);
  if (eq.length) return { ok: false, reached: 0, problems: eq };
  const r = solveContinuously(project, before, opts);
  measureDrivenDimensions(project.active());
  return { ...r, problems: [] };
}

/** Every point's position: id → [x, y]. */
function pointPositions(sketch) {
  const out = new Map();
  const walk = (e) => { if (e.constructor.kind === 'point') out.set(e.id, [e.x, e.y]); for (const c of e.children()) walk(c); };
  for (const e of sketch.entities) walk(e);
  return out;
}

/** Sets variables to numbers (they must exist). */
export function setVariables(project, values) {
  const problems = [];
  for (const [name, value] of Object.entries(values || {})) {
    const v = (project.variables || []).find(x => x.name === name);
    if (!v) { problems.push(`no variable "${name}"`); continue; }
    if (!Number.isFinite(value)) { problems.push(`"${name}" needs a number`); continue; }
    v.expr = String(value);
  }
  return problems;
}

/** The values a sweep visits: `steps` + 1 values from `from` to `to`. */
export function sweepValues(from, to, steps) {
  const n = Math.max(1, Math.min(400, Math.round(steps)));
  return Array.from({ length: n + 1 }, (_, i) => from + (to - from) * i / n);
}

/**
 * Moves `variable` from its current value to `from`, then to `to` in
 * `steps`, solving continuously (see solveContinuously), calling
 * visit(value) at each value of the range. Stops at the first value that
 * can't be reached. Sudden jumps of points between two steps (a flip to
 * a mirror-image solution, or a mechanism snapping through) are found and
 * checked with smaller steps. The sketch is put back afterwards.
 * @returns {{ ok, failedAt, visited, jumps: [{ from, to, points: [{ id, moved }] }] }}
 */
export function sweepVariable(project, { variable, from, to, steps = 40 }, visit) {
  const snap = snapshotSketch(project);
  const v = (project.variables || []).find(x => x.name === variable);
  if (!v) return { ok: false, failedAt: null, visited: 0, jumps: [], problem: `no variable "${variable}"` };
  const sketch = project.active();
  const out = { ok: true, failedAt: null, visited: 0, jumps: [] };
  try {
    if (!moveVariables(project, { [variable]: from }).ok) { out.ok = false; out.failedAt = from; return out; }
    const values = sweepValues(from, to, steps);
    let prev = pointPositions(sketch), prevGeo = snapshotGeometry(sketch);
    const moves = [];
    const history = { n: 0, a: null, b: null };          // the predictor's memory across steps
    for (let i = 0; i < values.length; i++) {
      const x = values[i];
      if (i > 0) {
        const r = moveVariables(project, { [variable]: x }, { history });
        if (!r.ok) { out.ok = false; out.failedAt = values[i - 1] + (x - values[i - 1]) * r.reached; return out; }
        // how far points went in this step
        const now = pointPositions(sketch);
        let max = 0, who = [];
        for (const [id, [px, py]] of now) {
          const p = prev.get(id); if (!p) continue;
          const d = Math.hypot(px - p[0], py - p[1]);
          if (d > max) max = d;
          who.push([id, d]);
        }
        moves.push({ max, who, before: prevGeo, from: values[i - 1], to: x, delta: new Map([...now].map(([id, [px, py]]) => [id, prev.get(id) ? [px - prev.get(id)[0], py - prev.get(id)[1]] : [0, 0]])) });
        prev = now; prevGeo = snapshotGeometry(sketch);
      }
      out.visited++;
      visit?.(x);
    }
    out.jumps = [...findJumps(project, variable, moves), ...findTurnBacks(moves)];
    return out;
  } finally {
    restoreSketch(project, snap);
  }
}

/** Steps where points moved far more than in the others, confirmed by
 *  re-running that step in 16 small steps: still one big move = a jump
 *  (a flip to a mirror-image solution, or a snap-through). */
function findJumps(project, variable, moves) {
  if (moves.length < 3) return [];
  const sorted = moves.map(m => m.max).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const size = sketchSize(project.active());
  const v = project.variables.find(x => x.name === variable);
  const jumps = [];
  for (const m of moves) {
    if (!(m.max > Math.max(5 * median, 0.02 * size))) continue;
    const keep = snapshotGeometry(project.active()), vKeep = v.expr;
    restoreGeometry(m.before);
    v.expr = String(m.from); applyEquations(project);
    let biggest = 0, prev = pointPositions(project.active());
    for (let k = 1; k <= 16; k++) {
      moveVariables(project, { [variable]: m.from + (m.to - m.from) * k / 16 });
      const now = pointPositions(project.active());
      for (const [id, [px, py]] of now) { const p = prev.get(id); if (p) biggest = Math.max(biggest, Math.hypot(px - p[0], py - p[1])); }
      prev = now;
    }
    restoreGeometry(keep); v.expr = vKeep; applyEquations(project);
    if (biggest > 0.5 * m.max) {
      jumps.push({ from: m.from, to: m.to, points: m.who.filter(([, d]) => d > 0.5 * m.max).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([id, d]) => ({ id, moved: Math.round(d * 1e4) / 1e4 })) });
    }
  }
  return jumps;
}
/** Points that suddenly go back the way they came while moving at speed
 *  (a mechanism switching branch at a toggle position): not a slider
 *  slowing to the end of its travel, which comes to rest first. */
function findTurnBacks(moves) {
  const out = [];
  const speeds = new Map();
  for (const m of moves) for (const [id, [dx, dy]] of m.delta) { if (!speeds.has(id)) speeds.set(id, []); speeds.get(id).push(Math.hypot(dx, dy)); }
  const median = new Map([...speeds].map(([id, l]) => [id, [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)]]));
  for (let i = 1; i < moves.length; i++) {
    const pts = [];
    for (const [id, [dx, dy]] of moves[i].delta) {
      const p = moves[i - 1].delta.get(id); if (!p) continue;
      const a = Math.hypot(...p), b = Math.hypot(dx, dy), med = median.get(id) || 0;
      if (med <= 1e-9 || a < 0.5 * med || b < 0.5 * med) continue;
      if ((p[0] * dx + p[1] * dy) / (a * b) < -0.7) pts.push({ id, moved: Math.round(b * 1e4) / 1e4, turned_back: true });
    }
    if (pts.length) out.push({ from: moves[i - 1].from, to: moves[i].to, points: pts.slice(0, 6) });
  }
  return out;
}
function sketchSize(sketch) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [, [x, y]] of pointPositions(sketch)) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return Number.isFinite(x0) ? Math.max(x1 - x0, y1 - y0) : 1;
}
