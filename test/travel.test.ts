/// <reference types="node" />
// The travel calculator (ARCHITECTURE D13, section 6: unit tests for the travel calculator). Run: cd app && npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Travel, weakest, cut, type WorldData, type PlaceData, type FeatureCollection, type XY } from '../src/core/travel.ts';

const world = (kmPerCell: number | null): WorldData => ({
  scale: { km_per_cell: kmPerCell == null ? null : { value: kmPerCell, conf: 'CALCULATED' } },
  modes: [
    { id: 'foot', label: 'On foot', hours_per_day: 8, km_per_day: { value: 30, conf: 'ESTIMATED' } },
    { id: 'carriage', label: 'By carriage', hours_per_day: 10, km_per_day: { value: 60, conf: 'ESTIMATED' } },
    { id: 'ship', label: 'By ship', hours_per_day: 24, km_per_day: { value: 150, conf: 'ESTIMATED' } },
    { id: 'teleport', label: 'Teleport', km_per_day: null },
  ],
  travel: { kind_factor: { highway: 1, road: 1, track: 0.5, 'sea-route': 1, teleport: 1 }, offroad_factor: 0.5 },
});
const place = (id: string, x: number, y: number, conf: 'CANON' | 'ESTIMATED' = 'CANON'): PlaceData => ({ id, name: id, pos: { x, y, conf } });
const road = (id: string, kind: string, from: string, to: string, line: XY[], o: Record<string, unknown> = {}) => ({
  type: 'Feature' as const, geometry: { type: 'LineString', coordinates: line },
  properties: { id, kind, from, to, modes: kind === 'sea-route' ? ['ship'] : ['foot', 'carriage'], conf: 'CANON', canon: { conf: 'CANON' }, ...o },
});
// A and B on a straight highway 10 cells long with C halfway along it; D beside the road at x 7; E across 4 cells of
// sea from B; F alone (no road).
const places = [place('a', 0, 0), place('b', 10, 0), place('c', 5, 0), place('d', 7, 0.5, 'ESTIMATED'), place('e', 14, 0), place('f', 0, 5)];
const roads: FeatureCollection = {
  features: [
    road('high', 'highway', 'a', 'b', [[0, 0], [5, 0], [10, 0]], { nodes_on: [['c', 5, 0], ['d', 7, 0.5]] }),
    road('sea', 'sea-route', 'b', 'e', [[10, 0], [14, 0]], { conf: 'ESTIMATED' }),
  ],
};

test('weakest tag wins', () => {
  assert.equal(weakest('CANON', 'CALCULATED'), 'CALCULATED');
  assert.equal(weakest('CANON', 'ESTIMATED', 'CALCULATED'), 'ESTIMATED');
  assert.equal(weakest(), 'CANON');
});

test('cut takes a piece of a polyline by distance along it', () => {
  const line: XY[] = [[0, 0], [4, 0], [4, 3]];
  assert.deepEqual(cut(line, [0, 4, 7], 2, 5), [[2, 0], [4, 0], [4, 1]]);
});

test('a road is split at the nodes along it', () => {
  const t = new Travel(world(100), places, roads);
  const r = t.route('a', 'c', { modes: ['carriage'] });
  assert.equal(r.cells, 5);
  assert.equal(r.km, 500);
  assert.ok(Math.abs(r.days! - 500 / 60) < 1e-9);
  assert.deepEqual(r.line[r.line.length - 1], [5, 0]);
  assert.equal(r.conf.cells, 'CANON');
  assert.equal(r.conf.km, 'CALCULATED');
  assert.equal(r.offroad, false);
});

test('a stop beside the road is joined by a piece as long as it is off the road', () => {
  const t = new Travel(world(100), places, roads);
  const r = t.route('a', 'd', { modes: ['carriage'] });
  assert.ok(Math.abs(r.cells - 7.5) < 1e-9);
  assert.equal(r.conf.cells, 'ESTIMATED');   // the join and d's position are ours
});

test('a sea route needs a ship; with one the route crosses', () => {
  const t = new Travel(world(100), places, roads);
  const land = t.route('a', 'e', { modes: ['carriage'] });
  assert.equal(land.offroad, true);          // no road without a ship: straight across, open country
  const r = t.route('a', 'e', { modes: ['carriage', 'ship'] });
  assert.equal(r.offroad, false);
  assert.deepEqual(r.pieces.map(p => [p.road, p.mode, p.cells]), [['high', 'carriage', 10], ['sea', 'ship', 4]]);
  assert.ok(Math.abs(r.days! - (1000 / 60 + 400 / 150)) < 1e-9);
  assert.equal(r.conf.cells, 'ESTIMATED');   // the sea route's course is ESTIMATED
});

test('the fastest allowed mode is used on each road', () => {
  const t = new Travel(world(100), places, roads);
  const r = t.route('a', 'b', { modes: ['foot', 'carriage'] });
  assert.equal(r.pieces[0].mode, 'carriage');
});

test('no road: open country at the off-road factor', () => {
  const t = new Travel(world(100), places, roads);
  const r = t.route('a', 'f', { modes: ['foot'] });
  assert.equal(r.offroad, true);
  assert.equal(r.cells, 5);
  assert.ok(Math.abs(r.days! - 500 / (30 * 0.5)) < 1e-9);
});

test('open country is crossed by land, even when a ship is allowed for crossings', () => {
  const t = new Travel(world(100), places, roads);
  const r = t.route('a', 'f', { modes: ['foot', 'ship'] });
  assert.equal(r.offroad, true);
  assert.equal(r.pieces[0].mode, 'foot');
  assert.ok(Math.abs(r.days! - 500 / (30 * 0.5)) < 1e-9);
});

test('via points: graph nodes routed, [x, y] joined straight', () => {
  const t = new Travel(world(100), places, roads);
  const r = t.route('a', 'b', { modes: ['carriage'], via: ['c', [5, 3]] });
  assert.ok(Math.abs(r.cells - (5 + 3 + Math.hypot(5, 3))) < 1e-9);
  assert.equal(r.offroad, true);
});

test('without a scale there are cells but no km or days', () => {
  const t = new Travel(world(null), places, roads);
  const r = t.route('a', 'b', { modes: ['carriage'] });
  assert.equal(r.cells, 10);
  assert.equal(r.km, null);
  assert.equal(r.days, null);
});

test('stated spans in travel days: hours count against the mode\'s day on the road', () => {
  const t = new Travel(world(100), places, roads);
  const [lo, hi] = t.spanDays({ hours: [6, 7] }, 'carriage');
  assert.ok(Math.abs(lo - 0.6) < 1e-12 && Math.abs(hi - 0.7) < 1e-12);
  assert.deepEqual(t.spanDays({ months: 2 }, 'carriage'), [60, 60]);
  assert.deepEqual(t.spanDays({ years: 1 }, null, 365), [365, 365]);
});
