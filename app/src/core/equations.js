/* =============== EQUATIONS =====================================
   SolidWorks-style equations. Every driving dimension gets a name
   (D1, D2, …). A dimension may carry an expression (`c.expr`) that
   refers to other dimensions and to global variables
   (`project.variables`: { name, expr }). Before each solve the
   equations are evaluated in dependency order and the results written
   into the dimension values; cycles and bad names are reported per
   dimension / variable instead of applied.

   Values seen by equations are what the user sees: lengths in the
   document unit (project.units),
   angles in degrees, diameter dimensions as diameters.
   ============================================================ */
import { evaluate, NAME_RE, isReservedName, setDocumentUnit } from './expr.js';
import { normalizeAngleValue } from './math.js';
import { AngleConstraint } from './constraints.js';
import { refreshFormulas } from './formula.js';

export const DIM_KINDS = new Set(['distance', 'pointLineDistance', 'radius', 'curveDistance', 'angle', 'directedAngle', 'offsetDistance', 'axisAngle']);
export const isDimension = (c) => !!c && DIM_KINDS.has(c.kind);
export const isAngular = (c) => c.kind === 'angle' || c.kind === 'directedAngle' || c.kind === 'axisAngle';

/** The number the user sees and types for a dimension. */
export function userValue(c) {
  if (c.value == null) return null;
  if (c.kind === 'angle') return normalizeAngleValue(c.value) * 180 / Math.PI;
  if (c.kind === 'directedAngle' || c.kind === 'axisAngle') return c.value * 180 / Math.PI;
  if (c.kind === 'radius' && c.isDiameter) return c.value * 2;
  return c.value;
}

/** Internal value for a user value (inverse of userValue). */
export function internalValue(c, v) {
  if (c.kind === 'angle') return normalizeAngleValue(v * Math.PI / 180);
  if (c.kind === 'directedAngle' || c.kind === 'axisAngle') return v * Math.PI / 180;
  if (c.kind === 'radius' && c.isDiameter) return v / 2;
  return v;
}

export function allDimensions(project) {
  const out = [];
  for (const s of project.sketches) for (const c of s.constraints) if (isDimension(c)) out.push(c);
  return out;
}

/** Give every dimension without a name the next free Dn. */
export function ensureDimensionNames(project) {
  const dims = allDimensions(project);
  const used = new Set(dims.map(c => c.name).filter(Boolean));
  for (const v of project.variables || []) used.add(v.name);
  let n = 1;
  for (const c of dims) {
    if (c.name) continue;
    while (used.has('D' + n)) n++;
    c.name = 'D' + n;
    used.add(c.name);
  }
}

/** Is `name` usable for a new variable / renamed dimension? */
export function validateName(project, name, self = null) {
  if (!NAME_RE.test(name)) return 'Use letters, digits and _, starting with a letter';
  if (isReservedName(name)) return `"${name}" is reserved`;
  const taken = allDimensions(project).some(c => c !== self && c.name === name)
    || (project.variables || []).some(v => v !== self && v.name === name);
  return taken ? `"${name}" is already used` : null;
}

/** Replace whole-word `from` with `to` in every expression. */
export function renameReferences(project, from, to) {
  const re = new RegExp(`\\b${from}\\b`, 'g');
  for (const c of allDimensions(project)) if (c.expr) c.expr = c.expr.replace(re, to);
  for (const v of project.variables || []) if (v.expr) v.expr = v.expr.replace(re, to);
}

/**
 * Evaluate all variables and dimension equations.
 * @param {(c, userValue:number) => void} apply  writes a dimension value
 * @returns {number} how many errors were found
 */
export function solveEquations(project, apply) {
  setDocumentUnit(project.units);
  const dims = allDimensions(project);
  const vars = project.variables || [];
  const byName = new Map();
  for (const v of vars) byName.set(v.name, { v });
  for (const c of dims) if (c.name) byName.set(c.name, { c });

  const memo = new Map();
  const visiting = new Set();
  const value = (name) => {
    if (memo.has(name)) return memo.get(name);
    const node = byName.get(name);
    if (!node) return undefined;
    if (visiting.has(name)) throw new Error(`Circular reference through ${name}`);
    visiting.add(name);
    try {
      let val;
      if (node.v) val = evaluate(node.v.expr, value);
      else if (node.c.expr && !node.c.driven) val = evaluate(node.c.expr, value);
      else val = userValue(node.c);
      memo.set(name, val);
      return val;
    } finally {
      visiting.delete(name);
    }
  };

  let errors = 0;
  for (const v of vars) {
    try { v.value = value(v.name); v.error = null; }
    catch (e) { v.error = e.message; errors++; }
  }
  for (const c of dims) {
    if (!c.expr || c.driven) { c.exprError = null; continue; }
    try {
      const val = value(c.name);
      if (!isAngular(c) && !(val > 0)) throw new Error('Must be greater than 0');
      c.exprError = null;
      if (Math.abs(val - userValue(c)) > 1e-12) apply(c, val);
    } catch (e) { c.exprError = e.message; errors++; }
  }
  // curves from formulas follow the values just worked out
  refreshFormulas(project);
  return errors;
}

/** Re-measures every driven (reference) dimension of `sketch` from its
 *  geometry: they show what is there instead of setting it.
 *  @returns {boolean} whether any value changed */
export function measureDrivenDimensions(sketch) {
  const driven = sketch.constraints.filter(c => c.driven && c.value != null);
  if (!driven.length) return false;
  const byId = new Map();
  for (const e of sketch.entities) { byId.set(e.id, e); for (const ch of e.children()) byId.set(ch.id, ch); }
  let changed = false;
  for (const c of driven) {
    let v = null;
    if (c.kind === 'distance') {
      const a = byId.get(c.p1), b = byId.get(c.p2);
      if (a && b) v = c.axis === 'x' ? Math.abs(b.x - a.x) : c.axis === 'y' ? Math.abs(b.y - a.y) : Math.hypot(b.x - a.x, b.y - a.y);
    } else if (c.kind === 'radius') {
      const e = byId.get(c.circleId);
      const r = e?.[c.key || 'r'];
      if (Number.isFinite(r)) v = r;
    } else if (c.kind === 'axisAngle') {
      const e = byId.get(c.ellipseId);
      if (e && Number.isFinite(e.rot)) v = e.rot;
    } else if (c.kind === 'pointLineDistance') {
      const p = byId.get(c.pointId), a = byId.get(c.l.a), b = byId.get(c.l.b);
      if (p && a && b) {
        const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
        if (len > 1e-12) v = Math.abs(dx * (p.y - a.y) - dy * (p.x - a.x)) / len;
      }
    } else if (c.kind === 'angle') {
      const L = (id, k) => byId.get(id)?.[k] ?? NaN;
      const a = AngleConstraint.measure(L, c.l1, c.l2);
      if (Number.isFinite(a)) v = a;
    } else if (c.kind === 'curveDistance') {
      const a = byId.get(c.c1), b = byId.get(c.c2);
      if (a && b) v = c.mode === 'gap' ? Math.hypot(b.center.x - a.center.x, b.center.y - a.center.y) - a.r - b.r : a.r - b.r;
    } else if (c.kind === 'offsetDistance') {
      const p = c.pairs[0];
      if (p?.kind === 'line') {
        const q = byId.get(p.pointId), a = byId.get(p.l.a), b = byId.get(p.l.b);
        if (q && a && b) {
          const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
          if (len > 1e-12) v = Math.abs(dx * (q.y - a.y) - dy * (q.x - a.x)) / len;
        }
      } else if (p) {
        const a = byId.get(p.c1), b = byId.get(p.c2);
        if (a && b) v = Math.abs(a.r - b.r);
      }
    }
    if (v != null && Number.isFinite(v) && Math.abs(v - c.value) > 1e-9) { c.value = v; changed = true; }
  }
  return changed;
}
