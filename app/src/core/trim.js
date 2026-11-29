import * as C from './constraints.js';
import { Arc, Bezier, Circle, Ellipse, EllipseArc, Line, Point } from './entities.js';
import { ellipseLineHits, ellipseNearest, ellipseParam, ellipsePolylineHits, ellipseRadialGap } from './ellipse.js';
import { bezierAt, bezierBezierHits, bezierCircleHits, bezierLineHits, bezierNearest, bezierSamples, bezierSplit, bezierSub, polygonLength } from './bezier.js';

/* =============== SCISSORS: TRIM AND SPLIT =======================
   Trim removes the piece of a line, circle or arc between the two
   nearest places where other geometry of the layer crosses or touches it
   (SolidWorks' "trim to closest"); with nothing crossing it, the whole
   shape goes. Split cuts a shape in two at a point (a circle at two).

   What happens to relations and dimensions:

   kept, on the piece that keeps the shape's id (the first one):
     everything that is about the infinite line / the circle: horizontal,
     vertical, parallel, perpendicular, collinear, angle, tangent, point
     on line / circle, symmetric about it, point–line distance, offset,
     radius / diameter, equal radius, concentric, fix and dimensions on
     points that are still there (corners, centres).
   carried to the second piece (middle trim, split):
     what was on the far end (its point moves to that piece, arc 'end'
     relations follow the arc's end), plus a relation that keeps the two
     pieces one shape: Collinear for lines, the same centre + Equal radius
     for arcs (+ a Coincident joint after a split).
   added at a cut:
     the new end stays on what cut it: Point on line / Point on circle,
     or Coincident when it's cut at an existing point (that point becomes
     the end, shared) or at an arc's end.
   removed:
     relations about the length of the line (Equal length, Midpoint), and
     whatever was on a piece or end that's gone (dimensions to it…).

   Shapes keep their ids (a trimmed circle becomes an arc with the
   circle's id), so fills, ink links and dimension names stay put.
   ============================================================ */

const TAU = Math.PI * 2;
const norm = (a) => ((a % TAU) + TAU) % TAU;
/** Two positions closer than this (drawing units) are the same place. */
export const TRIM_TOL = 1e-6;

/* ---------------- parameters along a shape ---------------- */

/** Length of the arc's sweep (radians, > 0), in its own direction. */
export function arcSpan(a) { return a.clockwise ? norm(a.a0 - a.a1) : norm(a.a1 - a.a0); }
/** Angle → distance along the arc from its start (radians). */
export function arcU(a, theta) { return a.clockwise ? norm(a.a0 - theta) : norm(theta - a.a0); }
export function arcAngle(a, u) { return a.a0 + (a.clockwise ? -u : u); }

/** Where a world point falls along the shape: lines t ∈ [0,1], arcs the
 *  angle from the start, circles the angle. */
const isEll = (e) => e instanceof Ellipse || e instanceof EllipseArc;
/** An elliptical arc's parameter: the eccentric angle from its start. */
const ellU = (e, t) => norm(t - e.angles().t0);

export function paramOf(e, p) {
  if (e instanceof Bezier) return bezierNearest(e.ctrl(), p).t;
  if (e instanceof Ellipse) return ellipseNearest(e.geom(), p).t;
  if (e instanceof EllipseArc) {
    const u = ellU(e, ellipseNearest(e.geom(), p).t), span = e.angles().span;
    if (u <= span) return u;
    return (u - span) < (TAU - u) ? span : 0;
  }
  if (e instanceof Line) {
    const dx = e.p2.x - e.p1.x, dy = e.p2.y - e.p1.y, L2 = dx * dx + dy * dy;
    if (L2 < 1e-24) return 0;
    return Math.max(0, Math.min(1, ((p.x - e.p1.x) * dx + (p.y - e.p1.y) * dy) / L2));
  }
  const th = Math.atan2(p.y - e.center.y, p.x - e.center.x);
  if (e instanceof Arc) {
    const u = arcU(e, th), span = arcSpan(e);
    if (u <= span) return u;
    return (u - span) < (TAU - u) ? span : 0;          // off the arc: nearest end
  }
  return norm(th);
}

export function pointAt(e, u) {
  if (e instanceof Bezier) return bezierAt(e.ctrl(), u);
  if (e instanceof Ellipse) return e.at(u);
  if (e instanceof EllipseArc) return e.at(e.angles().t0 + u);
  if (e instanceof Line) return { x: e.p1.x + (e.p2.x - e.p1.x) * u, y: e.p1.y + (e.p2.y - e.p1.y) * u };
  const th = e instanceof Arc ? arcAngle(e, u) : u;
  return { x: e.center.x + e.r * Math.cos(th), y: e.center.y + e.r * Math.sin(th) };
}

/** Parameter length of the shape (1 for lines, the sweep, or 2π). */
const paramEnd = (e) => (e instanceof Line || e instanceof Bezier ? 1 : e instanceof Arc ? arcSpan(e) : e instanceof EllipseArc ? e.angles().span : TAU);
/** Drawing units per unit of parameter (to compare with a tolerance). */
const paramScale = (e) => (e instanceof Line ? Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y) : e instanceof Bezier ? polygonLength(e.ctrl())
  : isEll(e) ? Math.max(Math.abs(e.rx), Math.abs(e.ry)) : e.r);

/* ---------------- intersections ---------------- */

/** Segments ab and cd: where their lines meet, t along ab, s along cd. */
function segSeg(a, b, c, d) {
  const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-14 * (Math.hypot(rx, ry) * Math.hypot(sx, sy) + 1e-300)) return null;
  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
  const s = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
  return { x: a.x + t * rx, y: a.y + t * ry, t, s };
}
function segCircle(a, b, c, r) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const fx = a.x - c.x, fy = a.y - c.y;
  const A = dx * dx + dy * dy, B = 2 * (fx * dx + fy * dy), Cc = fx * fx + fy * fy - r * r;
  if (A < 1e-24) return [];
  let disc = B * B - 4 * A * Cc;
  if (disc < -1e-12 * A * r * r) return [];
  disc = Math.max(0, disc);
  const sq = Math.sqrt(disc);
  const ts = disc === 0 ? [-B / (2 * A)] : [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
  return ts.map(t => ({ x: a.x + t * dx, y: a.y + t * dy, s: t }));
}
function circleCircle(c1, r1, c2, r2) {
  const dx = c2.x - c1.x, dy = c2.y - c1.y, d = Math.hypot(dx, dy);
  if (d < 1e-12 || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const mx = c1.x + a * dx / d, my = c1.y + a * dy / d;
  if (h < 1e-9) return [{ x: mx, y: my }];
  return [{ x: mx + h * dy / d, y: my - h * dx / d }, { x: mx - h * dy / d, y: my + h * dx / d }];
}

/** Places where `o` crosses / touches shape `e` (world points on both). */
export function crossings(e, o) {
  if (isEll(e) || isEll(o)) return ellipseCrossings(e, o);
  const inSeg = (t) => t >= -1e-9 && t <= 1 + 1e-9;
  const onArc = (a, p) => !(a instanceof Arc) || arcU(a, Math.atan2(p.y - a.center.y, p.x - a.center.x)) <= arcSpan(a) + 1e-9;
  const xy = (p) => ({ x: p.x, y: p.y });
  const onShape = (s, p) => {
    if (s instanceof Line) {
      const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y, L2 = dx * dx + dy * dy || 1;
      return inSeg(((p.x - s.p1.x) * dx + (p.y - s.p1.y) * dy) / L2);
    }
    return onArc(s, p);
  };
  if (e instanceof Bezier || o instanceof Bezier) {
    const [b, other] = e instanceof Bezier ? [e, o] : [o, e];
    let hits;
    if (other instanceof Bezier) hits = bezierBezierHits(b.ctrl(), other.ctrl());
    else if (other instanceof Line) hits = bezierLineHits(b.ctrl(), other.p1, other.p2);
    else hits = bezierCircleHits(b.ctrl(), other.center, other.r);
    return hits.filter(p => other instanceof Bezier || onShape(other, p)).map(xy);
  }
  if (e instanceof Line && o instanceof Line) {
    const r = segSeg(e.p1, e.p2, o.p1, o.p2);
    return r && inSeg(r.t) && inSeg(r.s) ? [xy(r)] : [];
  }
  if (e instanceof Line) return segCircle(e.p1, e.p2, o.center, o.r).filter(p => inSeg(p.s) && onArc(o, p)).map(xy);
  if (o instanceof Line) return segCircle(o.p1, o.p2, e.center, e.r).filter(p => inSeg(p.s) && onArc(e, p)).map(xy);
  return circleCircle(e.center, e.r, o.center, o.r).filter(p => onArc(e, p) && onArc(o, p)).map(xy);
}

/** Whether a point of the ellipse's outline is on the shape (arcs: within their sweep). */
function onEllShape(s, p) {
  if (s instanceof EllipseArc) return ellU(s, ellipseParam(s.geom(), p)) <= s.angles().span + 1e-7;
  if (s instanceof Arc) return arcU(s, Math.atan2(p.y - s.center.y, p.x - s.center.x)) <= arcSpan(s) + 1e-9;
  if (s instanceof Line) {
    const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y, L2 = dx * dx + dy * dy || 1;
    const t = ((p.x - s.p1.x) * dx + (p.y - s.p1.y) * dy) / L2;
    return t >= -1e-9 && t <= 1 + 1e-9;
  }
  return true;
}

/** Signed "how far off" of p from a shape's outline, for refining crossings. */
function implicitOf(s) {
  if (s instanceof Line) {
    const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y, L = Math.hypot(dx, dy) || 1;
    return (p) => ((p.x - s.p1.x) * dy - (p.y - s.p1.y) * dx) / L;
  }
  if (s instanceof Circle || s instanceof Arc) return (p) => Math.hypot(p.x - s.center.x, p.y - s.center.y) - s.r;
  if (isEll(s)) { const E = s.geom(); return (p) => ellipseRadialGap(E, p); }
  return null;
}

/** Crossings where one shape (or both) is an ellipse or elliptical arc. */
function ellipseCrossings(e, o) {
  const [el, other] = isEll(e) ? [e, o] : [o, e];
  const E = el.geom();
  let hits;
  if (other instanceof Line) hits = ellipseLineHits(E, other.p1, other.p2).filter(h => h.s >= -1e-9 && h.s <= 1 + 1e-9);
  else {
    const pts = other instanceof Bezier ? bezierSamples(other.ctrl(), 128)
      : (other instanceof Circle || other instanceof Arc) ? Array.from({ length: 257 }, (_, i) => { const a = i / 256 * TAU; return { x: other.center.x + other.r * Math.cos(a), y: other.center.y + other.r * Math.sin(a) }; })
      : isEll(other) ? other.geom && new Ellipse({ x: other.center.x, y: other.center.y }, other.rx, other.ry, other.rot).points(256)
      : [];
    hits = ellipsePolylineHits(E, pts);
    // refine each crossing onto both outlines
    const f = implicitOf(other);
    hits = hits.map(h => {
      if (f) {
        let t = h.t, t2 = t + 1e-4, f1 = f(el.at(t)), f2 = f(el.at(t2));
        for (let i = 0; i < 30 && Math.abs(f2) > 1e-12; i++) {
          if (f2 === f1) break;
          const t3 = t2 - f2 * (t2 - t) / (f2 - f1);
          t = t2; f1 = f2; t2 = t3; f2 = f(el.at(t2));
        }
        const q = el.at(t2);
        return { x: q.x, y: q.y };
      }
      // a curve: refine along it
      const P = other.ctrl();
      let s0 = bezierNearest(P, h).t, s1 = Math.min(1, s0 + 1e-4);
      let g0 = ellipseRadialGap(E, bezierAt(P, s0)), g1 = ellipseRadialGap(E, bezierAt(P, s1));
      for (let i = 0; i < 30 && Math.abs(g1) > 1e-12; i++) {
        if (g1 === g0) break;
        const s2 = s1 - g1 * (s1 - s0) / (g1 - g0);
        s0 = s1; g0 = g1; s1 = Math.max(0, Math.min(1, s2)); g1 = ellipseRadialGap(E, bezierAt(P, s1));
      }
      return bezierAt(P, s1);
    });
  }
  return hits.filter(p => onEllShape(el, p) && onEllShape(other, p)).map(p => ({ x: p.x, y: p.y }));
}

const isCurve = (e) => e instanceof Line || e instanceof Circle || e instanceof Arc || e instanceof Bezier || isEll(e);
const distTo = (e, p) => {
  if (e instanceof Bezier) return bezierNearest(e.ctrl(), p).d;
  if (isEll(e)) {
    const n = ellipseNearest(e.geom(), p);
    if (e instanceof EllipseArc && ellU(e, n.t) > e.angles().span + 1e-7) return Infinity;
    return n.dist;
  }
  if (e instanceof Line) { const q = pointAt(e, paramOf(e, p)); return Math.hypot(q.x - p.x, q.y - p.y); }
  const d = Math.abs(Math.hypot(p.x - e.center.x, p.y - e.center.y) - e.r);
  if (e instanceof Arc && arcU(e, Math.atan2(p.y - e.center.y, p.x - e.center.x)) > arcSpan(e) + 1e-9) return Infinity;
  return d;
};

/**
 * Where shape `e` is cut by the rest of the layer, sorted along it:
 * [{ u, x, y, cutter?, point?, arcEnd? }]. `point` is an existing point
 * lying on e there (another shape's end, a sketch point…): the cut reuses
 * it. Cuts at e's own ends are left out (nothing to cut there).
 */
export function findCuts(sketch, e, opts = {}) {
  const tol = opts.tol || TRIM_TOL, cutter = opts.cutter || (() => true);
  const raw = [];
  const own = new Set([e, ...e.children()]);
  const end = paramEnd(e), scale = paramScale(e) || 1;
  const inside = (u) => (e instanceof Circle || e instanceof Ellipse) || (u * scale > tol * 10 && (end - u) * scale > tol * 10);
  for (const o of sketch.entities) {
    if (o === e || !cutter(o)) continue;
    if (isCurve(o)) {
      for (const p of crossings(e, o)) {
        const u = paramOf(e, p);
        if (inside(u)) raw.push({ u, x: p.x, y: p.y, cutter: o });
      }
    }
    // points lying on e: sketch points and other shapes' ends (not centres)
    const pts = o instanceof Point ? [o] : o instanceof Line ? o.children() : o instanceof Arc || o instanceof EllipseArc ? [o.start, o.end] : o instanceof Bezier ? [o.p1, o.p2] : [];
    for (const p of pts) {
      if (own.has(p) || distTo(e, p) > tol * 10) continue;
      const u = paramOf(e, p);
      if (!inside(u)) continue;
      if (p.arcOwner) raw.push({ u, x: p.x, y: p.y, arcEnd: { arc: p.arcOwner, which: p.arcEndpoint } });
      else raw.push({ u, x: p.x, y: p.y, point: p });
    }
  }
  raw.sort((a, b) => a.u - b.u);
  // merge cuts at the same place; an existing point wins (it's reused)
  const out = [];
  for (const c of raw) {
    const last = out[out.length - 1];
    if (last && Math.hypot(last.x - c.x, last.y - c.y) < tol * 100) {
      if (!last.point && c.point) { last.point = c.point; last.x = c.x; last.y = c.y; last.u = c.u; }
      if (!last.arcEnd && c.arcEnd) last.arcEnd = c.arcEnd;
      if (!last.cutter && c.cutter) last.cutter = c.cutter;
      continue;
    }
    out.push({ ...c });
  }
  if ((e instanceof Circle || e instanceof Ellipse) && out.length > 1) {
    const f = out[0], l = out[out.length - 1];
    if (Math.hypot(f.x - l.x, f.y - l.y) < tol * 100) out.pop();
  }
  return out;
}

/**
 * The piece of `e` under world point `at`, bounded by the nearest cuts:
 * { e, lo, hi, whole } where lo / hi are cuts (null = the shape's own end).
 * For a circle, lo → hi runs counter-clockwise; whole when fewer than 2 cuts.
 */
export function pieceAt(sketch, e, at, opts = {}) {
  const cuts = findCuts(sketch, e, opts);
  const u = paramOf(e, at);
  if (e instanceof Circle || e instanceof Ellipse) {
    if (cuts.length < 2) return { e, lo: null, hi: null, whole: true, cuts };
    let i = cuts.findIndex(c => c.u > u);
    if (i < 0) i = 0;
    const hi = cuts[i], lo = cuts[(i - 1 + cuts.length) % cuts.length];
    return { e, lo, hi, whole: false, cuts };
  }
  let lo = null, hi = null;
  for (const c of cuts) { if (c.u < u) lo = c; else if (!hi) hi = c; }
  return { e, lo, hi, whole: !lo && !hi, cuts };
}

/** Drawable outline of a piece (for the hover preview). */
export function pieceShape(piece) {
  const e = piece.e;
  if (isEll(e)) {
    if (piece.whole) return { kind: 'path', pts: e.points(96) };
    const end = paramEnd(e);
    let u0 = piece.lo ? piece.lo.u : 0, u1 = piece.hi ? piece.hi.u : end;
    if (e instanceof Ellipse && u1 <= u0) u1 += TAU;
    const pts = [];
    for (let i = 0; i <= 64; i++) pts.push(pointAt(e, u0 + (u1 - u0) * i / 64));
    return { kind: 'path', pts };
  }
  if (e instanceof Bezier) {
    const Q = bezierSub(e.ctrl(), piece.lo ? piece.lo.u : 0, piece.hi ? piece.hi.u : 1);
    return { kind: 'curve', ctrl: Q.map(p => ({ x: p.x, y: p.y })) };
  }
  if (e instanceof Line) {
    const a = piece.lo ? piece.lo : e.p1, b = piece.hi ? piece.hi : e.p2;
    return { kind: 'line', a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } };
  }
  if (e instanceof Circle) {
    if (piece.whole) return { kind: 'circle', center: { x: e.center.x, y: e.center.y }, r: e.r };
    let a1 = piece.hi.u;
    if (a1 <= piece.lo.u) a1 += TAU;
    return { kind: 'arc', center: { x: e.center.x, y: e.center.y }, r: e.r, a0: piece.lo.u, a1, clockwise: false };
  }
  const u0 = piece.lo ? piece.lo.u : 0, u1 = piece.hi ? piece.hi.u : arcSpan(e);
  return { kind: 'arc', center: { x: e.center.x, y: e.center.y }, r: e.r, a0: arcAngle(e, u0), a1: arcAngle(e, u1), clockwise: !!e.clockwise };
}

/* ---------------- relation bookkeeping ---------------- */

const sameSet = (l, a, b) => l && typeof l === 'object' && ((l.a === a && l.b === b) || (l.a === b && l.b === a));
const PAIR_KEYS = ['l', 'l1', 'l2', 'axis'];
const REF_KEYS = ['ref', 'ref1', 'ref2'];
/** Relations about a line's length, not its direction: they go when the line is cut. */
const LENGTH_KINDS = new Set(['equalLength', 'midpoint', 'arcEndpointMidpoint']);

/** Moves relations of line (A, B) onto (A2, B2), oriented the same way.
 *  Returns the dropped constraints. */
function retargetLine(sketch, line, A, B, A2, B2) {
  const dropped = [];
  const swap = (l) => (l.a === A ? { a: A2, b: B2 } : { a: B2, b: A2 });
  sketch.constraints = sketch.constraints.filter(c => {
    let hit = false;
    for (const k of PAIR_KEYS) if (sameSet(c[k], A, B)) hit = true;
    if (c.kind === 'offsetDistance') for (const p of c.pairs) if (p.l && sameSet(p.l, A, B)) hit = true;
    const hv = (c.kind === 'horizontal' || c.kind === 'vertical')
      && (c.lineId === line.id || (!c.lineId && ((c.p1 === A && c.p2 === B) || (c.p1 === B && c.p2 === A))));
    if (!hit && !hv) return true;
    if (hit && LENGTH_KINDS.has(c.kind)) { dropped.push(c); return false; }
    for (const k of PAIR_KEYS) if (sameSet(c[k], A, B)) c[k] = swap(c[k]);
    if (c.kind === 'offsetDistance') c.pairs = c.pairs.map(p => (p.l && sameSet(p.l, A, B) ? { ...p, l: swap(p.l) } : p));
    if (hv) {
      const flip = c.p1 === B;
      c.p1 = flip ? B2 : A2; c.p2 = flip ? A2 : B2;
      c.lineId = line.id;
    }
    return true;
  });
  return dropped;
}

/** Drops relations that now say nothing or can't hold: references to
 *  points / shapes that are gone, a point "on" a line it ends… */
function pruneStale(sketch) {
  const live = new Set();
  for (const e of sketch.entities) { live.add(e.id); for (const ch of e.children()) live.add(ch.id); }
  const dropped = [];
  sketch.constraints = sketch.constraints.filter(c => {
    const refs = c.refs().filter(Boolean);
    let bad = refs.some(id => !live.has(id));
    if (!bad && (c.kind === 'pointOnLine' || c.kind === 'midpoint') && (c.pointId === c.l.a || c.pointId === c.l.b)) bad = true;
    if (!bad && c.l && c.l.a === c.l.b) bad = true;
    if (!bad && c.kind === 'coincident' && c.p1 === c.p2) bad = true;
    if (!bad && (c.kind === 'collinear' || c.kind === 'parallel') && sameSet(c.l1, c.l2?.a, c.l2?.b)) bad = true;
    if (bad) dropped.push(c);
    return !bad;
  });
  return dropped;
}

/** Arc-end references to (arc, which): drop them, or move them to another arc. */
function arcEndRefs(sketch, arc, which, moveTo = null) {
  const dropped = [];
  sketch.constraints = sketch.constraints.filter(c => {
    let hit = false;
    for (const k of REF_KEYS) if (c[k] && c[k].arcId === arc.id && c[k].which === which) hit = true;
    const endPt = which === 'start' ? arc.start.id : arc.end.id;
    const plain = c.refs().includes(endPt);
    if (!hit && !plain) return true;
    if (moveTo && !plain) {
      for (const k of REF_KEYS) {
        if (c[k] && c[k].arcId === arc.id && c[k].which === which) c[k] = { ...c[k], arcId: moveTo.id, centerId: moveTo.center.id };
      }
      return true;
    }
    dropped.push(c);
    return false;
  });
  return dropped;
}

const tag = (c, like) => { if (like.layerId) c.layerId = like.layerId; return c; };

/** New shape like `src` (layer, style, construction), added after it. */
function addLike(sketch, e, src) {
  const i = sketch.entities.indexOf(src);
  sketch.addEntity(e);
  sketch.entities.pop();
  sketch.entities.splice(i < 0 ? sketch.entities.length : i + 1, 0, e);
  e.layerId = src.layerId;
  e.style = src.style ? { ...src.style } : null;
  e.construction = !!src.construction;
  return e;
}

/** The point a line ends at after a cut: an existing point there (shared,
 *  so coincident), or a new one kept on what cut the line. */
function linePointAt(sketch, cut, like, added) {
  if (cut.point) {
    // A sketch point on its own becomes the line's end (same id: its
    // relations and dimensions stay).
    if (sketch.entities.includes(cut.point)) detach(sketch, cut.point);
    return cut.point;
  }
  const p = new Point(cut.x, cut.y);
  if (cut.arcEnd) {
    added.push(tag(new C.ArcEndpointCoincidentConstraint(
      { arcId: cut.arcEnd.arc.id, centerId: cut.arcEnd.arc.center.id, which: cut.arcEnd.which }, p.id), like));
  } else if (cut.cutter instanceof Line) {
    added.push(tag(new C.PointOnLineConstraint(p.id, { a: cut.cutter.p1.id, b: cut.cutter.p2.id }), like));
  } else if (cut.cutter instanceof Bezier) {
    added.push(tag(new C.PointOnCurveConstraint(p.id, cut.cutter.id, cut.cutter.ctrl().map(q => q.id)), like));
  } else if (isEll(cut.cutter)) {
    added.push(tag(new C.PointOnEllipseConstraint(p.id, cut.cutter.id, cut.cutter.center.id), like));
  } else if (cut.cutter) {
    added.push(tag(new C.PointOnCircleConstraint(p.id, cut.cutter.id, cut.cutter.center.id), like));
  }
  return p;
}

/** Keeps an arc's (new) end on what cut it. */
function arcEndOn(cut, arc, which, added) {
  if (!cut) return;
  const ref = { arcId: arc.id, centerId: arc.center.id, which };
  if (cut.point) added.push(tag(new C.ArcEndpointCoincidentConstraint(ref, cut.point.id), arc));
  else if (cut.arcEnd) added.push(tag(new C.ArcEndpointArcEndpointCoincidentConstraint(ref,
    { arcId: cut.arcEnd.arc.id, centerId: cut.arcEnd.arc.center.id, which: cut.arcEnd.which }), arc));
  else if (cut.cutter instanceof Line) added.push(tag(new C.ArcEndpointOnLineConstraint(ref, { a: cut.cutter.p1.id, b: cut.cutter.p2.id }), arc));
  else if (cut.cutter instanceof Bezier || isEll(cut.cutter)) return;   // no "arc end on curve / ellipse" relation: the end just stays there
  else if (cut.cutter) added.push(tag(new C.ArcEndpointOnCircleConstraint(ref, cut.cutter.id, cut.cutter.center.id), arc));
}

/** Removes `e` from the sketch without touching relations (they were
 *  moved already; pruneStale cleans what's left). */
const detach = (sketch, e) => { sketch.entities = sketch.entities.filter(x => x !== e); };

/* ---- curves ---- */

const setXY = (p, q) => { p.x = q.x; p.y = q.y; return p; };
/** A new handle point for curve `b` at its p1 / p2 end. */
function handleFor(b, q, which) { const h = new Point(q.x, q.y); h.bezierOwner = b; h.handleAnchor = which; return h; }

/** Relations about a curve's end (its anchor and handle together:
 *  tangent, smooth): they go when that end is cut off. */
function dropCurveEnd(sketch, anchorId, handleId) {
  const dropped = [];
  sketch.constraints = sketch.constraints.filter(c => {
    if (c.kind !== 'curveTangent' && c.kind !== 'smooth') return true;
    const r = c.refs();
    if (r.includes(anchorId) && r.includes(handleId)) { dropped.push(c); return false; }
    return true;
  });
  return dropped;
}

/** Points "on curve" go to the piece of the curve they lie on (by where
 *  they were along the original), or lose the relation when their part
 *  was cut away. pieces: [{ curve, t0, t1 }] in the original's parameter. */
function redistributeOnCurve(sketch, curveId, P, pieces) {
  const pts = new Map();
  for (const e of sketch.entities) { pts.set(e.id, e); for (const ch of e.children()) pts.set(ch.id, ch); }
  const dropped = [];
  sketch.constraints = sketch.constraints.filter(c => {
    if (c.kind !== 'pointOnCurve' || c.curveId !== curveId) return true;
    const q = pts.get(c.pointId);
    if (!q) return true;
    const t = bezierNearest(P, q).t;
    const piece = pieces.find(pc => t >= pc.t0 - 1e-6 && t <= pc.t1 + 1e-6);
    if (!piece || piece.curve.children().includes(q)) { dropped.push(c); return false; }
    c.curveId = piece.curve.id;
    c.pts = piece.curve.ctrl().map(x => x.id);
    return true;
  });
  return dropped;
}

/* ---- ellipses ---- */

/** A point held on ellipse `el` (unless it already is). */
function onEllipse(sketch, p, el, added) {
  if ([...sketch.constraints, ...added].some(c => c.kind === 'pointOnEllipse' && c.pointId === p.id && c.ellipseId === el.id)) return;
  added.push(tag(new C.PointOnEllipseConstraint(p.id, el.id, el.center.id), el));
}
/** Drops "point on this ellipse" for an end the arc no longer has. */
function dropOnEllipse(sketch, p, el) {
  const dropped = [];
  sketch.constraints = sketch.constraints.filter(c => {
    if (c.kind === 'pointOnEllipse' && c.pointId === p.id && c.ellipseId === el.id) { dropped.push(c); return false; }
    return true;
  });
  return dropped;
}
/** A new elliptical arc on the same ellipse as `el`, tied to it. */
function sameEllipseArc(sketch, el, start, end, like, added) {
  const b = addLike(sketch, new EllipseArc(el.center, el.rx, el.ry, el.rot, start, end), like);
  added.push(tag(new C.SameEllipseConstraint(el.id, b.id), like));
  return b;
}
/** A full ellipse turned into an elliptical arc with its id, from a to b (counter-clockwise). */
function ellipseToArc(sketch, e, a, b) {
  const arc = new EllipseArc(e.center, e.rx, e.ry, e.rot, a, b);
  const i = sketch.entities.indexOf(e);
  detach(sketch, e);
  arc.id = e.id;
  sketch.entities.splice(i, 0, arc);
  arc.sketchId = e.sketchId;
  arc.layerId = e.layerId; arc.style = e.style ? { ...e.style } : null; arc.construction = !!e.construction;
  return arc;
}

/* ---------------- trim ---------------- */

/**
 * Trims the piece of `e` under `at`.
 * @returns {{ removed: Entity[], added: Entity[], dropped: Constraint[], addedRelations: Constraint[], whole: boolean }}
 */
export function trimAt(sketch, e, at, opts = {}) {
  return trimPiece(sketch, pieceAt(sketch, e, at, opts));
}

export function trimPiece(sketch, piece) {
  const e = piece.e;
  const res = { removed: [], added: [], dropped: [], addedRelations: [], whole: false };
  const before = new Set(sketch.constraints);
  if (piece.whole) {
    sketch.removeEntity(e);
    res.removed.push(e);
    res.whole = true;
    res.dropped = [...before].filter(c => !sketch.constraints.includes(c));
    return res;
  }
  const added = [];
  if (e instanceof Ellipse) {
    // keep the rest: counter-clockwise from hi round to lo, same id
    const a = linePointAt(sketch, piece.hi, e, added), b = linePointAt(sketch, piece.lo, e, added);
    const arc = ellipseToArc(sketch, e, a, b);
    onEllipse(sketch, a, arc, added); onEllipse(sketch, b, arc, added);
    res.removed.push(e);
    res.added.push(arc);
  } else if (e instanceof EllipseArc) {
    const S = e.start, E = e.end;
    if (!piece.lo) {
      res.dropped.push(...dropOnEllipse(sketch, S, e));
      e.start = linePointAt(sketch, piece.hi, e, added);
      onEllipse(sketch, e.start, e, added);
    } else if (!piece.hi) {
      res.dropped.push(...dropOnEllipse(sketch, E, e));
      e.end = linePointAt(sketch, piece.lo, e, added);
      onEllipse(sketch, e.end, e, added);
    } else {
      const q1 = linePointAt(sketch, piece.lo, e, added), q2 = linePointAt(sketch, piece.hi, e, added);
      e.end = q1;
      onEllipse(sketch, q1, e, added); onEllipse(sketch, q2, e, added);
      res.added.push(sameEllipseArc(sketch, e, q2, E, e, added));     // E stays on e's ellipse
    }
  } else if (e instanceof Line) {
    const P1 = e.p1, P2 = e.p2;
    if (!piece.lo) {                                   // from p1 to the first cut
      const q = linePointAt(sketch, piece.hi, e, added);
      e.p1 = q;
      res.dropped.push(...retargetLine(sketch, e, P1.id, P2.id, q.id, P2.id));
    } else if (!piece.hi) {                            // from the last cut to p2
      const q = linePointAt(sketch, piece.lo, e, added);
      e.p2 = q;
      res.dropped.push(...retargetLine(sketch, e, P1.id, P2.id, P1.id, q.id));
    } else {                                           // the middle: two lines
      const q1 = linePointAt(sketch, piece.lo, e, added);
      const q2 = linePointAt(sketch, piece.hi, e, added);
      e.p2 = q1;
      res.dropped.push(...retargetLine(sketch, e, P1.id, P2.id, P1.id, q1.id));
      const b = addLike(sketch, new Line(q2, P2), e);
      res.added.push(b);
      added.push(tag(new C.CollinearConstraint({ a: P1.id, b: q1.id }, { a: q2.id, b: P2.id }), e));
    }
  } else if (e instanceof Circle) {
    // keep the rest: counter-clockwise from hi round to lo, same id
    const arc = new Arc(e.center, e.r, piece.hi.u, piece.lo.u <= piece.hi.u ? piece.lo.u + TAU : piece.lo.u);
    const i = sketch.entities.indexOf(e);
    detach(sketch, e);
    arc.id = e.id;
    sketch.entities.splice(i, 0, arc);
    arc.sketchId = e.sketchId;
    arc.layerId = e.layerId; arc.style = e.style ? { ...e.style } : null; arc.construction = !!e.construction;
    arc.syncEnds();
    arcEndOn(piece.hi, arc, 'start', added);
    arcEndOn(piece.lo, arc, 'end', added);
    res.removed.push(e);
    res.added.push(arc);
  } else if (e instanceof Bezier) {
    const P0 = e.ctrl().map(p => ({ x: p.x, y: p.y }));
    const P1 = e.p1, C1 = e.c1, C2 = e.c2, P2 = e.p2;
    if (!piece.lo) {                                   // from the start to the first cut
      const Q = bezierSub(P0, piece.hi.u, 1);
      res.dropped.push(...dropCurveEnd(sketch, P1.id, C1.id));
      e.p1 = linePointAt(sketch, piece.hi, e, added);
      setXY(C1, Q[1]); setXY(C2, Q[2]);
      res.dropped.push(...redistributeOnCurve(sketch, e.id, P0, [{ curve: e, t0: piece.hi.u, t1: 1 }]));
    } else if (!piece.hi) {                            // from the last cut to the end
      const Q = bezierSub(P0, 0, piece.lo.u);
      res.dropped.push(...dropCurveEnd(sketch, P2.id, C2.id));
      e.p2 = linePointAt(sketch, piece.lo, e, added);
      setXY(C1, Q[1]); setXY(C2, Q[2]);
      res.dropped.push(...redistributeOnCurve(sketch, e.id, P0, [{ curve: e, t0: 0, t1: piece.lo.u }]));
    } else {                                           // the middle: two curves
      const A = bezierSub(P0, 0, piece.lo.u), B = bezierSub(P0, piece.hi.u, 1);
      const q1 = linePointAt(sketch, piece.lo, e, added);
      const q2 = linePointAt(sketch, piece.hi, e, added);
      setXY(C1, A[1]);
      e.c2 = handleFor(e, A[2], 'p2');
      e.p2 = q1;
      setXY(C2, B[2]);                                 // the far end keeps its handle (and its relations)
      const b = addLike(sketch, new Bezier(q2, new Point(B[1].x, B[1].y), C2, P2), e);
      res.added.push(b);
      res.dropped.push(...redistributeOnCurve(sketch, e.id, P0, [{ curve: e, t0: 0, t1: piece.lo.u }, { curve: b, t0: piece.hi.u, t1: 1 }]));
    }
  } else if (e instanceof Arc) {
    if (!piece.lo) {
      res.dropped.push(...arcEndRefs(sketch, e, 'start'));
      e.a0 = arcAngle(e, piece.hi.u);
      arcEndOn(piece.hi, e, 'start', added);
    } else if (!piece.hi) {
      res.dropped.push(...arcEndRefs(sketch, e, 'end'));
      e.a1 = arcAngle(e, piece.lo.u);
      arcEndOn(piece.lo, e, 'end', added);
    } else {
      const b = new Arc(e.center, e.r, arcAngle(e, piece.hi.u), e.a1);
      b.clockwise = !!e.clockwise;
      addLike(sketch, b, e);
      b.syncEnds();
      res.dropped.push(...arcEndRefs(sketch, e, 'end', b));
      e.a1 = arcAngle(e, piece.lo.u);
      arcEndOn(piece.lo, e, 'end', added);
      arcEndOn(piece.hi, b, 'start', added);
      added.push(tag(new C.EqualRadiusConstraint(e.id, b.id), e));
      res.added.push(b);
    }
    e.syncEnds();
  }
  sketch.constraints.push(...added);
  res.addedRelations = added;
  res.dropped.push(...pruneStale(sketch));
  res.addedRelations = res.addedRelations.filter(c => sketch.constraints.includes(c));
  return res;
}

/* ---------------- split ---------------- */

/** Nearest cut (intersection / point on the shape) to world point `at`
 *  within `snap` drawing units, else the projection of `at`. */
export function splitSpot(sketch, e, at, snap = 0, opts = {}) {
  const u = paramOf(e, at);
  const p = pointAt(e, u);
  let best = null, bd = snap;
  for (const c of findCuts(sketch, e, opts)) {
    const d = Math.hypot(c.x - at.x, c.y - at.y);
    if (d <= bd) { bd = d; best = c; }
  }
  if (best) return { ...best, snapped: 'cut' };
  if (!(e instanceof Circle || e instanceof Ellipse)) {
    const m = pointAt(e, paramEnd(e) / 2);
    if (Math.hypot(m.x - at.x, m.y - at.y) <= snap) return { u: paramEnd(e) / 2, x: m.x, y: m.y, snapped: 'mid' };
  }
  return { u, x: p.x, y: p.y };
}

/** Can the shape be split at this spot (not on its own ends)? */
export function splittable(e, spot) {
  if (e instanceof Circle || e instanceof Ellipse) return true;
  const s = paramScale(e) || 1;
  return spot.u * s > TRIM_TOL * 10 && (paramEnd(e) - spot.u) * s > TRIM_TOL * 10;
}

/**
 * Splits a line or an arc at `spot` (from splitSpot), or a circle at two
 * spots. The first piece keeps the shape's id and its relations.
 */
export function splitAt(sketch, e, spot, spot2 = null) {
  const res = { removed: [], added: [], dropped: [], addedRelations: [] };
  const added = [];
  if (e instanceof EllipseArc) {
    if (!splittable(e, spot)) return null;
    const E = e.end;
    const q = linePointAt(sketch, spot, e, added);
    e.end = q;
    onEllipse(sketch, q, e, added);
    res.added.push(sameEllipseArc(sketch, e, q, E, e, added));
  } else if (e instanceof Ellipse) {
    if (!spot2) return null;
    const scale = paramScale(e);
    if (Math.abs(norm(spot2.u - spot.u)) * scale < TRIM_TOL * 10 || Math.abs(norm(spot.u - spot2.u)) * scale < TRIM_TOL * 10) return null;
    const q1 = linePointAt(sketch, spot, e, added), q2 = linePointAt(sketch, spot2, e, added);
    const a = ellipseToArc(sketch, e, q1, q2);
    onEllipse(sketch, q1, a, added); onEllipse(sketch, q2, a, added);
    const b = sameEllipseArc(sketch, a, q2, q1, a, added);
    res.removed.push(e);
    res.added.push(a, b);
  } else if (e instanceof Line) {
    if (!splittable(e, spot)) return null;
    const P1 = e.p1, P2 = e.p2;
    const q = linePointAt(sketch, spot, e, added);
    e.p2 = q;
    res.dropped.push(...retargetLine(sketch, e, P1.id, P2.id, P1.id, q.id));
    const b = addLike(sketch, new Line(q, P2), e);
    res.added.push(b);
    added.push(tag(new C.CollinearConstraint({ a: P1.id, b: q.id }, { a: q.id, b: P2.id }), e));
  } else if (e instanceof Arc) {
    if (!splittable(e, spot)) return null;
    const b = new Arc(e.center, e.r, arcAngle(e, spot.u), e.a1);
    b.clockwise = !!e.clockwise;
    addLike(sketch, b, e);
    res.dropped.push(...arcEndRefs(sketch, e, 'end', b));
    e.a1 = arcAngle(e, spot.u);
    e.syncEnds(); b.syncEnds();
    // same centre; the joint gives the same radius too
    added.push(tag(new C.ArcEndpointArcEndpointCoincidentConstraint(
      { arcId: e.id, centerId: e.center.id, which: 'end' }, { arcId: b.id, centerId: b.center.id, which: 'start' }), e));
    if (spot.cutter || spot.point || spot.arcEnd) arcEndOn(spot, e, 'end', added);
    res.added.push(b);
  } else if (e instanceof Bezier) {
    if (!splittable(e, spot)) return null;
    const P0 = e.ctrl().map(p => ({ x: p.x, y: p.y }));
    const [A, B] = bezierSplit(P0, spot.u);
    const C2 = e.c2, P2 = e.p2;
    const q = linePointAt(sketch, spot, e, added);
    setXY(e.c1, A[1]);
    e.c2 = handleFor(e, A[2], 'p2');
    e.p2 = q;
    setXY(C2, B[2]);
    const b = addLike(sketch, new Bezier(q, new Point(B[1].x, B[1].y), C2, P2), e);
    added.push(tag(new C.SmoothConstraint(q.id, e.c2.id, b.c1.id), e));     // no kink where it was cut
    res.added.push(b);
    res.dropped.push(...redistributeOnCurve(sketch, e.id, P0, [{ curve: e, t0: 0, t1: spot.u }, { curve: b, t0: spot.u, t1: 1 }]));
  } else if (e instanceof Circle) {
    if (!spot2) return null;
    let u1 = spot.u, u2 = spot2.u;
    if (Math.abs(norm(u2 - u1)) * e.r < TRIM_TOL * 10 || Math.abs(norm(u1 - u2)) * e.r < TRIM_TOL * 10) return null;
    if (u2 <= u1) u2 += TAU;
    const a = new Arc(e.center, e.r, u1, u2);
    const i = sketch.entities.indexOf(e);
    detach(sketch, e);
    a.id = e.id;
    sketch.entities.splice(i, 0, a);
    a.sketchId = e.sketchId;
    a.layerId = e.layerId; a.style = e.style ? { ...e.style } : null; a.construction = !!e.construction;
    const b = new Arc(e.center, e.r, u2, u1 + TAU);
    addLike(sketch, b, a);
    a.syncEnds(); b.syncEnds();
    const ref = (arc, which) => ({ arcId: arc.id, centerId: arc.center.id, which });
    added.push(tag(new C.ArcEndpointArcEndpointCoincidentConstraint(ref(a, 'end'), ref(b, 'start')), a));
    added.push(tag(new C.ArcEndpointArcEndpointCoincidentConstraint(ref(b, 'end'), ref(a, 'start'), true), a));
    if (spot.cutter || spot.point || spot.arcEnd) arcEndOn(spot, a, 'start', added);
    if (spot2.cutter || spot2.point || spot2.arcEnd) arcEndOn(spot2, a, 'end', added);
    res.removed.push(e);
    res.added.push(a, b);
  } else return null;
  sketch.constraints.push(...added);
  res.addedRelations = added;
  res.dropped.push(...pruneStale(sketch));
  res.addedRelations = res.addedRelations.filter(c => sketch.constraints.includes(c));
  return res;
}

/* ---------------- power trim ---------------- */

/** Shapes the stroke a → b crosses, with where: [{ e, x, y }] in order along the stroke. */
export function strokeCrossings(sketch, a, b, ok = () => true) {
  const seg = new Line(new Point(a.x, a.y), new Point(b.x, b.y));
  const out = [];
  for (const e of sketch.entities) {
    if (!isCurve(e) || !ok(e)) continue;
    for (const p of crossings(e, seg)) out.push({ e, x: p.x, y: p.y, d: Math.hypot(p.x - a.x, p.y - a.y) });
  }
  return out.sort((p, q) => p.d - q.d);
}
