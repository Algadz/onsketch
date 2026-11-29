import { EPS, TAU, angleOnDirectedArc, clamp, dist, drawDirectedArcPath } from './math.js';
import { bezierAt, bezierNearest, bezierSamples, polygonLength } from './bezier.js';
import { ellipseAt, ellipseNearest, ellipseParam, ellipseSamples, ellipseSpan } from './ellipse.js';

/* =============== 2. ENTITIES ================================== */
let _idSeq = 1;
export const newId = (prefix='e') => prefix + (_idSeq++);
/** Make sure ids generated from now on are greater than n. */
export function ensureIdAbove(n) { if (n >= _idSeq) _idSeq = n + 1; }

export class Entity {
  constructor() {
    this.id = newId();
    this.sketchId = null;         // owning sketch (set by Sketch.addEntity)
    this.layerId = null;          // display layer (see core/style.js)
    this.style = null;            // per-entity style overrides, or null
    this.construction = false;
    this.fixed = false;
    this.locked = false;          // held constant by the solver (transient; layers never set it, see Project.syncLocks)
    this.status = 'under';        // 'under' | 'fully' | 'over'
    this.selected = false;
    this.hover = false;
  }
  paramKeys() { return []; }
  getParam(k) { return this[k]; }
  setParam(k, v) { this[k] = v; }
  children() { return []; }
  toJSON() {
    const o = { type: this.constructor.kind, id: this.id,
                construction: this.construction, fixed: this.fixed };
    for (const k of this.paramKeys()) o[k] = this[k];
    return this._withMeta(o);
  }
  /** Adds layer / style fields when set, so plain geometry stays compact. */
  _withMeta(o) {
    if (this.layerId) o.layerId = this.layerId;
    if (this.style) o.style = { ...this.style };
    return o;
  }
}

/** Applies a resolved draw style's stroke settings to ctx. */
function applyStroke(ctx, style) {
  ctx.strokeStyle = style.color;
  ctx.lineWidth = style.width;
  if (style.dash && style.dash.length) ctx.setLineDash(style.dash);
  else if (style.dashed) ctx.setLineDash([6, 4]);
}

export class Point extends Entity {
  static kind = 'point';
  constructor(x = 0, y = 0) { super(); this.x = x; this.y = y; }
  paramKeys() { return ['x','y']; }
  hit(world, view) { return dist(this, world) * view.zoom < 7; }
  draw(ctx, view, style) {
    const p = view.worldToScreen(this);
    if (this.bezierOwner) {                      // a curve's handle: square + stem
      if (!bezierHandlesShown(this.bezierOwner)) return;
      const a = view.worldToScreen(this.bezierOwner.anchorOf(this));
      ctx.save();
      ctx.strokeStyle = style.color; ctx.fillStyle = style.color;
      ctx.globalAlpha *= 0.75; ctx.lineWidth = 1; ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      ctx.globalAlpha /= 0.75;
      const h = this.selected ? 4.5 : 3.5;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(p.x - h, p.y - h, 2 * h, 2 * h);
      ctx.lineWidth = 1.4;
      ctx.strokeRect(p.x - h, p.y - h, 2 * h, 2 * h);
      if (this.selected) { ctx.fillStyle = style.color; ctx.fillRect(p.x - h + 2, p.y - h + 2, 2 * h - 4, 2 * h - 4); }
      ctx.restore();
      return;
    }
    ctx.save();
    ctx.fillStyle = style.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, this.selected ? 4.5 : 3, 0, TAU);
    ctx.fill();
    if (this.fixed) {
      ctx.strokeStyle = style.color;
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(p.x, p.y, 6, 0, TAU); ctx.stroke();
    }
    ctx.restore();
  }
}

export class Line extends Entity {
  static kind = 'line';
  constructor(p1, p2) { super(); this.p1 = p1; this.p2 = p2; }
  children() { return [this.p1, this.p2]; }
  hit(world, view) {
    const a = this.p1, b = this.p2;
    const dx = b.x - a.x, dy = b.y - a.y;
    const L2 = dx*dx + dy*dy;
    if (L2 < EPS) return dist(world, a) * view.zoom < 6;
    let t = ((world.x - a.x)*dx + (world.y - a.y)*dy) / L2;
    t = clamp(t, 0, 1);
    const px = a.x + t*dx, py = a.y + t*dy;
    return Math.hypot(world.x - px, world.y - py) * view.zoom < 6;
  }
  draw(ctx, view, style) {
    const a = view.worldToScreen(this.p1);
    const b = view.worldToScreen(this.p2);
    ctx.save();
    applyStroke(ctx, style);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }
  toJSON() {
    return this._withMeta({ type: 'line', id: this.id,
             construction: this.construction, fixed: this.fixed,
             p1: this.p1.toJSON(), p2: this.p2.toJSON() });
  }
}

export class Circle extends Entity {
  static kind = 'circle';
  constructor(center, r) { super(); this.center = center; this.r = r; }
  paramKeys() { return ['r']; }
  children() { return [this.center]; }
  hit(world, view) {
    const d = dist(this.center, world);
    return Math.abs(d - this.r) * view.zoom < 6;
  }
  draw(ctx, view, style) {
    const c = view.worldToScreen(this.center);
    ctx.save();
    applyStroke(ctx, style);
    ctx.beginPath();
    ctx.arc(c.x, c.y, Math.abs(this.r) * view.zoom, 0, TAU);   // never negative: the canvas throws
    ctx.stroke();
    ctx.restore();
  }
  toJSON() {
    return this._withMeta({ type: 'circle', id: this.id,
             construction: this.construction, fixed: this.fixed,
             center: this.center.toJSON(), r: this.r });
  }
}

export class Arc extends Entity {
  static kind = 'arc';
  constructor(center, r, a0, a1) {
    super();
    this.center = center; this.r = r; this.a0 = a0; this.a1 = a1;
    this.clockwise = false;
    this.start = new Point(center.x + r*Math.cos(a0), center.y + r*Math.sin(a0));
    this.end   = new Point(center.x + r*Math.cos(a1), center.y + r*Math.sin(a1));
    this.start.arcOwner = this; this.start.arcEndpoint = 'start';
    this.end.arcOwner = this;   this.end.arcEndpoint = 'end';
  }
  paramKeys() { return ['r', 'a0', 'a1']; }
  children() { return [this.center, this.start, this.end]; }
  syncEnds() {
    this.start.x = this.center.x + this.r*Math.cos(this.a0);
    this.start.y = this.center.y + this.r*Math.sin(this.a0);
    this.end.x   = this.center.x + this.r*Math.cos(this.a1);
    this.end.y   = this.center.y + this.r*Math.sin(this.a1);
  }
  hit(world, view) {
    this.syncEnds();
    const dx = world.x - this.center.x, dy = world.y - this.center.y;
    const d = Math.hypot(dx, dy);
    if (Math.abs(d - this.r) * view.zoom > 6) return false;
    return angleOnDirectedArc(Math.atan2(dy, dx), this.a0, this.a1, this.clockwise);
  }
  draw(ctx, view, style) {
    this.syncEnds();
    ctx.save();
    applyStroke(ctx, style);
    ctx.beginPath();
    drawDirectedArcPath(ctx, view, this.center, this.r, this.a0, this.a1, this.clockwise);
    ctx.stroke();
    ctx.restore();
  }
  toJSON() {
    return this._withMeta({ type: 'arc', id: this.id,
             construction: this.construction, fixed: this.fixed,
             center: this.center.toJSON(),
             r: this.r, a0: this.a0, a1: this.a1, clockwise: !!this.clockwise });
  }
}

/**
 * Cubic Bézier curve: anchors p1, p2 (shared with other shapes like any
 * end point) and handles c1 (leaves p1), c2 (arrives at p2). All four are
 * ordinary points for the solver, so relations and dimensions work on
 * handles too. Handles show (and can be picked) only while the curve or
 * one of its points is selected: see bezierHandlesShown().
 */
export class Bezier extends Entity {
  static kind = 'bezier';
  constructor(p1, c1, c2, p2) {
    super();
    this.p1 = p1; this.c1 = c1; this.c2 = c2; this.p2 = p2;
    c1.bezierOwner = this; c1.handleAnchor = 'p1';
    c2.bezierOwner = this; c2.handleAnchor = 'p2';
  }
  children() { return [this.p1, this.c1, this.c2, this.p2]; }
  /** Control points [P0, P1, P2, P3] (live objects). */
  ctrl() { return [this.p1, this.c1, this.c2, this.p2]; }
  at(t) { return bezierAt(this.ctrl(), t); }
  /** Anchor a handle belongs to. */
  anchorOf(h) { return h === this.c1 ? this.p1 : h === this.c2 ? this.p2 : null; }
  /** Handle at an anchor ('p1' / 'p2' or the point). */
  handleAt(a) { return a === this.p1 || a === 'p1' ? this.c1 : a === this.p2 || a === 'p2' ? this.c2 : null; }
  hit(world, view) {
    const P = this.ctrl();
    const tolW = 6 / view.zoom;
    // quick reject on the control polygon's box (the curve lies inside it)
    const xs = P.map(p => p.x), ys = P.map(p => p.y);
    if (world.x < Math.min(...xs) - tolW || world.x > Math.max(...xs) + tolW ||
        world.y < Math.min(...ys) - tolW || world.y > Math.max(...ys) + tolW) return false;
    return bezierNearest(P, world, 24).d * view.zoom < 6;
  }
  draw(ctx, view, style) {
    const [a, b, c, d] = this.ctrl().map(p => view.worldToScreen(p));
    ctx.save();
    applyStroke(ctx, style);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.bezierCurveTo(b.x, b.y, c.x, c.y, d.x, d.y);
    ctx.stroke();
    ctx.restore();
  }
  /** Sampled points (regions, export to polylines). */
  points(n) { return bezierSamples(this.ctrl(), n || Math.max(16, Math.min(128, Math.ceil(polygonLength(this.ctrl()) / 2)))); }
  toJSON() {
    return this._withMeta({ type: 'bezier', id: this.id,
             construction: this.construction, fixed: this.fixed,
             p1: this.p1.toJSON(), c1: this.c1.toJSON(), c2: this.c2.toJSON(), p2: this.p2.toJSON() });
  }
}

/** Strokes a world polyline. */
function strokeWorldPolyline(ctx, view, pts, style, closed = false) {
  if (!pts || pts.length < 2) return;
  ctx.save();
  applyStroke(ctx, style);
  ctx.beginPath();
  pts.forEach((q, i) => { const p = view.worldToScreen(q); if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); });
  if (closed) ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

/** Distance from p to a polyline. */
export function polylineDistance(pts, p) {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
    let t = L2 < 1e-24 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const d = Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
    if (d < best) best = d;
  }
  return best;
}

/** Nearest point of a polyline to p: { x, y, d }. */
export function polylineNearest(pts, p) {
  let best = { x: pts[0].x, y: pts[0].y, d: Infinity };
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
    let t = L2 < 1e-24 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const x = a.x + t * dx, y = a.y + t * dy, d = Math.hypot(p.x - x, p.y - y);
    if (d < best.d) best = { x, y, d };
  }
  return best;
}

/** Samples for drawing at the current zoom. */
const screenSamples = (r, view, span = Math.PI * 2) =>
  Math.max(24, Math.min(360, Math.ceil(Math.sqrt(Math.abs(r) * view.zoom) * 6 * span / (Math.PI * 2))));

/**
 * Ellipse: centre point, radii rx (along its own axis) and ry, and the
 * angle `rot` of that axis (radians). rx, ry and rot are solver
 * parameters, so they take dimensions and relations like a circle's r.
 */
export class Ellipse extends Entity {
  static kind = 'ellipse';
  constructor(center, rx, ry, rot = 0) { super(); this.center = center; this.rx = rx; this.ry = ry; this.rot = rot; }
  paramKeys() { return ['rx', 'ry', 'rot']; }
  children() { return [this.center]; }
  /** { cx, cy, rx, ry, rot } for core/ellipse.js. */
  geom() { return { cx: this.center.x, cy: this.center.y, rx: this.rx, ry: this.ry, rot: this.rot }; }
  at(t) { return ellipseAt(this.geom(), t); }
  hit(world, view) { return Math.abs(ellipseNearest(this.geom(), world).dist) * view.zoom < 6; }
  /** Sampled points around it (closed: the last equals the first). */
  points(n) { const pts = ellipseSamples(this.geom(), 0, Math.PI * 2, n); pts[pts.length - 1] = { ...pts[0] }; return pts; }
  draw(ctx, view, style) {
    const n = screenSamples(Math.max(Math.abs(this.rx), Math.abs(this.ry)), view);
    strokeWorldPolyline(ctx, view, ellipseSamples(this.geom(), 0, Math.PI * 2, n), style, true);
  }
  toJSON() {
    return this._withMeta({ type: 'ellipse', id: this.id,
             construction: this.construction, fixed: this.fixed,
             center: this.center.toJSON(), rx: this.rx, ry: this.ry, rot: this.rot });
  }
}

/**
 * Elliptical arc: an ellipse (centre, rx, ry, rot) and two ordinary end
 * points, running counter-clockwise from start to end. The ends are held on
 * the ellipse by two "on ellipse" relations made with the arc (see
 * ellipseArcRelations in constraints.js), so they join other shapes like
 * any line end.
 */
export class EllipseArc extends Entity {
  static kind = 'ellipseArc';
  constructor(center, rx, ry, rot, start, end) {
    super();
    this.center = center; this.rx = rx; this.ry = ry; this.rot = rot;
    this.start = start; this.end = end;
  }
  paramKeys() { return ['rx', 'ry', 'rot']; }
  children() { return [this.center, this.start, this.end]; }
  geom() { return { cx: this.center.x, cy: this.center.y, rx: this.rx, ry: this.ry, rot: this.rot }; }
  /** Eccentric angles of the ends and the counter-clockwise span between them. */
  angles() {
    const E = this.geom();
    const t0 = ellipseParam(E, this.start), t1 = ellipseParam(E, this.end);
    return { t0, t1, span: ellipseSpan(t0, t1) };
  }
  at(t) { return ellipseAt(this.geom(), t); }
  /** Sampled points from start to end (the ends exact). */
  points(n) {
    const { t0, span } = this.angles();
    const pts = ellipseSamples(this.geom(), t0, span, n);
    pts[0] = { x: this.start.x, y: this.start.y, t: pts[0].t };
    pts[pts.length - 1] = { x: this.end.x, y: this.end.y, t: pts[pts.length - 1].t };
    return pts;
  }
  hit(world, view) { return polylineDistance(this.points(), world) * view.zoom < 6; }
  draw(ctx, view, style) {
    const { span } = this.angles();
    strokeWorldPolyline(ctx, view, this.points(screenSamples(Math.max(Math.abs(this.rx), Math.abs(this.ry)), view, span)), style);
  }
  toJSON() {
    return this._withMeta({ type: 'ellipseArc', id: this.id,
             construction: this.construction, fixed: this.fixed,
             center: this.center.toJSON(), rx: this.rx, ry: this.ry, rot: this.rot,
             start: this.start.toJSON(), end: this.end.toJSON() });
  }
}

/**
 * Curve from formulas: x(t), y(t) around an origin point, for t from t0 to
 * t1 (expressions in the sketch's units; trigonometry in degrees, so an
 * orbit is x = a*cos(t), y = b*sin(t), t 0 → 360). The formulas may use
 * variables and dimension names: core/formula.js re-evaluates them
 * whenever those change. The origin is an ordinary point (move it,
 * constrain it); the shape itself follows the formulas only.
 */
export class FormulaCurve extends Entity {
  static kind = 'formula';
  constructor(origin, x, y, t0 = 0, t1 = 360, samples = 0) {
    super();
    this.origin = origin; this.x = String(x); this.y = String(y);
    this.t0 = t0; this.t1 = t1; this.samples = samples || 0;
    this.local = [];          // sampled points relative to the origin (see core/formula.js)
    this.error = null;
  }
  children() { return [this.origin]; }
  /** Sampled world points (empty while the formulas fail). */
  points() { const o = this.origin; return this.local.map(p => ({ x: o.x + p.x, y: o.y + p.y, t: p.t })); }
  /** Whether its ends meet (then it encloses an area like a circle). */
  closed() {
    const L = this.local; if (L.length < 3) return false;
    const a = L[0], b = L[L.length - 1];
    let size = 0; for (const p of L) size = Math.max(size, Math.abs(p.x), Math.abs(p.y));
    return Math.hypot(a.x - b.x, a.y - b.y) <= Math.max(1e-9, size * 1e-6);
  }
  hit(world, view) { const pts = this.points(); return pts.length > 1 && polylineDistance(pts, world) * view.zoom < 6; }
  draw(ctx, view, style) { strokeWorldPolyline(ctx, view, this.points(), style, this.closed()); }
  toJSON() {
    const o = { type: 'formula', id: this.id, construction: this.construction, fixed: this.fixed,
      origin: this.origin.toJSON(), x: this.x, y: this.y, t0: this.t0, t1: this.t1 };
    if (this.samples) o.samples = this.samples;
    return this._withMeta(o);
  }
}

/** Works out which curves show their handles: a selected curve (or one
 *  with a selected point), and its neighbours at the ends concerned, so
 *  both handles of a joint show while you shape it. Called before drawing. */
export function refreshHandleVisibility(entities) {
  const curves = entities.filter(e => e instanceof Bezier);
  for (const b of curves) b.showHandles = false;
  for (const b of curves) {
    const at = new Set();
    if (b.selected || b.p1.selected || b.c1.selected) at.add(b.p1);
    if (b.selected || b.p2.selected || b.c2.selected) at.add(b.p2);
    if (!at.size && !b.c1.selected && !b.c2.selected) continue;
    b.showHandles = true;
    for (const o of curves) if (o !== b && (at.has(o.p1) || at.has(o.p2))) o.showHandles = true;
  }
}

/** Whether a curve's handles are shown and pickable: the curve, or one of
 *  its points, is selected, or it joins one that is (see above). */
export function bezierHandlesShown(b) {
  return !!(b && (b.showHandles || b.selected || b.p1.selected || b.p2.selected || b.c1.selected || b.c2.selected));
}
/** A handle point that is hidden right now (not drawn, not picked, not snapped to). */
export const isHiddenHandle = (p) => !!(p && p.bezierOwner && !bezierHandlesShown(p.bezierOwner));
