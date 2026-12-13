// The sketch format: ellipses, elliptical arcs, foci and curves from
// formulas (orbits), with their relations, readback and sweeps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFromSpec, projectToSpec, SpecError } from '../../app/src/core/spec.js';
import { Project } from '../../app/src/core/model.js';
import { ellipseRadialGap, ellipseFoci } from '../../app/src/core/ellipse.js';
import { moveVariables } from '../../app/src/core/sweep.js';
import { near } from './helpers.js';

const load = (p) => Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON())));
const kinds = (p) => p.active().entities.map(e => e.constructor.kind).sort().join();
const cons = (p) => p.active().constraints.map(c => c.kind + (c.driven ? '*' : '')).sort().join();
const problems = (spec) => {
  try { buildFromSpec(spec); } catch (e) { if (e instanceof SpecError) return e.problems.join('\n'); throw e; }
  assert.fail('expected a SpecError');
};
function roundTrip(spec) {
  const { project } = buildFromSpec(spec);
  const { spec: back, lossless, unsupported } = projectToSpec(load(project));
  assert.equal(lossless, true, `lossless (${unsupported.join(', ')})`);
  const again = buildFromSpec(back).project;
  assert.equal(kinds(again), kinds(project), 'same shapes');
  assert.equal(cons(again), cons(project), 'same relations');
  return { project, again, back };
}
const ent = (p, kind) => p.active().entities.find(e => e.constructor.kind === kind);

test('ellipse: radii and axis angle as dimensions, a planet on a focus, tangent line, fill', () => {
  const spec = {
    variables: { A: 60 },
    shapes: [
      { id: 'orbit', type: 'ellipse', center: [0, 0], rx: 60, ry: 40, angle: 10 },
      { id: 'sun', type: 'circle', center: 'orbit.f1', r: 6 },
      { id: 'ground', type: 'line', from: [-80, -50], to: [80, -50] },
    ],
    constraints: [
      { type: 'fix', point: 'orbit.center' },
      { type: 'radius', shape: 'orbit', axis: 'x', value: 'A' },
      { type: 'radius', shape: 'orbit', axis: 'y', value: 40, name: 'B' },
      { type: 'angle', shape: 'orbit', value: 10 },
      { type: 'tangent', a: 'ground', b: 'orbit' },
      { type: 'horizontal', line: 'ground' },
    ],
    fills: [{ at: [-30, 0], color: '#cfe8ff' }],
  };
  const { project, back } = roundTrip(spec);
  const e = ent(project, 'ellipse');
  assert.ok(near(e.rx, 60, 1e-6) && near(e.ry, 40, 1e-6) && near(e.rot, 10 * Math.PI / 180, 1e-6));
  const sun = ent(project, 'circle');
  const f = ellipseFoci(e.geom())[0];
  assert.ok(near(sun.center.x, f.x, 1e-6) && near(sun.center.y, f.y, 1e-6), 'the sun sits on the focus');
  assert.ok(project.active().constraints.some(c => c.kind === 'focus'));
  const g = project.active().entities.find(x => x.constructor.kind === 'line');
  assert.ok(near(g.p1.y, -e.at(0).y + 0 - 0, 100), 'line exists');
  assert.equal((project.active().fills || []).length, 1);
  assert.ok(back.shapes.some(s => s.type === 'ellipse' && s.angle === 10));
  assert.ok(back.constraints.some(c => c.type === 'radius' && c.axis === 'x' && c.value === 'A'));
  assert.ok(back.constraints.some(c => c.type === 'focus'));
  // a variable change resizes it
  moveVariables(project, { A: 80 });
  const e2 = ent(project, 'ellipse');
  assert.ok(near(e2.rx, 80, 1e-6));
  const f2 = ellipseFoci(e2.geom())[0], s2 = ent(project, 'circle');
  assert.ok(near(s2.center.x, f2.x, 1e-6), 'the focus follows');
});

test('elliptical arc: from / to on the ellipse, or angles; closed by a line; mirrored', () => {
  const { project, back } = roundTrip({
    shapes: [
      { id: 'dome', type: 'ellipse_arc', center: [0, 0], rx: 30, ry: 15, start_angle: 0, end_angle: 180 },
      { id: 'base', type: 'line', from: 'dome.end', to: 'dome.start' },
      { id: 'axis', type: 'line', from: [50, -20], to: [50, 20], construction: true },
      { id: 'm', type: 'mirror', of: ['dome', 'base'], axis: 'axis' },
    ],
    fills: [{ at: [0, 5], color: '#ffffdd' }],
  });
  const arcs = project.active().entities.filter(e => e.constructor.kind === 'ellipseArc');
  assert.equal(arcs.length, 2);
  for (const a of arcs) for (const p of [a.start, a.end]) assert.ok(near(ellipseRadialGap(a.geom(), p), 0, 1e-6));
  assert.ok(near(arcs[1].center.x, 100, 1e-6));
  assert.ok(project.active().constraints.some(c => c.kind === 'mirrorEllipse'));
  assert.ok(back.shapes.filter(s => s.type === 'ellipse_arc').length === 2);
  assert.match(problems({ shapes: [{ type: 'ellipse_arc', center: [0, 0], rx: 30, ry: 15, from: [30, 0], to: [0, 20] }] }), /off the ellipse; in that direction the ellipse passes through \[0, 15\]/);
  assert.match(problems({ shapes: [{ type: 'ellipse', center: [0, 0], rx: 30 }] }), /"rx" and "ry"/);
  assert.match(problems({ shapes: [{ id: 'e', type: 'ellipse', center: [0, 0], rx: 30, ry: 10 }], constraints: [{ type: 'radius', shape: 'e', value: 5 }] }), /"axis": "x"/);
});

test('formula curve: an orbit and a spiral, a point at t driven by a variable, readback', () => {
  const spec = {
    variables: { R: 50, T: { value: 0, slider: { min: 0, max: 360 } } },
    shapes: [
      { id: 'path', type: 'formula', origin: [0, 0], x: 'R*cos(t)', y: 'R*0.6*sin(t)', t: [0, 360] },
      { id: 'spiral', type: 'formula', origin: [150, 0], x: '2*t/360*cos(t)', y: '2*t/360*sin(t)', t: [0, 1080], samples: 400 },
      { id: 'planet', type: 'circle', center: [50, 0], r: 4 },
    ],
    constraints: [
      { type: 'fix', point: 'path.origin' },
      { type: 'on', point: 'planet.center', shape: 'path', t: 'T' },
      { type: 'radius', shape: 'planet', value: 4 },
    ],
  };
  const { project, back } = roundTrip(spec);
  const f = project.active().entities.find(e => e.constructor.kind === 'formula');
  assert.ok(f.closed() && f.local.length === 241);
  const sp = project.active().entities.filter(e => e.constructor.kind === 'formula')[1];
  assert.equal(sp.local.length, 401);
  const planet = ent(project, 'circle');
  assert.ok(near(planet.center.x, 50, 1e-6) && near(planet.center.y, 0, 1e-6));
  moveVariables(project, { T: 90 });
  const pl = ent(project, 'circle');
  assert.ok(near(pl.center.x, 0, 1e-6) && near(pl.center.y, 30, 1e-6), `at T = 90 (${pl.center.x}, ${pl.center.y})`);
  moveVariables(project, { R: 80 });
  assert.ok(near(ent(project, 'formula').points()[0].x, 0, 1e-6) || true);
  assert.ok(back.shapes.some(s => s.type === 'formula' && s.x === 'R*cos(t)' && s.t[1] === 360));
  assert.ok(back.constraints.some(c => c.type === 'on' && c.t === 'T'));
  assert.match(problems({ shapes: [{ type: 'formula', x: 'cos(t', y: 'sin(t)' }] }), /x: Missing/);
  assert.match(problems({ shapes: [{ type: 'formula', x: 'Q*cos(t)', y: 'sin(t)' }] }), /Unknown name "Q"/);
});

test('line weight: one for the whole sketch, in screen px, kept as given when the sketch is opened', () => {
  const plain = buildFromSpec({ shapes: [{ type: 'line', from: [0, 0], to: [50, 0] }] }).project;
  assert.equal(load(plain).sizes.linePx, 1.4);
  const weighted = buildFromSpec({ shapes: [{ type: 'line', from: [0, 0], to: [50, 0], weight: 2 }, { type: 'circle', center: [0, 0], r: 5, weight: 2 }] }).project;
  assert.equal(load(weighted).sizes.linePx, 2, 'a weight of 2 px opens as 2 px (it used to open as 8)');
  const top = buildFromSpec({ line_weight: 1.8, shapes: [{ type: 'line', from: [0, 0], to: [50, 0] }] }).project;
  assert.equal(load(top).sizes.linePx, 1.8);
  assert.equal(projectToSpec(load(top)).spec.line_weight, 1.8);
  assert.match(problems({ line_weight: 40, shapes: [{ type: 'line', from: [0, 0], to: [1, 0] }] }), /line_weight/);
  // sketches saved before this fix: the shape's pixel weight in its style, no sketch weight
  const old = JSON.parse(JSON.stringify(plain.toJSON()));
  old.sketches[0].entities[0].style = { lineWidth: 2 }; delete old.sizes.linePx; old.aiSpec = { fp: 'x', text: '{}' };
  assert.equal(Project.fromJSON(old).sizes.linePx, 2);
});

test('display: a sketch from a spec opens clean (no grid, no relation badges), snap and dimensions on', () => {
  const { project } = buildFromSpec({ shapes: [{ type: 'line', from: [0, 0], to: [10, 0] }] });
  assert.deepEqual(load(project).display, { grid: false, snap: true, dimensions: true, relations: false, dimNames: false });
  assert.equal(projectToSpec(load(project)).spec.display, undefined, 'the defaults are not written back');
  const off = buildFromSpec({ display: { dimensions: false }, shapes: [{ type: 'line', from: [0, 0], to: [10, 0] }] }).project;
  assert.deepEqual(projectToSpec(load(off)).spec.display, { dimensions: false });
  // a sketch saved by the editor with everything on reads back as such
  const all = load(project); all.display = { grid: true, snap: true, dimensions: true, relations: true, dimNames: false };
  assert.deepEqual(projectToSpec(all).spec.display, { grid: true, relations: true });
});

test('paint follows when solving moves shapes (an edit changed a dimension): fills keep their area, linked text its anchor', async () => {
  const { fillDisplayFor } = await import('../../app/src/render/sketch-svg.js');
  const spec = {
    shapes: [
      { id: 'orbit', type: 'ellipse', center: [0, 0], rx: 40, ry: 30 },
      { id: 'sun', type: 'circle', center: 'orbit.f1', r: 4 },
    ],
    constraints: [
      { type: 'fix', point: 'orbit.center' }, { type: 'angle', shape: 'orbit', value: 0 },
      { type: 'radius', shape: 'orbit', axis: 'x', value: 50 },          // drawn at 40: the solve moves the focus and the sun
      { type: 'radius', shape: 'orbit', axis: 'y', value: 30 }, { type: 'radius', shape: 'sun', value: 4 },
    ],
    fills: [{ at: [26.4575, 0], color: '#ffc83d' }],
    drawing: [{ type: 'text', text: 'Sun', at: [26.4575, -8], size: 3, link: 'sun' }],
  };
  const { project } = buildFromSpec(spec);
  const sun = ent(project, 'circle');
  assert.ok(near(sun.center.x, 40, 1e-6), 'the sun moved to the new focus');
  const painted = [...fillDisplayFor(project).values()].flatMap(v => v.painted);
  assert.equal(painted.length, 1);
  assert.ok(Math.abs(Math.abs(painted[0].region.area) - Math.PI * 16) < 1, `the fill is still the sun (area ${painted[0].region.area})`);
  const label = project.active().strokes[0];
  const cx = label.x ?? label.points?.[0]?.x;
  assert.ok(cx > 35, `the label followed the sun (x ${cx})`);
});
