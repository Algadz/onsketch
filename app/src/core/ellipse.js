/* =============== ELLIPSE MATH ===================================
   Pure geometry on an ellipse given as { cx, cy, rx, ry, rot }: centre,
   radius along its own x axis (rx) and y axis (ry), and the angle of
   that x axis (radians, counter-clockwise from the sketch's x axis).
   Points on it are found by their eccentric angle t:
     P(t) = C + rx·cos t·u + ry·sin t·v,  u = (cos rot, sin rot), v = u turned 90°.
   Used by the Ellipse / EllipseArc entities, their relations, regions,
   scissors and export. No entity imports here.
   ============================================================ */

const TAU = Math.PI * 2;

/** { cx, cy, rx, ry, rot } of an entity (or of solver lookups). */
export function ellipseOf(e) {
  return { cx: e.center.x, cy: e.center.y, rx: e.rx, ry: e.ry, rot: e.rot || 0 };
}

/** Point at eccentric angle t. */
export function ellipseAt(E, t) {
  const c = Math.cos(E.rot), s = Math.sin(E.rot);
  const a = E.rx * Math.cos(t), b = E.ry * Math.sin(t);
  return { x: E.cx + a * c - b * s, y: E.cy + a * s + b * c };
}

/** Derivative dP/dt at t (the direction the ellipse runs, counter-clockwise). */
export function ellipseDeriv(E, t) {
  const c = Math.cos(E.rot), s = Math.sin(E.rot);
  const a = -E.rx * Math.sin(t), b = E.ry * Math.cos(t);
  return { x: a * c - b * s, y: a * s + b * c };
}

/** A world point in the ellipse's own frame (lx along u, ly along v). */
export function ellipseLocal(E, p) {
  const c = Math.cos(E.rot), s = Math.sin(E.rot);
  const dx = p.x - E.cx, dy = p.y - E.cy;
  return { x: dx * c + dy * s, y: -dx * s + dy * c };
}

/** Eccentric angle of the point of the ellipse in the direction of p
 *  (exact for points on it), in [0, 2π). */
export function ellipseParam(E, p) {
  const l = ellipseLocal(E, p);
  const t = Math.atan2(l.y / (E.ry || 1e-12), l.x / (E.rx || 1e-12));
  return t < 0 ? t + TAU : t;
}

/** Radial gap: how far p is outside (+) or inside (−) the ellipse, measured
 *  along the ray from the centre. Smooth, so the solver can follow it. */
export function ellipseRadialGap(E, p) {
  const l = ellipseLocal(E, p);
  const rho = Math.hypot(l.x, l.y);
  const rx = Math.abs(E.rx) || 1e-12, ry = Math.abs(E.ry) || 1e-12;
  if (rho < 1e-12) return -Math.min(rx, ry);
  const s = Math.hypot(l.x / rx, l.y / ry);
  return rho - rho / s;
}

/** Outward unit normal at eccentric angle t. */
export function ellipseNormal(E, t) {
  const d = ellipseDeriv(E, t);
  const L = Math.hypot(d.x, d.y) || 1;
  return { x: d.y / L, y: -d.x / L };
}

/** Outward normal direction at a point on (or near) the ellipse: the
 *  gradient of (lx/rx)² + (ly/ry)², not normalised. */
export function ellipseGradient(E, p) {
  const l = ellipseLocal(E, p);
  const rx = E.rx || 1e-12, ry = E.ry || 1e-12;
  const gx = l.x / (rx * rx), gy = l.y / (ry * ry);
  const c = Math.cos(E.rot), s = Math.sin(E.rot);
  return { x: gx * c - gy * s, y: gx * s + gy * c };
}

/** Support distance: how far the ellipse reaches from its centre along the
 *  unit direction n (a tangent line with normal n sits this far away). */
export function ellipseSupport(E, n) {
  const c = Math.cos(E.rot), s = Math.sin(E.rot);
  const nu = n.x * c + n.y * s, nv = -n.x * s + n.y * c;
  return Math.hypot(E.rx * nu, E.ry * nv);
}

/** Nearest point of the ellipse to p: { t, x, y, d } with d the signed
 *  distance (+ outside, − inside). Newton on the eccentric angle from a few
 *  starting guesses. */
export function ellipseNearest(E, p, from = null) {
  const guesses = from != null ? [from] : [];
  guesses.push(ellipseParam(E, p));
  for (let k = 0; k < 8; k++) guesses.push(k * TAU / 8);
  let best = null;
  for (let t of guesses) {
    for (let i = 0; i < 20; i++) {
      const q = ellipseAt(E, t), d = ellipseDeriv(E, t);
      const c = Math.cos(E.rot), s = Math.sin(E.rot);
      const a2 = -E.rx * Math.cos(t), b2 = -E.ry * Math.sin(t);
      const dd = { x: a2 * c - b2 * s, y: a2 * s + b2 * c };
      const ex = q.x - p.x, ey = q.y - p.y;
      const g = ex * d.x + ey * d.y;
      const h = d.x * d.x + d.y * d.y + ex * dd.x + ey * dd.y;
      if (Math.abs(h) < 1e-14) break;
      const step = g / h;
      t -= Math.max(-0.5, Math.min(0.5, step));
      if (Math.abs(step) < 1e-12) break;
    }
    const q = ellipseAt(E, t);
    const dist = Math.hypot(q.x - p.x, q.y - p.y);
    if (!best || dist < best.dist - 1e-12) best = { t, x: q.x, y: q.y, dist };
    if (from != null && best.dist < 1e-9) break;
  }
  best.t = ((best.t % TAU) + TAU) % TAU;
  const inside = ellipseRadialGap(E, p) < 0;
  best.d = inside ? -best.dist : best.dist;
  return best;
}

/** Foci: [f1, f2], on the major axis (f1 on the + side). */
export function ellipseFoci(E) {
  const c = Math.cos(E.rot), s = Math.sin(E.rot);
  const rx = Math.abs(E.rx), ry = Math.abs(E.ry);
  if (rx >= ry) {
    const f = Math.sqrt(Math.max(rx * rx - ry * ry, 0));
    return [{ x: E.cx + f * c, y: E.cy + f * s }, { x: E.cx - f * c, y: E.cy - f * s }];
  }
  const f = Math.sqrt(ry * ry - rx * rx);
  return [{ x: E.cx - f * s, y: E.cy + f * c }, { x: E.cx + f * s, y: E.cy - f * c }];
}

/** Counter-clockwise span from t0 to t1, in (0, 2π]. */
export function ellipseSpan(t0, t1) {
  let d = (t1 - t0) % TAU;
  if (d <= 1e-12) d += TAU;
  return d;
}

/** Rough perimeter (Ramanujan). */
export function ellipsePerimeter(E) {
  const a = Math.abs(E.rx), b = Math.abs(E.ry);
  const h = ((a - b) / (a + b || 1)) ** 2;
  return Math.PI * (a + b) * (1 + 3 * h / (10 + Math.sqrt(4 - 3 * h)));
}

/** Points from t0 running counter-clockwise over `span`, each with its t. */
export function ellipseSamples(E, t0 = 0, span = TAU, n = null) {
  if (n == null) {
    const k = Math.max(Math.abs(E.rx), Math.abs(E.ry)) / (Math.min(Math.abs(E.rx), Math.abs(E.ry)) || 1);
    n = Math.max(24, Math.min(256, Math.ceil(64 * span / TAU * Math.sqrt(k))));
  }
  const out = [];
  for (let i = 0; i <= n; i++) { const t = t0 + span * i / n; const p = ellipseAt(E, t); p.t = t; out.push(p); }
  return out;
}

/** Where a segment a→b meets the ellipse: [{ x, y, s (along the segment), t }]. */
export function ellipseLineHits(E, a, b) {
  const la = ellipseLocal(E, a), lb = ellipseLocal(E, b);
  const rx = E.rx || 1e-12, ry = E.ry || 1e-12;
  const px = la.x / rx, py = la.y / ry, dx = (lb.x - la.x) / rx, dy = (lb.y - la.y) / ry;
  const A = dx * dx + dy * dy, B = 2 * (px * dx + py * dy), C = px * px + py * py - 1;
  if (A < 1e-18) return [];
  const disc = B * B - 4 * A * C;
  if (disc < -1e-12) return [];
  const r = Math.sqrt(Math.max(disc, 0));
  const ss = r < 1e-12 ? [-B / (2 * A)] : [(-B - r) / (2 * A), (-B + r) / (2 * A)];
  return ss.map(s => {
    const x = a.x + (b.x - a.x) * s, y = a.y + (b.y - a.y) * s;
    return { x, y, s, t: ellipseParam(E, { x, y }) };
  });
}

/** Crossings of the ellipse with any sampled curve (polyline of {x, y}). */
export function ellipsePolylineHits(E, pts) {
  const out = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    for (const h of ellipseLineHits(E, pts[i], pts[i + 1])) {
      if (h.s < -1e-9 || h.s > 1 + 1e-9) continue;
      if (out.some(o => Math.hypot(o.x - h.x, o.y - h.y) < 1e-7)) continue;
      out.push(h);
    }
  }
  return out;
}
