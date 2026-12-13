import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultRange, sliderUnit, variableKind } from '../../app/src/app/sliders.js';
import { buildFromSpec, projectToSpec } from '../../app/src/core/spec.js';
import { Project } from '../../app/src/core/model.js';

test('a slider\'s default range: 0 to a round 2× the value, a round step', () => {
  assert.deepEqual(defaultRange(40), { min: 0, max: 100, step: 1 });
  assert.deepEqual(defaultRange(3), { min: 0, max: 10, step: 0.1 });
  assert.deepEqual(defaultRange(-30), { min: -100, max: 100, step: 2 });
  assert.deepEqual(defaultRange(0), { min: 0, max: 10, step: 0.1 });
});

test('saved with its variable; a broken one is dropped', () => {
  const p = new Project(); p.addSketch('S');
  p.variables = [{ name: 'h', expr: '50', slider: { x: 1, y: 2, min: 0, max: 100, step: 1 } }, { name: 'k', expr: '2' }];
  const back = Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON())));
  assert.deepEqual(back.variables[0].slider, { x: 1, y: 2, min: 0, max: 100, step: 1 });
  assert.equal(back.variables[1].slider, undefined);
  const bad = Project.fromJSON({ ...p.toJSON(), variables: [{ name: 'h', expr: '1', slider: { x: 0, y: 0, min: 5, max: 1, step: 0 } }] });
  assert.equal(bad.variables[0].slider, undefined, 'a zero step is not kept');
  const swapped = Project.fromJSON({ ...p.toJSON(), variables: [{ name: 'h', expr: '1', slider: { x: 0, y: 0, min: 5, max: 1, step: 1 } }] });
  assert.deepEqual([swapped.variables[0].slider.min, swapped.variables[0].slider.max], [1, 5], 'min / max put in order');
});

test('label, unit and length are saved; "" means no unit', () => {
  const p = new Project(); p.addSketch('S');
  p.variables = [{ name: 'a', expr: '30', slider: { x: 0, y: 0, min: 0, max: 360, step: 5, label: 'Crank angle', unit: '', size: 'long' } }];
  const back = Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON())));
  assert.deepEqual(back.variables[0].slider, { x: 0, y: 0, min: 0, max: 360, step: 5, label: 'Crank angle', unit: '', size: 'long' });
});

test('a slider\'s unit is worked out from what its variable drives', () => {
  const built = buildFromSpec({
    units: 'cm',
    variables: { turn: { value: 40, slider: true }, len: { value: 5, slider: true }, half: 'len / 2', n: { value: 3, slider: true }, free: { value: 1, slider: true }, rpm: { value: 60, slider: { unit: 'rpm', label: 'Speed' } } },
    shapes: [{ id: 'l1', type: 'line', from: [0, 0], to: [4, 0] }, { id: 'l2', type: 'line', from: [0, 0], to: [3, 3] }],
    constraints: [{ type: 'angle', a: 'l1', b: 'l2', value: 'turn' }, { type: 'length', line: 'l2', value: 'half' }],
  });
  const p = built.project, v = (n) => p.variables.find(x => x.name === n);
  assert.equal(variableKind(p, 'turn'), 'angle');
  assert.equal(sliderUnit(p, v('turn')), '°');
  assert.equal(variableKind(p, 'len'), 'length', 'through the variable that uses it');
  assert.equal(sliderUnit(p, v('len')), 'cm');
  assert.equal(sliderUnit(p, v('free')), 'cm', 'used by nothing: the sketch unit');
  assert.equal(sliderUnit(p, v('rpm')), 'rpm', 'its own unit wins');
  const { spec: back } = projectToSpec(p);
  assert.deepEqual(back.variables.rpm.slider.label, 'Speed');
  assert.equal(back.variables.rpm.slider.unit, 'rpm');
  assert.equal(back.variables.turn.slider.unit, undefined, 'automatic is not written');
});
