// Ellipses, elliptical arcs and curves from formulas: math, relations,
// dimensions, saving.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../../app/src/core/constraints.js';
import { Ellipse, EllipseArc, FormulaCurve, Line, Point } from '../../app/src/core/entities.js';
import { ellipseAt, ellipseFoci, ellipseLineHits, ellipseNearest, ellipseParam, ellipseRadialGap, ellipseSupport } from '../../app/src/core/ellipse.js';
import { Project } from '../../app/src/core/model.js';
import { refreshFormulas } from '../../app/src/core/formula.js';
import { near, sketch, line, circle, solve, ref } from './helpers.js';

const E0 = { cx: 1, cy: 2, rx: 5, ry: 3, rot: Math.PI / 6 };

test('math: points, params, nearest, support, foci, line crossings', () => {
  for (const t of [0, 0.7, 2, 4.5]) {
    const p = ellipseAt(E0, t);
    assert.ok(near(ellipseParam(E0, p), t, 1e-9));
    assert.ok(near(ellipseRadialGap(E0, p), 0, 1e-9));
  }
  const n = ellipseNearest(E0, { x: 1, y: 12 });
  assert.ok(n.d > 0 && near(Math.hypot(n.x - 1, n.y - 12), n.d, 1e-9));
  const inside = ellipseNearest(E0, { x: 1.5, y: 2.2 });
  assert.ok(inside.d < 0);
  // axis-aligned support: rx along u, ry along v
  const E = { cx: 0, cy: 0, rx: 5, ry: 3, rot: 0 };
  assert.ok(near(ellipseSupport(E, { x: 1, y: 0 }), 5) && near(ellipseSupport(E, { x: 0, y: 1 }), 3));
  const [f1, f2] = ellipseFoci(E);
  assert.ok(near(f1.x, 4) && near(f2.x, -4));
  const hits = ellipseLineHits(E, { x: -10, y: 0 }, { x: 10, y: 0 });
  assert.equal(hits.length, 2);
  assert.ok(hits.some(h => near(h.x, 5)) && hits.some(h => near(h.x, -5)));
});

test('ellipse: radii and axis angle are dimensions; foci follow', () => {
  const s = sketch();
  const e = new Ellipse(new Point(0, 0), 10, 4, 0.2);
  s.addEntity(e);
  const f = new Point(3, 1); s.addEntity(f);
  s.constraints.push(new C.FixConstraint(e.center.id, 0, 0));
  s.constraints.push(new C.RadiusConstraint(e.id, 13, 'rx'));
  s.constraints.push(new C.RadiusConstraint(e.id, 5, 'ry'));
  s.constraints.push(new C.AxisAngleConstraint(e.id, Math.PI / 4));
  s.constraints.push(new C.FocusConstraint(f.id, e.id, e.center.id, 1));
  const r = solve(s);
  assert.equal(r.state, 'fully');
  assert.ok(near(e.rx, 13) && near(e.ry, 5));
  assert.ok(near(f.x, 12 * Math.SQRT1_2, 1e-6) && near(f.y, 12 * Math.SQRT1_2, 1e-6));
});

test('ellipse: point on, line tangent, circle tangent', () => {
  const s = sketch();
  const e = new Ellipse(new Point(0, 0), 10, 5, 0);
  s.addEntity(e);
  s.constraints.push(new C.FixConstraint(e.center.id, 0, 0));
  s.constraints.push(new C.ParamFixConstraint(e.id, 'rx', 10));
  s.constraints.push(new C.ParamFixConstraint(e.id, 'ry', 5));
  s.constraints.push(new C.ParamFixConstraint(e.id, 'rot', 0));
  const p = new Point(7, 7); s.addEntity(p);
  s.constraints.push(new C.PointOnEllipseConstraint(p.id, e.id, e.center.id));
  const l = line(s, -20, 8, 20, 6);
  s.constraints.push(new C.HorizontalConstraint(l.id, l.p1.id, l.p2.id));
  s.constraints.push(new C.TangentLineEllipseConstraint(ref(l), e.id, e.center.id));
  const c = circle(s, 16, 1, 2);
  s.constraints.push(new C.TangentEllipseCircleConstraint(e.id, e.center.id, c.id, c.center.id));
  const r = solve(s);
  assert.ok(r.ok, JSON.stringify(r.residual));
  assert.ok(near(ellipseRadialGap(e.geom(), p), 0, 1e-6));
  assert.ok(near(l.p1.y, 5, 1e-6));
  assert.ok(near(ellipseNearest(e.geom(), c.center).d, c.r, 1e-6));
});

test('elliptical arc: ends stay on the ellipse, the arc runs counter-clockwise', () => {
  const s = sketch();
  const E = { cx: 0, cy: 0, rx: 8, ry: 4, rot: 0 };
  const a = new EllipseArc(new Point(0, 0), 8, 4, 0, new Point(8, 0), new Point(0, 4));
  s.addEntity(a);
  s.constraints.push(...C.ellipseArcRelations(a));
  s.constraints.push(new C.RadiusConstraint(a.id, 10, 'rx'));
  const r = solve(s);
  assert.ok(r.ok);
  assert.ok(near(ellipseRadialGap(a.geom(), a.start), 0, 1e-6) && near(ellipseRadialGap(a.geom(), a.end), 0, 1e-6));
  const { span } = a.angles();
  assert.ok(span > 0 && span < Math.PI, String(span));
  const pts = a.points(20);
  assert.ok(near(pts[0].x, a.start.x) && near(pts[20].y, a.end.y));
  assert.ok(E);
});

test('save and load: ellipses, arcs, formula curves and their relations', () => {
  const p = new Project();
  const s = p.addSketch('S');
  const e = new Ellipse(new Point(0, 0), 10, 5, 0.3);
  const a = new EllipseArc(new Point(30, 0), 6, 3, 0, new Point(36, 0), new Point(30, 3));
  const f = new FormulaCurve(new Point(-40, 0), 'R*cos(t)', 'R*sin(t)', 0, 360);
  s.addEntity(e); s.addEntity(a); s.addEntity(f);
  const q = new Point(0, 5); s.addEntity(q);
  s.constraints.push(new C.RadiusConstraint(e.id, 10, 'rx'), new C.AxisAngleConstraint(e.id, 0.3),
    new C.FocusConstraint(q.id, e.id, e.center.id, 2), ...C.ellipseArcRelations(a),
    new C.FormulaPointConstraint(q.id, f.id, f.origin.id, 'T'));
  p.variables = [{ name: 'R', expr: '12' }, { name: 'T', expr: '90' }];
  const back = Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON())));
  const s2 = back.active();
  const kinds = s2.entities.map(x => x.constructor.kind);
  assert.ok(kinds.includes('ellipse') && kinds.includes('ellipseArc') && kinds.includes('formula'));
  const r = s2.constraints.find(c => c.kind === 'radius');
  assert.equal(r.key, 'rx');
  assert.ok(s2.constraints.some(c => c.kind === 'axisAngle') && s2.constraints.some(c => c.kind === 'focus' && c.which === 2));
  assert.equal(s2.constraints.filter(c => c.kind === 'pointOnEllipse').length, 2);
  const fc = s2.constraints.find(c => c.kind === 'formulaAt');
  assert.equal(fc.t, 'T');
});

test('formula curve: samples with variables, point at t, point on curve', () => {
  const p = new Project();
  const s = p.addSketch('S');
  const f = new FormulaCurve(new Point(10, 0), 'R*cos(t)', 'R/2*sin(t)', 0, 360);
  s.addEntity(f);
  p.variables = [{ name: 'R', expr: '20', value: 20 }, { name: 'T', expr: '90', value: 90 }];
  assert.equal(refreshFormulas(p), 0);
  assert.ok(f.closed());
  assert.ok(near(f.local[0].x, 20) && near(f.points()[0].x, 30));
  const planet = new Point(0, 0); s.addEntity(planet);
  s.constraints.push(new C.FixConstraint(f.origin.id, 10, 0));
  s.constraints.push(new C.FormulaPointConstraint(planet.id, f.id, f.origin.id, 'T'));
  const moon = new Point(10, 15); s.addEntity(moon);
  s.constraints.push(new C.PointOnFormulaConstraint(moon.id, f.id, f.origin.id));
  refreshFormulas(p);
  let r = solve(s);
  assert.ok(r.ok);
  assert.ok(near(planet.x, 10, 1e-6) && near(planet.y, 10, 1e-6));
  assert.ok(Math.abs(((moon.x - 10) / 20) ** 2 + (moon.y / 10) ** 2 - 1) < 1e-3);
  // a variable change moves the point along
  p.variables[1].value = 0;
  refreshFormulas(p);
  r = solve(s);
  assert.ok(near(planet.x, 30, 1e-6) && near(planet.y, 0, 1e-6));
  // bad formula: reported, no crash
  f.x = 'R*cos(t'; refreshFormulas(p);
  assert.ok(f.error && f.points().length === 0);
});

test('entity hits', () => {
  const e = new Ellipse(new Point(0, 0), 10, 5, 0);
  assert.ok(e.hit({ x: 10, y: 0.1 }, { zoom: 10 }) && !e.hit({ x: 5, y: 0 }, { zoom: 10 }));
  const l = new Line(new Point(0, 0), new Point(1, 1));
  assert.ok(l);
});

test('regions: an ellipse, an elliptical arc closed by a line, a closed formula curve', async () => {
  const { allRegions } = await import('../../app/src/core/regions.js');
  const p = new Project(); const s = p.addSketch('S');
  s.addEntity(new Ellipse(new Point(0, 0), 10, 5, 0));
  const a = new EllipseArc(new Point(40, 0), 8, 4, 0, new Point(48, 0), new Point(32, 0));
  s.addEntity(a);
  s.addEntity(new Line(a.end, a.start));
  const f = new FormulaCurve(new Point(-40, 0), '6*cos(t)', '6*sin(t)', 0, 360);
  s.addEntity(f);
  refreshFormulas(p);
  const areas = allRegions(s.entities).map(r => Math.abs(r.area)).sort((x, y) => x - y);
  assert.equal(areas.length, 3, JSON.stringify(areas));
  assert.ok(near(areas[0], Math.PI * 8 * 4 / 2, 1));
  assert.ok(near(areas[1], Math.PI * 36, 1));
  assert.ok(near(areas[2], Math.PI * 50, 1));
});

test('DXF: ellipses export as polylines; ELLIPSE entities import as ellipses and arcs', async () => {
  const { toDXF } = await import('../../app/src/core/dxf.js');
  const { dxfToSketchData } = await import('../../app/src/core/dxf-import.js');
  const p = new Project(); const s = p.addSketch('S');
  s.addEntity(new Ellipse(new Point(0, 0), 10, 5, 0));
  const out = toDXF(p).text;
  assert.ok(out.includes('POLYLINE') && out.includes('VERTEX'));
  const dxf = ['0', 'SECTION', '2', 'ENTITIES',
    '0', 'ELLIPSE', '8', '0', '10', '5', '20', '5', '30', '0', '11', '10', '21', '0', '31', '0', '40', '0.5', '41', '0', '42', String(Math.PI * 2),
    '0', 'ELLIPSE', '8', '0', '10', '0', '20', '0', '30', '0', '11', '0', '21', '8', '31', '0', '40', '0.25', '41', '0', '42', String(Math.PI / 2),
    '0', 'ENDSEC', '0', 'EOF'].join('\n');
  const { data, count, skipped } = dxfToSketchData(dxf, 'mm', 'D');
  assert.equal(count, 2, JSON.stringify(skipped));
  const back = Project.fromJSON(data);
  const ents = back.active().entities;
  const e = ents.find(x => x.constructor.kind === 'ellipse'), a = ents.find(x => x.constructor.kind === 'ellipseArc');
  assert.ok(e && near(e.rx, 10) && near(e.ry, 5) && near(e.center.x, 5));
  assert.ok(a && near(a.rx, 8) && near(a.ry, 2) && near(a.rot, Math.PI / 2));
  assert.ok(near(a.start.x, 0) && near(a.start.y, 8) && near(a.end.x, -2) && near(a.end.y, 0, 1e-9));
  assert.equal(back.active().constraints.filter(c => c.kind === 'pointOnEllipse').length, 2);
});

test('scissors: trim an ellipse to an arc, trim and split elliptical arcs', async () => {
  const { trimAt, splitAt, splitSpot, crossings } = await import('../../app/src/core/trim.js');
  const p = new Project(); const s = p.addSketch('S');
  const e = new Ellipse(new Point(0, 0), 10, 5, 0);
  s.addEntity(e);
  const l = line(s, 0, -10, 0, 10);              // crosses at (0, ±5)
  const hits = crossings(e, l);
  assert.equal(hits.length, 2);
  for (const h of hits) assert.ok(near(Math.abs(h.y), 5, 1e-9) && near(h.x, 0, 1e-9));
  const c = circle(s, 10, 0, 3);                 // crosses the ellipse near its right end
  const ch = crossings(e, c);
  assert.equal(ch.length, 2);
  for (const h of ch) { assert.ok(near(ellipseRadialGap(e.geom(), h), 0, 1e-9)); assert.ok(near(Math.hypot(h.x - 10, h.y), 3, 1e-9)); }
  s.removeEntity(c);
  // trim the left half away
  const r = trimAt(s, e, { x: -10, y: 0 });
  const arc = s.entities.find(x => x.id === e.id);
  assert.equal(arc.constructor.kind, 'ellipseArc');
  assert.ok(r.added.includes(arc));
  assert.ok(near(arc.start.y, -5, 1e-9) && near(arc.end.y, 5, 1e-9));
  assert.ok(arc.at(arc.angles().t0 + arc.angles().span / 2).x > 9.9);
  assert.equal(s.constraints.filter(k => k.kind === 'pointOnEllipse' && k.ellipseId === arc.id).length, 2);
  assert.ok(s.constraints.some(k => k.kind === 'pointOnLine'));
  // split the arc at its tip, then solve: both halves stay one ellipse
  const spot = splitSpot(s, arc, { x: 10, y: 0 }, 0.5);
  const sp = splitAt(s, arc, spot);
  assert.ok(sp && sp.added.length === 1);
  const b = sp.added[0];
  assert.ok(s.constraints.some(k => k.kind === 'sameEllipse' && k.b === b.id));
  s.constraints.push(new C.RadiusConstraint(arc.id, 12, 'rx'));
  const res = solve(s);
  assert.ok(res.ok);
  assert.ok(near(b.rx, 12, 1e-6) && near(b.ry, arc.ry, 1e-9));
  // regions: the halves and the line close a D shape
  const { allRegions } = await import('../../app/src/core/regions.js');
  assert.equal(allRegions(s.entities).length, 1);
});
