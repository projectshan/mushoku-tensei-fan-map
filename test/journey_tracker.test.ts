import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  formatKm,
  journeyCameraAt,
  legWeights,
  lerpHeading,
  preloadWindowIndices,
  sampleJourneyHead,
  teleportLiftAt,
  transitionDurationMs,
  type JourneyData,
} from '../src/ui/journey_helpers.ts';

const journeyPath = path.resolve(import.meta.dirname, '../public/terrain/journey.json');
const journey = JSON.parse(fs.readFileSync(journeyPath, 'utf8')) as JourneyData;

test('public/terrain/journey.json covers Season 1 through Season 3 Ep 14 cleanly with baked Level-0 heights', () => {
  assert.equal(journey.scope, 'part1');
  assert.equal(journey.seasons.length, 3);
  assert.equal(journey.stops.length, 21);
  assert.equal(journey.stops[0].id, 'buena-village');
  assert.equal(journey.stops[journey.stops.length - 1].id, 'sharia-tp4');
  assert.match(journey.stops[journey.stops.length - 1].ep, /S3 Ep 11–14/);

  let prevKm = -1;
  let prevTp = -1;
  for (let i = 0; i < journey.stops.length; i++) {
    const s = journey.stops[i];
    assert.equal(s.index, i);
    assert.equal(typeof s.y, 'number', `stop ${s.id} should carry baked elevation y`);
    assert.ok(s.totalKm >= prevKm, `stop ${s.id} km decreased`);
    assert.ok(s.teleports >= prevTp, `stop ${s.id} teleports decreased`);
    prevKm = s.totalKm;
    prevTp = s.teleports;
    if (i > 0) {
      assert.ok(s.legs.length > 0, `stop ${s.id} should have incoming legs`);
      for (const lg of s.legs) {
        for (const pt of lg.points) {
          assert.equal(pt.length, 3, `expected baked [x, z, y] tuple in ${s.id}`);
        }
      }
      const prev = journey.stops[i - 1].at;
      const firstPt = s.legs[0].points[0];
      assert.ok(Math.hypot(firstPt[0] - prev[0], firstPt[1] - prev[1]) < 0.02, `gap entering ${s.id}`);
      const lastPt = s.legs[s.legs.length - 1].points.at(-1)!;
      assert.ok(Math.hypot(lastPt[0] - s.at[0], lastPt[1] - s.at[1]) < 0.02, `gap ending ${s.id}`);
    }
  }
  assert.ok(prevKm > 45000, `expected >45,000 km total, got ${prevKm}`);
  assert.equal(prevTp, 7);
});

test('sampleJourneyHead tracks exact stops, parabolic teleport lift, and Chaos Breaker sky elevation', () => {
  const s0 = sampleJourneyHead(journey, 0);
  assert.equal(s0.stopIndex, 0);
  assert.equal(s0.kind, 'stop');
  assert.equal(s0.km, 0);

  const midDisaster = sampleJourneyHead(journey, 1.45);
  assert.equal(midDisaster.kind, 'teleport');
  assert.equal(midDisaster.teleportStyle, 'disaster');
  assert.ok(midDisaster.lift > 2.5, `expected high Mana Disaster arc lift, got ${midDisaster.lift}`);

  const chaos = sampleJourneyHead(journey, 18);
  assert.equal(chaos.stopIndex, 18);
  assert.ok(chaos.lift > 0.09, `expected Chaos Breaker sky lift ~0.1, got ${chaos.lift}`);

  const arc = journey.stops[2].legs[0];
  assert.ok(teleportLiftAt(arc, 0.5) > teleportLiftAt(arc, 0.1));
  assert.equal(teleportLiftAt(arc, 0), arc.fromLift ?? 0);
  assert.equal(teleportLiftAt(arc, 1), arc.toLift ?? 0);
});

test('journeyCameraAt pulls up smoothly over global teleports and lands cleanly on towns', () => {
  const homeDist = 32;
  const atRoa = journeyCameraAt(journey, 1, homeDist);
  const midJump = journeyCameraAt(journey, 1.5, homeDist);
  const atMigurd = journeyCameraAt(journey, 2, homeDist);

  assert.ok(midJump.dist > atRoa.dist * 10, `expected globe cruise dist during Mana Disaster, got ${midJump.dist}`);
  assert.ok(midJump.dist > atMigurd.dist * 10);
  assert.ok(atMigurd.dist < 0.1);

  const wrapped = lerpHeading(350, 10, 0.5);
  assert.ok(Math.abs(wrapped - 0) < 1e-6 || Math.abs(wrapped - 360) < 1e-6);

  for (let i = 0; i < journey.stops.length - 1; i++) {
    const ms = transitionDurationMs(journey, i);
    assert.ok(ms >= 3600 && ms <= 8200, `unexpected duration ${ms} for leg ${i}`);
    const w = legWeights(journey.stops[i + 1].legs);
    const sum = w.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-6);
  }
});

test('preloadWindowIndices caps cleanly and deduplicates repeated places', () => {
  const mobileWin = preloadWindowIndices(journey, 0, 4, 11);
  assert.deepEqual(mobileWin, [0, 1, 2, 3]);

  const s3Win = preloadWindowIndices(journey, 18, 6, 20);
  assert.deepEqual(s3Win, [18, 19, 20]);

  assert.equal(formatKm(51346), '51,346 km');
});
