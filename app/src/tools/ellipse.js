/* =============== ELLIPSE, ELLIPTICAL ARC AND FORMULA TOOLS ======
   Ellipse (O): click the centre, then the end of its first axis (sets
   rx and the axis angle), then a point the ellipse passes through
   (sets ry).
   Elliptical arc (Shift+O): centre, then the start of the arc (on the
   first axis), then the end: the arc's second radius is set so it
   passes through the end, and it runs on the side of the cursor.
   Formula curve (Shift+F): click the origin, then type x(t), y(t) and
   the range of t (presets: orbit, spiral, epicycloid…).
   ============================================================ */
import { Ellipse, EllipseArc, FormulaCurve } from '../core/entities.js';
import { ellipseArcRelations } from '../core/constraints.js';
import { ellipseSamples } from '../core/ellipse.js';
import { refreshFormulas } from '../core/formula.js';
import { formulaDialog } from '../ui/formula-dialog.js';
import { Tool } from './tool.js';

const TAU = Math.PI * 2;

/** rx, rot from the centre and the axis end; ry so the ellipse passes
 *  through p (or p's distance from the axis when it can't). */
export function ellipseFromClicks(c, a, p) {
  const rx = Math.hypot(a.x - c.x, a.y - c.y);
  const rot = Math.atan2(a.y - c.y, a.x - c.x);
  if (!p) return { cx: c.x, cy: c.y, rx, ry: rx * 0.6, rot };
  const cs = Math.cos(rot), sn = Math.sin(rot);
  const lx = (p.x - c.x) * cs + (p.y - c.y) * sn, ly = -(p.x - c.x) * sn + (p.y - c.y) * cs;
  const k = 1 - (lx / (rx || 1)) ** 2;
  let ry = k > 0.05 ? Math.abs(ly) / Math.sqrt(k) : Math.abs(ly);
  if (!(ry > 1e-9)) ry = rx * 0.05;
  return { cx: c.x, cy: c.y, rx, ry, rot, ly };
}

class EllipseToolBase extends Tool {
  constructor(app) { super(app); this.pts = []; this.snaps = []; this.cursor = null; }
  activate() { this.pts = []; this.snaps = []; }
  onPointerMove(world, snap) { this.cursor = snap ? { x: snap.x, y: snap.y } : world; this.app.requestRender(); }
  onKey(ev) { if (ev.key === 'Escape') { if (this.pts.length) { this.pts = []; this.snaps = []; this.app.requestRender(); } else this.app.setTool('select'); } }
  _pick(world, snap, sketch) {
    const w = snap ? { x: snap.x, y: snap.y } : world;
    const { point, reused } = this.app.makeOrReusePoint(w, snap, sketch);
    this.pts.push(point);
    this.snaps.push(reused ? null : snap);
    return point;
  }
  /** Ties the picked points to what they were snapped to. */
  _admitSnaps(sketch, points) {
    points.forEach((p, i) => {
      const s = this.snaps[i];
      if (!s || !p) return;
      const cs = this.app.snapToConstraint(s, p);
      if (cs) this.app.admitConstraint(sketch, cs);
    });
  }
}

export class EllipseTool extends EllipseToolBase {
  hint() {
    return ['Click the center of the ellipse.', 'Click the end of its first axis.', 'Click a point the ellipse passes through.'][this.pts.length] || '';
  }
  onPointerDown(world, snap) {
    const sketch = this.app.activeSketch(); if (!sketch) return;
    if (this.pts.length < 2) { this._pick(world, snap, sketch); this.app.requestRender(); return; }
    const w = snap ? { x: snap.x, y: snap.y } : world;
    const [c, a] = this.pts;
    const E = ellipseFromClicks(c, a, w);
    if (E.rx < 1e-9) { this.pts = []; this.snaps = []; return; }
    const e = new Ellipse(c, E.rx, E.ry, E.rot);
    if (this.app.constructionMode) e.construction = true;
    sketch.addEntity(e);
    this._admitSnaps(sketch, [c]);
    this.pts = []; this.snaps = [];
    this.app.commit();
    this.app.requestRender();
  }
  getPreview() {
    if (!this.pts.length || !this.cursor) return null;
    const [c, a] = this.pts;
    if (!a) return { paths: [[c, this.cursor]], points: [c] };
    const E = ellipseFromClicks(c, a, this.cursor);
    return { paths: [ellipseSamples(E, 0, TAU, 96)], dashedPaths: [[c, a]], points: [c, a] };
  }
}

export class EllipseArcTool extends EllipseToolBase {
  hint() {
    return ['Click the center of the elliptical arc.', 'Click where the arc starts (the end of its first axis).', 'Click where the arc ends.'][this.pts.length] || '';
  }
  onPointerDown(world, snap) {
    const sketch = this.app.activeSketch(); if (!sketch) return;
    if (this.pts.length < 2) { this._pick(world, snap, sketch); this.app.requestRender(); return; }
    const [c, a] = this.pts;
    const end = this._pick(world, snap, sketch);
    const E = ellipseFromClicks(c, a, end);
    if (E.rx < 1e-9) { this.pts = []; this.snaps = []; return; }
    const below = (E.ly || 0) < 0;
    const arc = new EllipseArc(c, E.rx, E.ry, E.rot, below ? end : a, below ? a : end);
    if (this.app.constructionMode) arc.construction = true;
    sketch.addEntity(arc);
    for (const k of ellipseArcRelations(arc)) sketch.constraints.push(k);
    this._admitSnaps(sketch, [c, a, end]);
    this.pts = []; this.snaps = [];
    this.app.commit();
    this.app.requestRender();
  }
  getPreview() {
    if (!this.pts.length || !this.cursor) return null;
    const [c, a] = this.pts;
    if (!a) return { paths: [[c, this.cursor]], points: [c] };
    const E = ellipseFromClicks(c, a, this.cursor);
    const cs = Math.cos(E.rot), sn = Math.sin(E.rot);
    const lx = (this.cursor.x - c.x) * cs + (this.cursor.y - c.y) * sn;
    const t = Math.atan2((E.ly || 0) / E.ry, lx / E.rx);
    const below = t < 0;
    const t0 = below ? t : 0, span = below ? -t : t;
    return { paths: [ellipseSamples(E, t0, Math.max(span, 1e-3), 64)], dashedPaths: [[c, a], [c, this.cursor]], points: [c, a] };
  }
}

export class FormulaTool extends Tool {
  constructor(app) { super(app); this.cursor = null; this.busy = false; }
  hint() { return 'Click where the curve’s origin goes (x = 0, y = 0 of its formulas).'; }
  onPointerMove(world, snap) { this.cursor = snap ? { x: snap.x, y: snap.y } : world; this.app.requestRender(); }
  onKey(ev) { if (ev.key === 'Escape') this.app.setTool('select'); }
  async onPointerDown(world, snap) {
    const sketch = this.app.activeSketch(); if (!sketch || this.busy) return;
    this.busy = true;
    try {
      const size = Math.max(10, Math.round(120 / Math.max(this.app.view.zoom, 1e-9)));
      const spec = await formulaDialog({ size, project: this.app.project });
      if (!spec) return;
      const { point, reused } = this.app.makeOrReusePoint(snap ? { x: snap.x, y: snap.y } : world, snap, sketch);
      const f = new FormulaCurve(point, spec.x, spec.y, spec.t0, spec.t1, spec.samples || 0);
      if (this.app.constructionMode) f.construction = true;
      sketch.addEntity(f);
      if (!reused && snap) { const cs = this.app.snapToConstraint(snap, point); if (cs) this.app.admitConstraint(sketch, cs); }
      refreshFormulas(this.app.project);
      this.app.commit();
      this.app.setTool('select');
    } finally { this.busy = false; this.app.requestRender(); }
  }
  getPreview() { return this.cursor ? { points: [this.cursor] } : null; }
}

/** Edits a formula curve's formulas (from its Properties). */
export async function editFormulaCurve(app, curve) {
  const spec = await formulaDialog({ initial: { x: curve.x, y: curve.y, t0: curve.t0, t1: curve.t1, samples: curve.samples }, project: app.project });
  if (!spec) return false;
  Object.assign(curve, { x: spec.x, y: spec.y, t0: spec.t0, t1: spec.t1, samples: spec.samples || 0 });
  refreshFormulas(app.project);
  app.commit();
  return true;
}

