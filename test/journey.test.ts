/// <reference types="node" />

// a shot that never runs back (the fog must only recede). Run: cd app && npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Journey, type RouteFile } from '../src/core/journey.ts';
import { sampleShot, type Shot } from '../src/core/camera.ts';

const route: RouteFile = {
  id: 't', corridor: 0.01,
  legs: [
    { id: 'a', conf: 'ESTIMATED', points: [[0, 0], [3, 0]] },
    { id: 'b', conf: 'CANON', points: [[3, 0], [3, 1]] },
  ],
  stops: [{ id: 'home', at: [0, 0], r: 0.02, leg: 'a', end: false }, { id: 'end', at: [3, 1], r: 0.05, leg: 'b' }],
};

test('legs lie along the route as fractions of its length', () => {
  const j = new Journey();
  j.setRoute(route);
  assert.equal(j.total, 4);
  assert.deepEqual(j.legs.map(l => [l.id, l.from, l.to, l.conf]), [['a', 0, 0.75, 'ESTIMATED'], ['b', 0.75, 1, 'CANON']]);
});

test('the head follows drawn along the legs', () => {
  const j = new Journey();
  j.setRoute(route);
  assert.equal(j.head(0), null);
  assert.deepEqual(j.head(0.5), [2, 0]);
  const h = j.head(0.875)!;
  assert.ok(Math.abs(h[0] - 3) < 1e-12 && Math.abs(h[1] - 0.5) < 1e-12);
  assert.deepEqual(j.head(1), [3, 1]);
});

test('a stop on a missing leg is an error', () => {
  assert.throws(() => new Journey().setRoute({ ...route, stops: [{ id: 'x', at: [0, 0], r: 0.1, leg: 'nope' }] }));
});

test('drawn runs straight between keys and never back while the keys grow', () => {
  const shot: Shot = { id: 't', seconds: 10, fps: 60, keys: [
    { t: 0, target: [0, 0], dist: 1, heading: 0, pitch: 30, drawn: 0, fog: 1 },
    { t: 4, target: [1, 0], dist: 1, heading: 0, pitch: 30, drawn: 0.2 },
    { t: 5, target: [2, 0], dist: 1, heading: 0, pitch: 30, drawn: 0.9 },
    { t: 10, target: [3, 0], dist: 1, heading: 0, pitch: 30, drawn: 1 },
  ] };
  let last = -1;
  for (let i = 0; i <= 600; i++) {
    const v = sampleShot(shot, i / 60);
    assert.ok(v.drawn! >= last - 1e-12, `drawn ran back at frame ${i}`);
    assert.ok(v.drawn! >= 0 && v.drawn! <= 1);
    assert.equal(v.fog, 1);   // a key without a value holds the last one given
    last = v.drawn!;
  }
  assert.equal(sampleShot(shot, 0).drawn, 0);
  assert.equal(sampleShot(shot, 10).drawn, 1);
});
