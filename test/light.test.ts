/// <reference types="node" />

// Run: cd app && npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STYLE, TIMES, CLOCK, lightAt, lightDirection, sunDirection } from '../src/core/style.ts';

test('midday is the approved day light, exactly', () => {
  const l = lightAt(12);
  assert.deepEqual(l.sun.color, TIMES.day.sun.color);
  assert.deepEqual(l.grade.mul, [1, 1, 1]);
  assert.equal(l.grade.sat, 1);
  assert.deepEqual(lightDirection(l), sunDirection(STYLE));
});

test('every clock entry names a light and the clock runs 0 to 24 in order', () => {
  for (const [, name] of CLOCK) assert.ok(TIMES[name], name);
  for (let i = 1; i < CLOCK.length; i++) assert.ok(CLOCK[i][0] >= CLOCK[i - 1][0]);
  assert.equal(CLOCK[0][0], 0);
  assert.equal(CLOCK[CLOCK.length - 1][0], 24);
});

test('the light at a clock entry is that light; hours wrap round the day', () => {
  assert.deepEqual(lightAt(18).sky, TIMES.sunset.sky);
  assert.deepEqual(lightAt(23), lightAt(-1));
  assert.equal(lightAt(25).lamps, lightAt(1).lamps);
});

test('the light changes smoothly through dusk (no jump between neighbouring minutes)', () => {
  for (let h = 15; h < 21; h += 1 / 60) {
    const a = lightAt(h), b = lightAt(h + 1 / 60);
    assert.ok(Math.abs(a.sun.elevationDeg - b.sun.elevationDeg) < 1, `elevation at ${h.toFixed(2)}`);   // the moon takes over at dusk: about 0.6 degrees a minute at most
    assert.ok(Math.abs(a.grade.mul[1] - b.grade.mul[1]) < 0.05, `grade at ${h.toFixed(2)}`);
  }
});
