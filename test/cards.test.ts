import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  akaShown,
  cardCategory,
  cleanLandmarkLabel,
  formatConfidence,
  matchesCardFilter,
  targetViewParams,
  type Card,
} from '../src/ui/card_helpers.ts';

const sampleTown: Card = {
  id: 'sharia',
  name: 'Sharia',
  type: 'city',
  x: 10.2,
  y: 4.5,
  where: ['Ranoa Kingdom', 'Northern Territories', 'Central Continent'],
  built: true,
  radius: 0.015,
  scopes: ['part1'],
  aka: ['City of Sharia', 'Magic City'],
  town: {
    kit: 'north-town',
    kit_label: 'Northern town',
  },
};

const sampleLateSite: Card = {
  id: 'superd-village',
  name: 'Superd Village',
  type: 'village',
  x: 15.1,
  y: 3.1,
  where: ['Forest of No Return', 'Biheiril Kingdom'],
  built: true,
  radius: 0.009,
  scopes: [],
  aka: ["Superds' Village"],
};

const sampleLand: Card = {
  id: 'red-wyrm-mountains',
  name: 'Red Wyrm Mountains',
  type: 'mountains',
  x: 9.8,
  y: 10.1,
  where: ['Central Continent'],
  built: false,
  scopes: ['part1'],
};

const sampleFiller: Card = {
  id: 'demon-road-city-7',
  name: 'Unnamed settlement on the road from Rikarisu to Wind Port',
  type: 'site',
  node: true,
  x: 20.1,
  y: 9.2,
  where: ['Demon Continent'],
  built: true,
  scopes: ['part1'],
};

test('akaShown keeps distinct aliases and drops trivial name variants', () => {
  assert.deepEqual(akaShown(sampleTown), ['Magic City']);
  assert.deepEqual(akaShown(sampleLateSite), []);
  assert.deepEqual(akaShown({ name: 'Floating Fortress', aka: ['Chaos Breaker', "Perugius's Castle"] }), [
    'Chaos Breaker',
    "Perugius's Castle",
  ]);
});

test('cardCategory separates settlements, sites, lands, and filler road nodes', () => {
  assert.equal(cardCategory(sampleTown), 'settlement');
  assert.equal(cardCategory(sampleLand), 'land');
  assert.equal(cardCategory({ id: 'holy-sword-highway', type: 'road' }), 'land');
  assert.equal(cardCategory(sampleFiller), 'hidden');
  assert.equal(cardCategory({ id: 'scott-fortress', type: 'ruins' }), 'site');
});

test('matchesCardFilter handles tabs, spoiler scope, and cross-category search', () => {
  assert.equal(matchesCardFilter(sampleTown, { tab: 'places', scope: null, query: '' }), true);
  assert.equal(matchesCardFilter(sampleLand, { tab: 'places', scope: null, query: '' }), false);
  assert.equal(matchesCardFilter(sampleLand, { tab: 'lands', scope: null, query: '' }), true);
  assert.equal(matchesCardFilter(sampleLand, { tab: 'places', scope: null, query: 'red wyrm' }), true);
  assert.equal(matchesCardFilter(sampleFiller, { tab: 'places', scope: null, query: 'rikarisu' }), false);
  assert.equal(matchesCardFilter(sampleLateSite, { tab: 'places', scope: 'part1', query: '' }), false);
  assert.equal(matchesCardFilter(sampleLateSite, { tab: 'places', scope: null, query: '' }), true);
});

test('formatting and target camera distances cover built towns and regions', () => {
  assert.equal(formatConfidence('CANON'), 'Official map & text');
  assert.equal(formatConfidence('CALCULATED'), 'Calculated from travel times');
  assert.equal(cleanLandmarkLabel('the Silver Palace'), 'The Silver Palace');
  assert.equal(targetViewParams(sampleTown).pitch, 26);
  assert.equal(targetViewParams({ type: 'castle', built: true, radius: 0.012, lift: 0.04 }).pitch, 12);
  assert.ok(targetViewParams(sampleLand).dist > 1);
  assert.ok(targetViewParams({ type: 'road', built: false }).dist > 1);
});

test('public/terrain/cards.json provides clean, quote-free prose and all 68 built places', () => {
  const root = resolve(import.meta.dirname, '..');
  const raw = readFileSync(resolve(root, 'public/terrain/cards.json'), 'utf8');
  for (const forbidden of ['"q":', '"src":', '"note":', '"why":', '"pos_why":', '"look_src":']) {
    assert.ok(!raw.includes(forbidden), `forbidden private field ${forbidden} found in public cards.json`);
  }
  const doc = JSON.parse(raw) as { cards: Card[] };
  assert.ok(doc.cards.length >= 115, `expected >= 115 cards, got ${doc.cards.length}`);
  const byId = new Map(doc.cards.map(c => [c.id, c]));
  for (const c of doc.cards) {
    assert.ok((c.desc ?? '').trim().length >= 50, `description too short for ${c.id}`);
  }
  const builtSubs = [
    'university-of-magic',
    'silver-palace',
    'white-palace',
    'millis-church-headquarters',
    'shirone-royal-palace',
    'kishirika-castle',
    'aluce-hill',
  ];
  for (const id of builtSubs) {
    const c = byId.get(id);
    assert.ok(c, `missing card ${id}`);
    assert.equal(c.built, true, `expected ${id} to be built`);
    assert.ok((c.radius ?? 0) > 0, `expected ${id} to have close-up radius`);
  }
  const hill = byId.get('aluce-hill')!;
  assert.equal(cardCategory(hill), 'site');
  assert.equal(matchesCardFilter(hill, { tab: 'places', scope: null, query: '' }), true);
  assert.equal(doc.cards.filter(c => c.built).length, 68);
});
