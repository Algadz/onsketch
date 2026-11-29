/* =============== CURVES FROM FORMULAS ===========================
   A FormulaCurve (core/entities.js) is x(t), y(t) around an origin
   point. Its formulas may use the document's variables and dimension
   names, so after the equations are evaluated (and whenever a slider
   moves) refreshFormulas() samples every curve again, and works out the
   t of each "point at t" relation (FormulaPointConstraint).

   t runs from t0 to t1; trigonometric functions take degrees, so a full
   turn is t from 0 to 360.
   ============================================================ */
import { evaluate, evaluateTree, parse } from './expr.js';
import { userValue, isDimension } from './equations.js';

const DEFAULT_SAMPLES = 240;

/** Value of a name for formulas: variables, then named dimensions (as the
 *  user sees them: degrees, diameters). */
export function formulaScope(project) {
  const byName = new Map();
  for (const s of project?.sketches || []) for (const c of s.constraints) {
    if (isDimension(c) && c.name && c.value != null) byName.set(c.name, userValue(c));
  }
  for (const v of project?.variables || []) if (Number.isFinite(v.value)) byName.set(v.name, v.value);
  return (name) => byName.get(name);
}

const evalNum = (src, scope) => typeof src === 'number' ? src : evaluate(String(src), scope);

/**
 * Samples a curve with a name lookup. Sets curve.local (points relative to
 * the origin, each with its t), curve.fn (t → local point) and
 * curve.error (null when the formulas work).
 */
export function refreshCurve(curve, scope = () => undefined) {
  try {
    const tx = parse(curve.x), ty = parse(curve.y);
    const t0 = evalNum(curve.t0, scope), t1 = evalNum(curve.t1, scope);
    if (!(Math.abs(t1 - t0) > 1e-12)) throw new Error('t0 and t1 must differ');
    const fn = (t) => {
      const look = (n) => (n === 't' ? t : scope(n));
      return { x: evaluateTree(tx, look), y: evaluateTree(ty, look) };
    };
    const n = Math.max(8, Math.min(4000, Math.round(curve.samples || DEFAULT_SAMPLES)));
    const local = [];
    for (let i = 0; i <= n; i++) {
      const t = t0 + (t1 - t0) * i / n;
      const p = fn(t); p.t = t; local.push(p);
    }
    curve.local = local; curve.fn = fn; curve.tRange = [t0, t1]; curve.error = null;
  } catch (e) {
    curve.local = []; curve.fn = null; curve.error = e.message || String(e);
  }
  return !curve.error;
}

/** Re-samples every formula curve of the project and re-evaluates every
 *  "point at t". Returns the number of errors. */
export function refreshFormulas(project) {
  const scope = formulaScope(project);
  let errors = 0;
  for (const s of project?.sketches || []) {
    for (const e of s.entities) if (e.constructor?.kind === 'formula') { if (!refreshCurve(e, scope)) errors++; }
    for (const c of s.constraints) {
      if (c.kind !== 'formulaAt') continue;
      try { c.tValue = evalNum(c.t, scope); c.error = null; }
      catch (err) { c.tValue = null; c.error = err.message; errors++; }
    }
  }
  return errors;
}
