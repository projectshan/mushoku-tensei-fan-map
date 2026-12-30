/// <reference types="node" />

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleShot, cameraPosition, ease, type Shot } from '../src/core/camera.ts';

const shot = (keys: Shot['keys'], ease?: number): Shot => ({ id: 't', seconds: 10, fps: 60, ease, keys });
const two = shot([
  { t: 0, target: [0, 0], dist: 2, heading: 350, pitch: 10, roll: 0 },
  { t: 10, target: [4, 2], dist: 8, heading: 10, pitch: 30, roll: 6 },
]);

test('ease starts and ends at rest', () => {
  assert.equal(ease(0), 0);
  assert.equal(ease(1), 1);
  assert.ok(ease(0.001) < 1e-7 && 1 - ease(0.999) < 1e-7);
});

test('a shot passes through its first and last keys', () => {
  const a = sampleShot(two, 0), b = sampleShot(two, 10);
  assert.deepEqual(a.target, [0, 0]);
  assert.ok(Math.abs(b.target[0] - 4) < 1e-9 && Math.abs(b.target[1] - 2) < 1e-9);
  assert.ok(Math.abs(a.dist - 2) < 1e-9 && Math.abs(b.dist - 8) < 1e-9);
});

test('turns take the short way round', () => {
  for (let t = 0; t <= 10; t += 0.5) {
    const h = sampleShot(two, t).heading;
    assert.ok(h >= 350 - 1e-9 && h <= 370 + 1e-9, `heading ${h} at ${t}`);
  }
});

test('zoom eases in log space', () => {
  const mid = sampleShot(two, 5).dist;
  assert.ok(Math.abs(mid - 4) < 1e-9, `midpoint distance ${mid}, want the geometric mean 4`);
});

test('no jumps between frames, and rest at both ends with full easing', () => {
  const s = shot([
    { t: 0, target: [8, 9], dist: 4, heading: 50, pitch: 16 },
    { t: 4, target: [10, 8.6], dist: 3.4, heading: 58, pitch: 15, roll: 3 },
    { t: 8, target: [12, 8.4], dist: 3, heading: 66, pitch: 14 },
    { t: 10, target: [13, 8.3], dist: 2.8, heading: 70, pitch: 14 },
  ]);
  let prev = cameraPosition(sampleShot(s, 0), 0), maxStep = 0;
  for (let i = 1; i <= 600; i++) {
    const p = cameraPosition(sampleShot(s, i / 60), 0);
    maxStep = Math.max(maxStep, Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]));
    prev = p;
  }
  assert.ok(maxStep < 0.03, `largest step per frame ${maxStep} cells`);
  const p0 = cameraPosition(sampleShot(s, 0), 0), p1 = cameraPosition(sampleShot(s, 1 / 60), 0);
  assert.ok(Math.hypot(p1[0] - p0[0], p1[2] - p0[2]) < 1e-5, 'starts at rest');
});

test('ease 0 glides at a steady pace', () => {
  const s = shot([
    { t: 0, target: [0, 0], dist: 3, heading: 90, pitch: 15 },
    { t: 10, target: [10, 0], dist: 3, heading: 90, pitch: 15 },
  ], 0);
  for (const t of [0, 2.5, 5, 7.5, 10]) assert.ok(Math.abs(sampleShot(s, t).target[0] - t) < 1e-9);
});

test('the camera sits behind and above its target', () => {
  const [x, y, z] = cameraPosition({ target: [5, 5], dist: 2, heading: 0, pitch: 30 }, 0.03);
  assert.ok(Math.abs(x - 5) < 1e-9);
  assert.ok(Math.abs(y - (0.03 + 1)) < 1e-9);
  assert.ok(Math.abs(z - (5 + Math.sqrt(3))) < 1e-9, 'facing north, the camera is south of the target');
});

test('(step 9.4) the hour of the day follows the keys that give one, and is left out when none do', () => {
  assert.equal(sampleShot(two, 5).time, undefined);
  const dusk = shot([
    { t: 0, target: [0, 0], dist: 2, heading: 0, pitch: 10, time: 17 },
    { t: 5, target: [1, 0], dist: 2, heading: 0, pitch: 10 },
    { t: 10, target: [2, 0], dist: 2, heading: 0, pitch: 10, time: 19 },
  ], 0);
  assert.ok(Math.abs(sampleShot(dusk, 0).time! - 17) < 1e-9 && Math.abs(sampleShot(dusk, 10).time! - 19) < 1e-9);
  const mid = sampleShot(dusk, 7.5).time!;
  assert.ok(mid > 17 && mid < 19, `hour ${mid} between the keys`);
});

test('(step 9.5) the weather blends between the keys that give it and stays within 0 and 1', () => {
  assert.equal(sampleShot(two, 5).weather, undefined);
  const storm = shot([
    { t: 0, target: [0, 0], dist: 2, heading: 0, pitch: 10, weather: { overcast: 0 } },
    { t: 10, target: [2, 0], dist: 2, heading: 0, pitch: 10, weather: { overcast: 1, rain: 1 } },
  ], 0);
  const a = sampleShot(storm, 0).weather!, b = sampleShot(storm, 10).weather!, m = sampleShot(storm, 5).weather!;
  assert.equal(a.rain, 0);
  assert.ok(Math.abs(b.overcast! - 1) < 1e-9 && Math.abs(b.rain! - 1) < 1e-9);
  assert.ok(m.rain! > 0 && m.rain! < 1 && m.snow === 0);
  for (let t = 0; t <= 10; t += 0.5) for (const v of Object.values(sampleShot(storm, t).weather!)) assert.ok(v >= 0 && v <= 1);
});
