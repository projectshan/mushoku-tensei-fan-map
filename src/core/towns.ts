import * as THREE from 'three';
import { HEADER, NOISE, COLOR, HAZE, GRADE } from './glsl.ts';
import { SUNLIGHT, LIFT, REEF_MAX, LANE_MAX, type Shared, type TownUniforms } from './terrain.ts';
import { STYLE } from './style.ts';
import { LoadQueue } from './loadq.ts';
import type { Loader } from './loader.ts';
import { rng, seedOf } from './rng.ts';
import { TILE, N, MAT as TMAT, type TileStore, type TileData } from './tiles.ts';
import { rollDrawn, ROLL_BAND, ROLL_STEP, type RollData } from './roll.ts';
import { MeshBuilder, MAT, MAT_COUNT, box, gableRoof, hipRoof, pyramid, cylinder, cone, prism, mound, ball, shard, tube, place, foliage, type Part } from './townmesh.ts';

/** A town as baked (build/terrain/towns.json): cells, x east and y south. */
export interface TownInfo {
  id: string; name: string; kit: string; size: string; x: number; y: number;
  radius: number; fields: number; flat: number; ground: number;
  fields_paint?: number;
  landmarks: { kind: string; label: string; at: [number, number] | null }[];
  look?: string | null;
  sky?: number;
  era?: [number | null, number | null];
  roll?: RollData;
  cypresses?: boolean;
}

type V2 = [number, number];

export interface Paint { ring: number; fields: number; ground: number; mass: number }

export function paintOf(t: TownInfo): Paint | null {
  const k = KITS[t.kit];
  return k ? (typeof k.paint === 'function' ? k.paint(t) : k.paint) : null;
}

const KITS: Record<string, { code: number; paint: Paint | ((t: TownInfo) => Paint); build: (c: Ctx) => void;
  centre?: (g: Ground, t: TownInfo) => [number, number]; groundReach?: number }> = {

  'shirone-capital': { code: 0, paint: { ring: 1, fields: 3, ground: 1, mass: 0 }, build: shironeCity, groundReach: 0.11 },
  'asura-capital': { code: 0, paint: { ring: 1, fields: 4, ground: 0, mass: 0 }, build: arsCity },

  'asura-town': { code: 0, paint: t => t.look === 'wyvern' ? { ring: 0, fields: 1, ground: 0, mass: 0 } : t.look === 'ars' ? { ring: 1, fields: 1, ground: 0, mass: 3 } : { ring: 1, fields: 1, ground: 0, mass: 0 }, build: asuraTown },

  'farm-village': { code: 1, paint: t => t.look === 'biheiril' || t.look === 'king-dragon' ? { ring: 0, fields: 1, ground: -1, mass: t.look === 'king-dragon' ? 3 : 0 } : t.look === 'aluce' ? { ring: 0, fields: 5, ground: -1, mass: 1 } : { ring: 0, fields: 2, ground: -1, mass: 0 }, build: farmVillage, groundReach: 0.06 },
  'crater-city': { code: 0, paint: { ring: 2, fields: 0, ground: 1, mass: 1 }, build: craterCity },

  // snow all year (V9.EXTRA): snow between the halls, far off white roofs
  'sword-sanctum': { code: 1, paint: { ring: 0, fields: 0, ground: 3, mass: 2 }, build: swordSanctum },

  'desert-city': { code: 1, paint: t => t.landmarks.some(l => l.kind === 'oasis' && l.at && Math.hypot(l.at[0], l.at[1]) < 0.2 * t.radius)
    ? { ring: 0, fields: 0, ground: 2, mass: 2 } : { ring: 0, fields: 0, ground: 2, mass: 1 }, build: desertCity, groundReach: 0.03 },
  // no wall told: cobbles to a soft edge, far off red roofs

  'north-town': { code: 0, paint: t => t.look === 'basherant' ? { ring: 0, fields: 0, ground: 3, mass: 0 } : t.look === 'biheiril' ? { ring: 0, fields: 1, ground: 1, mass: 0 } : { ring: 0, fields: 1, ground: 0, mass: 0 }, build: northTown },

  // the green plains round it, so the valley floor is not one flat green
  'millis-city': { code: 0, paint: { ring: 0, fields: 3, ground: 0, mass: 3 }, build: millisCity },
  'beast-village': { code: 1, paint: { ring: 0, fields: 0, ground: 4, mass: 0 }, build: beastVillage },
  'port-town': { code: 1, paint: t => t.look === 'mud-stone' ? { ring: 0, fields: 0, ground: 1, mass: 1 } : t.look === 'biheiril' ? { ring: 0, fields: 6, ground: 1, mass: 0 } : { ring: 0, fields: 0, ground: 0, mass: 0 }, build: portTown, centre: portCentre, groundReach: 0.06 },

  // sea and the mountains, so the ground it stands on is loaded further out (groundReach, cells)

  'border-fort': { code: 1, paint: t => t.look === 'shirone' ? { ring: 0, fields: 0, ground: -1, mass: 3 } : { ring: 0, fields: 0, ground: 1, mass: 3 }, build: borderFort, groundReach: 0.32 },

  // teleportation ruin in a clearing of the forest floor
  'cave-mouth': { code: 1, paint: t => ({ ring: 0, fields: 0, ground: -1, mass: t.look === 'desert' ? 1 : 2 }), build: caveMouth, groundReach: 0.02 },
  'ancient-ruins': { code: 1, paint: { ring: 0, fields: 0, ground: -1, mass: 2 }, build: ancientRuins, groundReach: 0.032 },

  'forest-ruin': { code: 1, paint: t => ({ ring: 0, fields: 0, ground: t.look === 'desert' ? -1 : 4, mass: 3 }), build: forestRuin },

  'standing-stone': { code: 1, paint: { ring: 0, fields: 0, ground: -1, mass: 1 }, build: standingStone },

  // the shells' dark grey-green
  'migurd-village': { code: 1, paint: { ring: 0, fields: 0, ground: -1, mass: 3 }, build: migurdVillage, groundReach: 0.03 },

  // houses, far off their grey-brown roofs
  'superd-village': { code: 1, paint: { ring: 0, fields: 0, ground: 4, mass: 3 }, build: superdVillage, groundReach: 0.03 },

  'sea-hole': { code: 2, paint: { ring: 0, fields: 0, ground: -1, mass: 2 }, build: seaHole },

  // flat clay roofs
  'demon-city': { code: 0, paint: { ring: 1, fields: 0, ground: 1, mass: 1 }, build: demonCity, groundReach: 0.06 },

  'sky-fortress': { code: 3, paint: { ring: 0, fields: 0, ground: -1, mass: 2 }, build: skyFortress },

  // off its white tents
  'refugee-camp': { code: 1, paint: { ring: 0, fields: 0, ground: -1, mass: 2 }, build: refugeeCamp, groundReach: 0.03 },

  // edge (look latria); the plain's own grass round them
  'estate': { code: 1, paint: t => ({ ring: 0, fields: 0, ground: -1, mass: t.look === 'orsted' ? 0 : 2 }), build: estate, groundReach: 0.008 },

  'ruined-village': { code: 1, paint: { ring: 0, fields: 0, ground: 4, mass: 0 }, build: ruinedVillage, groundReach: 0.02 },
};

export interface TownShape { phases: [number, number, number]; fieldAngle: number; seed: number }

export function townPhases(id: string): [number, number, number] {
  const r = rng(seedOf(id + '/shape'));
  r();
  return [r() * 6.283, r() * 6.283, r() * 6.283];
}

/** The wall's distance from the centre at angle th (radians from east towards south), as a share of the radius. */
export function wallRing(s: TownShape, th: number): number {
  return 1 + 0.045 * Math.sin(3 * th + s.phases[0]) + 0.03 * Math.sin(5 * th + s.phases[1]) + 0.02 * Math.sin(7 * th + s.phases[2]);
}

/** Road segments near a town, relative to its centre (cells), from the road layers' segments (tiles.ts Roads). */
export interface Seg { a: V2; b: V2; road: number }

const ROOF_OF: Record<string, number> = { roa: MAT.roaroof };

function localRoads(store: TileStore, t: TownInfo, reach: number): Seg[] {
  const r = store.roads, out: Seg[] = [];
  if (!r) return out;
  for (let k = 0; k < r.segs.length / 8; k++) {
    const kind = r.list[r.segs[k * 8 + 5]]?.kind;
    if (kind === 'sea-route' || kind === 'teleport') continue;
    const a: V2 = [r.segs[k * 8] - t.x, r.segs[k * 8 + 1] - t.y], b: V2 = [r.segs[k * 8 + 2] - t.x, r.segs[k * 8 + 3] - t.y];
    if (segDist([0, 0], a, b) < reach) out.push({ a, b, road: r.segs[k * 8 + 5] });
  }
  return out;
}

interface Stream { pts: V2[]; hw: number; into: boolean }

function localStreams(store: TileStore, t: TownInfo, reach: number): Stream[] {
  const out: Stream[] = [];
  for (const it of store.streams?.list ?? []) {
    const pts: V2[] = it.pts.map(([x, y]) => [x - t.x, y - t.y] as V2);
    const near = pts.map((p, i) => i > 0 && segDist([0, 0], pts[i - 1], p) < reach || i < pts.length - 1 && segDist([0, 0], p, pts[i + 1]) < reach);
    const i0 = near.indexOf(true), i1 = near.lastIndexOf(true);
    if (i0 < 0) continue;
    out.push({ pts: pts.slice(Math.max(0, i0 - 1), Math.min(pts.length, i1 + 2)), hw: it.width / 2, into: it.into === t.id });
  }
  return out;
}

function segDist(p: V2, a: V2, b: V2): number {
  const q = segPoint(p, a, b);
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
}

/** The point of segment a-b nearest to p. */
function segPoint(p: V2, a: V2, b: V2): V2 {
  const abx = b[0] - a[0], abz = b[1] - a[1], l2 = abx * abx + abz * abz;
  const h = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * abz) / l2)) : 0;
  return [a[0] + abx * h, a[1] + abz * h];
}

/** The ground as the terrain mesh draws it near a town: level 0 tiles, a vertex every `stride` samples, the same
 *  two triangles per quad as terrain.ts (split from the quad's top right to its bottom left), so buildings stand on
 *  the drawn ground exactly. Heights in cells. */
export class Ground {
  private tiles = new Map<string, TileData>();
  constructor(private store: TileStore, private stride: number) {}

  /** The sea's level (cells). */
  get sea(): number { return this.store.seaLevel; }

  async load(x0: number, z0: number, x1: number, z1: number) {
    const size = this.store.level(0).tile_cells;
    for (let ty = Math.floor(z0 / size); ty <= Math.floor(z1 / size); ty++) {
      for (let tx = Math.floor(x0 / size); tx <= Math.floor(x1 / size); tx++) {
        const t = await this.store.tile(0, tx, ty);
        if (t) this.tiles.set(`${tx}/${ty}`, t);
      }
    }
  }

  private find(x: number, z: number): TileData | undefined {
    const size = this.store.level(0).tile_cells;
    return this.tiles.get(`${Math.floor(x / size)}/${Math.floor(z / size)}`);
  }

  at(x: number, z: number): number {
    const t = this.find(x, z);
    if (!t) return this.store.seaLevel;

    // triangles: a lane laid on the true hills sank under the patch in the dips
    return rollDrawn(this.store.roll, t.x0, t.y0, t.size, (px, pz) => this.land(t, px, pz), x, z) ?? this.land(t, x, z);
  }

  private land(t: TileData, x: number, z: number): number {
    const s = this.stride, n = TILE / s;
    const fx = ((x - t.x0) / t.size) * n, fz = ((z - t.y0) / t.size) * n;
    const i = Math.min(n - 1, Math.max(0, Math.floor(fx))), j = Math.min(n - 1, Math.max(0, Math.floor(fz)));
    const u = fx - i, v = fz - j;
    const h = (a: number, b: number) => t.heights[b * s * N + a * s];
    const ha = h(i, j), hb = h(i + 1, j), hc = h(i, j + 1), hd = h(i + 1, j + 1);
    return u + v <= 1 ? ha + (hb - ha) * u + (hc - ha) * v : hd + (hc - hd) * (1 - u) + (hb - hd) * (1 - v);
  }

  rolling(x: number, z: number): boolean {
    return this.store.roll.some(r => Math.abs(x - r.x) < r.r + 2 * ROLL_BAND && Math.abs(z - r.y) < r.r + 2 * ROLL_BAND);
  }

  landNormal(x: number, z: number): [number, number, number] {
    const t = this.find(x, z);
    if (!t) return [0, 1, 0];
    const e = STYLE.towns.unitCells, h = (px: number, pz: number) => this.land(t, px, pz);
    const gx = (h(x + e, z) - h(x - e, z)) / (2 * e), gz = (h(x, z + e) - h(x, z - e)) / (2 * e), l = Math.hypot(gx, 1, gz);
    return [-gx / l, 1 / l, -gz / l];
  }

  canopyAt(x: number, z: number): number {
    const t = this.find(x, z);
    if (!t) return 0;
    const s = this.stride, n = TILE / s, cc = STYLE.forest.canopyCells;
    const fx = ((x - t.x0) / t.size) * n, fz = ((z - t.y0) / t.size) * n;
    const i = Math.min(n - 1, Math.max(0, Math.floor(fx))), j = Math.min(n - 1, Math.max(0, Math.floor(fz)));
    const u = fx - i, v = fz - j;
    const h = (a: number, b: number) => cc * Math.min(1, Math.max(0, (t.cover[(b * s * N + a * s) * 4] / 255 - 0.3) / 0.4));
    const ha = h(i, j), hb = h(i + 1, j), hc = h(i, j + 1), hd = h(i + 1, j + 1);
    return u + v <= 1 ? ha + (hb - ha) * u + (hc - ha) * v : hd + (hc - hd) * (1 - u) + (hb - hd) * (1 - v);
  }

  tri(x: number, z: number): { v: [number, number, number][]; w: [number, number, number]; canopy: [number, number, number] } | null {
    const t = this.find(x, z);
    if (!t) return null;
    const s = this.stride, n = TILE / s, cc = STYLE.forest.canopyCells;
    const fx = ((x - t.x0) / t.size) * n, fz = ((z - t.y0) / t.size) * n;
    const i = Math.min(n - 1, Math.max(0, Math.floor(fx))), j = Math.min(n - 1, Math.max(0, Math.floor(fz)));
    const u = fx - i, v = fz - j;

    const rl = this.at(x, z) - this.land(t, x, z);
    const corner = (a: number, b: number): [number, number, number] => [t.x0 + (a / n) * t.size, t.heights[b * s * N + a * s] + rl, t.y0 + (b / n) * t.size];
    const lift = (a: number, b: number) => cc * Math.min(1, Math.max(0, (t.cover[(b * s * N + a * s) * 4] / 255 - 0.3) / 0.4));
    if (u + v <= 1) return { v: [corner(i, j), corner(i + 1, j), corner(i, j + 1)], w: [1 - u - v, u, v], canopy: [lift(i, j), lift(i + 1, j), lift(i, j + 1)] };
    return { v: [corner(i + 1, j + 1), corner(i, j + 1), corner(i + 1, j)], w: [u + v - 1, 1 - u, 1 - v], canopy: [lift(i + 1, j + 1), lift(i, j + 1), lift(i + 1, j)] };
  }

  sample(x: number, z: number, which: 'surface' | 'cover' | 'extra'): [number, number, number, number] {
    const t = this.find(x, z);
    if (!t) return [0.5, 0.5, 0, 0];
    const a = t[which], fx = ((x - t.x0) / t.size) * TILE, fz = ((z - t.y0) / t.size) * TILE;
    const i = Math.min(TILE - 1, Math.max(0, Math.floor(fx))), j = Math.min(TILE - 1, Math.max(0, Math.floor(fz)));
    const u = Math.min(1, Math.max(0, fx - i)), v = Math.min(1, Math.max(0, fz - j));
    const out: [number, number, number, number] = [0, 0, 0, 0];
    for (let c = 0; c < 4; c++) {
      const at = (p: number, q: number) => a[(q * N + p) * 4 + c] / 255;
      out[c] = (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
    }
    return out;
  }

  material(x: number, z: number): number {
    const t = this.find(x, z);
    if (!t) return -1;
    const i = Math.round(((x - t.x0) / t.size) * TILE), j = Math.round(((z - t.y0) / t.size) * TILE);
    return t.mat[j * N + i];
  }

  /** What covers the ground there (tiles.ts cover): forest, rock, sand, inland water, 0..1. */
  cover(x: number, z: number): [number, number, number, number] {
    const t = this.find(x, z);
    if (!t) return [0, 0, 0, 1];
    const i = Math.round(((x - t.x0) / t.size) * TILE), j = Math.round(((z - t.y0) / t.size) * TILE), s = (j * N + i) * 4;
    return [t.cover[s] / 255, t.cover[s + 1] / 255, t.cover[s + 2] / 255, t.cover[s + 3] / 255];
  }
}

/** Which parts of the town's ground are taken (streets, walls, buildings), on a grid of `cell` cells. */
class Occ {
  n: number;
  data: Uint8Array;
  constructor(public half: number, public cell: number) {
    this.n = Math.ceil((2 * half) / cell);
    this.data = new Uint8Array(this.n * this.n);
  }

  /** Visit the grid squares whose centres lie in a w x d rectangle (plus pad) turned by rot; stop when fn says so. */
  private rect(x: number, z: number, w: number, d: number, rot: number, pad: number, fn: (k: number) => boolean | void): boolean {
    const r = Math.hypot(w, d) / 2 + pad, c = Math.cos(rot), s = Math.sin(rot);
    const i0 = Math.max(0, Math.floor((x - r + this.half) / this.cell)), i1 = Math.min(this.n - 1, Math.floor((x + r + this.half) / this.cell));
    const j0 = Math.max(0, Math.floor((z - r + this.half) / this.cell)), j1 = Math.min(this.n - 1, Math.floor((z + r + this.half) / this.cell));
    if (x - r < -this.half || x + r > this.half || z - r < -this.half || z + r > this.half) return true;   // off the grid
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const px = (i + 0.5) * this.cell - this.half - x, pz = (j + 0.5) * this.cell - this.half - z;
        const lx = px * c + pz * s, lz = -px * s + pz * c;
        if (Math.abs(lx) <= w / 2 + pad && Math.abs(lz) <= d / 2 + pad && fn(j * this.n + i)) return true;
      }
    }
    return false;
  }

  free(x: number, z: number, w: number, d: number, rot: number, pad = 0, ghosts = false): boolean {
    return !this.rect(x, z, w, d, rot, pad, k => this.data[k] === 1 || (this.data[k] === 2 && !ghosts));
  }

  mark(x: number, z: number, w: number, d: number, rot: number, pad = 0, v: 1 | 2 = 1) {
    this.rect(x, z, w, d, rot, pad, k => { if (v === 1 || this.data[k] === 0) this.data[k] = v; });
  }

  disc(x: number, z: number, r: number) {
    const i0 = Math.max(0, Math.floor((x - r + this.half) / this.cell)), i1 = Math.min(this.n - 1, Math.floor((x + r + this.half) / this.cell));
    const j0 = Math.max(0, Math.floor((z - r + this.half) / this.cell)), j1 = Math.min(this.n - 1, Math.floor((z + r + this.half) / this.cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (Math.hypot((i + 0.5) * this.cell - this.half - x, (j + 0.5) * this.cell - this.half - z) <= r) this.data[j * this.n + i] = 1;
    }
  }

  /** A street: the squares within hw of the polyline. */
  line(pts: V2[], hw: number) {
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k], b = pts[k + 1];
      const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - hw + this.half) / this.cell));
      const i1 = Math.min(this.n - 1, Math.floor((Math.max(a[0], b[0]) + hw + this.half) / this.cell));
      const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - hw + this.half) / this.cell));
      const j1 = Math.min(this.n - 1, Math.floor((Math.max(a[1], b[1]) + hw + this.half) / this.cell));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        if (segDist([(i + 0.5) * this.cell - this.half, (j + 0.5) * this.cell - this.half], a, b) <= hw) this.data[j * this.n + i] = 1;
      }
    }
  }
}

/** What a kit builder works with. Lengths in cells; `m` turns building metres into cells. */
interface Ctx {
  t: TownInfo; shape: TownShape; r: () => number; ground: Ground; roads: Seg[];
  streams: Stream[];
  solids: MeshBuilder; decals: MeshBuilder; occ: Occ; m: number; cx: number; cz: number;
  lanes: number[];
  pit?: [number, number, number];
  leafy?: boolean;
}

/** Ground height under a footprint (the lowest of its corners and centre), relative coordinates. */
function baseUnder(c: Ctx, x: number, z: number, w: number, d: number, rot: number): number {
  let h = Infinity;
  for (const [a, b] of [[0, 0], [-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) {
    const q = place(x, z, rot, a * w, b * d);
    h = Math.min(h, c.ground.at(c.cx + q[0], c.cz + q[1]));
  }
  return h - 0.25 * c.m;   // a little into the ground, so no gap shows on a slope
}

function riseUnder(c: Ctx, x: number, z: number, w: number, d: number, rot: number): number {
  let lo = Infinity, hi = -Infinity;
  for (const [a, b] of [[0, 0], [-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) {
    const q = place(x, z, rot, a * w, b * d), g = c.ground.at(c.cx + q[0], c.cz + q[1]);
    lo = Math.min(lo, g); hi = Math.max(hi, g);
  }
  return hi - lo;
}

/** A flat piece of ground (a yard, a garden): a w x d rectangle turned by rot, cut into squares that follow the
 *  ground. `size` is how big it is for the fade-out (decals fade, they never settle). */
function patch(c: Ctx, x: number, z: number, w: number, d: number, rot: number, mat: number, v = c.r()) {
  const nx = Math.max(1, Math.ceil(w / (12 * c.m))), nz = Math.max(1, Math.ceil(d / (12 * c.m)));
  const p: Part = { mat, v, size: -Math.max(w, d), base: 0 };
  const P = (i: number, j: number): [number, number, number] => {
    const q = place(x, z, rot, (i / nx - 0.5) * w, (j / nz - 0.5) * d);
    return [q[0], c.ground.at(c.cx + q[0], c.cz + q[1]), q[1]];
  };
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const a = P(i, j), b = P(i + 1, j), e = P(i + 1, j + 1), f = P(i, j + 1);
    c.decals.quad(a, b, e, f, [a[0], a[2]], [b[0], b[2]], [e[0], e[2]], [f[0], f[2]], p, [0, 1, 0]);
  }
}

/** A lane of packed earth from a to b (town-local cells), w wide, in pieces that follow the ground; faded out once
 *  it is thinner than a few pixels. */
function lane(c: Ctx, a: V2, b: V2, w: number) {
  const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
  if (l < w) return;
  c.lanes.push(a[0], a[1], b[0], b[1]);

  const roll = c.ground.rolling(c.cx + a[0], c.cz + a[1]) || c.ground.rolling(c.cx + b[0], c.cz + b[1]);
  const n = Math.max(1, Math.ceil(l / (roll ? ROLL_STEP / 3 : 10 * c.m))), nx = (-dz / l) * w / 2, nz = (dx / l) * w / 2;
  const p: Part = { mat: MAT.earth, v: c.r(), size: -w * 1.5, base: 0 };
  const P = (k: number, sd: number): [number, number, number] => {
    const x = a[0] + dx * (k / n) + nx * sd, z = a[1] + dz * (k / n) + nz * sd;
    return [x, c.ground.at(c.cx + x, c.cz + z), z];
  };
  for (let k = 0; k < n; k++) {
    const A = P(k, 1), B = P(k + 1, 1), C = P(k + 1, -1), D = P(k, -1);
    c.decals.quad(A, B, C, D, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], [D[0], D[2]], p, [0, 1, 0]);
  }
}

function laneAlong(c: Ctx, pts: V2[], w: number, v: number) {
  if (pts.length < 2) return;

  if (pts.some(q => c.ground.rolling(c.cx + q[0], c.cz + q[1]))) pts = pts.flatMap((q, i) => {
    if (i === 0) return [q];
    const o = pts[i - 1], k = Math.max(1, Math.ceil(Math.hypot(q[0] - o[0], q[1] - o[1]) / (ROLL_STEP / 3)));
    return Array.from({ length: k }, (_, e): V2 => [o[0] + ((q[0] - o[0]) * (e + 1)) / k, o[1] + ((q[1] - o[1]) * (e + 1)) / k]);
  });
  const p: Part = { mat: MAT.earth, v, size: -w * 1.5, base: 0 };
  const side = pts.map((_, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    return [(-dz / l) * w / 2, (dx / l) * w / 2] as V2;
  });
  const P = (i: number, sd: number): [number, number, number] => {
    const x = pts[i][0] + side[i][0] * sd, z = pts[i][1] + side[i][1] * sd;
    return [x, c.ground.at(c.cx + x, c.cz + z), z];
  };
  for (let i = 0; i + 1 < pts.length; i++) {
    const A = P(i, 1), B = P(i + 1, 1), C = P(i + 1, -1), D = P(i, -1);
    c.decals.quad(A, B, C, D, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], [D[0], D[2]], p, [0, 1, 0]);
  }
}

function house(c: Ctx, x: number, z: number, w: number, d: number, rot: number, o: {
  storeys: number; gableFront?: boolean; wall?: number; roof?: number; pitch?: number; chimney?: boolean; v?: number;
  stepped?: boolean; dormers?: number; base?: number;
}) {
  const m = c.m, v = o.v ?? c.r(), base = o.base ?? baseUnder(c, x, z, w, d, rot);
  const eave = base + (o.storeys * 3 + 0.4) * m;
  const span = o.gableFront ? w : d, pitch = o.pitch ?? 1.25;   // ridge height over half the span (about 51 degrees)
  const top = eave + (span / 2) * pitch;
  const size = Math.max(w, d, top - base);
  const wall: Part = { mat: o.wall ?? MAT.plaster, v, size, base };
  const roof: Part = { mat: o.roof ?? MAT.roof, v, size, base };
  const stepped = !!(o.stepped && o.gableFront);
  box(c.solids, x, z, w, d, base, eave - base, rot, wall);
  if (o.gableFront) gableRoof(c.solids, x, z, d, w, eave, top, rot + Math.PI / 2, roof, wall, (stepped ? 0.05 : 0.6) * m, base);
  else gableRoof(c.solids, x, z, w, d, eave, top, rot, roof, wall, 0.6 * m, base);
  if (stepped) {

    // gable wall in five steps, each standing a little over the roof's slope, and a little block over the ridge
    const n = 5, hs = (top - eave) / n, th = 0.9 * m;
    for (const end of [-1, 1]) {
      const q = place(x, z, rot, 0, end * (d / 2 - th / 2 + 0.05 * m));
      for (let i = 0; i < n; i++) box(c.solids, q[0], q[1], w * (1 - i / n) + 0.1 * m, th, eave + i * hs - 0.05 * m, hs + 0.1 * m, rot, wall);
      box(c.solids, q[0], q[1], Math.max(1.4 * m, w / n), th, top - 0.1 * m, 1.3 * m, rot, wall);
    }
  }
  if (!o.gableFront && o.dormers) {

    // way up from the eave
    for (const side of [-1, 1]) for (let k = 0; k < o.dormers; k++) {
      const ax = ((k + 0.5) / o.dormers - 0.5) * w * 0.7, q = place(x, z, rot, ax, side * d * 0.3);
      const y0 = eave + (top - eave) * 0.25, dw = Math.min(2.2 * m, (w * 0.7) / o.dormers * 0.7), dd = 1.8 * m, dh = 2.1 * m;
      box(c.solids, q[0], q[1], dw, dd, y0, dh, rot, wall);
      gableRoof(c.solids, q[0], q[1], dd, dw, y0 + dh, y0 + dh + dw * 0.55, rot + Math.PI / 2, roof, wall, 0.15 * m, base);
    }
  }
  if (o.chimney) {
    const q = place(x, z, rot, (c.r() - 0.5) * w * 0.6, (c.r() - 0.5) * d * 0.3);
    box(c.solids, q[0], q[1], 0.7 * m, 0.7 * m, eave, top - eave + 0.8 * m, rot, { mat: MAT.stone, v, size, base });
  }
  return { base, eave, top };
}

function roundTower(c: Ctx, x: number, z: number, r: number, h: number, roofH: number, base?: number) {
  const m = c.m, v = c.r(), b = base ?? baseUnder(c, x, z, 2 * r, 2 * r, 0);
  const size = h + roofH;
  cylinder(c.solids, x, z, r, b, h, { mat: MAT.stone, v, size, base: b }, 14);
  cone(c.solids, x, z, r, b + h, b + h + roofH, { mat: MAT.roof, v, size, base: b }, 14, 0.5 * m);
}

/** Trees: a crown on a trunk. */
function tree(c: Ctx, x: number, z: number, r: number, h: number, base?: number) {
  const m = c.m, v = c.r(), b = base ?? c.ground.at(c.cx + x, c.cz + z) - 0.2 * m;
  const size = h + r;
  if (c.leafy) {

    const rnd = leafRng(c, x, z), bark: Part = { mat: MAT.trunk, v, size, base: b }, top = b + h * 0.5;
    tube(c.solids, [x, b, z], [x, top, z], 0.42 * m, 0.3 * m, bark, 6);
    for (let k = 0; k < 3; k++) {
      const a = rnd() * Math.PI * 2;
      tube(c.solids, [x, top - 0.3 * m, z], [x + Math.cos(a) * r * 0.45, top + r * 0.6, z + Math.sin(a) * r * 0.45], 0.24 * m, 0.1 * m, bark, 5);
    }
    foliage(c.solids, x, b + h * 0.55 + r * 0.7, z, r * 1.05, r * 0.9, { mat: MAT.foliage, v, size, base: b }, m, rnd, Math.round(14 + 1.6 * r / m), 1.15);
    return;
  }
  box(c.solids, x, z, 0.7 * m, 0.7 * m, b, h * 0.55, c.r() * 3, { mat: MAT.trunk, v, size, base: b });
  ball(c.solids, x, b + h * 0.55 + r * 0.7, z, r, r * 0.85, { mat: MAT.leaf, v, size, base: b });
}

function leafRng(c: Ctx, x: number, z: number): () => number {
  return rng(seedOf(`${c.t.id}/leaf/${Math.round(x / c.m * 10)},${Math.round(z / c.m * 10)}`));
}

function snowConifer(c: Ctx, x: number, z: number, r: number, h: number, base?: number) {
  const m = c.m, v = c.r(), b = base ?? c.ground.at(c.cx + x, c.cz + z) - 0.2 * m, size = h;
  box(c.solids, x, z, 0.6 * m, 0.6 * m, b, h * 0.2, c.r() * 3, { mat: MAT.trunk, v, size, base: b });
  for (let k = 0; k < 3; k++) {
    const rk = r * (1 - 0.27 * k), y0 = b + h * (0.15 + 0.25 * k), y1 = y0 + h * (0.45 - 0.05 * k);
    cone(c.solids, x, z, rk, y0, y1, { mat: MAT.leaf, v, size, base: b }, 9, 0);
    cone(c.solids, x, z, rk * 0.62, y0 + (y1 - y0) * 0.38, y1 + 0.12 * m, { mat: MAT.snowroof, v: 0.6, size, base: b }, 9, 0.25 * m);
  }
}

/** The angle between two directions (radians), 0 to pi. */
const angGap = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

/** The gates of a town's ring (angles, radians from east towards south, sorted): where the roads cross it, then
 *  more spread round the ring up to `min` (the widest gaps first), at most `max`. */
function ringGates(c: Ctx, ringAt: (th: number) => number, min: number, max = 99): number[] {
  const gates: number[] = [];
  const f = (p: V2) => Math.hypot(p[0], p[1]) - ringAt(Math.atan2(p[1], p[0]));

  // road to Wind Port) crosses the ring twice: split it at its point nearest the middle
  const segs: Seg[] = c.roads.flatMap(s => {
    const q = segPoint([0, 0], s.a, s.b);
    return f(s.a) > 0 && f(s.b) > 0 && f(q) < 0 ? [{ ...s, b: q }, { ...s, a: q }] : [s];
  });
  for (const s of segs) {
    if (Math.sign(f(s.a)) === Math.sign(f(s.b))) continue;
    let lo = 0, hi = 1;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2, p: V2 = [s.a[0] + (s.b[0] - s.a[0]) * mid, s.a[1] + (s.b[1] - s.a[1]) * mid];
      if (Math.sign(f(p)) === Math.sign(f(s.a))) lo = mid; else hi = mid;
    }
    const p: V2 = [s.a[0] + (s.b[0] - s.a[0]) * lo, s.a[1] + (s.b[1] - s.a[1]) * lo];
    const th = Math.atan2(p[1], p[0]);
    if (!gates.some(g => angGap(g, th) < 0.35)) gates.push(th);
  }
  if (gates.length === 0) gates.push(c.r() * Math.PI * 2);
  while (gates.length < min) {
    let best = 0, bestGap = -1;
    for (let k = 0; k < 24; k++) {
      const th = (k / 24) * Math.PI * 2, gap = Math.min(...gates.map(g => angGap(g, th)));
      if (gap > bestGap) { bestGap = gap; best = th; }
    }
    gates.push(best);
  }
  return gates.slice(0, max).sort((a, b) => a - b);
}

// --- Asura town (Roa) -------------------------------------------------------------------------------------------

function asuraTown(c: Ctx) {
  const { t, shape, r, m } = c, R = t.radius;
  const ringAt = (th: number) => R * wallRing(shape, th);
  const at = (th: number, k = 1): V2 => [Math.cos(th) * ringAt(th) * k, Math.sin(th) * ringAt(th) * k];

  // to five storeys), stepped gables and dormers, a fountain square in the middle, the castle on its hill
  const wyvern = t.look === 'wyvern';

  const ars = t.look === 'ars';

  // gates: where the roads cross the wall; a city has more gates than roads on the map (filler tracks lead to them)
  const gates = ringGates(c, ringAt, 3);

  // the wall: towers along it about every 40 m, a gate tower at each gate, straight pieces between
  const wallH = 7.5 * m, thick = 2.6 * m;
  const per = 2 * Math.PI * R, nT = Math.max(8, Math.round(per / (44 * m)));
  if (!wyvern) {
    const marks: { th: number; gate: boolean }[] = gates.map(th => ({ th, gate: true }));
    for (let k = 0; k < nT; k++) {
      const th = (k / nT) * Math.PI * 2 + shape.phases[0];
      if (!gates.some(g => Math.abs(Math.atan2(Math.sin(g - th), Math.cos(g - th))) * R < 24 * m)) marks.push({ th: Math.atan2(Math.sin(th), Math.cos(th)), gate: false });
    }
    marks.sort((a, b) => a.th - b.th);
    let wallTowers = 0;
    for (let k = 0; k < marks.length; k++) {
      const A = marks[k], B = marks[(k + 1) % marks.length];
      let th1 = B.th;
      if (th1 <= A.th) th1 += Math.PI * 2;
      const pieces = Math.max(1, Math.ceil(((th1 - A.th) * R) / (16 * m)));
      for (let i = 0; i < pieces; i++) {
        const ta = A.th + ((th1 - A.th) * i) / pieces, tb = A.th + ((th1 - A.th) * (i + 1)) / pieces;
        const pa = at(ta), pb = at(tb), mx = (pa[0] + pb[0]) / 2, mz = (pa[1] + pb[1]) / 2;
        const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) + 0.6 * m, rot = Math.atan2(pb[1] - pa[1], pb[0] - pa[0]);
        const base = baseUnder(c, mx, mz, len, thick, rot), v = r(), size = Math.max(len * 0.5, wallH * 1.6);
        box(c.solids, mx, mz, len, thick, base, wallH, rot, { mat: MAT.stone, v, size, base }, { mat: MAT.stone, v, size, base });
        if (ars) {   // Ars's walls: plain stone, a parapet of merlons along the top (our judgment at this size)
          for (let u = -len / 2 + 1.2 * m; u < len / 2 - 0.8 * m; u += 2.4 * m) {
            const q = place(mx, mz, rot, u, thick / 2 - 0.35 * m);
            box(c.solids, q[0], q[1], 1.2 * m, 0.7 * m, base + wallH, 1.1 * m, rot, { mat: MAT.stone, v, size, base });
          }
        } else {

        box(c.solids, mx, mz, len, 1.8 * m, base + wallH, 1.9 * m, rot, { mat: MAT.wood, v: 0.35 + 0.3 * v, size, base });
        gableRoof(c.solids, mx, mz, len, 2.4 * m, base + wallH + 1.9 * m, base + wallH + 3.1 * m, rot, { mat: MAT.shingle, v: 0.3 + 0.3 * v, size, base }, null, 0.5 * m);
        }
        c.occ.line([pa, pb], thick / 2 + 4.5 * m);   // the wall and the ring street inside it
      }
    }
    for (const k of marks) {
      const p = at(k.th);
      if (k.gate) {
        const rot = k.th + Math.PI / 2, base = baseUnder(c, p[0], p[1], 12 * m, 11 * m, rot), v = r();
        const h = 16 * m, size = h + 8 * m;
        const part: Part = { mat: MAT.stone, v, size, base };
        box(c.solids, p[0], p[1], 12 * m, 11 * m, base, h, rot, part);
        pyramid(c.solids, p[0], p[1], 12 * m, 11 * m, base + h, base + h + 8 * m, rot, { mat: ars ? MAT.slate : MAT.roof, v, size, base }, 0.6 * m);
        // the gate's arch on both faces, a dark opening the road runs into
        for (const side of [-1, 1]) {
          const q = place(p[0], p[1], rot, 0, side * (5.5 * m + 0.05 * m));
          box(c.solids, q[0], q[1], 4.2 * m, 0.1 * m, base, 6.2 * m, rot, { mat: MAT.dark, v, size, base });
        }
      } else if (wallTowers++ % 2 === 0) {
        roundTower(c, p[0], p[1], 3.6 * m, 13 * m, 9 * m);
      } else {

        const rot = k.th + Math.PI / 2, base = baseUnder(c, p[0], p[1], 6.4 * m, 6.4 * m, rot), h = 16 * m, v = r(), size = h + 9 * m;
        box(c.solids, p[0], p[1], 6.4 * m, 6.4 * m, base, h, rot, { mat: MAT.stone, v, size, base }, { mat: MAT.stone, v, size, base });
        pyramid(c.solids, p[0], p[1], 7 * m, 7 * m, base + h, base + h + 9 * m, rot, { mat: ars ? MAT.slate : MAT.roof, v, size, base }, 0.5 * m);
        for (const side of [-1, 1]) {   // an arched opening high on its outer and inner faces
          const q = place(p[0], p[1], rot, 0, side * (3.2 * m + 0.05 * m));
          box(c.solids, q[0], q[1], 1.6 * m, 0.1 * m, base + h - 5 * m, 2.6 * m, rot, { mat: MAT.dark, v, size, base });
        }
      }
    }
  }

  // the castle first (its rock sets the middle), then the streets: from each gate towards the middle (bending a
  // little), a ring street round the middle; they keep their ground clear of houses (the terrain paints the cobbles
  // between the buildings)
  const castle = t.landmarks.find(l => l.kind === 'castle' && l.at);

  const pal = castle ? undefined : t.landmarks.find(l => l.kind === 'palace' || l.kind === 'royal-castle');
  const palAt: V2 = pal?.at ?? [0, 0];
  const rockR = castle ? castleOnRock(c, castle.at![0], castle.at![1]) : pal ? royalPalace(c, palAt[0], palAt[1], pal.kind === 'palace') : 0;
  // Wyvern's castle stands off the middle on its hill; its streets meet at the fountain square instead
  const fountainAt = wyvern ? t.landmarks.find(l => l.kind === 'fountain') : undefined;
  const middle = wyvern ? (fountainAt ? 34 * m : 0.12 * R) : castle ? Math.hypot(castle.at![0], castle.at![1]) + rockR + 7 * m : pal ? Math.hypot(palAt[0], palAt[1]) + rockR + 7 * m : 0.12 * R;
  if (fountainAt) fountainSquare(c, 0, 0, gates[0] + Math.PI / 2);
  const streets: { pts: V2[]; hw: number }[] = [];
  for (const g of gates) {
    const bend = (r() - 0.5) * (wyvern ? 1.1 : 0.5), pts: V2[] = [];
    for (let i = 0; i <= 10; i++) {
      const k = i / 10, rad = ringAt(g) * (1 - k) + middle * k, th = g + bend * Math.sin(Math.PI * k);
      pts.push([Math.cos(th) * rad, Math.sin(th) * rad]);
    }
    streets.push({ pts, hw: 4 * m });
  }
  const ringPts = (rad: number | ((th: number) => number), n = 72): V2[] => Array.from({ length: n + 1 }, (_, i) => {
    const th = (i / n) * Math.PI * 2, rr = typeof rad === 'number' ? rad : rad(th);
    return [Math.cos(th) * rr, Math.sin(th) * rr] as V2;
  });
  streets.push({ pts: ringPts(middle), hw: 3.2 * m });
  // lanes between the main streets, and a ring lane half way out
  const lanes = Math.round(per / (60 * m));
  for (let k = 0; k < lanes; k++) {
    const th = (k / lanes) * Math.PI * 2 + 0.13;
    if (gates.some(g => Math.abs(Math.atan2(Math.sin(g - th), Math.cos(g - th))) * ringAt(th) < 30 * m)) continue;
    const mAt = t.landmarks.find(l => l.kind === 'manor')?.at;
    if (mAt && Math.abs(Math.atan2(Math.sin(Math.atan2(mAt[1], mAt[0]) - th), Math.cos(Math.atan2(mAt[1], mAt[0]) - th))) * Math.hypot(mAt[0], mAt[1]) < 100 * m) continue;
    const pts: V2[] = [], wob = (r() - 0.5) * (wyvern ? 0.9 : 0.3);
    for (let i = 0; i <= 6; i++) {
      const kk = i / 6, rad = (ringAt(th) - 5 * m) * (1 - kk) + middle * kk;
      pts.push([Math.cos(th + wob * kk) * rad, Math.sin(th + wob * kk) * rad]);
    }
    streets.push({ pts, hw: 2.3 * m });
  }
  streets.push({ pts: ringPts(th => middle + (ringAt(th) - middle) * 0.52), hw: 2.4 * m });
  for (const s of streets) c.occ.line(s.pts, s.hw);

  // landmarks
  let plaza: { x: number; z: number; rot: number } | null = null;
  const manorAt = t.landmarks.find(l => l.kind === 'manor')?.at ?? null;
  for (const lm of t.landmarks) if (lm.kind === 'manor' && lm.at) manor(c, lm.at[0], lm.at[1]);
  if (t.landmarks.some(l => l.kind === 'plaza')) {

    // first gate, half way in, on the side away from the manor (our judgment; the novels give no spot)
    let g = gates[0];
    if (manorAt) {
      const mth = Math.atan2(manorAt[1], manorAt[0]);
      g = gates.reduce((best, x) => (Math.abs(Math.atan2(Math.sin(x - mth), Math.cos(x - mth))) > Math.abs(Math.atan2(Math.sin(best - mth), Math.cos(best - mth))) ? x : best), g);
    }
    const rad = middle + (ringAt(g) - middle) * 0.36;
    plaza = { x: Math.cos(g) * rad, z: Math.sin(g) * rad, rot: g + Math.PI / 2 };
    marketPlaza(c, plaza.x, plaza.z, plaza.rot, ars ? 1.6 : 1);
  }

  // houses: first along the streets, packed close, facing them; then filling the blocks behind
  const upper = 84 * m;
  const nearManor = (x: number, z: number) => manorAt ? Math.hypot(x - manorAt[0], z - manorAt[1]) < upper : false;
  if (manorAt) {
    const n = 36, ph = [r() * 6.283, r() * 6.283];
    const edge = (a: number) => upper * (0.86 + 0.1 * Math.sin(3 * a + ph[0]) + 0.06 * Math.sin(7 * a + ph[1]));
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
      const P = (a: number, rr: number): [number, number, number] => {
        const x = manorAt[0] + Math.cos(a) * rr, z = manorAt[1] + Math.sin(a) * rr;
        return [x, c.ground.at(c.cx + x, c.cz + z), z];
      };
      const p0 = P(a0, 0), p1 = P(a0, edge(a0)), p2 = P(a1, edge(a1));
      const part: Part = { mat: MAT.grass, v: 0.4, size: -2 * upper, base: 0 };
      c.decals.tri(p0, p1, p2, [p0[0], p0[2]], [p1[0], p1[2]], [p2[0], p2[2]], part, [0, 1, 0]);
    }
  }
  const tryHouse = (x: number, z: number, rot: number, frontage: boolean) => {
    if (Math.hypot(x, z) > ringAt(Math.atan2(z, x)) - 6 * m) return false;
    const rich = nearManor(x, z);
    const w = (rich ? 11 : 6) * m + r() * (rich ? 6 : 3.5) * m, d = (rich ? 12 : 8.5) * m + r() * 3.5 * m;
    const pad = (rich ? 2.5 : 0.15) * m;
    if (!c.occ.free(x, z, w, d, rot, pad)) return false;
    c.occ.mark(x, z, w, d, rot, pad);
    if (wyvern) {   // two to five storeys, the gable to the street more often, some stepped, dormers on the others
      const gf = frontage && r() < 0.45;
      // mostly plain plaster, a few half-timbered (the shader timbers a plaster wall whose variant is under 0.74)
      house(c, x, z, w, d, rot, { storeys: 2 + Math.floor(r() * 3.7), gableFront: gf, stepped: gf && r() < 0.45, dormers: !gf && r() < 0.5 ? 1 + Math.floor(r() * 2.5) : 0,
        chimney: r() < 0.5, pitch: 1.15 + r() * 0.35, wall: r() < 0.12 ? MAT.stone : MAT.plaster, v: r() < 0.8 ? 0.75 + 0.25 * r() : 0.74 * r() });
      return true;
    }
    if (ars) {   // Ars's town houses (arsCity): three to five storeys, plain pale plaster or stone, slate or red tile roofs
      const stone = r() < 0.4;
      house(c, x, z, w + 1.5 * m, d + 1 * m, rot, { storeys: 3 + Math.floor(r() * 2.4), gableFront: frontage && r() < 0.25, chimney: r() < 0.5, pitch: 0.9 + r() * 0.35,
        wall: stone ? MAT.stone : MAT.plaster, roof: r() < 0.6 ? MAT.slate : MAT.roof, v: stone ? r() : 0.75 + 0.25 * r(), dormers: r() < 0.3 ? 1 + Math.floor(r() * 2) : 0 });
      return true;
    }
    const storeys = rich ? 3 : 2 + Math.floor(r() * 2.6), gf = frontage && r() < 0.3;

    house(c, x, z, w, d, rot, { storeys, gableFront: gf, chimney: r() < 0.5, pitch: 1.1 + r() * 0.35, wall: rich && r() < 0.5 ? MAT.stone : MAT.plaster, dormers: !gf && r() < 0.45 ? 1 + Math.floor(r() * 2.2) : 0 });
    if (rich) {   // the larger houses of the upper-class district stand in gardens with trees
      for (let k = 0; k < 2; k++) {
        const q = place(x, z, rot, (r() - 0.5) * w, (k ? -1 : 1) * (d / 2 + 4 * m));
        if (c.occ.free(q[0], q[1], 5 * m, 5 * m, rot)) { c.occ.mark(q[0], q[1], 5 * m, 5 * m, rot); tree(c, q[0], q[1], (3 + r() * 1.4) * m, (7 + r() * 2) * m); }
      }
    }
    return true;
  };
  if (manorAt) {   // the district's big houses first, round the manor, each in its garden
    for (let k = 0; k < 400; k++) {
      const a = r() * Math.PI * 2, d = (46 + r() * 34) * m;
      const x = manorAt[0] + Math.cos(a) * d, z = manorAt[1] + Math.sin(a) * d;
      tryHouse(x, z, a + Math.PI / 2 + (r() - 0.5) * 0.3, false);
    }
  }
  for (const s of streets) {
    for (let k = 0; k < s.pts.length - 1; k++) {
      const a = s.pts[k], b = s.pts[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);

      for (let u = 0; u < len; u += (wyvern ? 3 : 1) * m) {
        for (const side of [-1, 1]) {
          const x = a[0] + ((b[0] - a[0]) * u) / len, z = a[1] + ((b[1] - a[1]) * u) / len;
          const off = s.hw + 5.5 * m + r() * 0.6 * m;
          tryHouse(x - Math.sin(rot) * off * side, z + Math.cos(rot) * off * side, rot, true);
        }
      }
    }
  }

  if (!wyvern) for (const s of streets) {
    for (let k = 0; k < s.pts.length - 1; k++) {
      const a = s.pts[k], b = s.pts[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
      for (let u = 0; u < len; u += 1.5 * m) {
        for (const side of [-1, 1]) {
          const x = a[0] + ((b[0] - a[0]) * u) / len, z = a[1] + ((b[1] - a[1]) * u) / len;
          for (const off of [s.hw + 16 * m, s.hw + 26 * m]) tryHouse(x - Math.sin(rot) * off * side, z + Math.cos(rot) * off * side, rot, false);
        }
      }
    }
  }
  for (let k = 0; k < 9000; k++) {
    const th = r() * Math.PI * 2, rad = Math.sqrt(r()) * ringAt(th);
    const x = Math.cos(th) * rad, z = Math.sin(th) * rad;
    const rot = th + (r() < 0.5 ? 0 : Math.PI / 2) + (r() - 0.5) * 0.25;
    tryHouse(x, z, rot, false);
  }

  for (let k = 0; k < 900; k++) {
    const th = r() * Math.PI * 2, rad = Math.sqrt(r()) * ringAt(th) * 0.97, x = Math.cos(th) * rad, z = Math.sin(th) * rad;
    if (!c.occ.free(x, z, 6 * m, 6 * m, 0, 0.5 * m)) continue;
    if (r() > (nearManor(x, z) ? 0.9 : 0.3)) continue;
    c.occ.mark(x, z, 6 * m, 6 * m, 0);
    tree(c, x, z, (2.6 + r() * 1.4) * m, (6 + r() * 3) * m);
  }
}

// --- Asura's royal capital (Ars) ---------------------------------------------------------------------------------

function arsCity(c: Ctx) {
  const { t, shape, r, m } = c, R = t.radius;
  const PAL = 0.2, NOB = 0.35, OUT = [0.46, 0.57, 0.68, 0.79, 0.9], EDGE = 1.12;
  const rad = (f: number, th: number) => R * f * (f < 0.4 ? 1 : wallRing(shape, th));   // the outer rings follow the town's outline
  const P = (f: number, th: number, dr = 0): V2 => { const q = rad(f, th) + dr; return [Math.cos(th) * q, Math.sin(th) * q]; };
  const river = c.streams;
  const riverGap = (p: V2, pad: number) => river.some(s => polyDist(p, s.pts) < s.hw + pad);
  const water = c.t.ground + 0.25 * m;

  const gates = ringGates(c, th => rad(OUT[4], th), 6, 8);
  const AV = 7.5 * m;   // half of six carriages' width
  const avenues: { th: number; pts: V2[] }[] = gates.map(th => ({ th, pts: [P(PAL, th, 10 * m), P(EDGE, th)] }));
  const nearAvenue = (th: number, rr: number, pad: number) => gates.some(g => angGap(g, th) * rr < AV + pad);

  // the river: off the ground of everything, its banks lined with stone, paved quays along them in the city (over
  // the green banks the terrain draws along a stream)
  for (const sm of river) {
    c.occ.line(sm.pts, sm.hw + 6 * m);
    for (const side of [-1, 1]) {
      embank(c, offsetLine(sm.pts, side * (sm.hw + 0.8 * m)), water, false);
      const a = offsetLine(sm.pts, side * sm.hw * 1.2), b = offsetLine(sm.pts, side * (sm.hw + 75 * m)), part: Part = { mat: MAT.cobble, v: 0.6, size: -80 * m, base: 0 };
      const y = (q: V2): [number, number, number] => [q[0], c.ground.at(c.cx + q[0], c.cz + q[1]) + 0.05 * m, q[1]];
      for (let i = 0; i < sm.pts.length - 1; i++) {
        const mid = Math.hypot((sm.pts[i][0] + sm.pts[i + 1][0]) / 2, (sm.pts[i][1] + sm.pts[i + 1][1]) / 2);
        if (mid > R * EDGE) continue;
        const A = y(a[i]), B = y(a[i + 1]), C = y(b[i + 1]), D = y(b[i]);
        c.decals.quad(A, B, C, D, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], [D[0], D[2]], part, [0, 1, 0]);
      }
    }
  }

  // the Silver Palace in its precinct, then the great wall round it
  const pal = t.landmarks.find(l => l.kind === 'palace');
  if (pal) royalPalace(c, 0, 0, true);
  const ring = (f: number, h: number, thick: number, towerEvery: number, towerR: number, mat: number, moat: boolean) => {
    const rr = R * f, n = Math.max(24, Math.round((2 * Math.PI * rr) / (9 * m)));
    const pts = Array.from({ length: n + 1 }, (_, k) => P(f, (k / n) * Math.PI * 2));
    let since = 0;
    for (let k = 0; k < n; k++) {
      const th = ((k + 0.5) / n) * Math.PI * 2, a = pts[k], b = pts[k + 1], mid: V2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
      since += len;
      if (nearAvenue(th, rr, 5 * m) || riverGap(mid, 3 * m)) { since = towerEvery; continue; }
      const base = baseUnder(c, mid[0], mid[1], len, thick, rot), v = r(), size = Math.max(len, h * 1.6);
      box(c.solids, mid[0], mid[1], len + 0.4 * m, thick, base, h, rot, { mat, v, size, base }, { mat, v: v * 0.6, size, base });
      c.occ.line([a, b], thick / 2 + 4 * m);
      if (since >= towerEvery) {   // a round tower, and one at each side of a gap (a gate or the river)
        since = 0;
        roundTower(c, mid[0], mid[1], towerR, h + towerR * 1.4, towerR * 2.2);
      }
    }
    // a gatehouse over each main street
    for (const g of gates) {
      const q = P(f, g), rot = g + Math.PI / 2, w = 2 * AV + 8 * m, base = baseUnder(c, q[0], q[1], w, thick + 6 * m, rot);
      const v = r(), gh = h + 6 * m, size = gh + 8 * m, part: Part = { mat, v, size, base };
      for (const sd of [-1, 1]) {
        const s2 = place(q[0], q[1], rot, sd * (AV + 3 * m), 0);
        box(c.solids, s2[0], s2[1], 6 * m, thick + 6 * m, base, gh, rot, part);
        pyramid(c.solids, s2[0], s2[1], 6 * m, thick + 6 * m, base + gh, base + gh + 6 * m, rot, { mat: MAT.slate, v, size, base }, 0.4 * m);
      }
      box(c.solids, q[0], q[1], 2 * AV + 0.4 * m, thick + 6 * m, base + h - 3 * m, 4 * m, rot, part);   // over the street
      c.occ.disc(q[0], q[1], AV + 6 * m);
    }
    // where the river runs through, a tower at each bank
    for (const sm of river) for (let i = 0; i < sm.pts.length - 1; i++) for (let k = 0; k < n; k++) {
      const X = segCross(sm.pts[i], sm.pts[i + 1], pts[k], pts[k + 1]);
      if (!X) continue;
      const tl = Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1]), ux = (pts[k + 1][0] - pts[k][0]) / tl, uz = (pts[k + 1][1] - pts[k][1]) / tl;
      for (const sd of [-1, 1]) {
        const o = sm.hw + 3 * m + towerR;
        roundTower(c, X[0] + ux * o * sd, X[1] + uz * o * sd, towerR * 1.15, h + towerR * 1.6, towerR * 2.4);
      }
    }
    if (moat) {   // the old moat outside it, a canal now, a bridge where each main street crosses it
      const mr = (th: number) => rad(f, th) + thick / 2 + 7 * m, mp = Array.from({ length: n + 1 }, (_, k) => { const th = (k / n) * Math.PI * 2; return [Math.cos(th) * mr(th), Math.sin(th) * mr(th)] as V2; });
      streamStrip(c, mp, 9 * m);
      c.occ.line(mp, 6 * m);
      for (const side of [-1, 1]) embank(c, offsetLine(mp, side * 5 * m), water, true);
      for (const g of gates) stoneBridge(c, [Math.cos(g) * (mr(g) - 8 * m), Math.sin(g) * (mr(g) - 8 * m)], [Math.cos(g) * (mr(g) + 8 * m), Math.sin(g) * (mr(g) + 8 * m)], 2 * AV - 2 * m, water);
    }
  };
  ring(PAL, 22 * m, 5 * m, 40 * m, 5.5 * m, MAT.marble, false);
  ring(NOB, 14 * m, 3.6 * m, 55 * m, 4.2 * m, MAT.stone, true);
  OUT.forEach((f, i) => ring(f, (12 - i) * m, 3 * m, 62 * m, 3.6 * m, MAT.stone, true));

  // the main streets and their bridges over the river; the central plaza before the palace's north gate
  for (const av of avenues) c.occ.line(av.pts, AV);
  for (const av of avenues) for (const sm of river) for (let i = 0; i < sm.pts.length - 1; i++) {
    const X = segCross(av.pts[0], av.pts[1], sm.pts[i], sm.pts[i + 1]);
    if (!X) continue;
    const o = sm.hw + 6 * m, ux = Math.cos(av.th), uz = Math.sin(av.th);
    stoneBridge(c, [X[0] - ux * o, X[1] - uz * o], [X[0] + ux * o, X[1] + uz * o], 2 * AV - 1 * m, water);
  }
  const north = gates.reduce((b, g) => (angGap(g, -Math.PI / 2) < angGap(b, -Math.PI / 2) ? g : b), gates[0]);
  { const q = P(PAL, north, 40 * m); fountainSquare(c, q[0], q[1], north + Math.PI / 2); }

  // a free spot between two rings (f0 and f1 of R, each where the town's outline puts it there), or with f0 above 1
  // just outside the fifth wall and its canal
  const freeSpot = (f0: number, f1: number, w: number, d: number, avoid: number) => {
    for (let k = 0; k < 600; k++) {
      const th = r() * Math.PI * 2, rot = th + Math.PI / 2;
      const rr = f0 >= 1 ? rad(OUT[4], th) + 22 * m + d / 2 + (f1 - 1) * R * r() : R * (f0 + (f1 - f0) * r()), x = Math.cos(th) * rr, z = Math.sin(th) * rr;
      if (angGap(th, avoid) < 0.6 || nearAvenue(th, rr, Math.max(w, d) / 2 + 10 * m) || riverGap([x, z], Math.max(w, d) / 2 + 10 * m)) continue;
      if (c.occ.free(x, z, w, d, rot, 2 * m)) { c.occ.mark(x, z, w, d, rot, 2 * m); return { x, z, rot }; }
    }
    return null;
  };
  {
    const at = freeSpot(1.0, 1.02, 150 * m, 120 * m, north);   // too big for a ring: just outside the fifth wall
    if (at) {
      const A = 75 * m, B = 60 * m, n = 56, base = baseUnder(c, at.x, at.z, 150 * m, 120 * m, at.rot);
      patch(c, at.x, at.z, 106 * m, 80 * m, at.rot, MAT.sand, 0.5);
      for (let k = 0; k < n; k++) {
        const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2, am = (a0 + a1) / 2;
        const p0 = place(at.x, at.z, at.rot, Math.cos(a0) * A, Math.sin(a0) * B), p1 = place(at.x, at.z, at.rot, Math.cos(a1) * A, Math.sin(a1) * B);
        const pm = place(at.x, at.z, at.rot, Math.cos(am) * (A - 7 * m), Math.sin(am) * (B - 7 * m));
        const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + 0.6 * m, rot = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]), v = 0.4 + 0.2 * r();
        box(c.solids, pm[0], pm[1], len, 14 * m, base, 24 * m, rot, { mat: MAT.sandstone, v, size: 60 * m, base }, { mat: MAT.stone, v, size: 60 * m, base });
      }
    }
  }
  {   // the Royal Knights' training grounds: a walled field of earth, a long hall on one side
    const at = freeSpot(1.0, 1.03, 120 * m, 80 * m, north + Math.PI);
    if (at) {
      const base = baseUnder(c, at.x, at.z, 120 * m, 80 * m, at.rot), v = r(), part: Part = { mat: MAT.stone, v, size: 60 * m, base };
      patch(c, at.x, at.z, 114 * m, 74 * m, at.rot, MAT.earth, 0.4);
      for (const [ox, oz, w, d] of [[0, -40 * m, 120 * m, 1.2 * m], [0, 40 * m, 120 * m, 1.2 * m], [-60 * m, 0, 1.2 * m, 80 * m], [60 * m, 0, 1.2 * m, 80 * m]] as const) {
        const q = place(at.x, at.z, at.rot, ox, oz);
        box(c.solids, q[0], q[1], w, d, base, 3.5 * m, at.rot, part);
      }
      const h = place(at.x, at.z, at.rot, 0, -32 * m);
      box(c.solids, h[0], h[1], 90 * m, 14 * m, base, 12 * m, at.rot, part);
      hipRoof(c.solids, h[0], h[1], 90 * m, 14 * m, base + 12 * m, base + 19 * m, at.rot, { mat: MAT.slate, v, size: 60 * m, base }, 0.6 * m);
    }
  }
  // ring streets inside each wall, lanes from ring to ring, bridged over the river
  const streets: { pts: V2[]; hw: number }[] = [];
  for (const f of [NOB, ...OUT]) {
    const n = 96, pts = Array.from({ length: n + 1 }, (_, k) => P(f, (k / n) * Math.PI * 2, -9 * m));
    streets.push({ pts, hw: 3.2 * m });
  }
  const bands = [PAL, NOB, ...OUT, EDGE];
  for (let b = 1; b < bands.length - 1; b++) {
    const f0 = bands[b], f1 = bands[b + 1], mid = R * (f0 + f1) / 2, n = Math.round((2 * Math.PI * mid) / (52 * m));
    for (let k = 0; k < n; k++) {
      const th = (k + r() * 0.4) / n * Math.PI * 2;
      if (nearAvenue(th, mid, 14 * m)) continue;
      streets.push({ pts: [P(f0, th, 8 * m), P(f1, th, f1 === EDGE ? 0 : -8 * m)], hw: 2.2 * m });
    }
  }
  for (const s of streets) c.occ.line(s.pts, s.hw);
  const bridged: V2[] = [];
  for (const st of streets) for (const sm of river) for (let i = 0; i < st.pts.length - 1; i++) for (let j = 0; j < sm.pts.length - 1; j++) {
    const X = segCross(st.pts[i], st.pts[i + 1], sm.pts[j], sm.pts[j + 1]);
    if (!X || bridged.some(q => Math.hypot(q[0] - X[0], q[1] - X[1]) < 30 * m)) continue;
    bridged.push(X);
    const dx = sm.pts[j + 1][0] - sm.pts[j][0], dz = sm.pts[j + 1][1] - sm.pts[j][1], l = Math.hypot(dx, dz), o = sm.hw + 4 * m;
    stoneBridge(c, [X[0] + (dz / l) * o, X[1] - (dx / l) * o], [X[0] - (dz / l) * o, X[1] + (dx / l) * o], 2 * st.hw + 2 * m, water);
  }

  // landmarks: the victory gate on the street from the north, churches in the rings; the arena and the knights'
  // grounds, too big for a ring, out beyond the fifth wall
  {
    const q = P((OUT[1] + OUT[2]) / 2, north), rot = north + Math.PI / 2, base = baseUnder(c, q[0], q[1], 2 * AV + 20 * m, 12 * m, rot);
    const part: Part = { mat: MAT.marble, v: 0.6, size: 40 * m, base };
    for (const sd of [-1, 1]) { const s2 = place(q[0], q[1], rot, sd * (AV + 6 * m), 0); box(c.solids, s2[0], s2[1], 12 * m, 12 * m, base, 26 * m, rot, part); }
    box(c.solids, q[0], q[1], 2 * AV + 24 * m, 12 * m, base + 20 * m, 10 * m, rot, part);
    c.occ.mark(q[0], q[1], 2 * AV + 26 * m, 16 * m, rot, 2 * m);
  }
  for (let k = 0; k < 7; k++) {
    const at = freeSpot(NOB + 0.03, OUT[4] - 0.02, 40 * m, 18 * m, NaN);
    if (!at) continue;
    const base = baseUnder(c, at.x, at.z, 40 * m, 18 * m, at.rot), v = r(), wall: Part = { mat: MAT.stone, v: 0.75 + 0.25 * v, size: 50 * m, base };
    const nave = place(at.x, at.z, at.rot, 4 * m, 0);
    box(c.solids, nave[0], nave[1], 30 * m, 13 * m, base, 15 * m, at.rot, wall);
    gableRoof(c.solids, nave[0], nave[1], 30 * m, 13 * m, base + 15 * m, base + 24 * m, at.rot, { mat: MAT.slate, v, size: 50 * m, base }, wall, 0.5 * m, base);
    const tw = place(at.x, at.z, at.rot, -15 * m, 0);
    box(c.solids, tw[0], tw[1], 8 * m, 8 * m, base, 34 * m, at.rot, wall);
    pyramid(c.solids, tw[0], tw[1], 8 * m, 8 * m, base + 34 * m, base + 52 * m, at.rot, { mat: MAT.slate, v, size: 50 * m, base }, 0.3 * m);
  }

  // the houses: the nobles' mansions in their gardens inside the second wall; tall town houses out to the fifth
  // wall, lower going out; beyond it the city thinning into the fields
  const mansion = (x: number, z: number, rot: number) => {
    const w = (24 + r() * 28) * m, d = (18 + r() * 14) * m;
    if (!c.occ.free(x, z, w + 10 * m, d + 10 * m, rot, 1 * m)) return;
    c.occ.mark(x, z, w + 10 * m, d + 10 * m, rot, 1 * m);
    const base = baseUnder(c, x, z, w, d, rot), v = r(), wall: Part = { mat: r() < 0.5 ? MAT.marble : MAT.stone, v: 0.6 + 0.4 * v, size: w, base };
    const h = (12 + r() * 6) * m;
    box(c.solids, x, z, w, d, base, h, rot, wall);
    hipRoof(c.solids, x, z, w, d, base + h, base + h + d * 0.42, rot, { mat: MAT.slate, v, size: w, base }, 0.8 * m);
    if (r() < 0.55) for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const q = place(x, z, rot, sx * w / 2, sz * d / 2);
      cylinder(c.solids, q[0], q[1], 3.2 * m, base, h + 7 * m, wall, 12);
      cone(c.solids, q[0], q[1], 3.2 * m, base + h + 7 * m, base + h + 15 * m, { mat: MAT.slate, v, size: w, base }, 12, 0.3 * m);
    }
    for (let k = 0; k < 4; k++) { const q = place(x, z, rot, (r() - 0.5) * (w + 10 * m), (r() < 0.5 ? -1 : 1) * (d / 2 + 4 * m)); tree(c, q[0], q[1], (3 + r() * 1.5) * m, (7 + r() * 3) * m); }
  };
  {   // the nobles' gardens: green ground over the ring between the two walls, the main streets left paved
    const n = 120, r0 = R * PAL + 8 * m, r1 = R * NOB - 14 * m, part: Part = { mat: MAT.grass, v: 0.45, size: -(r1 - r0) * 2, base: 0 };
    const G = (th: number, rr: number): [number, number, number] => [Math.cos(th) * rr, c.ground.at(c.cx + Math.cos(th) * rr, c.cz + Math.sin(th) * rr) + 0.03 * m, Math.sin(th) * rr];
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
      if (nearAvenue((a0 + a1) / 2, (r0 + r1) / 2, 4 * m)) continue;
      for (let j = 0; j < 3; j++) {
        const ra = r0 + ((r1 - r0) * j) / 3, rb = r0 + ((r1 - r0) * (j + 1)) / 3;
        const A = G(a0, ra), B = G(a1, ra), C = G(a1, rb), D = G(a0, rb);
        c.decals.quad(A, B, C, D, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], [D[0], D[2]], part, [0, 1, 0]);
      }
    }
  }
  for (let k = 0; k < 4000; k++) {
    const th = r() * Math.PI * 2, rr = R * (PAL + 0.025 + (NOB - PAL - 0.05) * r());
    if (nearAvenue(th, rr, 20 * m)) continue;
    mansion(Math.cos(th) * rr, Math.sin(th) * rr, th + Math.PI / 2 + (r() - 0.5) * 0.2);
  }
  const tryHouse = (x: number, z: number, rot: number) => {
    const th = Math.atan2(z, x), d0 = Math.hypot(x, z), last = rad(OUT[4], th);
    if (d0 < rad(NOB, th) + 6 * m || d0 > R * EDGE) return false;   // inside the second wall the mansions only
    if (d0 > last && r() < ((d0 - last) / (R * EDGE - last)) * 1.15) return false;   // thinning out into the fields
    const out = Math.min(1.3, (d0 - R * NOB) / (R * (OUT[4] - NOB)));   // 0 by the nobles' wall, 1 at the fifth
    const w = (7 + r() * 5) * m, d = (9 + r() * 4) * m, pad = (0.15 + out * 0.8) * m;
    if (riverGap([x, z], Math.max(w, d) / 2 + 4 * m)) return false;
    if (!c.occ.free(x, z, w, d, rot, pad)) return false;
    c.occ.mark(x, z, w, d, rot, pad);
    const storeys = Math.max(1, Math.round(5 - out * 2.8 + (r() - 0.5) * 1.6));
    const stone = r() < 0.4;
    house(c, x, z, w, d, rot, { storeys, gableFront: r() < 0.25, chimney: r() < 0.5, pitch: 0.9 + r() * 0.35,
      wall: stone ? MAT.stone : MAT.plaster, roof: r() < 0.6 ? MAT.slate : MAT.roof, v: stone ? r() : 0.75 + 0.25 * r() });
    return true;
  };
  for (const s of [...avenues.map(a => ({ pts: a.pts, hw: AV })), ...streets]) {
    for (let k = 0; k < s.pts.length - 1; k++) {
      const a = s.pts[k], b = s.pts[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
      for (let u = 0; u < len; u += 3 * m) for (const sd of [-1, 1]) {
        const x = a[0] + ((b[0] - a[0]) * u) / len, z = a[1] + ((b[1] - a[1]) * u) / len, off = s.hw + 5.5 * m + r() * 0.6 * m;
        tryHouse(x - Math.sin(rot) * off * sd, z + Math.cos(rot) * off * sd, rot);
      }
    }
  }
  for (let k = 0; k < 70000; k++) {
    const th = r() * Math.PI * 2, rr = R * (NOB + (EDGE - NOB) * Math.sqrt(r()));
    tryHouse(Math.cos(th) * rr, Math.sin(th) * rr, th + (r() < 0.5 ? 0 : Math.PI / 2) + (r() - 0.5) * 0.2);
  }
}

// --- Shirone's capital (Latakia) ---------------------------------------------------------------------------------

function shironeCity(c: Ctx) {
  const { t, shape, r, m } = c, R = t.radius;
  const ringAt = (th: number) => R * wallRing(shape, th);
  const at = (th: number, k = 1): V2 => [Math.cos(th) * ringAt(th) * k, Math.sin(th) * ringAt(th) * k];
  const gates = ringGates(c, ringAt, 2, 4);
  const g0 = gates[0];

  // the wall: big blocks of tan stone, square towers, at each gate two pillars with a guardian beast on each
  const wallH = 11 * m, thick = 4 * m, nT = Math.max(8, Math.round((2 * Math.PI * R) / (55 * m)));
  const marks: { th: number; gate: boolean }[] = gates.map(th => ({ th, gate: true }));
  for (let k = 0; k < nT; k++) {
    const th = Math.atan2(Math.sin((k / nT) * Math.PI * 2 + shape.phases[0]), Math.cos((k / nT) * Math.PI * 2 + shape.phases[0]));
    if (!gates.some(g => angGap(g, th) * R < 26 * m)) marks.push({ th, gate: false });
  }
  marks.sort((a, b) => a.th - b.th);
  const gw = 9 * m;
  for (let k = 0; k < marks.length; k++) {
    const A = marks[k], B = marks[(k + 1) % marks.length];
    let th1 = B.th;
    if (th1 <= A.th) th1 += Math.PI * 2;
    const t0 = A.th + (A.gate ? gw / R : 0), t1 = th1 - (B.gate ? gw / R : 0), pieces = Math.max(1, Math.ceil(((t1 - t0) * R) / (12 * m)));
    for (let i = 0; i < pieces; i++) {
      const pa = at(t0 + ((t1 - t0) * i) / pieces), pb = at(t0 + ((t1 - t0) * (i + 1)) / pieces), mx = (pa[0] + pb[0]) / 2, mz = (pa[1] + pb[1]) / 2;
      const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) + 0.5 * m, rot = Math.atan2(pb[1] - pa[1], pb[0] - pa[0]);
      const base = baseUnder(c, mx, mz, len, thick, rot), v = 0.3 + r() * 0.2, part: Part = { mat: MAT.sandstone, v, size: 20 * m, base };
      box(c.solids, mx, mz, len, thick, base, wallH + riseUnder(c, mx, mz, len, thick, rot), rot, part, part);
      c.occ.line([pa, pb], thick / 2 + 4 * m);
    }
  }
  for (const k of marks) {
    const p = at(k.th), rot = k.th + Math.PI / 2, v = 0.3 + r() * 0.2;
    if (k.gate) {
      const base = baseUnder(c, p[0], p[1], 2 * gw + 18 * m, 10 * m, rot), part: Part = { mat: MAT.sandstone, v, size: 30 * m, base };
      for (const sd of [-1, 1]) {
        const q = place(p[0], p[1], rot, sd * (gw + 4.5 * m), 0);
        box(c.solids, q[0], q[1], 9 * m, 10 * m, base, 19 * m, rot, part);
        box(c.solids, q[0], q[1], 10 * m, 11 * m, base + 19 * m, 1.2 * m, rot, part);
        // the guardian beast: a crouching body, its head raised to the road
        const b2 = base + 20.2 * m, hd = place(q[0], q[1], rot, 0, 2.6 * m);
        box(c.solids, q[0], q[1], 4 * m, 6.5 * m, b2, 3.6 * m, rot, { mat: MAT.stone, v: 0.7, size: 12 * m, base });
        ball(c.solids, hd[0], b2 + 5 * m, hd[1], 2.2 * m, 2.4 * m, { mat: MAT.stone, v: 0.7, size: 12 * m, base });
      }
      box(c.solids, p[0], p[1], 2 * gw + 2 * m, 9 * m, base + 13 * m, 3 * m, rot, part);   // the lintel
      c.occ.disc(p[0], p[1], gw + 9 * m);
    } else {
      const base = baseUnder(c, p[0], p[1], 9 * m, 9 * m, rot), part: Part = { mat: MAT.sandstone, v, size: 20 * m, base };
      box(c.solids, p[0], p[1], 9 * m, 9 * m, base, 16 * m + riseUnder(c, p[0], p[1], 9 * m, 9 * m, rot), rot, part);
    }
  }

  // the pit, sunk below the town (the terrain leaves its disc undrawn, c.pit): a turquoise lake at the bottom,
  // three terraces of pale houses stepping up its sides, a cliff of banded rock at each step, waterfalls down them;
  // a little off the middle, away from the main gate
  const pd = 0.12 * R, S: V2 = [-Math.cos(g0) * pd, -Math.sin(g0) * pd], rw = 0.16 * R, rr = 0.34 * R, H = 36 * m;
  const g = c.ground.at(c.cx + S[0], c.cz + S[1]), T = 3, rim = 5 * m, tw = (rr - rw - rim) / T, nS = 64;
  c.pit = [S[0], S[1], rr];
  c.occ.disc(S[0], S[1], rr + 6 * m);
  pool(c, S[0], S[1], () => rw + 3 * m, -H + 0.3 * m);
  const tierTop = (j: number) => g - H + ((j + 1) * H) / (T + 1);
  const ringBox = (r0: number, r1: number, y0: number, y1: number, side: Part, top: Part, a0: number, a1: number) => {
    const mid = (r0 + r1) / 2, q0: V2 = [S[0] + Math.cos(a0) * mid, S[1] + Math.sin(a0) * mid], q1: V2 = [S[0] + Math.cos(a1) * mid, S[1] + Math.sin(a1) * mid];
    box(c.solids, (q0[0] + q1[0]) / 2, (q0[1] + q1[1]) / 2, Math.hypot(q1[0] - q0[0], q1[1] - q0[1]) * (r1 / mid) + 0.5 * m, r1 - r0, y0, y1 - y0, Math.atan2(q1[1] - q0[1], q1[0] - q0[0]), side, top);
  };
  for (let k = 0; k < nS; k++) {
    const a0 = (k / nS) * Math.PI * 2, a1 = ((k + 1) / nS) * Math.PI * 2, am = (a0 + a1) / 2;
    const rock: Part = { mat: MAT.desertrock, v: r(), size: H, base: g - H }, pave: Part = { mat: MAT.cobble, v: 0.6, size: H, base: g - H };
    ringBox(rr - rim, rr, g - H - 1 * m, g + 0.3 * m, rock, pave, a0, a1);   // the rim, its face down to the top terrace
    for (let j = 0; j < T; j++) {
      const r0 = rw + j * tw, top = tierTop(j);
      ringBox(r0, r0 + tw, g - H - 1 * m, top, rock, pave, a0, a1);
      if (r() < 0.8) {   // a pale house on the terrace, its back to the step above
        const mid = r0 + tw * 0.62, q: V2 = [S[0] + Math.cos(am) * mid, S[1] + Math.sin(am) * mid];
        const hw2 = (5.5 + r() * 3) * m, hdp = tw * 0.55, hh2 = (5 + r() * 5) * m;
        box(c.solids, q[0], q[1], hw2, hdp, top - 0.2 * m, Math.min(hh2, H / (T + 1) + 4 * m), am + Math.PI / 2, { mat: r() < 0.6 ? MAT.plaster : MAT.sandstone, v: 0.85 + 0.15 * r(), size: 20 * m, base: top });
      }
    }
  }
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + r(), nx = Math.cos(a), nz = Math.sin(a), w = (3 + r() * 2.5) * m;
    const steps: [number, number, number][] = [[rr - rim - 0.15 * m, tierTop(T - 1), g + 0.3 * m]];
    for (let j = T - 1; j >= 0; j--) steps.push([rw + j * tw - 0.15 * m, j > 0 ? tierTop(j - 1) : g - H + 0.3 * m, tierTop(j)]);
    for (const [rad, y0, y1] of steps) {
      const L: V2 = [S[0] + nx * rad - nz * w / 2, S[1] + nz * rad + nx * w / 2], Rr: V2 = [S[0] + nx * rad + nz * w / 2, S[1] + nz * rad - nx * w / 2];
      c.solids.quad([L[0], y0, L[1]], [Rr[0], y0, Rr[1]], [Rr[0], y1, Rr[1]], [L[0], y1, L[1]], [0, 0], [w, 0], [w, y1 - y0], [0, y1 - y0], { mat: MAT.water, v: 0.9, size: H, base: g - H }, [-nx, 0, -nz]);
    }
  }

  // the royal palace on its crag at the pit's far edge
  const pal = t.landmarks.find(l => l.kind === 'royal-castle');
  const PA: V2 = [S[0] - Math.cos(g0) * (rr + 44 * m), S[1] - Math.sin(g0) * (rr + 44 * m)];
  if (pal) shironePalace(c, PA[0], PA[1], g0 + Math.PI);

  // streets: a wide avenue from the main gate to the pit's rim, the others from their gates, a ring street round the
  // pit and one inside the wall, lanes between
  const streets: { pts: V2[]; hw: number }[] = [];
  for (const gg of gates) {
    const a = at(gg), b: V2 = [S[0] + Math.cos(gg) * (rr + 8 * m), S[1] + Math.sin(gg) * (rr + 8 * m)];
    streets.push({ pts: [a, b], hw: gg === g0 ? 9 * m : 4.5 * m });
  }
  streets.push({ pts: Array.from({ length: 73 }, (_, k) => { const a = (k / 72) * Math.PI * 2; return [S[0] + Math.cos(a) * (rr + 8 * m), S[1] + Math.sin(a) * (rr + 8 * m)] as V2; }), hw: 3.5 * m });
  streets.push({ pts: Array.from({ length: 73 }, (_, k) => at((k / 72) * Math.PI * 2, 1 - 9 * m / R)), hw: 3 * m });
  const nl = Math.round((2 * Math.PI * R) / (40 * m));
  for (let k = 0; k < nl; k++) {
    const th = (k + r() * 0.5) / nl * Math.PI * 2;
    if (gates.some(gg => angGap(gg, th) * R < 20 * m)) continue;
    const a = at(th, 1 - 10 * m / R), b: V2 = [S[0] + Math.cos(th) * (rr + 10 * m), S[1] + Math.sin(th) * (rr + 10 * m)];
    streets.push({ pts: [a, b], hw: 2 * m });
  }
  for (const st of streets) c.occ.line(st.pts, st.hw);
  {
    const st = streets[0], a = st.pts[0], b = st.pts[1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
    for (let u = 30 * m; u < len - 20 * m; u += 26 * m) {
      const x = a[0] + ((b[0] - a[0]) * u) / len, z = a[1] + ((b[1] - a[1]) * u) / len, y = c.ground.at(c.cx + x, c.cz + z) + 11 * m;
      for (let i = -4; i < 4; i++) {
        const q0 = place(x, z, rot, 0, (i / 4) * 12 * m), q1 = place(x, z, rot, 0, ((i + 1) / 4) * 12 * m), sag = (1 - Math.pow((i + 0.5) / 4, 2)) * 1.6 * m;
        const part: Part = { mat: MAT.cloth, v: ((i + 4) % 5) / 5 + 0.05, size: 6 * m, base: y - 14 * m };
        c.solids.quad([q0[0], y - sag, q0[1]], [q1[0], y - sag, q1[1]], [(q0[0] + q1[0]) / 2, y - sag - 2.2 * m, (q0[1] + q1[1]) / 2], [(q0[0] + q1[0]) / 2, y - sag - 2.2 * m, (q0[1] + q1[1]) / 2], [0, 0], [1, 0], [0.5, 1], [0.5, 1], part, [Math.cos(rot), 0, Math.sin(rot)]);
      }
    }
  }

  // the houses: red brick, four to six storeys, flat roofs under a timber eave, some with a low tiled roof, some

  const tryHouse = (x: number, z: number, rot: number) => {
    if (Math.hypot(x, z) > ringAt(Math.atan2(z, x)) - 7 * m) return false;
    const w = (7 + r() * 5) * m, d = (8 + r() * 5) * m;
    if (!c.occ.free(x, z, w, d, rot, 0.2 * m)) return false;
    c.occ.mark(x, z, w, d, rot, 0.2 * m);
    const base = baseUnder(c, x, z, w, d, rot), v = r(), h = (3 + Math.floor(r() * 3.4)) * 3.2 * m + riseUnder(c, x, z, w, d, rot);
    const wall: Part = { mat: MAT.brick, v, size: Math.max(w, h), base };
    box(c.solids, x, z, w, d, base, h, rot, wall, wall);
    const k = r();
    if (k < 0.3) pyramid(c.solids, x, z, w + 1.2 * m, d + 1.2 * m, base + h, base + h + Math.min(w, d) * 0.28, rot, { mat: MAT.roof, v: 0.15 + 0.2 * r(), size: w, base }, 0.6 * m);
    else {
      box(c.solids, x, z, w + 1 * m, d + 1 * m, base + h, 0.5 * m, rot, { mat: MAT.wood, v: 0.2, size: w, base });
      if (k > 0.82) for (let i = 0; i < 3; i++) { const q = place(x, z, rot, (r() - 0.5) * w * 0.6, (r() - 0.5) * d * 0.6); ball(c.solids, q[0], base + h + 1.2 * m, q[1], 1.4 * m, 1.1 * m, { mat: MAT.leaf, v: r(), size: 4 * m, base }); }
    }
    return true;
  };
  for (const st of streets) {
    for (let k = 0; k < st.pts.length - 1; k++) {
      const a = st.pts[k], b = st.pts[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
      for (let u = 0; u < len; u += 2.5 * m) for (const sd of [-1, 1]) {
        const x = a[0] + ((b[0] - a[0]) * u) / len, z = a[1] + ((b[1] - a[1]) * u) / len, off = st.hw + 5 * m + r() * 0.5 * m;
        tryHouse(x - Math.sin(rot) * off * sd, z + Math.cos(rot) * off * sd, rot);
      }
    }
  }
  for (let k = 0; k < 16000; k++) {
    const th = r() * Math.PI * 2, rad = Math.sqrt(r()) * ringAt(th);
    tryHouse(Math.cos(th) * rad, Math.sin(th) * rad, th + (r() < 0.5 ? 0 : Math.PI / 2) + (r() - 0.5) * 0.2);
  }
  for (let k = 0; k < 500; k++) {   // trees in the gaps
    const th = r() * Math.PI * 2, rad = Math.sqrt(r()) * ringAt(th) * 0.95, x = Math.cos(th) * rad, z = Math.sin(th) * rad;
    if (!c.occ.free(x, z, 6 * m, 6 * m, 0, 0.5 * m)) continue;
    c.occ.mark(x, z, 6 * m, 6 * m, 0);
    tree(c, x, z, (2.8 + r() * 1.4) * m, (7 + r() * 3) * m);
  }

  // round the town: karst towers, the roads and gates kept clear (the green fields are the town's paint)
  const clearOut = (x: number, z: number, s: number) => {
    const th = Math.atan2(z, x), d = Math.hypot(x, z);
    if (d - s < ringAt(th) + 25 * m) return false;
    if (gates.some(gg => angGap(gg, th) * d < s + 35 * m + 0.08 * d)) return false;
    return !c.roads.some(sg => segDist([x, z], sg.a, sg.b) < s + 25 * m);
  };
  const placed: [number, number, number][] = [];
  for (let k = 0, n = 0, want = 22 + Math.floor(r() * 10); k < 2000 && n < want; k++) {
    const th = r() * Math.PI * 2, d = R * (2 + r() * 4.2), x = Math.cos(th) * d, z = Math.sin(th) * d, s = (16 + r() * 30) * m;
    if (!clearOut(x, z, s) || placed.some(([px, pz, ps]) => Math.hypot(px - x, pz - z) < ps + s + 10 * m)) continue;
    placed.push([x, z, s]); n++;

    const b = c.ground.at(c.cx + x, c.cz + z) - 1 * m, h = (80 + r() * 110) * m * (0.55 + (s / (46 * m)) * 0.6);
    mound(c.solids, x, z, s, b, h, { mat: MAT.rock, v: r(), size: h, base: b }, 14, 7);
    mound(c.solids, x, z, s * 0.78, b + h * 0.42, h * 0.6, { mat: MAT.leaf, v: r(), size: h, base: b }, 14, 6);
    for (let i = 0; i < 4; i++) {
      const a = r() * Math.PI * 2, kk = 0.15 + r() * 0.45, y = b + h * kk, rr2 = s * Math.sin(Math.acos(Math.pow(kk, 1 / 1.6))) * 0.98;
      ball(c.solids, x + Math.cos(a) * rr2, y, z + Math.sin(a) * rr2, s * 0.34, s * 0.24, { mat: MAT.leaf, v: r(), size: h, base: b });
    }
  }
}

function shironePalace(c: Ctx, x: number, z: number, face: number) {
  const { r } = c, m = c.m * 1.3, g = c.ground.at(c.cx + x, c.cz + z), cream: Part = { mat: MAT.sandstone, v: 0.9, size: 80 * m, base: g };
  const gold: Part = { mat: MAT.gold, v: 0.6, size: 40 * m, base: g }, teal: Part = { mat: MAT.teal, v: 0.5, size: 40 * m, base: g };
  const rk = 46 * m, ph = r() * 6.3, foot = Array.from({ length: 14 }, (_, i): V2 => { const a = (i / 14) * Math.PI * 2, j = rk * (0.86 + 0.1 * Math.sin(3 * a + ph) + 0.08 * r()); return [Math.cos(a) * j, Math.sin(a) * j]; });
  const crag = 32 * m, rot = face + Math.PI / 2;
  prism(c.solids, x, z, foot, g - 1 * m, crag + 1 * m, { mat: MAT.desertrock, v: 0.5, size: crag, base: g }, { mat: MAT.grass, v: 0.4, size: crag, base: g }, 0.86);
  c.occ.disc(x, z, rk + 6 * m);
  const top = g + crag, P = (ax: number, az: number) => place(x, z, rot, ax, az);

  box(c.solids, x, z, 62 * m, 52 * m, top - 0.3 * m, 9 * m, rot, cream);
  box(c.solids, x, z, 46 * m, 32 * m, top + 8.7 * m, 14 * m, rot, cream);
  box(c.solids, ...P(0, 16.2 * m), 30 * m, 0.4 * m, top + 10 * m, 11 * m, rot, teal);   // the tiled front
  // the great dome on its drum
  cylinder(c.solids, x, z, 11 * m, top + 22.5 * m, 7 * m, cream, 18);
  ball(c.solids, x, top + 29.5 * m, z, 11.5 * m, 14 * m, gold, 1);
  cone(c.solids, x, z, 1.2 * m, top + 43 * m, top + 50 * m, gold, 8, 0);
  // round towers at the corners under onion domes, two slender spires at the back
  for (const [ax, az] of [[-21, -14], [21, -14], [-21, 14], [21, 14]]) {
    const q = P(ax * m, az * m);
    cylinder(c.solids, q[0], q[1], 3.8 * m, top + 8.7 * m, 22 * m, cream, 12);
    ball(c.solids, q[0], top + 32 * m, q[1], 4.4 * m, 5.6 * m, gold, 1);
    cone(c.solids, q[0], q[1], 0.6 * m, top + 37 * m, top + 41 * m, gold, 6, 0);
  }
  for (const ax of [-12, 12]) {
    const q = P(ax * m, -20 * m);
    cylinder(c.solids, q[0], q[1], 2.4 * m, top + 8.7 * m, 40 * m, cream, 10);
    cone(c.solids, q[0], q[1], 2.8 * m, top + 48.7 * m, top + 60 * m, gold, 10, 0.3 * m);
  }

  for (let k = 0; k < 10; k++) {
    const a = (k / 10) * Math.PI * 2 + r() * 0.3, d = rk * (0.95 + r() * 0.15), q: V2 = [x + Math.cos(a) * d, z + Math.sin(a) * d];
    const hh = crag * (0.5 + r() * 0.4), w = (12 + r() * 8) * m;
    box(c.solids, q[0], q[1], w, 9 * m, g - 0.5 * m, hh, a + Math.PI / 2, { mat: MAT.sandstone, v: 0.75 + 0.2 * r(), size: 40 * m, base: g });
    ball(c.solids, q[0], g + hh, q[1], 3 * m, 3.6 * m, gold, 0);
  }
}

function castleOnRock(c: Ctx, x: number, z: number): number {
  const { r, m } = c, v = r();
  const rr = 46 * m, ring: V2[] = [];
  for (let k = 0; k < 13; k++) {
    const th = (k / 13) * Math.PI * 2, j = 0.84 + 0.26 * r();
    ring.push([Math.cos(th) * rr * j, Math.sin(th) * rr * j * 0.8]);
  }
  const rot = r() * Math.PI;
  const turn = (p: V2): V2 => place(0, 0, rot, p[0], p[1]);
  const base = baseUnder(c, x, z, 2 * rr, 2 * rr, 0) - 0.5 * m, rockH = 26 * m, top = base + rockH, taper = 0.84;
  const size = 90 * m;

  prism(c.solids, x, z, ring.map(p => turn([p[0] * 1.04, p[1] * 1.04])), base, rockH * 0.36, { mat: MAT.rock, v, size, base }, { mat: MAT.rock, v, size, base }, 0.95);
  prism(c.solids, x, z, ring.map(turn), base + rockH * 0.36 - 0.3 * m, rockH * 0.3 + 0.3 * m, { mat: MAT.rock, v: v * 0.9, size, base }, { mat: MAT.rock, v, size, base }, 0.93);
  prism(c.solids, x, z, ring.map(p => turn([p[0] * 0.93, p[1] * 0.93])), base + rockH * 0.66 - 0.3 * m, rockH * 0.34 + 0.3 * m,
    { mat: MAT.rock, v: v * 0.8, size, base }, { mat: MAT.cobble, v, size, base }, taper / 0.93);
  // rounded boulders bulging from its faces, as the anime paints the crag (@00:47)
  for (let k = 0; k < 18; k++) {
    const th = (k / 18) * Math.PI * 2 + 0.2 * r(), q = turn([Math.cos(th) * rr * 0.98, Math.sin(th) * rr * 0.8]), br = (5 + 4 * r()) * m;
    ball(c.solids, x + q[0], base + rockH * (0.2 + 0.5 * r()), z + q[1], br, br * 0.8, { mat: MAT.rock, v: v * (0.7 + 0.3 * r()), size, base });
  }
  c.occ.disc(x, z, rr * 1.05 + 3 * m);
  const P = (a: Part['mat'], vv = v): Part => ({ mat: a, v: vv, size, base: top });
  // a low curtain wall round the top's rim, with small round towers
  const rim = ring.map(p => turn([p[0] * taper * 0.97, p[1] * taper * 0.97]));
  for (let k = 0; k < rim.length; k++) {
    const a = rim[k], b = rim[(k + 1) % rim.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    box(c.solids, x + (a[0] + b[0]) / 2, z + (a[1] + b[1]) / 2, len + 1.2 * m, 1.6 * m, top - 0.5 * m, 4 * m, Math.atan2(b[1] - a[1], b[0] - a[0]), P(MAT.stone));
    if (k % 3 === 0) {
      cylinder(c.solids, x + a[0], z + a[1], 2.6 * m, top - 0.5 * m, 9 * m, P(MAT.stone), 12);
      cone(c.solids, x + a[0], z + a[1], 2.6 * m, top + 8.5 * m, top + 14 * m, P(MAT.roof), 12, 0.4 * m);
    }
  }
  // the long hall along the rock, a cross wing at one end, a tall tower with a pointed roof, a lower wing
  const hall = place(x, z, rot, -3 * m, 0);
  box(c.solids, hall[0], hall[1], 54 * m, 18 * m, top - 0.5 * m, 16 * m, rot, P(MAT.stone));
  gableRoof(c.solids, hall[0], hall[1], 54 * m, 18 * m, top + 15.5 * m, top + 26 * m, rot, P(MAT.roof), P(MAT.stone), 0.9 * m, top);
  const wing = place(x, z, rot, 23 * m, 7 * m);
  box(c.solids, wing[0], wing[1], 16 * m, 30 * m, top - 0.5 * m, 20 * m, rot, P(MAT.plaster, 0.2));
  gableRoof(c.solids, wing[0], wing[1], 30 * m, 16 * m, top + 19.5 * m, top + 28 * m, rot + Math.PI / 2, P(MAT.roof), P(MAT.plaster, 0.2), 0.9 * m, top);
  const tw = place(x, z, rot, -25 * m, -6 * m);
  box(c.solids, tw[0], tw[1], 11 * m, 11 * m, top - 0.5 * m, 30 * m, rot, P(MAT.stone));
  pyramid(c.solids, tw[0], tw[1], 11 * m, 11 * m, top + 29.5 * m, top + 44 * m, rot, P(MAT.slate), 0.8 * m);
  const low = place(x, z, rot, -8 * m, 15 * m);
  box(c.solids, low[0], low[1], 26 * m, 10 * m, top - 0.5 * m, 9 * m, rot, P(MAT.plaster, 0.1));
  gableRoof(c.solids, low[0], low[1], 26 * m, 10 * m, top + 8.5 * m, top + 14 * m, rot, P(MAT.roof), P(MAT.plaster, 0.1), 0.8 * m, top);

  for (let k = 0; k < 16; k++) {
    const th = r() * Math.PI * 2, d = rr * (1.0 + r() * 0.1);
    const tx = x + Math.cos(th) * d, tz = z + Math.sin(th) * d * 0.8;
    tree(c, tx, tz, (3 + r() * 1.5) * m, (6 + r() * 3) * m);
  }
  return rr;
}

function royalPalace(c: Ctx, x: number, z: number, silver: boolean, stone: number = MAT.stone): number {

  const { r } = c, m = c.m * (silver ? 1.35 : 1), v = r(), W = (silver ? 170 : 110) * m, D = (silver ? 130 : 86) * m, rot = (r() - 0.5) * 0.4;
  const base = baseUnder(c, x, z, W, D, rot), size = 150 * m;

  const wallM = silver ? MAT.marble : stone, roofM = silver ? MAT.silver : MAT.slate;
  const P = (mat: number, vv = v): Part => ({ mat, v: vv, size, base });
  c.occ.mark(x, z, W + 8 * m, D + 8 * m, rot, 2 * m);
  // the precinct: a wall with round towers at its corners and a gatehouse, gardens inside
  patch(c, x, z, W, D, rot, MAT.grass, 0.5);
  for (const [ox, oz, w, d] of [[0, -D / 2, W, 2.4 * m], [0, D / 2, W, 2.4 * m], [-W / 2, 0, 2.4 * m, D], [W / 2, 0, 2.4 * m, D]] as const) {
    const q = place(x, z, rot, ox, oz);
    box(c.solids, q[0], q[1], w, d, base, 9 * m, rot, P(wallM), P(wallM, 0.3));
  }
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const q = place(x, z, rot, sx * W / 2, sz * D / 2);
    cylinder(c.solids, q[0], q[1], 5 * m, base, 16 * m, P(wallM), 14);
    cone(c.solids, q[0], q[1], 5 * m, base + 16 * m, base + 26 * m, P(roofM), 14, 0.5 * m);
  }
  const g = place(x, z, rot, 0, D / 2);
  box(c.solids, g[0], g[1], 16 * m, 8 * m, base, 15 * m, rot, P(wallM));
  pyramid(c.solids, g[0], g[1], 16 * m, 8 * m, base + 15 * m, base + 21 * m, rot, P(roofM), 0.5 * m);
  box(c.solids, g[0], g[1], 5 * m, 8.2 * m, base, 7 * m, rot, P(MAT.dark));
  // the palace: a long main hall, a keep rising from its middle, wings to the back, towers at the corners
  const mw = W * 0.5, md = D * 0.24, mz = -D * 0.1;
  const mh = place(x, z, rot, 0, mz);
  box(c.solids, mh[0], mh[1], mw, md, base, 24 * m, rot, P(wallM));
  hipRoof(c.solids, mh[0], mh[1], mw, md, base + 24 * m, base + 36 * m, rot, P(roofM), 1 * m);
  box(c.solids, mh[0], mh[1], 20 * m, 20 * m, base, 50 * m, rot, P(wallM));
  pyramid(c.solids, mh[0], mh[1], 20 * m, 20 * m, base + 50 * m, base + 74 * m, rot, P(roofM), 0.8 * m);
  for (const s of [-1, 1]) {
    const q = place(x, z, rot, s * (mw / 2 - 8 * m), mz - md / 2 - 14 * m);
    box(c.solids, q[0], q[1], 16 * m, 30 * m, base, 18 * m, rot, P(wallM));
    hipRoof(c.solids, q[0], q[1], 30 * m, 16 * m, base + 18 * m, base + 26 * m, rot + Math.PI / 2, P(roofM), 0.8 * m);
    for (const e of [-1, 1]) {
      const tq = place(x, z, rot, s * mw / 2, mz + e * md / 2);
      cylinder(c.solids, tq[0], tq[1], 5.5 * m, base, 34 * m, P(wallM), 14);
      cone(c.solids, tq[0], tq[1], 5.5 * m, base + 34 * m, base + 50 * m, P(roofM), 14, 0.6 * m);
    }
  }

  // them (silverGarden)
  if (silver) { silverGarden(c, x, z, rot, W, D, base, m); return Math.hypot(W, D) / 2; }
  for (const s of [-1, 1]) {
    const gq = place(x, z, rot, s * W * 0.24, D * 0.24);
    for (let k = 0; k < 4; k++) {
      const h = place(gq[0], gq[1], rot, 0, (k - 1.5) * 8 * m), hb = baseUnder(c, h[0], h[1], W * 0.3, 1.4 * m, rot);
      box(c.solids, h[0], h[1], W * 0.3, 1.4 * m, hb, 1.3 * m, rot, { mat: MAT.leaf, v: r(), size: 20 * m, base: hb }, { mat: MAT.leaf, v: 0.5, size: 20 * m, base: hb });
    }
    for (let k = 0; k < 6; k++) {
      const tq = place(gq[0], gq[1], rot, (r() - 0.5) * W * 0.36, (r() - 0.5) * D * 0.3);
      tree(c, tq[0], tq[1], (3 + r() * 1.5) * m, (7 + r() * 3) * m);
    }
  }
  return Math.hypot(W, D) / 2;
}

function silverGarden(c: Ctx, x: number, z: number, rot: number, W: number, D: number, base: number, m: number) {
  const { r } = c, L = (ox: number, oz: number) => place(x, z, rot, ox, oz), size = 60 * m;
  const white = (v = 0.5): Part => ({ mat: MAT.bone, v, size, base }), brick: Part = { mat: MAT.brick, v: 0.85, size: 40 * m, base };
  const flowers = (ox: number, oz: number, w: number, d: number, y = base) => {   // a bed of white lilies: white over green
    const q0 = L(ox, oz);
    box(c.solids, q0[0], q0[1], w, d, y, 0.6 * m, rot, { mat: MAT.leaf, v: 0.7, size: 8 * m, base: y });
    const n = Math.max(1, Math.round(w / (1.5 * m))), k = Math.max(1, Math.round(d / (1.5 * m)));
    for (let i = 0; i < n; i++) for (let j = 0; j < k; j++) {
      if (r() < 0.25) continue;
      const q = L(ox + ((i + 0.5) / n - 0.5) * w + (r() - 0.5) * 0.6 * m, oz + ((j + 0.5) / k - 0.5) * d + (r() - 0.5) * 0.6 * m);
      ball(c.solids, q[0], y + 0.7 * m, q[1], 0.75 * m, 0.3 * m, { mat: MAT.bone, v: 0.9, size: 8 * m, base: y });
    }
  };
  const urn = (ox: number, oz: number) => {   // a white urn on a square pillar, a clipped shrub in it
    const q = L(ox, oz);
    box(c.solids, q[0], q[1], 1.4 * m, 1.4 * m, base, 4.2 * m, rot, white(0.6));
    box(c.solids, q[0], q[1], 1.9 * m, 1.9 * m, base + 4.2 * m, 0.4 * m, rot, white(0.6));
    cylinder(c.solids, q[0], q[1], 0.45 * m, base + 4.6 * m, 0.5 * m, white(0.6), 10);
    cylinder(c.solids, q[0], q[1], 0.85 * m, base + 5.1 * m, 1.0 * m, white(0.6), 10);
    ball(c.solids, q[0], base + 6.9 * m, q[1], 1.0 * m, 1.0 * m, { mat: MAT.leaf, v: 0.6, size: 8 * m, base }, 1);
  };
  // the path from the gate to the palace's door, gravel between low white kerbs
  { const q = L(0, D * 0.27); patch(c, q[0], q[1], 14 * m, D * 0.46, rot, MAT.cobble, 0.75); }
  // woods along the precinct's walls in front of the palace: tall trees, dense
  for (let k = 0; k < 90; k++) {
    const side = r() < 0.5 ? -1 : 1, edge = r();
    const ox = edge < 0.6 ? side * (W / 2 - (4 + r() * 12) * m) : side * (12 + r() * (W / 2 - 16 * m) / m) * m;
    const oz = edge < 0.6 ? (0.06 + r() * 0.4) * D : D / 2 - (4 + r() * 8) * m;
    if (Math.abs(ox) < 12 * m) continue;
    const q = L(ox, oz);
    if (edge > 0.85 && side > 0) cypress(c, q[0], q[1], (2.2 + r()) * m, (13 + r() * 6) * m, base);
    else tree(c, q[0], q[1], (3.6 + r() * 2) * m, (10 + r() * 5) * m, base);
  }
  // the pond garden (on the palace's left)
  const px = -0.26 * W, pz = 0.26 * D, pw = 0.3 * W, pd = 0.26 * D, lift = 0.15 * m;
  {
    const half = [pw / 2, pd / 2], corner = (sx: number, sz: number) => { const q = L(px + sx * half[0], pz + sz * half[1]); return [q[0], base + lift, q[1]] as [number, number, number]; };
    const A = corner(-1, -1), B = corner(1, -1), C2 = corner(1, 1), E = corner(-1, 1);
    c.decals.quad(A, B, C2, E, [A[0], A[2]], [B[0], B[2]], [C2[0], C2[2]], [E[0], E[2]], { mat: MAT.water, v: 0.5, size: -pw, base: 0 }, [0, 1, 0]);
    // the brick walls round it under a white balustrade, beds of lilies outside them
    for (const [ox, oz, w, d] of [[0, -pd / 2, pw + 2 * m, 1.6 * m], [0, pd / 2, pw + 2 * m, 1.6 * m], [-pw / 2, 0, 1.6 * m, pd], [pw / 2, 0, 1.6 * m, pd]] as const) {
      const q = L(px + ox, pz + oz);
      box(c.solids, q[0], q[1], w, d, base - 0.6 * m, 1.6 * m, rot, brick);
      box(c.solids, q[0], q[1], w, d * 0.45 + 0.3 * m, base + 1.0 * m, 1.1 * m, rot, white(0.55));
      if (oz !== 0) flowers(px + ox, pz + oz + Math.sign(oz) * 3 * m, w - 4 * m, 3 * m);
      else flowers(px + ox + Math.sign(ox) * 3 * m, pz, 3 * m, d - 4 * m);
    }
    // the round brick island, lilies round its rim, the rotunda on it
    const ix = px + 0.05 * W, iq = L(ix, pz), ir = 10 * m;
    cylinder(c.solids, iq[0], iq[1], ir, base - 0.6 * m, 2.0 * m, brick, 24);
    for (let k = 0; k < 30; k++) {
      const a = (k / 30) * Math.PI * 2;
      ball(c.solids, iq[0] + Math.cos(a) * (ir - 1.4 * m), base + 1.6 * m, iq[1] + Math.sin(a) * (ir - 1.4 * m), 1.2 * m, 0.55 * m, { mat: MAT.leaf, v: 0.7, size: 8 * m, base });
      ball(c.solids, iq[0] + Math.cos(a) * (ir - 1.4 * m), base + 2.05 * m, iq[1] + Math.sin(a) * (ir - 1.4 * m), 0.8 * m, 0.3 * m, { mat: MAT.bone, v: 0.9, size: 8 * m, base });
    }
    const y0 = base + 1.4 * m, cr = 5.6 * m, ch = 7.5 * m;
    cylinder(c.solids, iq[0], iq[1], 6.8 * m, y0, 0.6 * m, white(0.6), 24);
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      cylinder(c.solids, iq[0] + Math.cos(a) * cr, iq[1] + Math.sin(a) * cr, 0.5 * m, y0 + 0.6 * m, ch, white(0.7), 10);
    }
    cylinder(c.solids, iq[0], iq[1], 6.5 * m, y0 + 0.6 * m + ch, 1.4 * m, white(0.6), 24);
    mound(c.solids, iq[0], iq[1], 6.3 * m, y0 + 2.0 * m + ch, 4.4 * m, { mat: MAT.silver, v: 0.7, size: 20 * m, base }, 24, 6);
    cone(c.solids, iq[0], iq[1], 0.5 * m, y0 + 6.4 * m + ch, y0 + 8 * m + ch, white(0.7), 8, 0);
    // a bridge of brick from the island to the path, a white balustrade each side
    const a0: V2 = [ix + ir - 0.5 * m, pz], a1: V2 = [px + pw / 2 + 2 * m, pz];
    const bq = L((a0[0] + a1[0]) / 2, pz), bl = a1[0] - a0[0];
    box(c.solids, bq[0], bq[1], bl, 4.5 * m, base - 0.6 * m, 2.0 * m, rot, brick);
    for (const sd of [-1, 1]) { const q = L((a0[0] + a1[0]) / 2, pz + sd * 2.0 * m); box(c.solids, q[0], q[1], bl, 0.4 * m, base + 1.4 * m, 1.0 * m, rot, white(0.6)); }
    // urns round the pond, a white colonnade behind it along the wall
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, -1], [0, 1]]) urn(px + sx * (pw / 2 + 3.5 * m), pz + sz * (pd / 2 + 3.5 * m));
    const colX = -W / 2 + 6 * m, n = 9;
    for (let k = 0; k < n; k++) {
      const q = L(colX, pz + ((k / (n - 1)) - 0.5) * pd * 1.2);
      cylinder(c.solids, q[0], q[1], 0.55 * m, base, 7 * m, white(0.65), 10);
    }
    const cq = L(colX, pz);
    box(c.solids, cq[0], cq[1], 3 * m, pd * 1.2 + 2 * m, base + 7 * m, 1.6 * m, rot, white(0.6));
    box(c.solids, cq[0], cq[1], 3.4 * m, pd * 1.2 + 2.4 * m, base + 8.6 * m, 0.9 * m, rot, white(0.55));
  }
  // the glass dome (on the palace's right): a white drum, the dome of glass in iron ribs, a lantern on top, a porch
  // towards the path; conifers round it
  {
    const gx = 0.27 * W, gz = 0.27 * D, q = L(gx, gz), R = 15 * m, dh = 5.5 * m;
    cylinder(c.solids, q[0], q[1], R, base, dh, white(0.55), 32);
    cylinder(c.solids, q[0], q[1], R + 0.7 * m, base + dh, 0.9 * m, white(0.6), 32);
    const y = base + dh + 0.9 * m, H = 13 * m;
    mound(c.solids, q[0], q[1], R - 0.2 * m, y, H, { mat: MAT.silver, v: 0.45, size: 30 * m, base }, 32, 8);
    const rib: Part = { mat: MAT.slate, v: 0.4, size: 20 * m, base };
    for (let k = 0; k < 16; k++) {   // along the dome's own profile (mound: radius sin s, height cos^1.6 s)
      const a = (k / 16) * Math.PI * 2, pt = (u: number): [number, number, number] => { const sv = (u * Math.PI) / 2; return [q[0] + Math.cos(a) * R * Math.sin(sv), y + H * Math.cos(sv) ** 1.6, q[1] + Math.sin(a) * R * Math.sin(sv)]; };
      for (let j = 0; j < 6; j++) tube(c.solids, pt(0.08 + (j / 6) * 0.92), pt(0.08 + ((j + 1) / 6) * 0.92), 0.22 * m, 0.22 * m, rib, 5);
    }
    cylinder(c.solids, q[0], q[1], 2.2 * m, y + H - 0.4 * m, 2.6 * m, white(0.6), 12);
    cone(c.solids, q[0], q[1], 2.6 * m, y + H + 2.2 * m, y + H + 4.2 * m, { mat: MAT.silver, v: 0.7, size: 10 * m, base }, 12, 0.3 * m);
    const pq = L(gx - R - 2.5 * m, gz);
    box(c.solids, pq[0], pq[1], 6 * m, 8 * m, base, 6.5 * m, rot, white(0.6));
    box(c.solids, pq[0], pq[1], 6.6 * m, 8.6 * m, base + 6.5 * m, 0.8 * m, rot, white(0.55));
    flowers(gx - R - 9 * m, gz, 3 * m, 2 * R);
    for (let k = 0; k < 16; k++) {
      const a = r() * Math.PI * 2, d = R + (5 + r() * 9) * m, t = L(gx + Math.cos(a) * d, gz + Math.sin(a) * d);
      if (Math.cos(a) < -0.6) continue;   // the porch's side open
      cypress(c, t[0], t[1], (2.2 + r()) * m, (12 + r() * 6) * m, base);
    }
  }
  // the lawns either side of the path: clipped hedges along it, urns at the palace's steps
  for (const sd of [-1, 1]) {
    const q = L(sd * 9 * m, D * 0.27);
    box(c.solids, q[0], q[1], 1.4 * m, D * 0.4, base, 1.2 * m, rot, { mat: MAT.leaf, v: 0.5, size: 20 * m, base });
    urn(sd * 11 * m, D * 0.06);
  }
}

function manor(c: Ctx, x: number, z: number) {
  const { r, m } = c, rot = Math.atan2(z, x) + Math.PI / 2, v = r();
  const W = 70 * m, D = 52 * m, base = baseUnder(c, x, z, W, D, rot), size = 60 * m;
  c.occ.mark(x, z, W, D, rot, 2 * m);
  patch(c, x, z, W, D, rot, MAT.grass, 0.3);
  // the garden wall
  for (const [ax, az, len, wr] of [[0, -D / 2, W, 0], [0, D / 2, W, 0], [-W / 2, 0, D, 1], [W / 2, 0, D, 1]] as const) {
    const q = place(x, z, rot, ax, az);
    box(c.solids, q[0], q[1], len, 0.8 * m, base, 2.6 * m, rot + (wr ? Math.PI / 2 : 0), { mat: MAT.stone, v, size, base });
  }
  const P = (mat: number): Part => ({ mat, v, size, base });
  const main = place(x, z, rot, 0, -12 * m);
  box(c.solids, main[0], main[1], 44 * m, 13 * m, base, 12.5 * m, rot, P(MAT.plaster));
  hipRoof(c.solids, main[0], main[1], 44 * m, 13 * m, base + 12.5 * m, base + 19 * m, rot, P(MAT.roof), 0.8 * m);
  for (const side of [-1, 1]) {
    const q = place(x, z, rot, side * 17 * m, 2 * m);
    box(c.solids, q[0], q[1], 10 * m, 18 * m, base, 10 * m, rot, P(MAT.plaster));
    hipRoof(c.solids, q[0], q[1], 18 * m, 10 * m, base + 10 * m, base + 15 * m, rot + Math.PI / 2, P(MAT.roof), 0.7 * m);
  }
  const tw = place(x, z, rot, 25 * m, -17 * m);
  roundTower(c, tw[0], tw[1], 5 * m, 34 * m, 13 * m, base);

  const sq = place(x, z, rot, 8 * m, -19 * m);
  box(c.solids, sq[0], sq[1], 9 * m, 9 * m, base, 27 * m, rot, P(MAT.stone), P(MAT.stone));
  pyramid(c.solids, sq[0], sq[1], 9.6 * m, 9.6 * m, base + 27 * m, base + 37 * m, rot, P(MAT.roof), 0.6 * m);
  for (const side of [-1, 1]) for (const ax of [-1.3, 1.3]) {
    const q = place(sq[0], sq[1], rot, ax * m, side * (4.5 * m + 0.05 * m));
    box(c.solids, q[0], q[1], 1.6 * m, 0.1 * m, base + 20 * m, 4 * m, rot, P(MAT.dark));
  }
  for (let k = 0; k < 7; k++) {
    const q = place(x, z, rot, (r() - 0.5) * W * 0.8, D * (0.2 + r() * 0.22));
    tree(c, q[0], q[1], (3 + r() * 1.5) * m, (7 + r() * 3) * m, base);
  }
}

function marketPlaza(c: Ctx, x: number, z: number, rot: number, scale = 1) {
  const { r, m } = c, v = r();
  const W = 62 * m * scale, D = 44 * m * scale;
  c.occ.mark(x, z, W, D, rot);
  patch(c, x, z, W, D, rot, MAT.cobble, 0.8);
  const base = baseUnder(c, x, z, 24 * m, 13 * m, rot), size = 26 * m;
  // the market hall: posts under a hip roof of grey slate
  for (let i = 0; i < 4; i++) for (const s of [-1, 1]) {
    const q = place(x, z, rot, (-9 + i * 6) * m, s * 5 * m);
    box(c.solids, q[0], q[1], 0.8 * m, 0.8 * m, base, 4.6 * m, rot, { mat: MAT.timber, v, size, base });
  }
  hipRoof(c.solids, x, z, 23 * m, 12 * m, base + 4.6 * m, base + 10 * m, rot, { mat: MAT.slate, v, size, base }, 1 * m);
  const well = place(x, z, rot, 20 * m, 0);
  cylinder(c.solids, well[0], well[1], 1.6 * m, base, 1.1 * m, { mat: MAT.stone, v, size: 8 * m, base }, 10);

  // the whole length of both sides and two more rows back to back down the middle, past the hall and the well
  const nst = scale > 1 ? Math.floor((W / m - 12) / 7.5) + 1 : 7, u0 = scale > 1 ? -W / m / 2 + 6 : -25;
  const rows = scale > 1 ? [D / 2 - 3.5 * m, D / 2 - 11 * m] : [D / 2 - 3.5 * m];
  for (const off of rows) for (const s of [-1, 1]) for (let i = 0; i < nst; i++) {
    if (off !== rows[0] && Math.abs(u0 + i * 7.5) < 26) continue;   // the inner rows stop short of the hall and the well
    const q = place(x, z, rot, (u0 + i * 7.5 + (r() - 0.5) * 2) * m, s * off);
    const sv = r(), sb = baseUnder(c, q[0], q[1], 4 * m, 3 * m, rot);
    box(c.solids, q[0], q[1], 3.6 * m, 2.4 * m, sb, 1.1 * m, rot, { mat: MAT.wood, v: sv, size: 6 * m, base: sb });
    const cl = place(q[0], q[1], rot, 0, -s * 0.4 * m);
    gableRoof(c.solids, cl[0], cl[1], 4.2 * m, 3.4 * m, sb + 2.3 * m, sb + 2.9 * m, rot, { mat: MAT.cloth, v: sv, size: 6 * m, base: sb }, null, 0.3 * m);
  }
}

function fountainSquare(c: Ctx, x: number, z: number, rot: number) {
  const { r, m } = c, v = r(), W = 54 * m;
  c.occ.mark(x, z, W, W, rot);
  patch(c, x, z, W, W, rot, MAT.cobble, 0.75);
  const base = baseUnder(c, x, z, 12 * m, 12 * m, rot), size = 14 * m;
  const P = (mat: number): Part => ({ mat, v, size, base });
  cylinder(c.solids, x, z, 6.2 * m, base, 0.55 * m, P(MAT.stone), 18);
  cylinder(c.solids, x, z, 4.8 * m, base + 0.5 * m, 1.0 * m, P(MAT.stone), 18);
  cylinder(c.solids, x, z, 4.3 * m, base + 1.45 * m, 0.08 * m, P(MAT.water), 18);
  for (let k = 0; k < 6; k++) {
    const a = rot + (k / 6) * Math.PI * 2;
    cylinder(c.solids, x + Math.cos(a) * 3.4 * m, z + Math.sin(a) * 3.4 * m, 0.38 * m, base + 1.5 * m, 3.8 * m, P(MAT.stone), 8);
  }
  cylinder(c.solids, x, z, 4.1 * m, base + 5.2 * m, 0.8 * m, P(MAT.stone), 18);
  cone(c.solids, x, z, 4.1 * m, base + 6.0 * m, base + 7.6 * m, P(MAT.slate), 18, 0.3 * m);
}

// --- Border fortress (the Asuran border, south of the Wyrm's Whiskers) ------------------------------------------

function borderFort(c: Ctx) {
  const { r, m } = c;

  // not a wall across a pass, so no border wall either side
  const shirone = c.t.look === 'shirone', STONE = shirone ? MAT.sandstone : MAT.stone;

  const near = c.roads.slice().sort((a, b) => segDist([0, 0], a.a, a.b) - segDist([0, 0], b.a, b.b))[0];
  const ra = near ? Math.atan2(near.b[1] - near.a[1], near.b[0] - near.a[0]) : Math.PI / 2;
  const rot = ra + Math.PI / 2, W = 150 * m, D = 110 * m, wallH = 12 * m, thick = 4 * m, v = r(), size = 60 * m;
  const P = (mat: number, base: number, vv = v): Part => ({ mat, v: vv, size, base });
  const at = (x: number, z: number) => place(0, 0, rot, x, z);   // x along the wall, z along the road
  c.occ.mark(0, 0, W + 10 * m, D + 10 * m, rot);
  patch(c, 0, 0, W - thick, D - thick, rot, MAT.cobble, 0.6);
  // the curtain walls, a walk along their tops behind a parapet
  for (const [x, z, w, d] of [[0, -D / 2, W, thick], [0, D / 2, W, thick], [-W / 2, 0, thick, D], [W / 2, 0, thick, D]] as const) {
    const q = at(x, z), b = baseUnder(c, q[0], q[1], Math.max(w, d), thick, rot);
    box(c.solids, q[0], q[1], w, d, b, wallH, rot, P(STONE, b), P(STONE, b));
    box(c.solids, q[0], q[1], w + (w > d ? 0 : 1.2 * m), d + (d > w ? 0 : 1.2 * m), b + wallH, 1.6 * m, rot, P(STONE, b, 0.3));
  }

  if (shirone) {
    const merlons = (q: V2, w: number, y: number, b: number) => {
      for (const [ex, ez] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let u = -w / 2 + 1 * m; u <= w / 2 - 1 * m; u += 2.6 * m) {
        const e = place(q[0], q[1], rot, ex ? ex * (w / 2 - 0.4 * m) : u, ez ? ez * (w / 2 - 0.4 * m) : u);
        box(c.solids, e[0], e[1], ex ? 0.8 * m : 1.3 * m, ez ? 0.8 * m : 1.3 * m, y, 1.4 * m, rot, P(STONE, b, 0.35));
      }
    };
    const tower = (x: number, z: number, w: number, h: number) => {
      const q = at(x, z), b = baseUnder(c, q[0], q[1], w, w, rot);
      box(c.solids, q[0], q[1], w, w, b, h + riseUnder(c, q[0], q[1], w, w, rot), rot, P(STONE, b, 0.3 + r() * 0.2), P(STONE, b, 0.3));
      box(c.solids, q[0], q[1], w + 1.2 * m, w + 1.2 * m, b + h - 1.4 * m, 1.4 * m, rot, P(STONE, b, 0.25));   // a cornice
      merlons(q, w + 1.2 * m, b + h, b);
      for (const side of [-1, 1]) {   // a dark slit window high on two faces
        const g = place(q[0], q[1], rot, 0, side * (w / 2 + 0.05 * m));
        box(c.solids, g[0], g[1], 1.1 * m, 0.1 * m, b + h - 7 * m, 2.6 * m, rot, P(MAT.dark, b));
      }
    };
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) tower(sx * W / 2, sz * D / 2, 12 * m, 24 * m);
    for (const sx of [-0.5, 0.5]) for (const sz of [-1, 1]) tower(sx * W / 2, sz * D / 2, 8 * m, 18 * m);
    for (const sx of [-1, 1]) tower(sx * W / 2, 0, 8 * m, 18 * m);
    const catapult = (x: number, z: number, face: number) => {   // a beam frame, its throwing arm cocked back
      const q = at(x, z), b = baseUnder(c, q[0], q[1], W, thick, rot), y = b + wallH + 1.6 * m, wood = P(MAT.wood, b, 0.3 + r() * 0.3);
      for (const sd of [-1, 1]) {
        const e = place(q[0], q[1], rot, sd * 1.1 * m, 0);
        box(c.solids, e[0], e[1], 0.4 * m, 3.6 * m, y, 0.5 * m, rot, wood);
        box(c.solids, e[0], e[1], 0.35 * m, 0.35 * m, y, 2.2 * m, rot, wood);
      }
      const pivot = place(q[0], q[1], rot, 0, 0), tip = place(q[0], q[1], rot, 0, -face * 2.8 * m);
      tube(c.solids, [pivot[0], y + 2.1 * m, pivot[1]], [tip[0], y + 0.7 * m, tip[1]], 0.22 * m, 0.16 * m, wood, 5);
      const arm2 = place(q[0], q[1], rot, 0, face * 1.4 * m);
      tube(c.solids, [pivot[0], y + 2.1 * m, pivot[1]], [arm2[0], y + 3.0 * m, arm2[1]], 0.22 * m, 0.2 * m, wood, 5);
    };
    for (const sz of [-1, 1]) for (const sx of [-0.27, 0.27]) catapult(sx * W, sz * (D / 2 - 0.2 * m), sz);
  } else
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const q = at(sx * W / 2, sz * D / 2);
    roundTower(c, q[0], q[1], 7 * m, 22 * m, 11 * m);
  }
  // a gatehouse where the road passes through each long wall: a tall block, a pyramid roof, the dark arch both ways;

  // crouching on top, a lintel over the way between them
  if (shirone) for (const sz of [-1, 1]) {
    const q = at(0, sz * D / 2), gw = 6 * m, b = baseUnder(c, q[0], q[1], 2 * gw + 18 * m, 10 * m, rot), part = P(STONE, b, 0.35);
    for (const sd of [-1, 1]) {
      const e = place(q[0], q[1], rot, sd * (gw + 4.5 * m), 0);
      box(c.solids, e[0], e[1], 9 * m, 10 * m, b, 19 * m, rot, part);
      box(c.solids, e[0], e[1], 10 * m, 11 * m, b + 19 * m, 1.2 * m, rot, part);
      const b2 = b + 20.2 * m, hd = place(e[0], e[1], rot, 0, sz * 2.6 * m);
      box(c.solids, e[0], e[1], 4 * m, 6.5 * m, b2, 3.6 * m, rot, P(MAT.stone, b, 0.7));
      ball(c.solids, hd[0], b2 + 5 * m, hd[1], 2.2 * m, 2.4 * m, P(MAT.stone, b, 0.7));
    }
    box(c.solids, q[0], q[1], 2 * gw + 2 * m, 9 * m, b + 13 * m, 3 * m, rot, part);   // the lintel
    for (const side of [-1, 1]) {
      const g = place(q[0], q[1], rot, 0, side * (4.5 * m + 0.05 * m));
      box(c.solids, g[0], g[1], 2 * gw - 0.5 * m, 0.1 * m, b, 12.9 * m, rot, P(MAT.dark, b));
    }
  }
  else for (const sz of [-1, 1]) {
    const q = at(0, sz * D / 2), b = baseUnder(c, q[0], q[1], 20 * m, 16 * m, rot), h = 19 * m;
    box(c.solids, q[0], q[1], 20 * m, 16 * m, b, h, rot, P(STONE, b));
    pyramid(c.solids, q[0], q[1], 20 * m, 16 * m, b + h, b + h + 9 * m, rot, P(MAT.roof, b), 0.6 * m);
    for (const side of [-1, 1]) {
      const g = place(q[0], q[1], rot, 0, side * (8 * m + 0.05 * m));
      box(c.solids, g[0], g[1], 6 * m, 0.1 * m, b, 8 * m, rot, P(MAT.dark, b));
    }
  }

  const kq = at(W * 0.27, -D * 0.12), kb = baseUnder(c, kq[0], kq[1], 26 * m, 26 * m, rot);
  box(c.solids, kq[0], kq[1], 26 * m, 26 * m, kb, 34 * m, rot, P(STONE, kb));
  box(c.solids, kq[0], kq[1], 27.5 * m, 27.5 * m, kb + 34 * m, 2 * m, rot, P(STONE, kb, 0.3));
  if (!shirone) pyramid(c.solids, kq[0], kq[1], 22 * m, 22 * m, kb + 36 * m, kb + 50 * m, rot, P(MAT.slate, kb), 0.6 * m);
  else {   // (look shirone) flat-topped as Latakia's towers, a parapet, a lookout turret on the roof
    for (const [ex, ez] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let u = -12.5 * m; u <= 12.5 * m; u += 2.8 * m) {
      const e = place(kq[0], kq[1], rot, ex ? ex * 13.2 * m : u, ez ? ez * 13.2 * m : u);
      box(c.solids, e[0], e[1], ex ? 0.9 * m : 1.4 * m, ez ? 0.9 * m : 1.4 * m, kb + 36 * m, 1.6 * m, rot, P(STONE, kb, 0.3));
    }
    const tq = place(kq[0], kq[1], rot, 5 * m, -5 * m);
    box(c.solids, tq[0], tq[1], 8 * m, 8 * m, kb + 36 * m, 8 * m, rot, P(STONE, kb, 0.45));
    box(c.solids, tq[0], tq[1], 9.5 * m, 9.5 * m, kb + 44 * m, 0.6 * m, rot, P(MAT.wood, kb, 0.2));
    for (const side of [-1, 1]) for (let i = -1; i <= 1; i++) {   // rows of dark windows up the keep's faces
      const g = place(kq[0], kq[1], rot, i * 7 * m, side * (13 * m + 0.05 * m));
      for (const y of [12, 20, 28]) box(c.solids, g[0], g[1], 1.6 * m, 0.1 * m, kb + y * m, 2.8 * m, rot, P(MAT.dark, kb));
    }
  }
  if (shirone) for (const [x, z, w, d] of [[-W * 0.3, 0, 16 * m, D * 0.7], [W * 0.2, D * 0.3, W * 0.42, 13 * m], [-W * 0.08, -D * 0.33, W * 0.28, 12 * m]] as const) {

    const q = at(x, z), b = baseUnder(c, q[0], q[1], w, d, rot), h = 9.6 * m, wall = P(MAT.brick, b, r());
    box(c.solids, q[0], q[1], w, d, b, h, rot, wall, wall);
    box(c.solids, q[0], q[1], w + 1 * m, d + 1 * m, b + h, 0.5 * m, rot, P(MAT.wood, b, 0.2));
  }
  else for (const [x, z, w, d] of [[-W * 0.3, 0, 16 * m, D * 0.7], [W * 0.2, D * 0.3, W * 0.42, 13 * m], [-W * 0.08, -D * 0.33, W * 0.28, 12 * m]] as const) {
    const q = at(x, z), b = baseUnder(c, q[0], q[1], w, d, rot), long = d > w;
    box(c.solids, q[0], q[1], w, d, b, 9 * m, rot, P(MAT.plaster, b, 0.85));
    gableRoof(c.solids, q[0], q[1], long ? d : w, long ? w : d, b + 9 * m, b + 9 * m + (long ? w : d) * 0.45, long ? rot + Math.PI / 2 : rot, P(MAT.roof, b), P(MAT.plaster, b, 0.85), 0.6 * m, b);
  }

  if (shirone) {
    c.leafy = true;
    for (const s of c.streams) c.occ.line(s.pts, s.hw + 5 * m);
    const fr = rng(seedOf(c.t.id + '/forest')), away = Math.atan2(-1, 0);   // north
    for (let k = 0; k < 5200; k++) {
      const th = away + (fr() - 0.5) * 2.6, d = (110 + Math.sqrt(fr()) * 260) * m, x = Math.cos(th) * d, z = Math.sin(th) * d;
      if (c.roads.some(sg => segDist([x, z], sg.a, sg.b) < 8 * m) || !c.occ.free(x, z, 6 * m, 6 * m, 0, 0.3 * m)) continue;
      c.occ.mark(x, z, 6 * m, 6 * m, 0);
      tree(c, x, z, (3.4 + fr() * 1.8) * m, (9 + fr() * 6) * m);
    }
  }
  // the border wall on either side: pieces about 16 m long following the ground, a square tower about every 90 m, on
  // until the sea or the mountain rock (or groundReach), ending in a tower
  const maxLen = (KITS['border-fort'].groundReach ?? 0.3) - 0.01, step = 16 * m;
  for (const side of shirone ? [] : [-1, 1]) {
    let prev = at(side * W / 2, 0), since = 0;
    for (let u = W / 2 + step; u < maxLen; u += step) {
      const q = at(side * u, 0), gx = c.cx + q[0], gz = c.cz + q[1];
      const h = c.ground.at(gx, gz), cov = c.ground.cover(gx, gz);
      const end = h < c.ground.sea + 0.0004 || cov[1] > 0.5 || cov[3] > 0.5;
      const mx = (prev[0] + q[0]) / 2, mz = (prev[1] + q[1]) / 2, len = Math.hypot(q[0] - prev[0], q[1] - prev[1]) + 0.6 * m;
      const b = baseUnder(c, mx, mz, len, 3 * m, rot), vv = r();
      if (!end) {
        box(c.solids, mx, mz, len, 3 * m, b, 10 * m, rot, P(MAT.stone, b, vv), P(MAT.stone, b, vv));
        box(c.solids, mx, mz, len, 1.6 * m, b + 10 * m, 1.4 * m, rot, P(MAT.stone, b, 0.3));
      }
      since += step;
      if (end || since >= 90 * m) {
        const tb = baseUnder(c, (end ? prev : q)[0], (end ? prev : q)[1], 9 * m, 9 * m, rot), tq = end ? prev : q;
        box(c.solids, tq[0], tq[1], 9 * m, 9 * m, tb, 16 * m, rot, P(MAT.stone, tb));
        pyramid(c.solids, tq[0], tq[1], 9.6 * m, 9.6 * m, tb + 16 * m, tb + 22 * m, rot, P(MAT.roof, tb), 0.5 * m);
        since = 0;
      }
      if (end) break;
      prev = q;
    }
  }
}

/** The direction (radians, town-local x east, z south) from a landmark's middle towards the nearest road, where people
 *  come from; south when no road is near. */
function faceToRoad(c: Ctx): number {
  let best = Math.PI / 2, bd = Infinity;
  for (const s of c.roads) {
    let q = segPoint([0, 0], s.a, s.b), d = Math.hypot(q[0], q[1]);

    // it, outwards (the nearest point would be the end itself, its direction only rounding noise)
    if (d < 2 * c.m) { q = Math.hypot(s.a[0], s.a[1]) > Math.hypot(s.b[0], s.b[1]) ? s.a : s.b; d = 0; }
    if (d < bd && Math.hypot(q[0], q[1]) > 1e-9) { bd = d; best = Math.atan2(q[1], q[0]); }
  }
  return best;
}

/** A strip of water over the ground (a stream), w wide along pts (town-local cells), a little over the ground at each
 *  point: the town's ground is held flat, so the stream reads as a shallow channel of water on it. */
function streamStrip(c: Ctx, pts: V2[], w: number, taper = 0) {

  const wd = (i: number) => {
    const k = i / (pts.length - 1), e = taper > 0 ? Math.min(1, k / taper, (1 - k) / taper) : 1;
    return w * (0.03 + 0.97 * e * e * (3 - 2 * e));
  };
  const L = pts.map((p, i) => offsetLine(pts, wd(i) / 2)[i]), Rr = pts.map((p, i) => offsetLine(pts, -wd(i) / 2)[i]);
  const part: Part = { mat: MAT.water, v: 0.5, size: -w * 6, base: 0 };
  const y = (p: V2) => c.ground.at(c.cx + p[0], c.cz + p[1]) + 0.25 * c.m;
  for (let i = 0; i < pts.length - 1; i++) {
    const A: [number, number, number] = [L[i][0], y(L[i]), L[i][1]], B: [number, number, number] = [L[i + 1][0], y(L[i + 1]), L[i + 1][1]];
    const C: [number, number, number] = [Rr[i + 1][0], y(Rr[i + 1]), Rr[i + 1][1]], D: [number, number, number] = [Rr[i][0], y(Rr[i]), Rr[i][1]];
    c.decals.quad(A, B, C, D, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], [D[0], D[2]], part, [0, 1, 0]);
  }
}

/** A blotch of ground (bare earth among ruins): a fan of triangles out to an uneven edge, following the ground. */
function blob(c: Ctx, x: number, z: number, rad: number, mat: number) {
  const { r } = c, n = 28, ph = [r() * 6.283, r() * 6.283, r() * 6.283];
  const edge = (a: number) => rad * (0.78 + 0.14 * Math.sin(3 * a + ph[0]) + 0.09 * Math.sin(5 * a + ph[1]) + 0.06 * Math.sin(9 * a + ph[2]));
  const part: Part = { mat, v: r(), size: -2 * rad, base: 0 };
  const P = (a: number, d: number): [number, number, number] => {
    const px = x + Math.cos(a) * d, pz = z + Math.sin(a) * d;
    return [px, c.ground.at(c.cx + px, c.cz + pz), pz];
  };
  for (let k = 0; k < n; k++) {
    const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
    for (const [d0, d1] of [[0, 0.5], [0.5, 1]] as const) {
      const A = P(a0, edge(a0) * d0), B = P(a0, edge(a0) * d1), C = P(a1, edge(a1) * d1), D = P(a1, edge(a1) * d0);
      c.decals.tri(A, B, C, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], part, [0, 1, 0]);
      if (d0 > 0) c.decals.tri(A, C, D, [A[0], A[2]], [C[0], C[2]], [D[0], D[2]], part, [0, 1, 0]);
    }
  }
}

function caveMouth(c: Ctx) {
  const { t, r, m } = c, desert = t.look === 'desert';

  const fr = faceToRoad(c), az = (STYLE.sun.azimuthDeg * Math.PI) / 180, sunA = Math.atan2(-Math.cos(az), Math.sin(az));
  const fa = desert ? fr + Math.sign(angDiff(sunA, fr)) * Math.min(Math.abs(angDiff(sunA, fr)), (70 * Math.PI) / 180) : fr, rot = fa + Math.PI / 2;
  const rock = desert ? MAT.desertrock : MAT.crag, drift = desert ? MAT.sand : MAT.snowroof;
  // the outcrop: three slabs of a low cliff, their fronts one steep face over the hole, their backs sloping away (in
  // face coordinates: along the face, and behind it, away from the road)

  if (desert) desertCliff(c, rot);
  else for (const [cu, wid, h] of [[0, 40 * m, 40 * m], [-33 * m, 30 * m, 30 * m], [35 * m, 28 * m, 26 * m]] as const) {
    const foot: V2[] = [[-wid / 2, 1.5 * m], [-wid / 4, (0.4 + r() * 1.6) * m], [0, 0.3 * m], [wid / 4, (0.4 + r() * 1.6) * m], [wid / 2, 1.5 * m],
      [wid / 2 + 5 * m, 17 * m], [wid / 4, (30 + r() * 9) * m], [-wid / 4, (30 + r() * 9) * m], [-wid / 2 - 5 * m, 17 * m]];
    const c0 = place(0, 0, rot, cu, 16 * m);
    const ring = foot.map(([u, o]): V2 => { const q = place(0, 0, rot, cu + u, o); return [q[0] - c0[0], q[1] - c0[1]]; });
    const base = baseUnder(c, c0[0], c0[1], wid, 32 * m, rot) - 1.5 * m;
    const tops = foot.map(([, o], i) => base + h * (i < 5 ? 0.86 + 0.12 * r() : o > 25 * m ? 0.3 + 0.15 * r() : 0.6 + 0.15 * r()));
    const apex = place(0, 0, rot, cu + (r() - 0.5) * wid * 0.3, 7 * m);
    shard(c.solids, c0[0], c0[1], ring, base, tops, base + h * (1.04 + 0.08 * r()), { mat: rock, v: 0.15 + 0.2 * r(), size: h * 2, base }, 0.9, [apex[0] - c0[0], apex[1] - c0[1]]);
    c.occ.disc(c0[0], c0[1], wid / 2 + 6 * m);
  }

  // icy crags in the snow); not in the desert
  if (!desert) for (let k = 0, n = 0; k < 200 && n < 9; k++) {
    const a = rot + Math.PI / 2 + (r() - 0.5) * 3.6, d = (55 + r() * 80) * m, x = Math.cos(a) * d, z = Math.sin(a) * d, s = (5 + r() * 9) * m;
    const fr = place(0, 0, rot, 0, -12 * m);
    if (Math.hypot(x - fr[0], z - fr[1]) < 40 * m || !c.occ.free(x, z, 2 * s, 2 * s, 0, 4 * m)) continue;
    c.occ.disc(x, z, s + 2 * m);
    n++;
    const foot = Array.from({ length: 7 }, (_, i): V2 => { const aa = (i / 7) * Math.PI * 2, j = s * (0.75 + 0.4 * r()); return [Math.cos(aa) * j, Math.sin(aa) * j]; });
    const b = Math.min(...foot.map(([u, v]) => c.ground.at(c.cx + x + u, c.cz + z + v))) - 0.5 * m, h = s * (1.4 + r() * 1.6);
    shard(c.solids, x, z, foot, b, foot.map(() => b + h * (0.45 + 0.3 * r())), b + h, { mat: rock, v: 0.2 + 0.2 * r(), size: h, base: b }, 0.55, [(r() - 0.5) * s * 0.4, (r() - 0.5) * s * 0.4]);
    mound(c.solids, x, z, s * 0.5, b + h * 0.62, h * 0.3, { mat: drift, v: 0.5, size: h, base: b }, 8, 3);
  }

  if (!desert) for (let k = 0; k < 4; k++) {
    const q = place(0, 0, rot, (r() - 0.5) * 60 * m, -(8 + r() * 26) * m);
    blob(c, q[0], q[1], (26 + r() * 16) * m, MAT.snowroof);
  }
  // drifts of snow at the cliff's foot (the North), of sand in the desert
  for (let k = 0; k < 6; k++) {
    const q = place(0, 0, rot, (r() - 0.5) * 90 * m, -(3 + r() * 6) * m);
    mound(c.solids, q[0], q[1], (3 + r() * 4) * m, c.ground.at(c.cx + q[0], c.cz + q[1]) - 0.3 * m, (0.8 + r()) * m, { mat: drift, v: r(), size: 8 * m, base: 0 }, 10, 3);
  }
  // the hole at the face's foot: dark inside, ice on its floor, icicles hanging across its top
  const [hx, hz] = place(0, 0, rot, 0, -1.5 * m), hb = baseUnder(c, hx, hz, 10 * m, 3 * m, rot);
  const hw = 14 * m, hh = 11 * m;
  box(c.solids, hx, hz, hw, 2.4 * m, hb, hh, rot, { mat: MAT.dark, v: 0.1, size: 12 * m, base: hb });
  box(c.solids, hx, hz, hw * 0.92, 2.6 * m, hb, desert ? 0.6 * m : 1.4 * m, rot, { mat: drift, v: 0.3, size: 12 * m, base: hb });

  for (let k = 0; k < (desert ? 0 : 15); k++) {
    const q = place(hx, hz, rot, ((k + 0.5) / 15 - 0.5) * hw * 0.96, -1.35 * m), col = r() < 0.2, len = col ? hh + 0.2 * m : (2.5 + r() * 6) * m;
    const ice: Part = { mat: MAT.snowroof, v: 0.6, size: 6 * m, base: hb };
    if (col) cylinder(c.solids, q[0], q[1], (0.5 + r() * 0.3) * m, hb, hh + 0.2 * m, ice, 7);
    else cone(c.solids, q[0], q[1], (0.4 + r() * 0.5) * m, hb + hh + 0.2 * m, hb + hh - len, ice, 6, 0);
  }

  if (!desert) box(c.solids, hx, hz, hw + 4 * m, 3.2 * m, hb + hh, 3 * m, rot, { mat: rock, v: 0.3, size: 14 * m, base: hb });
  else {
    const q = place(hx, hz, rot, 0, -0.2 * m);
    ball(c.solids, q[0], hb + hh, q[1], hw / 2, hh * 0.35, { mat: MAT.dark, v: 0.1, size: 12 * m, base: hb }, 1);
    for (let k = 0; k < 14; k++) {   // scrub on the cracked ground before the cliff
      const b = place(0, 0, rot, (r() - 0.5) * 220 * m, -(14 + r() * 90) * m);
      if (c.occ.free(b[0], b[1], 4 * m, 4 * m, 0)) bushes(c, b[0], b[1], (1.4 + r() * 1.4) * m);
    }
  }

  // pale threads from a corner, crossed by a few rings
  if (desert) {
    const web: Part = { mat: MAT.bone, v: 0.2, size: 0.3 * m, base: hb };   // too fine for ink lines
    const at = (u: number, y: number): [number, number, number] => { const q = place(hx, hz, rot, u, -1.5 * m); return [q[0], y, q[1]]; };
    for (const [u0, y0, su, sy] of [[-hw / 2, hb + hh, 1, -1], [hw / 2, hb + hh, -1, -1], [-hw / 2 - 2.5 * m, hb + 1.5 * m, -1, 1], [hw / 2 + 2.5 * m, hb + 2.2 * m, 1, 1]]) {
      const reach = (1.8 + r()) * m, ends: [number, number][] = [];
      for (let i = 0; i < 6; i++) {
        const a = (i / 5) * Math.PI / 2;
        ends.push([u0 + su * Math.cos(a) * reach, y0 + sy * Math.sin(a) * reach]);
        tube(c.solids, at(u0, y0), at(ends[i][0], ends[i][1]), 0.05 * m, 0.05 * m, web, 3);
      }
      for (const f of [0.4, 0.7]) {
        for (let i = 0; i < 5; i++) {
          const a = ends[i], b = ends[i + 1];
          tube(c.solids, at(u0 + (a[0] - u0) * f, y0 + (a[1] - y0) * f), at(u0 + (b[0] - u0) * f, y0 + (b[1] - y0) * f), 0.04 * m, 0.04 * m, web, 3);
        }
      }
    }
  }

  if (t.look === 'stream') {

    const pts: V2[] = [], ph = r() * 6.283;
    for (let i = 0; i <= 64; i++) {
      const u = (i / 64 - 0.5) * 2 * 340 * m, wig = (Math.sin(i * 0.42 + ph) * 9 + Math.sin(i * 1.13 + ph * 2) * 3) * m;
      pts.push(place(0, 0, rot, u, -(20 * m + wig)));   // in front of the face (towards the road)
    }
    streamStrip(c, pts, 4.5 * m, 0.22);
  }
}

function desertCliff(c: Ctx, rot: number) {
  const { r, m } = c, gAt = (x: number, z: number) => c.ground.at(c.cx + x, c.cz + z);
  const n = 64, U = 170 * m, k1 = r() * 6.3, k2 = r() * 6.3;
  const rockP = (v: number, base: number): Part => ({ mat: MAT.desertrock, v: 0.93 + 0.07 * v, size: 70 * m, base });   // Begaritt's orange sandstone
  type Sec = { P: [number, number, number][]; u: number; o: V2; nrm: V2 };
  const secs: Sec[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = (t - 0.5) * 2 * U, bay = -Math.pow(Math.abs(u) / U, 2) * 85 * m;   // the ends come forward
    const mid = Math.abs(u) < 16 * m;   // round the cave: the face flat, no scree over the hole
    const flute = mid ? 0.6 * m : (i % 2 ? 1 : -1) * (2.6 + r() * 3.2) * m;
    const H = (62 + 10 * Math.sin(3.1 * t + k1) + 5 * Math.sin(8.3 * t + k2)) * m * (1 - 0.5 * Math.pow(Math.abs(t - 0.5) * 2, 3));

    const du = 2 * U / n, slope = -2 * (u / U) * 85 * m / U, nl = Math.hypot(1, slope);
    const nu = slope / nl, no = -1 / nl;   // (u, o) of the outward normal
    const at = (e: number): V2 => place(0, 0, rot, u + nu * e, bay + no * e);
    const f0 = at(flute), g = gAt(f0[0], f0[1]) - 2 * m;
    const pt = (e: number, y: number): [number, number, number] => { const q = at(e); return [q[0], y, q[1]]; };
    let k = 46 * m;
    while (k < 150 * m && gAt(...at(-k)) < g + H - 2 * m - (k - 40 * m) / 1.3) k += 6 * m;
    const gb = Math.min(gAt(...at(-k)), g + H);
    const o = at(0), nv = place(0, 0, rot, nu, no);
    secs.push({ P: [pt(flute + (mid ? 0.1 : 9) * m, g - 1 * m), pt(flute + (mid ? 0.05 : 2) * m, g + 0.12 * H), pt(flute, g + H), pt(-40 * m, g + H - 2 * m), pt(-k, gb - 1 * m)], u: i * du, o, nrm: [nv[0], nv[1]] });
  }
  for (let i = 0; i < n; i++) {
    const A = secs[i], B = secs[i + 1], v = r(), base = Math.min(A.P[0][1], B.P[0][1]);
    const ps = [rockP((v + 0.5) % 1, base), rockP(v, base), rockP((v + 0.2) % 1, base), rockP((v + 0.3) % 1, base)];
    for (let j = 0; j < 4; j++) {
      const a0 = A.P[j], a1 = A.P[j + 1], b0 = B.P[j], b1 = B.P[j + 1];
      const out: [number, number, number] = j === 2 ? [0, 1, 0] : j < 2 ? [A.nrm[0], 0.1, A.nrm[1]] : [-A.nrm[0], 1, -A.nrm[1]];
      const uv = (p: [number, number, number], uu: number): V2 => j === 2 ? [p[0], p[2]] : [uu, p[1] - base];
      c.solids.quad(a0, b0, b1, a1, uv(a0, A.u), uv(b0, B.u), uv(b1, B.u), uv(a1, A.u), ps[j], out);
    }
    c.occ.line([A.o, B.o], 12 * m);
  }
  for (const [S, dir] of [[secs[0], -1], [secs[n], 1]] as const) {   // the two ends closed by a face
    const low = Math.min(...S.P.map(q => q[1])), tg = place(0, 0, rot, dir, 0);
    for (let j = 0; j < 4; j++) {
      const p0 = S.P[j], p1 = S.P[j + 1];
      c.solids.quad([p0[0], low, p0[2]], [p1[0], low, p1[2]], p1, p0, [j, 0], [j + 1, 0], [j + 1, p1[1] - low], [j, p0[1] - low], rockP(0.4, low), [tg[0], 0, tg[1]]);
    }
  }
}

/** One arch of sandstone between two points at its springing (town-local cells, y the springing's height): a ring of
 *  short square blocks round a half circle. */
function stoneArch(c: Ctx, a: V2, b: V2, y: number, th: number, part: Part) {
  const cx = (a[0] + b[0]) / 2, cz = (a[1] + b[1]) / 2, rad = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2;
  const ux = (b[0] - a[0]) / (2 * rad), uz = (b[1] - a[1]) / (2 * rad), n = 9;
  for (let i = 0; i < n; i++) {
    const t0 = Math.PI * (1 - i / n), t1 = Math.PI * (1 - (i + 1) / n);
    const P = (t: number): [number, number, number] => [cx + ux * Math.cos(t) * (rad + th / 2), y + Math.sin(t) * (rad + th / 2), cz + uz * Math.cos(t) * (rad + th / 2)];
    tube(c.solids, P(t0), P(t1), th * 0.62, th * 0.62, part, 4);
  }
}

function ancientRuins(c: Ctx) {
  const { r, m } = c, rot = r() * Math.PI, W = 140 * m, D = 96 * m;
  const at = (x: number, z: number) => place(0, 0, rot, x, z);
  const S = (b: number, v = 0.4 + 0.4 * r()): Part => ({ mat: MAT.sandstone, v, size: 24 * m, base: b });
  const COL = (b: number): Part => ({ mat: MAT.sandstone, v: 0.9 + 0.1 * r(), size: 20 * m, base: b });

  for (let k = 0; k < 9; k++) {
    const q = at((r() - 0.5) * W * 0.9, (r() - 0.5) * D * 0.9);
    blob(c, q[0], q[1], (24 + r() * 26) * m, MAT.earth);
  }
  for (let k = 0; k < 14; k++) {
    const q = at((r() - 0.5) * W, (r() - 0.5) * D);
    patch(c, q[0], q[1], (14 + r() * 26) * m, (10 + r() * 18) * m, rot + (r() - 0.5) * 0.1, MAT.sandstone, 0.3 + 0.3 * r());
  }
  const column = (x: number, z: number, h: number, beam: boolean) => {
    const q = at(x, z), b = baseUnder(c, q[0], q[1], 2.4 * m, 2.4 * m, rot);
    box(c.solids, q[0], q[1], 2.3 * m, 2.3 * m, b, 0.7 * m, rot, S(b));
    cylinder(c.solids, q[0], q[1], 1.0 * m, b + 0.7 * m, h, COL(b), 12);
    if (beam) box(c.solids, q[0], q[1], 2.2 * m, 2.2 * m, b + 0.7 * m + h, 0.7 * m, rot, S(b));
    return b + 0.7 * m + h;
  };
  const toppled = (x: number, z: number, len: number) => {
    const q = at(x, z), a = r() * Math.PI * 2, b = c.ground.at(c.cx + q[0], c.cz + q[1]) + 0.6 * m;
    const e: V2 = [q[0] + Math.cos(a) * len, q[1] + Math.sin(a) * len];
    const b2 = c.ground.at(c.cx + e[0], c.cz + e[1]) + 0.6 * m;
    tube(c.solids, [q[0], b, q[1]], [e[0], b2, e[1]], 0.85 * m, 0.85 * m, COL(b), 10);
  };
  // two colonnades along the field, with stretches of beam still on them
  for (const zr of [-0.36, -0.14, 0.08]) {
    let prevTop: number | null = null, prev: number | null = null;
    for (let i = 0; i < 14; i++) {
      const x = (-0.44 + i * 0.065) * W, z = zr * D, roll = r();
      if (roll < 0.22) { toppled(x, z + 4 * m, (7 + r() * 5) * m); prevTop = null; continue; }
      if (roll < 0.34) { prevTop = null; continue; }
      const full = roll > 0.5, h = full ? 10.5 * m : (2 + r() * 6) * m, top = column(x, z, h, full);
      if (full && prevTop != null && prev != null && r() < 0.7) {
        const qa = at(prev, z), qb = at(x, z);
        box(c.solids, (qa[0] + qb[0]) / 2, (qa[1] + qb[1]) / 2, Math.hypot(qb[0] - qa[0], qb[1] - qa[1]) + 2 * m, 2.1 * m, Math.min(prevTop, top), 1.4 * m, rot, S(Math.min(prevTop, top) - 12 * m));
      }
      prevTop = full ? top : null; prev = x;
    }
  }

  for (const z of [0.3 * D, 0.46 * D]) {
    const wq = at(-0.05 * W, z), wb = baseUnder(c, wq[0], wq[1], 0.5 * W, 2 * m, rot);
    box(c.solids, wq[0], wq[1], 0.5 * W, 2.2 * m, wb, 2.6 * m, rot, S(wb));
    const xs = [-0.28, -0.17, -0.06, 0.05, 0.16].map(f => f * W), spring = 9 * m;
    for (const x of xs) for (const dx of [-1.3, 1.3]) column(x + dx * m, z, spring - 0.7 * m, false);
    for (let i = 0; i < xs.length - 1; i++) {
      if (r() < 0.25) continue;   // some arches fallen
      const qa = at(xs[i] + 1.3 * m, z), qb = at(xs[i + 1] - 1.3 * m, z), b = baseUnder(c, qa[0], qa[1], 2 * m, 2 * m, rot);
      stoneArch(c, qa, qb, b + spring, 1.6 * m, S(b));
    }
  }

  {
    const q = at(0.3 * W, -0.05 * D), b = baseUnder(c, q[0], q[1], 18 * m, 3 * m, rot), Wd = 18 * m, open = 7.5 * m, eave = 15 * m;
    for (const sd of [-1, 1]) {
      const pq = place(q[0], q[1], rot, sd * (open / 2 + (Wd - open) / 4), 0);
      box(c.solids, pq[0], pq[1], (Wd - open) / 2, 2.4 * m, b, eave, rot, S(b));
    }
    box(c.solids, q[0], q[1], open + 0.4 * m, 2.4 * m, b + 11.5 * m, eave - 11.5 * m, rot, S(b));
    stoneArch(c, place(q[0], q[1], rot, -open / 2, 0), place(q[0], q[1], rot, open / 2, 0), b + 8 * m, 1.4 * m, S(b));
    gableRoof(c.solids, q[0], q[1], 2.4 * m, Wd, b + eave, b + eave + 6.5 * m, rot + Math.PI / 2, S(b), S(b), 0.0001 * m, b);
    // a broken wall running off it
    for (let k = 0; k < 4; k++) {
      const wq = place(q[0], q[1], rot, -Wd / 2 - (k + 0.5) * 8 * m, 0), h = (7 - k * 1.5 + r() * 2) * m, bb = baseUnder(c, wq[0], wq[1], 8 * m, 2 * m, rot);
      box(c.solids, wq[0], wq[1], 8.2 * m, 2 * m, bb, Math.max(1.2 * m, h), rot, S(bb));
    }
  }
  // broken walls of other halls, and fallen blocks among the columns
  for (let k = 0; k < 10; k++) {
    const q = at((r() - 0.5) * W * 0.9, (r() - 0.5) * D * 0.9), len = (6 + r() * 14) * m, b = baseUnder(c, q[0], q[1], len, 2 * m, rot);
    box(c.solids, q[0], q[1], len, 1.8 * m, b, (1 + r() * 4.5) * m, rot + (r() < 0.5 ? 0 : Math.PI / 2), S(b));
  }
  for (let k = 0; k < 40; k++) {
    const q = at((r() - 0.5) * W, (r() - 0.5) * D), sz = (0.8 + r() * 1.4) * m, b = c.ground.at(c.cx + q[0], c.cz + q[1]) - 0.2 * m;
    box(c.solids, q[0], q[1], sz * 1.6, sz, b, sz, r() * 3, S(b));
  }
  for (let k = 0; k < 5; k++) toppled((r() - 0.5) * W * 0.8, (r() - 0.5) * D * 0.8, (5 + r() * 6) * m);

  {
    const q = at(-0.66 * W, 0.44 * D), b = baseUnder(c, q[0], q[1], 36 * m, 36 * m, 0) - 2 * m;
    const jag = (rad: number, n: number) => Array.from({ length: n }, (_, i): V2 => {
      const th = (i / n) * Math.PI * 2, j = 0.7 + 0.5 * r();
      return [Math.cos(th) * rad * j, Math.sin(th) * rad * j];
    });
    const foot = jag(19 * m, 9), h1 = 24 * m;
    shard(c.solids, q[0], q[1], foot, b, foot.map(() => b + h1 * (0.7 + 0.3 * r())), b + h1 * 1.1, { mat: MAT.desertrock, v: 0.7, size: 60 * m, base: b }, 0.62, [2 * m, -1 * m]);
    const top = jag(8 * m, 7), b2 = b + h1 * 0.85, h2 = 36 * m, off = place(q[0], q[1], r() * 6.28, 3 * m, 0);
    shard(c.solids, off[0], off[1], top, b2, top.map(() => b2 + h2 * (0.25 + 0.3 * r())), b2 + h2, { mat: MAT.desertrock, v: 0.75, size: 60 * m, base: b }, 0.4, [1.5 * m, -1 * m]);
    c.occ.disc(q[0], q[1], 24 * m);
  }
  scottLand(c);
}

function scottLand(c: Ctx) {
  const { m } = c, r = rng(seedOf(c.t.id + '/land'));
  const at = (x: number, z: number) => c.ground.at(c.cx + x, c.cz + z);
  const rock = (v: number, base: number): Part => ({ mat: MAT.desertrock, v, size: 40 * m, base });
  const dry: Part = { mat: MAT.earth, v: 0.6, size: 30 * m, base: 0 };
  const clearOfRoads = (x: number, z: number, d: number) => c.roads.every(sg => segDist([x, z], sg.a, sg.b) > d);
  // the valley floor: one sheet of dust following the ground, its edge ragged
  {
    const ox = 40 * m, oz = -60 * m, rx = 250 * m, rz = 360 * m, na = 64, nr = 10, ph = [r() * 6.3, r() * 6.3, r() * 6.3];
    const edge = (a: number) => 0.8 + 0.12 * Math.sin(3 * a + ph[0]) + 0.08 * Math.sin(7 * a + ph[1]) + 0.05 * Math.sin(13 * a + ph[2]);
    const P = (i: number, j: number): [number, number, number] => {
      const a = (i / na) * Math.PI * 2, k = (j / nr) * edge(a), x = ox + Math.cos(a) * rx * k, z = oz + Math.sin(a) * rz * k;
      return [x, at(x, z) + 0.05 * m, z];
    };
    for (let i = 0; i < na; i++) for (let j = 0; j < nr; j++) {
      const A = P(i, j), B = P(i, j + 1), C = P(i + 1, j + 1), D = P(i + 1, j);
      c.decals.quad(A, B, C, D, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], [D[0], D[2]], { mat: MAT.earth, v: 0.55, size: -400 * m, base: 0 }, [0, 1, 0]);
    }
    for (let k = 0; k < 16; k++) {   // paler and darker patches on it
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 0.75;
      blob(c, ox + Math.cos(a) * rx * d, oz + Math.sin(a) * rz * d, (25 + r() * 35) * m, r() < 0.6 ? MAT.sandstone : MAT.earth);
    }
  }
  // the escarpment: a lofted section along a line down the east side and round behind, its face towards the valley:
  // scree at the foot, a sheer face of banded rock, a brown top with scrub, the back sloping down to the ground
  const line: V2[] = [[235, -560], [222, -420], [246, -280], [228, -140], [200, -10], [150, 110], [70, 195], [-30, 228], [-120, 238]].map(([x, z]): V2 => [x * m, z * m]);
  const pts: V2[] = [];
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i], b = line[i + 1], k = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / (14 * m)));
    for (let j = 0; j < k; j++) {
      const t = j / k, w = (r() - 0.5) * 8 * m;
      pts.push([a[0] + (b[0] - a[0]) * t + w, a[1] + (b[1] - a[1]) * t + w]);
    }
  }
  pts.push(line[line.length - 1]);
  const n = pts.length - 1, k1 = r() * 6.3, k2 = r() * 6.3;
  const hgt = (t: number) => (4 + 26 * Math.min(1, t / 0.22) * Math.min(1, (1 - t) / 0.18 + 0.35) + 6 * Math.sin(11 * t + k1) * Math.min(1, t / 0.22)) * m;
  type Sec = { P: [number, number, number][]; u: number; gap: boolean; o: V2; nrm: V2 };
  const secs: Sec[] = [];
  let u = 0;
  for (let i = 0; i <= n; i++) {
    const t = i / n, o = pts[i], a = pts[Math.max(0, i - 1)], b = pts[Math.min(n, i + 1)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    let nx = -(b[1] - a[1]) / L, nz = (b[0] - a[0]) / L;
    if (nx * -o[0] + nz * -o[1] < 0) { nx = -nx; nz = -nz; }   // towards the ruins
    const H = hgt(t), g = at(o[0], o[1]), w = (28 + 12 * Math.sin(5 * t + k2)) * m, sc = 0.3 * H;
    const pt = (e: number, y: number): [number, number, number] => [o[0] - nx * e, y, o[1] - nz * e];
    let k = w + 4 * m;
    while (k < w + 70 * m && at(o[0] - nx * k, o[1] - nz * k) < g + H - 2 * m - (k - w) / 1.1) k += 5 * m;
    const gb = Math.min(at(o[0] - nx * k, o[1] - nz * k), g + H);
    if (i) u += Math.hypot(o[0] - secs[i - 1].o[0], o[1] - secs[i - 1].o[1]);
    secs.push({ P: [pt(-14 * m, g - 1 * m), pt(-3 * m, g + sc), pt(0, g + H), pt(w, g + H - 1.5 * m), pt(k, gb - 1 * m)], u,
      gap: !clearOfRoads(o[0], o[1], 40 * m), o, nrm: [nx, nz] });
  }
  for (let i = 0; i < n; i++) {
    const A = secs[i], B = secs[i + 1];
    if (A.gap || B.gap) continue;
    const v = r(), base = Math.min(A.P[0][1], B.P[0][1]), ps = [rock((v + 0.5) % 1, base), rock(v, base), dry, { mat: MAT.grass, v: 0.4, size: 30 * m, base }];
    for (let j = 0; j < 4; j++) {
      const a0 = A.P[j], a1 = A.P[j + 1], b0 = B.P[j], b1 = B.P[j + 1];
      const out: [number, number, number] = j === 2 ? [0, 1, 0] : j < 2 ? [A.nrm[0], 0.2, A.nrm[1]] : [-A.nrm[0], 1, -A.nrm[1]];
      const uv = (p: [number, number, number], uu: number): V2 => j === 2 ? [p[0], p[2]] : [uu, p[1] - base];
      c.solids.quad(a0, b0, b1, a1, uv(a0, A.u), uv(b0, B.u), uv(b1, B.u), uv(a1, A.u), ps[j], out);
    }
    c.occ.line([A.o, B.o], 30 * m);
  }
  for (let i = 0; i <= n; i++) {   // the ends, and either side of a road's gap: the section closed by a face
    const S = secs[i], prevOpen = i > 0 && !secs[i - 1].gap, nextOpen = i < n && !secs[i + 1].gap;
    if (S.gap || (prevOpen && nextOpen)) continue;
    const side = nextOpen ? -1 : 1, a = pts[Math.max(0, i - 1)], b = pts[Math.min(n, i + 1)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const tg: [number, number, number] = [((b[0] - a[0]) / L) * side, 0, ((b[1] - a[1]) / L) * side];
    const low = Math.min(...S.P.map(q => q[1]));
    for (let j = 0; j < 4; j++) {
      const p0 = S.P[j], p1 = S.P[j + 1];
      c.solids.quad([p0[0], low, p0[2]], [p1[0], low, p1[2]], p1, p0, [j, 0], [j + 1, 0], [j + 1, p1[1] - low], [j, p0[1] - low], rock(0.4, low), tg);
    }
  }
  // scrub along the top and on the slope behind
  for (let k = 0; k < 90; k++) {
    const i = Math.floor(r() * n), S = secs[i];
    if (S.gap || secs[i + 1].gap) continue;
    const f = r(), p = S.P[2], q = S.P[4], x = p[0] + (q[0] - p[0]) * (0.08 + 0.7 * f), z = p[2] + (q[2] - p[2]) * (0.08 + 0.7 * f);
    const y = Math.max(at(x, z), Math.min(p[1], S.P[3][1]) - (f > 0.45 ? (f - 0.45) * (p[1] - q[1]) * 1.6 : 0)), s = (2 + r() * 3) * m;
    ball(c.solids, x, y + s * 0.4, z, s, s * 0.7, { mat: MAT.leaf, v: 0.15 + 0.3 * r(), size: s, base: y }, 1);
  }
  // outcrops of the same rock on the open side, boulders on the floor
  for (let k = 0, made = 0; k < 300 && made < 8; k++) {
    const x = (-120 - r() * 220) * m, z = (-380 + r() * 420) * m, sz = (12 + r() * 20) * m;
    if (!clearOfRoads(x, z, sz + 20 * m) || !c.occ.free(x, z, sz * 2, sz * 2, 0, 4 * m) || Math.hypot(x, z) < 130 * m) continue;
    c.occ.disc(x, z, sz * 1.2);
    const el = 1 + r() * 0.8, ph = r() * Math.PI;
    const foot = Array.from({ length: 9 }, (_, i): V2 => {
      const a = (i / 9) * Math.PI * 2, j = sz * (0.7 + 0.45 * r()), uu = Math.cos(a) * j * el, vv = Math.sin(a) * j;
      return [uu * Math.cos(ph) - vv * Math.sin(ph), uu * Math.sin(ph) + vv * Math.cos(ph)];
    });
    const b = Math.min(...foot.map(([fx, fz]) => at(x + fx, z + fz))) - 1 * m, h = (6 + r() * 14) * m;
    shard(c.solids, x, z, foot, b, foot.map(() => b + h * (0.6 + 0.4 * r())), b + h * 1.05, rock(r(), b), 0.7);
    made++;
  }
  for (let k = 0; k < 50; k++) {
    const x = (-300 + r() * 500) * m, z = (-400 + r() * 560) * m, s = (1.5 + r() * 4) * m;
    if (Math.hypot(x, z) < 100 * m || !c.occ.free(x, z, s * 2, s * 2, 0, 0)) continue;
    ball(c.solids, x, at(x, z) + s * 0.25, z, s * 1.2, s * 0.7, rock(r(), at(x, z) - 1 * m));
  }
}

function forestRuin(c: Ctx) {
  const { t, r, m } = c, fa = faceToRoad(c), rot = fa + Math.PI / 2, W = 17 * m, D = 13 * m, H = 4.6 * m, desert = t.look === 'desert';
  const P = (b: number, mat: number = MAT.stone, v = 0.2 + 0.3 * r()): Part => ({ mat, v, size: 18 * m, base: b });
  const b = baseUnder(c, 0, 0, W, D, rot);
  c.occ.mark(0, 0, W + 6 * m, D + 6 * m, rot);

  // ruin of carved sandstone half buried in a dune, columns either side of a deep doorway, the crest tablet beside it
  if (desert) { desertTemple(c, rot, b); return; }

  if (t.look === 'b3' || t.look === 'b3-great-forest') { forestTemple(c, rot, b); return; }
  // the walls in pieces, a few crumbled lower, the door towards the track
  const pieces = 5;
  for (const [ax, az, len, alongX] of [[0, -D / 2, W, 1], [0, D / 2, W, 1], [-W / 2, 0, D, 0], [W / 2, 0, D, 0]] as const) {
    for (let i = 0; i < pieces; i++) {
      const u = ((i + 0.5) / pieces - 0.5) * len, q = alongX ? place(0, 0, rot, ax + u, az) : place(0, 0, rot, ax, az + u);
      const front = alongX && az > 0 && i === 2;
      const h = front ? H : r() < 0.18 ? H * (0.45 + 0.3 * r()) : H;
      box(c.solids, q[0], q[1], alongX ? len / pieces + 0.1 * m : 1.2 * m, alongX ? 1.2 * m : len / pieces + 0.1 * m, b, h, rot, P(b));
    }
  }
  // the roof slab over it, a ragged parapet; the doorway, dark, facing the way in
  box(c.solids, 0, 0, W - 0.6 * m, D - 0.6 * m, b + H - 0.6 * m, 0.6 * m, rot, P(b), P(b, MAT.stone, 0.1));
  const dq = place(0, 0, rot, 0, D / 2 + 0.05 * m);
  box(c.solids, dq[0], dq[1], 2.2 * m, 0.1 * m, b, 3 * m, rot, P(b, MAT.dark, 0.1));
  if (desert) {

    for (let k = 0; k < 14; k++) {
      const side = k % 4, u = (r() - 0.5) * 0.9, out = (1.2 + r() * 1.6) * m;
      const [ox, oz] = side === 0 ? [u * W, -D / 2 - out] : side === 1 ? [u * W, D / 2 + out] : side === 2 ? [-W / 2 - out, u * D] : [W / 2 + out, u * D];
      const q = place(0, 0, rot, ox, oz);
      mound(c.solids, q[0], q[1], (2.2 + r() * 2.4) * m, c.ground.at(c.cx + q[0], c.cz + q[1]) - 0.3 * m, (0.7 + r() * 1.1) * m, { mat: MAT.sand, v: r(), size: 6 * m, base: 0 }, 12, 3);
    }
    const sq = place(0, 0, rot, 0, D / 2 + 1.5 * m);
    mound(c.solids, sq[0], sq[1], 3.2 * m, b - 0.3 * m, 0.9 * m, { mat: MAT.sand, v: 0.5, size: 6 * m, base: 0 }, 12, 3);
    return;
  }

  for (let k = 0; k < 16; k++) {
    const side = Math.floor(r() * 4), u = (r() - 0.5) * 0.8, w = (2 + r() * 3) * m, h = (1.5 + r() * 2.8) * m;
    const [ox, oz, along] = side === 0 ? [u * W, -D / 2 - 0.65 * m, 1] : side === 1 ? [u * W, D / 2 + 0.65 * m, 1] : side === 2 ? [-W / 2 - 0.65 * m, u * D, 0] : [W / 2 + 0.65 * m, u * D, 0];
    const q = place(0, 0, rot, ox, oz);
    box(c.solids, q[0], q[1], along ? w : 0.25 * m, along ? 0.25 * m : w, b + H - h, h, rot, { mat: MAT.leaf, v: r(), size: 8 * m, base: b });
  }
  for (let k = 0; k < 6; k++) {
    const q = place(0, 0, rot, (r() - 0.5) * W, (r() - 0.5) * D);
    ball(c.solids, q[0], b + H + 0.3 * m, q[1], (1.2 + r()) * m, (0.6 + r() * 0.4) * m, { mat: MAT.leaf, v: r(), size: 8 * m, base: b });
  }

  const tq = place(0, 0, rot, 1.5 * m, D / 2 + 7 * m), tb = baseUnder(c, tq[0], tq[1], 1.4 * m, 0.4 * m, rot);
  box(c.solids, tq[0], tq[1], 1.3 * m, 0.4 * m, tb, 2.1 * m, rot, P(tb, MAT.stone, 0.6));

}

function desertTemple(c: Ctx, rot: number, b: number) {
  const { m } = c, r = rng(seedOf(c.t.id + '/temple')), W = 18 * m, D = 14 * m, H = 9 * m;
  const S = (base: number, v = 0.3 + 0.4 * r()): Part => ({ mat: MAT.sandstone, v, size: 20 * m, base });
  const L = (u: number, o: number) => place(0, 0, rot, u, o);   // u across the front, o out of it (the front at D/2)
  // the block: its walls, the top broken into uneven courses
  box(c.solids, ...L(0, 0), W, D, b - 0.5 * m, H, rot, S(b), S(b));
  for (let i = 0; i < 9; i++) {
    const u = ((i + 0.5) / 9 - 0.5) * W, h = (0.6 + r() * 2.4) * m;
    if (r() < 0.3) continue;
    box(c.solids, ...L(u, D / 2 - 1.2 * m - r() * 3 * m), W / 9 + 0.1 * m, 2.4 * m, b + H - 0.1 * m, h, rot, S(b));
  }
  // the front: a deep doorway, pilasters and two columns each side, a stepped lintel over it
  const fo = D / 2;
  box(c.solids, ...L(0, fo + 0.06 * m), 3.4 * m, 0.1 * m, b, 5.4 * m, rot, { mat: MAT.dark, v: 0.1, size: 10 * m, base: b });
  for (const e of [-1, 1]) {
    box(c.solids, ...L(e * 2.6 * m, fo + 0.5 * m), 1.6 * m, 1 * m, b - 0.3 * m, 6.4 * m, rot, S(b, 0.6));   // the door's jambs
    for (const k of [0, 1]) {
      const q = L(e * (4.6 + k * 2.6) * m, fo + 1.4 * m);
      cylinder(c.solids, q[0], q[1], 0.8 * m, b - 0.3 * m, 7 * m, S(b, 0.7), 12);
      box(c.solids, q[0], q[1], 2 * m, 2 * m, b + 6.7 * m, 0.6 * m, rot, S(b, 0.7));   // the capital
    }
  }
  box(c.solids, ...L(0, fo + 1.2 * m), 15 * m, 2.6 * m, b + 7.3 * m, 0.9 * m, rot, S(b, 0.5));   // the lintel and cornice
  box(c.solids, ...L(0, fo + 0.8 * m), 12 * m, 1.8 * m, b + 8.2 * m, 0.8 * m, rot, S(b, 0.5));
  // the dune over its back and one side, sand drifted before the door
  const sd = r() < 0.5 ? -1 : 1;
  for (const [u, o, rad, h] of [[sd * 4, -6, 15, 8.5], [sd * 10, 1, 9, 5.5], [-sd * 6, -9, 10, 5], [0, -14, 13, 6]] as const) {
    const q = L(u * m, o * m), g = c.ground.at(c.cx + q[0], c.cz + q[1]);
    mound(c.solids, q[0], q[1], rad * m, g - 0.5 * m, h * m, { mat: MAT.sand, v: 0.5 + 0.2 * r(), size: 20 * m, base: g }, 18, 5);
  }
  const dq = L(0, fo + 3 * m);
  mound(c.solids, dq[0], dq[1], 4 * m, b - 0.4 * m, 0.9 * m, { mat: MAT.sand, v: 0.5, size: 8 * m, base: b }, 12, 3);
  // the crest tablet beside the entrance: a rough slab of the same stone, leaning a little
  const tq = L(-sd * 11 * m, fo + 4 * m), tb = c.ground.at(c.cx + tq[0], c.cz + tq[1]) - 0.4 * m;
  const foot: V2[] = [[-0.9, -0.35], [0.9, -0.35], [1.0, 0.35], [-1.0, 0.35]].map(([x, z]): V2 => place(0, 0, rot, x * m, z * m));
  shard(c.solids, tq[0], tq[1], foot, tb, [tb + 3.2 * m, tb + 3.5 * m, tb + 3.3 * m, tb + 3 * m], tb + 3.6 * m, { mat: MAT.desertrock, v: 0.95, size: 6 * m, base: tb }, 0.82, [0.2 * m, 0]);
  c.occ.disc(0, 0, 18 * m);
}

function forestTemple(c: Ctx, rot: number, b: number) {
  const { m } = c, r = rng(seedOf(c.t.id + '/temple')), W = 18 * m, D = 14 * m, H = 9 * m;
  c.leafy = true;   // its trees in leaf cards, as the anime paints them (tree)
  // the stone the dark weathered grey of the crest tablet in the forest (MT-AN-S2-E19-PNG-13: 55,64,62 in the trees' shade)
  const S = (base: number, v = 0.3 + 0.4 * r()): Part => ({ mat: MAT.reefrock, v, size: 20 * m, base });
  const L = (u: number, o: number) => place(0, 0, rot, u, o);
  box(c.solids, ...L(0, 0), W, D, b - 0.5 * m, H, rot, S(b), S(b));
  for (let i = 0; i < 9; i++) {   // the top broken into uneven courses
    const u = ((i + 0.5) / 9 - 0.5) * W, h = (0.6 + r() * 2.4) * m;
    if (r() < 0.3) continue;
    box(c.solids, ...L(u, D / 2 - 1.2 * m - r() * 3 * m), W / 9 + 0.1 * m, 2.4 * m, b + H - 0.1 * m, h, rot, S(b));
  }
  const fo = D / 2;
  box(c.solids, ...L(0, fo + 0.06 * m), 3.4 * m, 0.1 * m, b, 5.4 * m, rot, { mat: MAT.dark, v: 0.1, size: 10 * m, base: b });
  for (const e of [-1, 1]) {
    box(c.solids, ...L(e * 2.6 * m, fo + 0.5 * m), 1.6 * m, 1 * m, b - 0.3 * m, 6.4 * m, rot, S(b, 0.5));
    for (const k of [0, 1]) {
      const q = L(e * (4.6 + k * 2.6) * m, fo + 1.4 * m);
      if (r() < 0.2) { cylinder(c.solids, q[0], q[1], 0.8 * m, b - 0.3 * m, (2 + r() * 2.5) * m, S(b, 0.55), 12); continue; }   // a column fallen to a stump
      cylinder(c.solids, q[0], q[1], 0.8 * m, b - 0.3 * m, 7 * m, S(b, 0.55), 12);
      box(c.solids, q[0], q[1], 2 * m, 2 * m, b + 6.7 * m, 0.6 * m, rot, S(b, 0.55));
    }
  }
  box(c.solids, ...L(0, fo + 1.2 * m), 15 * m, 2.6 * m, b + 7.3 * m, 0.9 * m, rot, S(b, 0.4));
  box(c.solids, ...L(0, fo + 0.8 * m), 12 * m, 1.8 * m, b + 8.2 * m, 0.8 * m, rot, S(b, 0.4));

  for (let k = 0; k < 22; k++) {
    const side = Math.floor(r() * 4), u = (r() - 0.5) * 0.85, w = (2 + r() * 3.5) * m, h = (1.5 + r() * 4) * m;
    const [ox, oz, along] = side === 0 ? [u * W, -D / 2 - 0.08 * m, 1] : side === 1 ? [u * W, D / 2 + 0.08 * m, 1] : side === 2 ? [-W / 2 - 0.08 * m, u * D, 0] : [W / 2 + 0.08 * m, u * D, 0];
    if (side === 1 && Math.abs(u * W) < 8 * m) continue;   // the front's columns and door kept clear
    const q = L(ox, oz);
    box(c.solids, q[0], q[1], along ? w : 0.25 * m, along ? 0.25 * m : w, b + H - h, h, rot, { mat: MAT.leaf, v: r(), size: 8 * m, base: b });
  }
  for (let k = 0; k < 9; k++) {
    const q = L((r() - 0.5) * W * 0.9, (r() - 0.5) * D * 0.9);
    ball(c.solids, q[0], b + H + 0.3 * m, q[1], (1.2 + r() * 1.2) * m, (0.6 + r() * 0.5) * m, { mat: MAT.leaf, v: r(), size: 8 * m, base: b });
  }

  const tq = L(-11 * m, fo + 4 * m), tb = c.ground.at(c.cx + tq[0], c.cz + tq[1]) - 0.4 * m;
  const foot: V2[] = [[-0.9, -0.35], [0.9, -0.35], [1.0, 0.35], [-1.0, 0.35]].map(([x, z]): V2 => place(0, 0, rot, x * m, z * m));
  shard(c.solids, tq[0], tq[1], foot, tb, [tb + 3.2 * m, tb + 3.5 * m, tb + 3.3 * m, tb + 3 * m], tb + 3.6 * m, { mat: MAT.reefrock, v: 0.5, size: 6 * m, base: tb }, 0.82, [0.2 * m, 0]);
  c.occ.disc(0, 0, 18 * m);
  // the forest round it
  const giant = c.t.look === 'b3-great-forest', drawn = c.ground.cover(c.cx, c.cz)[0] > 0.5;
  if (giant) {
    for (let k = 0, n = 0; k < 300 && n < 9; k++) {
      const th = r() * Math.PI * 2, d = (30 + r() * 70) * m, x = Math.cos(th) * d, z = Math.sin(th) * d;
      if (!c.occ.free(x, z, 22 * m, 22 * m, 0, 2 * m)) continue;
      c.occ.mark(x, z, 22 * m, 22 * m, 0, 2 * m);
      giantTree(c, x, z, (3.6 + r() * 1.6) * m, (60 + r() * 30) * m, r() < 0.4);
      n++;
    }
  }
  if (giant || !drawn) for (let k = 0; k < 1400; k++) {
    const th = r() * Math.PI * 2, d = (16 + Math.sqrt(r()) * 110) * m, x = Math.cos(th) * d, z = Math.sin(th) * d;
    if (angGap(th, rot - Math.PI / 2) * d < 5 * m && d < 60 * m) continue;   // the way in before the door
    if (!c.occ.free(x, z, 5 * m, 5 * m, 0, 0.4 * m)) continue;
    c.occ.mark(x, z, 5 * m, 5 * m, 0);
    tree(c, x, z, (3 + r() * 1.8) * m, (8 + r() * 5) * m);
  }
}

function greatPowersTablet(c: Ctx) {
  const { r, m } = c, rot = faceToRoad(c) + Math.PI / 2, H = 4.2 * m, W = 3.4 * m;
  c.leafy = true;
  const q = place(0, 0, rot, 0, 0), b = baseUnder(c, 0, 0, W + 2 * m, 2.4 * m, rot);
  const P = (v: number): Part => ({ mat: MAT.stone, v, size: 6 * m, base: b });
  box(c.solids, q[0], q[1], W + 2.2 * m, 2.6 * m, b - 0.2 * m, 0.7 * m, rot, P(0.35));
  box(c.solids, q[0], q[1], W + 1.0 * m, 1.6 * m, b + 0.5 * m, 0.5 * m, rot, P(0.4));
  box(c.solids, q[0], q[1], W, 0.7 * m, b + 1.0 * m, H, rot, P(0.45 + 0.1 * r()), P(0.3));
  box(c.solids, q[0], q[1], W + 0.3 * m, 0.85 * m, b + 1.0 * m + H, 0.35 * m, rot, P(0.35));
  for (let k = 0; k < 7; k++) {   // the seven crests, dark carvings on its face towards the road
    const e = place(0, 0, rot, ((k % 4) - 1.5) * 0.78 * m + (k >= 4 ? 0.39 * m : 0), 0.36 * m);
    box(c.solids, e[0], e[1], 0.48 * m, 0.04 * m, b + 1.0 * m + H * (k < 4 ? 0.62 : 0.3), 0.6 * m, rot, { mat: MAT.dark, v: 0.3, size: 3 * m, base: b });
  }
  c.occ.disc(0, 0, 5 * m);
  patch(c, 0, 0, 9 * m, 6 * m, rot, MAT.earth, 0.5);

  // the map draws none, the kit plants it, the road kept clear
  if (c.ground.cover(c.cx, c.cz)[0] < 0.5) for (let k = 0; k < 900; k++) {
    const th = r() * Math.PI * 2, d = (12 + Math.sqrt(r()) * 110) * m, x = Math.cos(th) * d, z = Math.sin(th) * d;
    if (c.roads.some(sg => segDist([x, z], sg.a, sg.b) < 7 * m) || !c.occ.free(x, z, 5 * m, 5 * m, 0, 0.4 * m)) continue;
    c.occ.mark(x, z, 5 * m, 5 * m, 0);
    tree(c, x, z, (3.2 + r() * 1.8) * m, (9 + r() * 5) * m);
  }
}

function standingStone(c: Ctx) {
  if (c.t.look === 'tablet') { greatPowersTablet(c); return; }
  const { r, m } = c, rot = r() * Math.PI, H = 14 * m;
  const b = baseUnder(c, 0, 0, 5 * m, 3 * m, rot) - 0.8 * m;
  const foot = ([[-2.6, -1.3], [-0.8, -1.7], [1.2, -1.5], [2.6, -0.9], [2.4, 1.1], [0.6, 1.6], [-1.4, 1.5], [-2.7, 0.6]] as V2[])
    .map(([x, z]) => place(0, 0, rot, x * m, z * m));
  const tops = foot.map(() => b + H * (0.84 + 0.14 * r()));
  shard(c.solids, 0, 0, foot, b, tops, b + H * 1.03, { mat: MAT.desertrock, v: 0.4 + 0.3 * r(), size: H, base: b }, 0.7, place(0, 0, rot, 0.5 * m, 0.25 * m));
  c.occ.disc(0, 0, 6 * m);
  for (let k = 0; k < 5; k++) {
    const th = r() * Math.PI * 2, d = (4.5 + r() * 4) * m, x = Math.cos(th) * d, z = Math.sin(th) * d, sz = (0.6 + r() * 0.9) * m;
    box(c.solids, x, z, sz * 1.5, sz, c.ground.at(c.cx + x, c.cz + z) - 0.2 * m, sz, r() * 3, { mat: MAT.desertrock, v: r(), size: 4 * m, base: 0 });
  }
  for (let k = 0; k < 3; k++) {
    const q = place(0, 0, rot, (r() - 0.5) * 4 * m, (k % 2 ? -1 : 1) * (2.2 + r()) * m);
    mound(c.solids, q[0], q[1], (2 + r() * 1.5) * m, c.ground.at(c.cx + q[0], c.cz + q[1]) - 0.3 * m, (0.6 + r() * 0.5) * m, { mat: MAT.sand, v: r(), size: 6 * m, base: 0 }, 10, 3);
  }
}

function migurdVillage(c: Ctx) {
  const { r, m } = c, F = 50 * m, fa = faceToRoad(c);
  const fenceAt = (th: number) => F * wallRing(c.shape, th);
  const gap = (th: number) => Math.abs(((th - fa + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI);
  const at = (x: number, z: number) => c.ground.at(c.cx + x, c.cz + z);
  // the trodden earth inside the fence
  for (let k = 0; k < 7; k++) {
    const th = r() * Math.PI * 2, d = Math.sqrt(r()) * F * 0.6;
    blob(c, Math.cos(th) * d, Math.sin(th) * d, (22 + r() * 14) * m, MAT.earth);
  }
  // the fence: crude pale stakes, pointed, uneven; the gateway left open
  const n = Math.round((2 * Math.PI * F) / (1.4 * m));
  for (let k = 0; k < n; k++) {
    const th = (k / n) * 2 * Math.PI;
    if (gap(th) * F < 2.4 * m) continue;
    const rad = fenceAt(th) + (r() - 0.5) * 0.5 * m, x = Math.cos(th) * rad, z = Math.sin(th) * rad;
    const b = at(x, z) - 0.3 * m, h = (1.7 + r() * 0.6) * m, w = (0.2 + r() * 0.08) * m;
    const part: Part = { mat: MAT.bone, v: r(), size: 2 * m, base: b };
    cylinder(c.solids, x, z, w, b, h, part, 5);
    cone(c.solids, x, z, w, b + h, b + h + 0.4 * m, part, 5, 0);
  }

  {
    const gr = fenceAt(fa), tg = fa + Math.PI / 2, g0: V2 = [Math.cos(fa) * gr, Math.sin(fa) * gr];
    const P = (s: number): V2 => [g0[0] + Math.cos(tg) * s, g0[1] + Math.sin(tg) * s];
    const b = Math.min(at(...P(-2.3 * m)), at(...P(2.3 * m))) - 0.3 * m, wood: Part = { mat: MAT.wood, v: 0.15, size: 4 * m, base: b };
    for (const s of [-2.3, 2.3]) { const q = P(s * m); cylinder(c.solids, q[0], q[1], 0.3 * m, b, 3.6 * m, wood, 8); }
    const e0 = P(-3.4 * m), mid = P(0), e1 = P(3.4 * m);
    tube(c.solids, [e0[0], b + 3.45 * m, e0[1]], [mid[0], b + 3.75 * m, mid[1]], 0.36 * m, 0.34 * m, wood, 8);
    tube(c.solids, [mid[0], b + 3.75 * m, mid[1]], [e1[0], b + 3.5 * m, e1[1]], 0.34 * m, 0.3 * m, wood, 8);
    c.occ.line([g0, [g0[0] * 0.3, g0[1] * 0.3]], 3 * m);
  }

  const fth = fa + Math.PI + (r() - 0.5) * 0.5, fd = F * 0.5, fw = 24 * m, fdp = 14 * m, frot = fth + Math.PI / 2;
  const fx = Math.cos(fth) * fd, fz = Math.sin(fth) * fd;
  c.occ.mark(fx, fz, fw + 3 * m, fdp + 3 * m, frot);
  patch(c, fx, fz, fw + 1.5 * m, fdp + 1.5 * m, frot, MAT.earth, 0.15);
  for (let row = 0; row < 7; row++) {
    const v = ((row + 0.5) / 7 - 0.5) * fdp;
    for (let u = -fw / 2 + 0.5 * m; u < fw / 2; u += (0.85 + r() * 0.2) * m) {
      const q = place(fx, fz, frot, u, v + (r() - 0.5) * 0.15 * m), b = at(q[0], q[1]);
      ball(c.solids, q[0], b + 0.22 * m, q[1], (0.3 + r() * 0.12) * m, (0.24 + r() * 0.1) * m, { mat: MAT.leaf, v: 0.6 + 0.4 * r(), size: 1 * m, base: b });
      if (r() < 0.3) ball(c.solids, q[0] + 0.15 * m, b + 0.32 * m, q[1], 0.08 * m, 0.14 * m, { mat: MAT.roof, v: 0.8, size: 0.3 * m, base: b });
    }
  }
  for (let k = 0; k < 12; k++) {
    const side = k % 4, s = (r() - 0.5) * 0.9;
    const [u, v] = side < 2 ? [s * fw, (side ? 1 : -1) * (fdp / 2 + 0.6 * m)] : [(side === 2 ? 1 : -1) * (fw / 2 + 0.6 * m), s * fdp];
    const q = place(fx, fz, frot, u, v), b = at(q[0], q[1]), h = (1.1 + r() * 0.5) * m;
    cylinder(c.solids, q[0], q[1], 0.06 * m, b, h, { mat: MAT.leaf, v: 0.3, size: 0.3 * m, base: b }, 4);
    ball(c.solids, q[0], b + h + 0.2 * m, q[1], 0.3 * m, 0.26 * m, { mat: MAT.roof, v: 0.9, size: 0.6 * m, base: b });
  }

  const shellHouse = (x: number, z: number, L: number, rot: number) => {
    const W = L * (0.7 + r() * 0.08), H = Math.min(5.5 * m, L * 0.3), b = baseUnder(c, x, z, L, W, rot) - 0.2 * m;
    const part: Part = { mat: MAT.shell, v: r(), size: L, base: b };
    const rings = 6, sides = 22, A = L / 2, B = W / 2;
    const pt = (ri: number, si: number): [number, number, number] => {
      const t = ri / rings, a = (si / sides) * 2 * Math.PI, s = Math.sin((t * Math.PI) / 2);
      const q = place(x, z, rot, Math.cos(a) * A * s, Math.sin(a) * B * s);
      return [q[0], b + H * Math.cos((t * Math.PI) / 2) ** 1.2, q[1]];
    };
    const nr = (ri: number, si: number): [number, number, number] => {
      const t = ri / rings, a = (si / sides) * 2 * Math.PI, s = Math.sin((t * Math.PI) / 2), cy = Math.cos((t * Math.PI) / 2);
      const u = (Math.cos(a) * s) / A, w = (Math.sin(a) * s) / B, cr = Math.cos(rot), sr = Math.sin(rot);
      const nx = u * cr - w * sr, nz = u * sr + w * cr, ny = cy / H, l = Math.hypot(nx, ny, nz) || 1;
      return [nx / l, ny / l, nz / l];
    };
    for (let ri = 0; ri < rings; ri++) for (let si = 0; si < sides; si++) {
      const p0 = pt(ri, si), p1 = pt(ri + 1, si), p2 = pt(ri + 1, si + 1), p3 = pt(ri, si + 1);
      c.solids.tri(p0, p1, p2, [p0[0], p0[2]], [p1[0], p1[2]], [p2[0], p2[2]], part, [0, 1, 0], [nr(ri, si), nr(ri + 1, si), nr(ri + 1, si + 1)]);
      if (ri > 0) c.solids.tri(p0, p2, p3, [p0[0], p0[2]], [p2[0], p2[2]], [p3[0], p3[2]], part, [0, 1, 0], [nr(ri, si), nr(ri + 1, si + 1), nr(ri, si + 1)]);
    }

    const dq = place(x, z, rot, A + 0.35 * m, 0), dr = rot + Math.PI / 2, db = at(dq[0], dq[1]) - 0.2 * m;
    const tim: Part = { mat: MAT.wood, v: 0.3, size: 2 * m, base: db };
    box(c.solids, dq[0], dq[1], 1.3 * m, 0.25 * m, db, 1.7 * m, dr, { mat: MAT.dark, v: 0.1, size: 2 * m, base: db });
    for (const s of [-0.75, 0.75]) { const q = place(dq[0], dq[1], dr, s * m, 0.1 * m); box(c.solids, q[0], q[1], 0.2 * m, 0.25 * m, db, 1.9 * m, dr, tim); }
    const lq = place(dq[0], dq[1], dr, 0, 0.1 * m);
    box(c.solids, lq[0], lq[1], 1.9 * m, 0.28 * m, db + 1.9 * m, 0.22 * m, dr, tim);
  };
  const houses: [number, number, number, number][] = [];
  {
    const th = fth + Math.PI * 0.55, d = F * 0.15, x = Math.cos(th) * d, z = Math.sin(th) * d, rot = r() * Math.PI;
    houses.push([x, z, 18.5 * m, rot]);
    c.occ.mark(x, z, 21 * m, 15 * m, rot);
  }
  for (let k = 0; k < 4000 && houses.length < 16; k++) {
    const th = r() * Math.PI * 2, d = Math.sqrt(r()) * (F - 9 * m), x = Math.cos(th) * d, z = Math.sin(th) * d;
    const L = (6.5 + r() * 5) * m, rot = r() * Math.PI;
    if (!c.occ.free(x, z, L + 3.5 * m, L * 0.75 + 3.5 * m, rot)) continue;
    c.occ.mark(x, z, L + 3.5 * m, L * 0.75 + 3.5 * m, rot);
    houses.push([x, z, L, rot]);
  }
  for (const [x, z, L, rot] of houses) shellHouse(x, z, L, rot);

  {
    const th = fa + (r() < 0.5 ? 1 : -1) * (0.7 + r() * 0.4), d = fenceAt(th) - 6 * m, x = Math.cos(th) * d, z = Math.sin(th) * d, b = at(x, z);
    for (let k = 0; k < 9; k++) {
      const a = (k / 9) * Math.PI * 2;
      ball(c.solids, x + Math.cos(a) * 1.1 * m, b + 0.1 * m, z + Math.sin(a) * 1.1 * m, 0.28 * m, 0.2 * m, { mat: MAT.stone, v: r(), size: 0.6 * m, base: b });
    }
    cylinder(c.solids, x, z, 0.75 * m, b + 0.25 * m, 0.8 * m, { mat: MAT.dark, v: 0.3, size: 2 * m, base: b }, 10);
  }

  for (let g = 0; g < 4; g++) {
    const th = fa + Math.PI * (0.5 + g * 0.4) + (r() - 0.5) * 0.3, d = F + (14 + r() * 26) * m;
    for (let k = 0; k < 4; k++) {
      const x = Math.cos(th) * d + (r() - 0.5) * 12 * m, z = Math.sin(th) * d + (r() - 0.5) * 12 * m, s = (2 + r() * 3.5) * m;
      const foot = Array.from({ length: 7 }, (_, i): V2 => { const a = (i / 7) * Math.PI * 2, j = 0.75 + 0.4 * r(); return [Math.cos(a) * s * j, Math.sin(a) * s * j]; });
      const b = at(x, z) - 0.5 * m, h = s * (0.9 + r() * 0.7);
      shard(c.solids, x, z, foot, b, foot.map(() => b + h * (0.6 + 0.3 * r())), b + h, { mat: MAT.desertrock, v: r(), size: 2 * s, base: b }, 0.6, [0, 0]);
    }
  }
  migurdLand(c, fa, F);
}

function migurdLand(c: Ctx, fa: number, F: number) {
  const { r, m } = c, at = (x: number, z: number) => c.ground.at(c.cx + x, c.cz + z);
  const back = fa + Math.PI;
  // the cliff: a long escarpment of overlapping tables of banded rock round the back of the village, a higher row
  // behind the first, its face towards the village
  const Rc = F + 70 * m;
  for (const row of [0, 1, 2, 3]) for (let k = -14; k <= 14; k += row > 1 ? 2 : 1) {   // rows 2 and 3: the high ground behind, bigger tables
    const th = back + (k / 14) * 1.7 + (r() - 0.5) * 0.05, d = Rc + [0, 48, 110, 180][row] * m + Math.abs(k) * 3 * m + (r() - 0.5) * 10 * m;
    const x = Math.cos(th) * d, z = Math.sin(th) * d, s = (row > 1 ? 40 + r() * 16 : 22 + r() * 10) * m, el = 1.5 + r() * 0.4, ph = th + Math.PI / 2;
    const foot = Array.from({ length: 12 }, (_, i): V2 => {
      const a = (i / 12) * Math.PI * 2, j = s * (0.85 + 0.25 * r()), u = Math.cos(a) * j * el, v = Math.sin(a) * j;
      return [u * Math.cos(ph) - v * Math.sin(ph), u * Math.sin(ph) + v * Math.cos(ph)];
    });
    const b = Math.min(...foot.map(([u, v]) => at(x + u, z + v))) - 1 * m, H = (row ? 85 + r() * 30 : 50 + r() * 25) * m * (1 - Math.abs(k) / (row > 1 ? 60 : 40));
    prism(c.solids, x, z, foot.map(([u, v]): V2 => [u * 1.15, v * 1.15]), b, H * 0.22, { mat: MAT.desertrock, v: r(), size: H, base: b }, { mat: MAT.desertrock, v: r(), size: H, base: b }, 0.8);
    prism(c.solids, x, z, foot, b + H * 0.2, H * 0.8, { mat: MAT.desertrock, v: r(), size: H, base: b }, { mat: MAT.desertrock, v: r(), size: H, base: b }, 0.97);
    if (row === 0 && Math.abs(k) <= 6) {
      const fp = foot.reduce((best, q) => (Math.hypot(x + q[0], z + q[1]) < Math.hypot(x + best[0], z + best[1]) ? q : best), foot[0]);
      for (let rw = 0; rw < 3; rw++) for (let i = 0; i < 3; i++) {
        if (r() < 0.35) continue;
        const f = 0.25 + rw * 0.17, sc = 1 - 0.03 * f, y = b + H * (0.2 + 0.8 * f);
        const q = place(x + fp[0] * sc, z + fp[1] * sc, ph, (i - 1) * 4.5 * m, 0);
        box(c.solids, q[0], q[1], 2.2 * m, 1.2 * m, y, 2.6 * m, ph, { mat: MAT.dark, v: 0.1, size: 4 * m, base: b });
      }
    }
  }

  for (let k = 0; k < 40; k++) {
    const th = back + ((k / 40) - 0.5) * 2.4, th1 = back + (((k + 1) / 40) - 0.5) * 2.4, rr = F * wallRing(c.shape, th) + 2.2 * m;
    const p0: V2 = [Math.cos(th) * rr, Math.sin(th) * rr], p1: V2 = [Math.cos(th1) * rr, Math.sin(th1) * rr];
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + 0.3 * m, rot = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
    const mx = (p0[0] + p1[0]) / 2, mz = (p0[1] + p1[1]) / 2, b = at(mx, mz) - 0.2 * m;
    box(c.solids, mx, mz, len, 1.1 * m, b, (1.1 + r() * 0.4) * m, rot, { mat: MAT.sandstone, v: 0.3 + 0.3 * r(), size: 3 * m, base: b });
  }

  {
    const th = fa + Math.PI / 2 * (r() < 0.5 ? 1 : -1), d0 = F + 18 * m;
    for (let j = 0; j < 4; j++) {
      const d = d0 + j * 11 * m, x = Math.cos(th) * d, z = Math.sin(th) * d, rot = th + Math.PI / 2, w = (40 - j * 4) * m, b = at(x, z) - 0.4 * m;
      const hh = (4 - j) * 0.9 * m;
      box(c.solids, x, z, w, 10 * m, b, hh, rot, { mat: MAT.sandstone, v: 0.4, size: 6 * m, base: b }, { mat: MAT.earth, v: 0.3, size: 6 * m, base: b });
      for (let row = 0; row < 4; row++) for (let u = -w / 2 + 1 * m; u < w / 2 - 0.5 * m; u += 1.2 * m) {
        const q = place(x, z, rot, u, (row - 1.5) * 2.2 * m);
        ball(c.solids, q[0], b + hh + 0.3 * m, q[1], 0.45 * m, 0.4 * m, { mat: MAT.leaf, v: 0.5 + 0.3 * r(), size: 1 * m, base: b });
      }
    }
  }

  {
    const th = fa - Math.PI / 2 * 0.9, d = F + 45 * m, cx = Math.cos(th) * d, cz = Math.sin(th) * d;
    for (let k = 0; k < 11; k++) {
      const a = (k / 11) * Math.PI * 2, x = cx + Math.cos(a) * 11 * m, z = cz + Math.sin(a) * 11 * m, s = (1.3 + r() * 0.8) * m, h = (6 + r() * 9) * m;
      const foot = Array.from({ length: 6 }, (_, i): V2 => { const aa = (i / 6) * Math.PI * 2, j = s * (0.8 + 0.4 * r()); return [Math.cos(aa) * j * 1.3, Math.sin(aa) * j]; });
      const b = at(x, z) - 0.4 * m;
      shard(c.solids, x, z, foot, b, foot.map(() => b + h * (0.85 + 0.1 * r())), b + h * 1.02, { mat: MAT.sandstone, v: 0.5 + 0.3 * r(), size: h, base: b }, 0.85, [0, 0]);
    }
  }
}

function superdVillage(c: Ctx) {
  const { r, m } = c, F = 46 * m, fa = faceToRoad(c);
  const fenceAt = (th: number) => F * wallRing(c.shape, th);
  const gap = (th: number) => Math.abs(((th - fa + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI);
  const at = (x: number, z: number) => c.ground.at(c.cx + x, c.cz + z);
  const inside = (x: number, z: number, pad: number) => Math.hypot(x, z) < fenceAt(Math.atan2(z, x)) - pad;
  // the trodden earth inside the fence
  for (let k = 0; k < 6; k++) {
    const th = r() * Math.PI * 2, d = Math.sqrt(r()) * F * 0.55;
    blob(c, Math.cos(th) * d, Math.sin(th) * d, (20 + r() * 12) * m, MAT.earth);
  }

  const n = Math.round((2 * Math.PI * F) / (0.5 * m));
  for (let k = 0; k < n; k++) {
    const th = (k / n) * 2 * Math.PI;
    if (gap(th) * F < 2.6 * m) continue;
    const rad = fenceAt(th), x = Math.cos(th) * rad, z = Math.sin(th) * rad;
    const b = at(x, z) - 0.3 * m, h = (1.9 + r() * 0.35) * m, part: Part = { mat: MAT.wood, v: 0.3 + r() * 0.4, size: 2 * m, base: b };
    cylinder(c.solids, x, z, 0.24 * m, b, h, part, 6);
    cone(c.solids, x, z, 0.24 * m, b + h, b + h + 0.35 * m, part, 6, 0);
  }
  c.occ.line([[Math.cos(fa) * F, Math.sin(fa) * F], [0, 0]], 3 * m);

  const fth = fa + Math.PI + (r() - 0.5) * 0.4, fd = F * 0.5, fw = 26 * m, fdp = 15 * m, frot = fth + Math.PI / 2;
  const fx = Math.cos(fth) * fd, fz = Math.sin(fth) * fd;
  c.occ.mark(fx, fz, fw + 3 * m, fdp + 3 * m, frot);
  patch(c, fx, fz, fw + 1.5 * m, fdp + 1.5 * m, frot, MAT.earth, 0.2);
  for (let row = 0; row < 8; row++) {
    const v = ((row + 0.5) / 8 - 0.5) * fdp, kind = row % 4;
    for (let u = -fw / 2 + 0.5 * m; u < fw / 2; u += (0.8 + r() * 0.2) * m) {
      const q = place(fx, fz, frot, u, v), b = at(q[0], q[1]);
      if (kind === 1) {   // a taller crop on stalks
        cylinder(c.solids, q[0], q[1], 0.05 * m, b, 1.0 * m, { mat: MAT.leaf, v: 0.35, size: 1 * m, base: b }, 4);
        ball(c.solids, q[0], b + 1.05 * m, q[1], 0.22 * m, 0.3 * m, { mat: MAT.foliage, v: 0.7 + 0.3 * r(), size: 1 * m, base: b });
      } else ball(c.solids, q[0], b + 0.2 * m, q[1], (0.32 + r() * 0.12) * m, (0.26 + r() * 0.08) * m, { mat: kind === 3 ? MAT.leaf : MAT.foliage, v: kind ? 0.9 : 0.5 + 0.3 * r(), size: 1 * m, base: b });
    }
  }

  const rot = fa + Math.PI / 2, ca = Math.cos(rot), sa = Math.sin(rot);
  for (let row = -3; row <= 3; row++) for (let col = -5; col <= 5; col++) {
    const w = (7.5 + r() * 2.5) * m, d = (5.5 + r() * 1.5) * m;
    const u = col * 10.5 * m + (r() - 0.5) * 1.5 * m, v = row * 12 * m + (r() - 0.5) * 1 * m;
    const x = u * ca - v * sa, z = u * sa + v * ca;
    if (!inside(x, z, Math.max(w, d) / 2 + 3 * m) || !c.occ.free(x, z, w + 1.5 * m, d + 1.5 * m, rot)) continue;
    if (r() < 0.12) continue;   // a gap here and there
    c.occ.mark(x, z, w + 1.5 * m, d + 1.5 * m, rot);

    house(c, x, z, w, d, rot, { storeys: 1, wall: MAT.logs, v: 0.6 + r() * 0.35, roof: r() < 0.65 ? MAT.thatch : MAT.wood, pitch: 0.85 + r() * 0.2, chimney: r() < 0.3 });
  }
  // the forest round the village: tall conifers and broadleaf trees, close beyond the fence
  for (let k = 0; k < 2600; k++) {
    const th = r() * Math.PI * 2, d = fenceAt(th) + (6 + Math.sqrt(r()) * 95) * m, x = Math.cos(th) * d, z = Math.sin(th) * d;
    if (gap(th) * d < 6 * m && d < F + 40 * m) continue;   // the way in through the trees
    if (!c.occ.free(x, z, 5 * m, 5 * m, 0, 0.3 * m)) continue;
    c.occ.mark(x, z, 5 * m, 5 * m, 0);
    if (r() < 0.55) snowConifer(c, x, z, (2.6 + r() * 1.2) * m, (10 + r() * 6) * m);
    else tree(c, x, z, (3 + r() * 1.6) * m, (8 + r() * 4) * m);
  }
}

function estate(c: Ctx) {
  const { t, r, m } = c, look = t.look, rot = faceToRoad(c) + Math.PI / 2;   // the front towards the road
  const L = (u: number, o: number) => place(0, 0, rot, u, o);   // u along the front, o towards the road
  const base = baseUnder(c, 0, 0, 40 * m, 20 * m, rot);
  if (look === 'greyrat') {
    const W = 44 * m, D = 14 * m, h = 9.6 * m, size = 50 * m, wall: Part = { mat: MAT.plaster, v: 0.92, size, base }, roof: Part = { mat: MAT.jade, v: 0.4, size, base };
    const GW = 96 * m, GD = 80 * m, go = 12 * m;   // the garden inside its wall, more of it before the house
    c.occ.mark(0, 0, GW + 4 * m, GD + 4 * m, rot);
    const gq = L(0, go - 6 * m);
    patch(c, gq[0], gq[1], GW, GD, rot, MAT.grass, 0.55);
    box(c.solids, 0, 0, W, D, base, h, rot, wall, wall);
    hipRoof(c.solids, 0, 0, W + 1 * m, D + 1 * m, base + h, base + h + 6.5 * m, rot, roof, 0.7 * m);
    // the arched dormer over the middle of the front
    const dq = L(0, D / 2 - 1.5 * m);
    box(c.solids, dq[0], dq[1], 7 * m, 4 * m, base + h - 0.2 * m, 4.2 * m, rot, wall);
    gableRoof(c.solids, dq[0], dq[1], 7.4 * m, 4.4 * m, base + h + 4 * m, base + h + 6 * m, rot, roof, wall, 0.3 * m, base);
    // the towers at the ends: octagonal, a storey taller, under bell domes with a finial
    for (const e of [-1, 1]) {
      const q = L(e * (W / 2 + 1 * m), 1.5 * m);
      cylinder(c.solids, q[0], q[1], 4.6 * m, base, h + 3 * m, wall, 8);
      cylinder(c.solids, q[0], q[1], 5.0 * m, base + h + 2.6 * m, 0.6 * m, wall, 8);
      onionDome(c, q[0], q[1], base + h + 3.2 * m, 4.4 * m, roof);
    }
    // the veranda: arches of white columns under a teal roof all along the front's ground floor
    const vo = D / 2 + 2.4 * m;
    for (let u = -W / 2 + 1 * m; u <= W / 2 - 1 * m; u += 3.6 * m) {
      const q = L(u, vo + 1.8 * m);
      cylinder(c.solids, q[0], q[1], 0.32 * m, base, 3.8 * m, { mat: MAT.marble, v: 0.6, size, base }, 8);
    }
    const vq = L(0, vo);
    box(c.solids, vq[0], vq[1], W, 4.8 * m, base + 3.8 * m, 0.5 * m, rot, wall);
    const vr = L(0, vo + 0.4 * m);
    gableRoof(c.solids, vr[0], vr[1], W + 0.6 * m, 5.4 * m, base + 4.3 * m, base + 5.6 * m, rot, roof, null, 0.3 * m);
    for (const e of [-0.32, 0.18]) { const q = L(e * W, -2 * m); box(c.solids, q[0], q[1], 1.1 * m, 1.1 * m, base + h, 9 * m, rot, { mat: MAT.stone, v: 0.6, size, base }); }   // chimneys
    // the garden: its low stone wall with a gate to the road, the paved path to the door, big trees, the doghouse
    for (const [ax, az, len, turn] of [[0, -GD / 2, GW, 0], [-GW / 2, 0, GD, 1], [GW / 2, 0, GD, 1]] as const) {
      const q = L(ax, az + go - 6 * m), fr = rot + (turn ? Math.PI / 2 : 0), b = baseUnder(c, q[0], q[1], len, 0.8 * m, fr);
      box(c.solids, q[0], q[1], len, 0.8 * m, b, 1.6 * m, fr, { mat: MAT.stone, v: 0.4, size: 10 * m, base: b });
    }
    for (const e of [-1, 1]) {
      const q = L(e * (GW / 4 + 4 * m), GD / 2 + go - 6 * m), b = baseUnder(c, q[0], q[1], GW / 2 - 8 * m, 0.8 * m, rot);
      box(c.solids, q[0], q[1], GW / 2 - 8 * m, 0.8 * m, b, 1.6 * m, rot, { mat: MAT.stone, v: 0.4, size: 10 * m, base: b });
      const pq = L(e * 4 * m, GD / 2 + go - 6 * m);
      box(c.solids, pq[0], pq[1], 1.2 * m, 1.2 * m, b, 2.4 * m, rot, { mat: MAT.stone, v: 0.5, size: 10 * m, base: b });
    }
    const pq = L(0, (GD / 2 + go - 6 * m + vo) / 2);
    patch(c, pq[0], pq[1], 5 * m, GD / 2 + go - 6 * m - vo, rot, MAT.cobble, 0.5);
    for (let k = 0; k < 14; k++) {
      const side = k % 2 ? -1 : 1, u = side * (W / 2 + 10 * m + r() * 14 * m), o = (r() - 0.4) * GD * 0.8, q = L(u, o);
      if (Math.abs(u) > GW / 2 - 4 * m) continue;
      if (r() < 0.4) snowConifer(c, q[0], q[1], (2.8 + r()) * m, (12 + r() * 5) * m); else tree(c, q[0], q[1], (4 + r() * 1.5) * m, (9 + r() * 3) * m);
    }
    const kq = L(W / 2 + 9 * m, vo + 6 * m), kb = baseUnder(c, kq[0], kq[1], 2.4 * m, 2 * m, rot);
    box(c.solids, kq[0], kq[1], 1.8 * m, 1.6 * m, kb, 1.3 * m, rot, { mat: MAT.wood, v: 0.5, size: 3 * m, base: kb });
    gableRoof(c.solids, kq[0], kq[1], 1.8 * m, 1.6 * m, kb + 1.3 * m, kb + 2.1 * m, rot + Math.PI / 2, { mat: MAT.roof, v: 0.5, size: 3 * m, base: kb }, { mat: MAT.wood, v: 0.5, size: 3 * m, base: kb }, 0.15 * m, kb);
    return;
  }
  if (look === 'orsted') {
    const W = 38 * m, D = 22 * m, h = 3 * 3.6 * m, size = 50 * m, wall: Part = { mat: MAT.plaster, v: 0.85, size, base }, roof: Part = { mat: MAT.roof, v: 0.3, size, base };
    const YW = 74 * m, YD = 60 * m;
    c.occ.mark(0, 0, YW + 4 * m, YD + 4 * m, rot);
    patch(c, 0, 0, YW, YD, rot, MAT.earth, 0.55);
    box(c.solids, 0, 0, W, D, base, h, rot, wall, wall);
    hipRoof(c.solids, 0, 0, W + 1 * m, D + 1 * m, base + h, base + h + 8 * m, rot, roof, 0.8 * m);
    for (const e of [-1, 1]) {   // a wing at each end, forward
      const q = L(e * (W / 2 - 5 * m), D / 2 + 5 * m);
      box(c.solids, q[0], q[1], 10 * m, 10 * m, base, h - 3.6 * m, rot, wall, wall);
      hipRoof(c.solids, q[0], q[1], 11 * m, 11 * m, base + h - 3.6 * m, base + h + 1.6 * m, rot, roof, 0.6 * m);
    }
    const pq = L(0, D / 2 + 2.5 * m);   // the porch over the door
    box(c.solids, pq[0], pq[1], 7 * m, 5 * m, base, 4.6 * m, rot, wall);
    gableRoof(c.solids, pq[0], pq[1], 7.4 * m, 5.4 * m, base + 4.6 * m, base + 6.6 * m, rot + Math.PI / 2, roof, wall, 0.3 * m, base);
    for (const e of [-0.3, 0.3]) { const q = L(e * W, -3 * m); box(c.solids, q[0], q[1], 1.2 * m, 1.2 * m, base + h, 10 * m, rot, { mat: MAT.stone, v: 0.5, size, base }); }
    // the fence: a stone footing and dark iron railings round the yard, the gate open towards the road
    const np = Math.round((2 * (YW + YD)) / (2.4 * m));
    for (const [ax, az, len, turn] of [[0, -YD / 2, YW, 0], [-YW / 2, 0, YD, 1], [YW / 2, 0, YD, 1], [-YW / 4 - 3 * m, YD / 2, YW / 2 - 6 * m, 0], [YW / 4 + 3 * m, YD / 2, YW / 2 - 6 * m, 0]] as const) {
      const q = L(ax, az), fr = rot + (turn ? Math.PI / 2 : 0), b = baseUnder(c, q[0], q[1], len, 0.6 * m, fr);
      box(c.solids, q[0], q[1], len, 0.6 * m, b, 0.6 * m, fr, { mat: MAT.stone, v: 0.5, size: 8 * m, base: b });
      box(c.solids, q[0], q[1], len, 0.12 * m, b + 1.9 * m, 0.12 * m, fr, { mat: MAT.dark, v: 0.3, size: 8 * m, base: b });
      for (let u = -len / 2; u <= len / 2; u += 0.6 * m) { const e = place(q[0], q[1], fr, u, 0); box(c.solids, e[0], e[1], 0.07 * m, 0.07 * m, b + 0.6 * m, 1.5 * m, fr, { mat: MAT.dark, v: 0.3, size: 8 * m, base: b }); }
    }
    void np;
    for (let k = 0; k < 6; k++) { const q = L((k % 2 ? -1 : 1) * (W / 2 + 8 * m + r() * 6 * m), (r() - 0.5) * YD * 0.7); tree(c, q[0], q[1], (3 + r() * 1.2) * m, (7 + r() * 2.5) * m); }
    return;
  }
  // latria
  const W = 64 * m, D = 18 * m, h = 3 * 3.8 * m, size = 70 * m, wall: Part = { mat: MAT.plaster, v: 0.95, size, base }, roof: Part = { mat: MAT.teal, v: 0.55, size, base };
  const GW = 120 * m, GD = 96 * m;
  c.occ.mark(0, 0, GW + 4 * m, GD + 4 * m, rot);
  patch(c, 0, 0, GW, GD, rot, MAT.grass, 0.5);
  const mq = L(0, -10 * m);
  box(c.solids, mq[0], mq[1], W, D, base, h, rot, wall, wall);
  hipRoof(c.solids, mq[0], mq[1], W + 1 * m, D + 1 * m, base + h, base + h + 7.5 * m, rot, roof, 0.9 * m);
  const cq = L(0, -10 * m + D / 2 + 2 * m);   // the middle's raised front
  box(c.solids, cq[0], cq[1], 16 * m, 6 * m, base, h + 3.8 * m, rot, wall, wall);
  hipRoof(c.solids, cq[0], cq[1], 17 * m, 7 * m, base + h + 3.8 * m, base + h + 9 * m, rot, roof, 0.6 * m);
  for (const e of [-1, 1]) {   // the wings forward round the forecourt
    const q = L(e * (W / 2 - 8 * m), 16 * m);
    box(c.solids, q[0], q[1], 16 * m, 34 * m, base, h - 3.8 * m, rot, wall, wall);
    hipRoof(c.solids, q[0], q[1], 34 * m, 16 * m, base + h - 3.8 * m, base + h + 3 * m, rot + Math.PI / 2, roof, 0.8 * m);
  }
  const fq = L(0, 18 * m);
  patch(c, fq[0], fq[1], W - 34 * m, 30 * m, rot, MAT.cobble, 0.75);
  fountainSquare(c, fq[0], fq[1], rot);
  for (let k = 0; k < 6; k++) {   // clipped hedges in the garden behind
    const q = L((k % 3 - 1) * 30 * m, -38 * m - Math.floor(k / 3) * 8 * m), b = baseUnder(c, q[0], q[1], 24 * m, 1.6 * m, rot);
    box(c.solids, q[0], q[1], 24 * m, 1.6 * m, b, 1.4 * m, rot, { mat: MAT.leaf, v: 0.4 + 0.1 * k, size: 20 * m, base: b }, { mat: MAT.leaf, v: 0.5, size: 20 * m, base: b });
  }
  for (let k = 0; k < 16; k++) { const q = L((r() - 0.5) * GW * 0.9, (r() < 0.5 ? -1 : 1) * (GD * 0.32 + r() * GD * 0.14)); tree(c, q[0], q[1], (3.2 + r() * 1.4) * m, (8 + r() * 3) * m); }
  for (const [ax, az, len, turn] of [[0, -GD / 2, GW, 0], [-GW / 2, 0, GD, 1], [GW / 2, 0, GD, 1], [-GW / 4 - 5 * m, GD / 2, GW / 2 - 10 * m, 0], [GW / 4 + 5 * m, GD / 2, GW / 2 - 10 * m, 0]] as const) {
    const q = L(ax, az), fr = rot + (turn ? Math.PI / 2 : 0), b = baseUnder(c, q[0], q[1], len, 0.9 * m, fr);
    box(c.solids, q[0], q[1], len, 0.9 * m, b, 2.6 * m, fr, { mat: MAT.marble, v: 0.6, size: 12 * m, base: b }, { mat: MAT.teal, v: 0.55, size: 12 * m, base: b });
  }
}

function ruinedVillage(c: Ctx) {
  const { t, r, m } = c, R = t.radius, rot = c.shape.fieldAngle;
  c.leafy = true;
  const L = (u: number, o: number): V2 => place(0, 0, rot, u, o);
  // the yellow tower in the middle, bare
  const tb = baseUnder(c, 0, 0, 14 * m, 14 * m, 0);
  cylinder(c.solids, 0, 0, 6 * m, tb, 26 * m, { mat: MAT.gold, v: 0.7, size: 30 * m, base: tb }, 20);
  cylinder(c.solids, 0, 0, 6.3 * m, tb + 26 * m, 0.6 * m, { mat: MAT.gold, v: 0.5, size: 30 * m, base: tb }, 20);
  c.occ.disc(0, 0, 11 * m);
  // the streets: a grid of lanes gone to weeds
  const S = 34 * m, n = Math.floor((R * 0.8) / S);
  for (let i = -n; i <= n; i++) {
    for (const along of [0, 1]) {
      const a = along ? L(i * S, -n * S) : L(-n * S, i * S), b = along ? L(i * S, n * S) : L(n * S, i * S);
      c.occ.line([a, b], 3 * m);
      // the weeds over it (no paving shows): clumps of bushes along it, more than half of its length
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let u = 0; u < len; u += (2.5 + r() * 3) * m) {
        if (r() < 0.3) continue;
        const e: V2 = [a[0] + ((b[0] - a[0]) * u) / len + (r() - 0.5) * 2.4 * m, a[1] + ((b[1] - a[1]) * u) / len + (r() - 0.5) * 2.4 * m];
        bushes(c, e[0], e[1], (1.0 + r() * 0.9) * m);
      }
    }
  }
  // the houses, ruined
  for (let k = 0; k < 2400; k++) {
    const u = (r() - 0.5) * 2 * n * S, o = (r() - 0.5) * 2 * n * S, q = L(u, o), w = (6.5 + r() * 4) * m, d = (8 + r() * 3) * m, hr = rot + (r() < 0.5 ? 0 : Math.PI / 2);
    if (Math.hypot(q[0], q[1]) > R * 0.85 || !c.occ.free(q[0], q[1], w, d, hr, 1.2 * m)) continue;
    c.occ.mark(q[0], q[1], w, d, hr, 1.2 * m);

    // no whole roof anywhere
    const kind = r(), base = baseUnder(c, q[0], q[1], w, d, hr), v = 0.15 + 0.35 * r(), wall: Part = { mat: MAT.stone, v, size: Math.max(w, d), base };
    const ivy = (n: number, hh: number) => {   // vines up the walls
      for (let i = 0; i < n; i++) {
        const side = Math.floor(r() * 4), u = (r() - 0.5) * 0.8, along = side < 2, e = along ? place(q[0], q[1], hr, u * w, (side ? 1 : -1) * (d / 2 + 0.35 * m)) : place(q[0], q[1], hr, (side === 2 ? 1 : -1) * (w / 2 + 0.35 * m), u * d);
        box(c.solids, e[0], e[1], along ? (2 + r() * 3) * m : 0.3 * m, along ? 0.3 * m : (2 + r() * 3) * m, base, hh * (0.5 + 0.6 * r()), hr, { mat: MAT.leaf, v: r(), size: 8 * m, base });
      }
    };
    if (kind < 0.2) {   // its roof fallen in: the walls whole to the eaves, a piece of roof of dark weathered planks left at one end, vines over it
      const eave = base + (3 + Math.floor(r() * 1.6) * 3) * m + 0.4 * m, lw = w * (0.3 + 0.25 * r());
      box(c.solids, q[0], q[1], w, d, base, eave - base, hr, wall);
      const end = place(q[0], q[1], hr, (w - lw) / 2 * (r() < 0.5 ? -1 : 1), 0);
      gableRoof(c.solids, end[0], end[1], lw, d, eave, eave + d * 0.35, hr, { mat: MAT.wood, v: 0.1 + 0.15 * r(), size: Math.max(w, d), base }, wall, 0.3 * m, base);
      ivy(3, eave - base);
      if (r() < 0.6) tree(c, q[0] + (r() - 0.5) * w * 0.3, q[1] + (r() - 0.5) * d * 0.3, (3.2 + r() * 1.5) * m, (9 + r() * 5) * m);
    } else if (kind < 0.75) {   // roofless: the walls broken down to uneven heights, a great tree rising through it
      const hh = (2.5 + r() * 3.5) * m;
      for (const [ax, az, len, alongX] of [[0, -d / 2, w, 1], [0, d / 2, w, 1], [-w / 2, 0, d, 0], [w / 2, 0, d, 0]] as const) {
        for (let i = 0; i < 3; i++) {
          if (r() < 0.25) continue;
          const uu = ((i + 0.5) / 3 - 0.5) * len, e = alongX ? place(q[0], q[1], hr, ax + uu, az) : place(q[0], q[1], hr, ax, az + uu);
          box(c.solids, e[0], e[1], alongX ? len / 3 + 0.1 * m : 0.6 * m, alongX ? 0.6 * m : len / 3 + 0.1 * m, base, hh * (0.4 + 0.6 * r()), hr, wall);
        }
      }
      ivy(2, hh);
      if (r() < 0.9) tree(c, q[0], q[1], (3.5 + r() * 1.8) * m, (10 + r() * 5) * m);
    } else {   // a great green mound: the house under vines
      ball(c.solids, q[0], base + 2.4 * m, q[1], Math.max(w, d) * 0.62, 4 * m, { mat: MAT.leaf, v: r(), size: 10 * m, base }, 1);
    }
  }
  // the thickets where the fields were, and the forest closing in round it all
  for (let k = 0; k < 3200; k++) {
    const th = r() * Math.PI * 2, d = R * (0.4 + Math.sqrt(r()) * 1.9), x = Math.cos(th) * d, z = Math.sin(th) * d;
    if (!c.occ.free(x, z, 5 * m, 5 * m, 0, 0.3 * m) || c.roads.some(sg => segDist([x, z], sg.a, sg.b) < 5 * m)) continue;
    c.occ.mark(x, z, 5 * m, 5 * m, 0);
    if (d < R * 1.05 && r() < 0.6) bushes(c, x, z, (1.2 + r()) * m);
    else if (r() < 0.25) snowConifer(c, x, z, (2.6 + r()) * m, (10 + r() * 5) * m);
    else tree(c, x, z, (3.2 + r() * 1.8) * m, (8 + r() * 5) * m);
  }
}

// --- Farming village (Buena) ------------------------------------------------------------------------------------

function farmVillage(c: Ctx) {
  const { t, r, m } = c, R = t.radius;

  const bh = t.look === 'biheiril';

  // the fields (the director's call: Buena the look parent for the farmland, layout and feel), closer together; the
  // houses as the novel tells them (aluceHouse); 'all surrounded by a rather low fence. There were no fortified

  const aluce = t.look === 'aluce';

  // @04:01: plaster or timber walls under hipped roofs of dark grey tiles, eastHouse) as small farmsteads, the dense
  // forest close along one side (planted by the kit)
  const kd = t.look === 'king-dragon';
  c.leafy = true;
  const placed: V2[] = [], homes: V2[] = [];
  const clear = (x: number, z: number, d: number) => placed.every(p => Math.hypot(p[0] - x, p[1] - z) >= d);

  // the spot whether it is wood: the cover's forest is a count over 3 x 3 samples, wider than a hamlet, which blocked
  // every farmstead beside a forest edge (Buena, Angie's village, Marson Village); Aluce keeps its cover check
  const plain = !bh && !aluce && !kd, byMat = !aluce;
  const open = (x: number, z: number) => {
    const cv = c.ground.cover(c.cx + x, c.cz + z);
    const wood = byMat ? c.ground.material(c.cx + x, c.cz + z) === TMAT.forest : cv[0] >= 0.1;
    return !wood && cv[1] < (t.look === 'aluce' ? 0.7 : 0.3) && cv[3] < 0.1;
  };
  for (const lm of t.landmarks) {
    if (!lm.at) continue;
    const [x, z] = lm.at;
    if (lm.kind === 'knight-house') { const gate = knightHouse(c, x, z); placed.push([x, z]); homes.push(gate); }
    if (lm.kind === 'lone-tree-hill') { loneTreeHill(c, x, z); placed.push([x, z]); }
    if (lm.kind === 'field-tree') { fieldTree(c, x, z); placed.push([x, z]); }
    if (lm.kind === 'watchtower') watchtower(c, x, z);
    if (lm.kind === 'shrine-hill') { shrineHill(c, x, z); placed.push([x, z]); }
  }
  // the road through the village keeps clear
  for (const s of c.roads) c.occ.line([s.a, s.b], 5 * m);
  const want = bh ? 16 : aluce ? 34 : kd ? 14 : 31;
  let n = 0;
  // most farmsteads stand near the road, the rest out among the fields
  const nearRoad = c.roads.filter(s => segDist([0, 0], s.a, s.b) < R);
  for (let k = 0; k < (aluce ? 12000 : 4000) && n < want; k++) {
    let x: number, z: number, rot: number;
    if (nearRoad.length && r() < 0.55) {
      const s = nearRoad[Math.floor(r() * nearRoad.length)], u = r();
      const px = s.a[0] + (s.b[0] - s.a[0]) * u, pz = s.a[1] + (s.b[1] - s.a[1]) * u;
      const dir = Math.atan2(s.b[1] - s.a[1], s.b[0] - s.a[0]), side = r() < 0.5 ? -1 : 1, off = (22 + r() * 30) * m;
      x = px - Math.sin(dir) * off * side; z = pz + Math.cos(dir) * off * side;
      rot = dir + (r() - 0.5) * 0.3 + (side < 0 ? Math.PI : 0);
    } else {
      const th = r() * Math.PI * 2, rad = R * Math.pow(r(), 0.7);
      x = Math.cos(th) * rad; z = Math.sin(th) * rad;
      rot = c.shape.fieldAngle + Math.floor(r() * 4) * (Math.PI / 2) + (r() - 0.5) * 0.25;
    }
    if (Math.hypot(x, z) > R * (aluce ? 0.86 : 1) || !clear(x, z, bh || kd ? 58 * m : aluce ? 40 * m : 95 * m) || !open(x, z)) continue;
    if (!c.occ.free(x, z, aluce ? 30 * m : 46 * m, aluce ? 26 * m : 38 * m, rot)) continue;
    if (bh || kd) woodFarmstead(c, x, z, rot, kd); else if (aluce) aluceStead(c, x, z, rot); else farmstead(c, x, z, rot);
    placed.push([x, z]);
    homes.push([x, z]);
    n++;
  }
  // lanes: each farmstead (and Paul's house) to the road, or to its nearest neighbour when that is much nearer,
  // in two legs along the fields' lines
  const u: V2 = [Math.cos(c.shape.fieldAngle), Math.sin(c.shape.fieldAngle)];
  for (const [i, p] of homes.entries()) {
    let best: V2 | null = null, bd = Infinity;
    for (const sg of c.roads) {
      const q = segPoint(p, sg.a, sg.b), d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d < bd) { bd = d; best = q; }
    }
    for (const [j, q] of homes.entries()) {
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (j !== i && d * 2.5 < bd) { bd = d; best = q; }
    }
    if (!best || bd > R * 0.8) continue;
    const t = (best[0] - p[0]) * u[0] + (best[1] - p[1]) * u[1], corner: V2 = [p[0] + u[0] * t, p[1] + u[1] * t];
    if (!plain) {
      lane(c, p, corner, 3.2 * m);
      lane(c, corner, best, 3.2 * m);
      continue;
    }

    // @17:15): from the farmstead towards the corner the fields' lines give, bending round to the road (a curve
    // through that corner pulled half way to the straight line), a gentle wiggle along it. The two legs' random
    // draws taken as before, so everything after keeps its numbers; c.lanes gets two chords through the curve's middle
    const w = 3.2 * m, l1 = Math.hypot(corner[0] - p[0], corner[1] - p[1]), l2 = Math.hypot(best[0] - corner[0], best[1] - corner[1]);
    const v1 = l1 >= w ? r() : 0.5, v2 = l2 >= w ? r() : v1;
    const ctl: V2 = [(corner[0] + (p[0] + best[0]) / 2) / 2, (corner[1] + (p[1] + best[1]) / 2) / 2];
    const len = l1 + l2, np = Math.max(2, Math.ceil(len / (8 * m))), ph = (i * 2.399) % (Math.PI * 2), pts: V2[] = [];
    for (let k = 0; k <= np; k++) {
      const q = k / np, a = (1 - q) * (1 - q), b = 2 * q * (1 - q), e = q * q;
      const tx = 2 * (1 - q) * (ctl[0] - p[0]) + 2 * q * (best[0] - ctl[0]), tz = 2 * (1 - q) * (ctl[1] - p[1]) + 2 * q * (best[1] - ctl[1]), tl = Math.hypot(tx, tz) || 1;
      const wig = 2.5 * m * Math.sin((Math.PI * 2 * q * len) / (70 * m) + ph) * Math.sin(Math.PI * q);
      pts.push([a * p[0] + b * ctl[0] + e * best[0] - (tz / tl) * wig, a * p[1] + b * ctl[1] + e * best[1] + (tx / tl) * wig]);
    }
    const mid = Math.floor(np / 2);
    if (len < w) continue;
    laneAlong(c, pts.slice(0, mid + 1), w, v1);
    laneAlong(c, pts.slice(mid), w, v2);
    c.lanes.push(p[0], p[1], pts[mid][0], pts[mid][1], pts[mid][0], pts[mid][1], best[0], best[1]);
  }

  // narrow dark trees by most farmhouses, rows along stretches of the lanes; their own random numbers, so everything
  // laid before them stays where it was
  if (t.cypresses && !bh && !kd && !aluce) {
    const cr = rng(seedOf(t.id + '/cypress'));
    const plant = (x: number, z: number) => {
      if (Math.hypot(x, z) > R * 1.2 || !open(x, z) || !c.occ.free(x, z, 3 * m, 3 * m, 0)) return;
      cypress(c, x, z, (1.1 + cr() * 0.6) * m, (9 + cr() * 6) * m);
    };

    for (const p of homes) {
      if (cr() > 0.8) continue;
      const th = cr() * Math.PI * 2, d = (26 + cr() * 12) * m, cx = p[0] + Math.cos(th) * d, cz = p[1] + Math.sin(th) * d;
      for (let k = 3 + Math.floor(cr() * 4); k > 0; k--) plant(cx + (cr() - 0.5) * 16 * m, cz + (cr() - 0.5) * 16 * m);
    }

    for (let i = 0; i + 3 < c.lanes.length; i += 4) {
      if (cr() > 0.6 && i >= 8) continue;
      const ax = c.lanes[i], az = c.lanes[i + 1], dx = c.lanes[i + 2] - ax, dz = c.lanes[i + 3] - az, l = Math.hypot(dx, dz);
      const side = cr() < 0.5 ? -1 : 1, nx = (-dz / l) * 6 * m * side, nz = (dx / l) * 6 * m * side;
      for (let s = (4 + cr() * 6) * m; s < l - 4 * m; s += (7 + cr() * 3) * m) if (cr() < 0.85) plant(ax + (dx * s) / l + nx, az + (dz * s) / l + nz);
    }
  }
  if (aluce) {
    // the rather low fence round the town: posts and two rails, about a metre high, of bone (no timber grows on the
    // plain: our judgment), a gap where each road comes in
    const ar = rng(seedOf(t.id + '/fence')), FR = (th: number) => R * 0.95 * wallRing(c.shape, th), np = Math.round((2 * Math.PI * R) / (3 * m));
    const gates = ringGates(c, FR, 2, 4);
    for (let i = 0; i < np; i++) {
      const a0 = (i / np) * Math.PI * 2, a1 = ((i + 1) / np) * Math.PI * 2;
      if (gates.some(g => angGap(g, (a0 + a1) / 2) * R < 5 * m)) continue;
      const p0: V2 = [Math.cos(a0) * FR(a0), Math.sin(a0) * FR(a0)], p1: V2 = [Math.cos(a1) * FR(a1), Math.sin(a1) * FR(a1)];
      const b = c.ground.at(c.cx + p0[0], c.cz + p0[1]) - 0.2 * m, bone: Part = { mat: MAT.bone, v: 0.5 + ar() * 0.4, size: 4 * m, base: b };
      cylinder(c.solids, p0[0], p0[1], 0.14 * m, b, 1.2 * m, bone, 5);
      const mid: V2 = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2], rot = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]), len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      for (const y of [0.45, 0.95]) box(c.solids, mid[0], mid[1], len, 0.1 * m, b + y * m, 0.12 * m, rot, bone);
    }

    // thick enough for you to wrap your arms around', a drop in cross section): along the ways in, every 200 m or so
    for (const g of gates) for (let k = 1; k <= 4; k++) {
      const d = R + k * 200 * m, x = Math.cos(g) * d + Math.sin(g) * 9 * m, z = Math.sin(g) * d - Math.cos(g) * 9 * m, b = c.ground.at(c.cx + x, c.cz + z) - 0.2 * m;
      const part: Part = { mat: MAT.mudwall, v: 0.4 + ar() * 0.3, size: 2 * m, base: b };
      cylinder(c.solids, x, z, 0.32 * m, b, 1.5 * m, part, 8);
      const tip = place(x, z, g, 0.42 * m, 0);
      box(c.solids, tip[0], tip[1], 0.42 * m, 0.22 * m, b, 1.45 * m, g, part);
    }
  }
  if (bh || kd) {
    // the mercenaries' tents by the way in, where the road reaches the village
    const s0 = c.roads.slice().sort((a, b) => segDist([0, 0], a.a, a.b) - segDist([0, 0], b.a, b.b))[0];
    const tr = rng(seedOf(t.id + '/camp'));
    if (s0 && bh) {
      const far = Math.hypot(...s0.a) > Math.hypot(...s0.b) ? s0.a : s0.b, len = Math.hypot(far[0], far[1]), ux = far[0] / len, uz = far[1] / len;
      for (let k = 0, made = 0; k < 200 && made < 18; k++) {
        const d = R * (0.75 + tr() * 0.45), side = (tr() - 0.5) * 70 * m, x = ux * d - uz * side, z = uz * d + ux * side;
        if (segDist([x, z], s0.a, s0.b) < 6 * m || !c.occ.free(x, z, 7 * m, 7 * m, 0, 1 * m)) continue;
        c.occ.mark(x, z, 7 * m, 7 * m, 0, 1 * m);
        tent(c, x, z, (3.5 + tr() * 2.5) * m, tr() < 0.3);
        made++;
      }
    }
    // the forest close round the far side: a belt of conifers and broadleaf trees from the village's edge outwards
    const away = s0 ? Math.atan2(-(s0.a[1] + s0.b[1]), -(s0.a[0] + s0.b[0])) : Math.PI / 2;
    for (let k = 0; k < 2600; k++) {
      const th = away + (tr() - 0.5) * 3.4, rr = R * (0.85 + Math.pow(tr(), 0.8) * 1.5), x = Math.cos(th) * rr, z = Math.sin(th) * rr;
      if (!c.occ.free(x, z, 6 * m, 6 * m, 0, 0.5 * m) || c.roads.some(sg => segDist([x, z], sg.a, sg.b) < 7 * m)) continue;
      c.occ.mark(x, z, 6 * m, 6 * m, 0, 0.5 * m);
      if (bh && tr() < 0.55) snowConifer(c, x, z, (2.6 + tr()) * m, (10 + tr() * 6) * m);
      else tree(c, x, z, (3.4 + tr() * 1.6) * m, (8 + tr() * 4) * m);
    }
  }
}

function aluceStead(c: Ctx, x: number, z: number, rot: number) {
  const { r, m } = c;
  c.occ.mark(x, z, 28 * m, 24 * m, rot);
  const yard = place(x, z, rot, 2 * m, 2 * m);
  patch(c, yard[0], yard[1], 22 * m, 16 * m, rot, MAT.earth);
  const h = place(x, z, rot, -4 * m, -3 * m);
  aluceHouse(c, h[0], h[1], (6 + r() * 2.5) * m, (6 + r() * 2.5) * m, rot, 3 + (r() < 0.45 ? 1 : 0));
  if (r() < 0.35) { const h2 = place(x, z, rot, 6 * m, -4 * m); aluceHouse(c, h2[0], h2[1], (5 + r() * 2) * m, (5 + r() * 2) * m, rot + Math.PI / 2, 3); }
  const sq = place(x, z, rot, 7 * m, 6 * m), sb = baseUnder(c, sq[0], sq[1], 6 * m, 5 * m, rot), sv = r();
  box(c.solids, sq[0], sq[1], 6 * m, 5 * m, sb, 2.4 * m, rot, { mat: MAT.adobe, v: sv, size: 6 * m, base: sb });
  gableRoof(c.solids, sq[0], sq[1], 6 * m, 5 * m, sb + 2.4 * m, sb + 4.2 * m, rot, { mat: MAT.straw, v: sv, size: 6 * m, base: sb }, { mat: MAT.adobe, v: sv, size: 6 * m, base: sb }, 0.4 * m, sb);
  const g = place(x, z, rot, -3 * m, 9.5 * m);
  patch(c, g[0], g[1], 14 * m, 6 * m, rot, MAT.earth, 0.3);
  for (let i = 0; i < 4; i++) {
    const q = place(g[0], g[1], rot, 0, (i - 1.5) * 1.3 * m), b = baseUnder(c, q[0], q[1], 13 * m, 0.7 * m, rot);
    box(c.solids, q[0], q[1], 13 * m, 0.7 * m, b, 0.5 * m, rot, { mat: i % 2 ? MAT.foliage : MAT.leaf, v: 0.3 + 0.2 * i, size: 3 * m, base: b });
  }
  for (let k = Math.floor(r() * 3); k > 0; k--) {
    const q = place(x, z, rot, (6 + r() * 6) * m, (-6 + r() * 5) * m), hb = c.ground.at(c.cx + q[0], c.cz + q[1]) - 0.2 * m;
    cone(c.solids, q[0], q[1], 1.7 * m, hb, hb + 3.2 * m, { mat: MAT.straw, v: r(), size: 5 * m, base: hb }, 9, 0.1 * m);
  }
}

function aluceHouse(c: Ctx, x: number, z: number, w: number, d: number, rot: number, storeys: number) {
  const { r, m } = c, base = baseUnder(c, x, z, w, d, rot), v = r(), h = storeys * 3.1 * m, size = Math.max(w, h);

  const soil: Part = { mat: MAT.adobe, v, size, base }, rock: Part = { mat: MAT.desertrock, v: r(), size, base }, bone: Part = { mat: MAT.bone, v: 0.6 + 0.3 * r(), size, base };
  box(c.solids, x, z, w + 0.4 * m, d + 0.4 * m, base, 1.6 * m, rot, rock, rock);
  box(c.solids, x, z, w, d, base + 1.5 * m, h - 1.5 * m, rot, soil, soil);
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const q = place(x, z, rot, sx * (w / 2 + 0.05 * m), sz * (d / 2 + 0.05 * m));
    tube(c.solids, [q[0], base + 1.2 * m, q[1]], [q[0], base + h + 0.6 * m, q[1]], 0.26 * m, 0.18 * m, bone, 5);
  }
  for (const [ex, ez] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {   // a bone rail round the eaves
    const q = place(x, z, rot, ex * (w / 2 + 0.1 * m), ez * (d / 2 + 0.1 * m));
    box(c.solids, q[0], q[1], ex ? 0.2 * m : w + 0.3 * m, ez ? 0.2 * m : d + 0.3 * m, base + h - 0.3 * m, 0.3 * m, rot, bone);
  }
  const top = base + h + Math.min(w, d) * 0.55;
  pyramid(c.solids, x, z, w + 1.2 * m, d + 1.2 * m, base + h, top, rot, { mat: MAT.straw, v: 0.3 + 0.5 * r(), size, base }, 0.5 * m);
  // doorways: one on the ground storey, one high on a face of each storey above, each with a ledge
  for (let s = 0; s < storeys; s++) {
    const face = Math.floor(r() * 4), along = (r() - 0.5) * 0.4, ex = face < 2 ? (face ? -1 : 1) : 0, ez = face >= 2 ? (face === 2 ? 1 : -1) : 0;
    const half = ex ? w / 2 : d / 2, q = place(x, z, rot, ex ? ex * (half + 0.06 * m) : along * w, ez ? ez * (half + 0.06 * m) : along * d), y = base + 1.5 * m + s * 3.1 * m - (s ? 0 : 1.4 * m);
    const frot = rot + (ex ? Math.PI / 2 : 0);
    box(c.solids, q[0], q[1], 1.3 * m, 0.1 * m, y, 2.2 * m, frot, { mat: MAT.dark, v: 0.5, size, base });
    if (s > 0) { const l = place(x, z, rot, ex ? ex * (half + 0.55 * m) : along * w, ez ? ez * (half + 0.55 * m) : along * d); box(c.solids, l[0], l[1], 1.8 * m, 1.0 * m, y - 0.25 * m, 0.25 * m, frot, rock); }
  }
}

function shrineHill(c: Ctx, x: number, z: number) {
  const { r, m } = c, hr = rng(seedOf(c.t.id + '/shrine-hill')), Rh = 70 * m, H = 14 * m, b = c.ground.at(c.cx + x, c.cz + z) - 1 * m;
  c.occ.disc(x, z, Rh);
  mound(c.solids, x, z, Rh, b, H, { mat: MAT.grass, v: 0.5, size: H, base: b }, 22, 8);
  const hAt = (dx: number, dz: number) => { const k = Math.hypot(dx, dz) / Rh; return k >= 1 ? b : b + H * Math.pow(1 - k * k, 0.8); };   // mound's profile
  for (let i = 0; i < 900; i++) {   // the white flowers in drifts over the slopes
    const a = hr() * Math.PI * 2, k = Math.sqrt(hr()) * 0.95, fx = x + Math.cos(a) * k * Rh, fz = z + Math.sin(a) * k * Rh;
    if (hr() < 0.35 * (1 - Math.abs(Math.sin(a * 3 + 1)))) continue;
    ball(c.solids, fx, hAt(fx - x, fz - z) - 0.05 * m, fz, (0.35 + hr() * 0.4) * m, 0.25 * m, { mat: MAT.cloth, v: 0.9 + 0.1 * hr(), size: 1 * m, base: b });
  }
  const top = hAt(0, 0) - 0.6 * m, v = r(), part: Part = { mat: MAT.adobe, v, size: 10 * m, base: top };
  box(c.solids, x, z, 9 * m, 7 * m, top - 0.5 * m, 1.2 * m, 0, { mat: MAT.desertrock, v: 0.5, size: 10 * m, base: top });
  box(c.solids, x, z, 6 * m, 5 * m, top + 0.6 * m, 4.2 * m, 0, part);
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) tube(c.solids, [x + sx * 3.05 * m, top + 0.4 * m, z + sz * 2.55 * m], [x + sx * 3.05 * m, top + 5.3 * m, z + sz * 2.55 * m], 0.2 * m, 0.15 * m, { mat: MAT.bone, v: 0.8, size: 10 * m, base: top }, 5);
  gableRoof(c.solids, x, z, 6.8 * m, 5.8 * m, top + 4.8 * m, top + 7.2 * m, 0, { mat: MAT.straw, v: 0.6, size: 10 * m, base: top }, part, 0.3 * m, top);
}

function woodFarmstead(c: Ctx, x: number, z: number, rot: number, east = false) {
  const { r, m } = c;
  c.occ.mark(x, z, 44 * m, 36 * m, rot);
  const yard = place(x, z, rot, 4 * m, 3 * m);
  patch(c, yard[0], yard[1], 30 * m, 20 * m, rot, MAT.earth);
  const h = place(x, z, rot, -6 * m, -4 * m);

  if (east) eastHouse(c, h[0], h[1], (8 + r() * 3) * m, (9 + r() * 3) * m, rot);
  else house(c, h[0], h[1], (8 + r() * 3) * m, (10 + r() * 3) * m, rot, { storeys: r() < 0.5 ? 2 : 1, wall: r() < 0.4 ? MAT.logs : MAT.plank, v: 0.9 + 0.1 * r(), roof: MAT.plankroof, pitch: 0.65 + r() * 0.25, chimney: r() < 0.6 });
  const sq = place(x, z, rot, 10 * m, 5 * m), sb = baseUnder(c, sq[0], sq[1], 6 * m, 8 * m, rot), sv = r() * 0.8;
  if (east) {
    eastHouse(c, sq[0], sq[1], 6 * m, 7 * m, rot);
    for (let i = 0; i < 2; i++) {   // drying racks: two posts and a rail hung with bundles
      const q = place(x, z, rot, (2 + i * 5) * m, 8 * m), b = baseUnder(c, q[0], q[1], 4 * m, 0.5 * m, rot), w: Part = { mat: MAT.wood, v: 0.4, size: 4 * m, base: b };
      for (const e of [-1.8, 1.8]) { const pq = place(q[0], q[1], rot, e * m, 0); box(c.solids, pq[0], pq[1], 0.2 * m, 0.2 * m, b, 1.8 * m, rot, w); }
      box(c.solids, q[0], q[1], 3.8 * m, 0.15 * m, b + 1.7 * m, 0.15 * m, rot, w);
      for (let j = 0; j < 6; j++) { const bq = place(q[0], q[1], rot, (j - 2.5) * 0.6 * m, 0); box(c.solids, bq[0], bq[1], 0.3 * m, 0.3 * m, b + 1.0 * m, 0.7 * m, rot, { mat: MAT.foliage, v: 0.3 + 0.1 * j, size: 2 * m, base: b }); }
    }
  } else {
  box(c.solids, sq[0], sq[1], 6 * m, 8 * m, sb, 3.2 * m, rot, { mat: MAT.plank, v: sv, size: 8 * m, base: sb });
  gableRoof(c.solids, sq[0], sq[1], 6 * m, 8 * m, sb + 3.2 * m, sb + 5 * m, rot, { mat: MAT.plankroof, v: sv, size: 8 * m, base: sb }, { mat: MAT.plank, v: sv, size: 8 * m, base: sb }, 0.4 * m, sb);
  }
  // the vegetable plot: rows of three kinds behind the house
  const g = place(x, z, rot, -2 * m, 13 * m), gw = 22 * m, gd = 9 * m;
  patch(c, g[0], g[1], gw, gd, rot, MAT.earth, 0.3);
  for (let i = 0; i < 7; i++) {
    const q = place(g[0], g[1], rot, 0, (i - 3) * 1.25 * m), b = baseUnder(c, q[0], q[1], gw - 2 * m, 0.7 * m, rot);
    box(c.solids, q[0], q[1], gw - 2 * m, 0.7 * m, b, 0.55 * m, rot, { mat: i % 3 === 1 ? MAT.foliage : MAT.leaf, v: (i % 3) / 3 + 0.1, size: 3 * m, base: b });
  }
  if (r() < 0.7) for (const [ax, az, len, turn] of [[4, -9, 34, 0], [4, 18.5, 34, 0], [-13, 4.75, 27.5, 1], [21, 4.75, 27.5, 1]] as const) {
    const q = place(x, z, rot, ax * m, az * m), fr = rot + (turn ? Math.PI / 2 : 0), fb = baseUnder(c, q[0], q[1], len * m, 0.3 * m, fr);
    box(c.solids, q[0], q[1], len * m, 0.2 * m, fb + 0.5 * m, 0.18 * m, fr, { mat: MAT.wood, v: 0.4, size: 4 * m, base: fb });
    box(c.solids, q[0], q[1], len * m, 0.2 * m, fb + 1.0 * m, 0.18 * m, fr, { mat: MAT.wood, v: 0.4, size: 4 * m, base: fb });
  }
  for (let k = 1 + Math.floor(r() * 2); k > 0; k--) {
    const q = place(x, z, rot, (r() < 0.5 ? -1 : 1) * (16 + r() * 5) * m, (r() - 0.5) * 24 * m);
    if (r() < 0.5 && !east) snowConifer(c, q[0], q[1], (2.4 + r()) * m, (9 + r() * 4) * m);
    else tree(c, q[0], q[1], (3 + r() * 1.4) * m, (6.5 + r() * 3) * m);
  }
}

/** A farmstead: the farmhouse, a barn or a shed, an earth yard, a vegetable garden behind, a few trees. */
function farmstead(c: Ctx, x: number, z: number, rot: number) {
  const { r, m } = c;
  c.occ.mark(x, z, 44 * m, 36 * m, rot);
  const yard = place(x, z, rot, 4 * m, 3 * m);
  patch(c, yard[0], yard[1], 34 * m, 24 * m, rot, MAT.earth);
  const h = place(x, z, rot, -6 * m, -4 * m);
  house(c, h[0], h[1], (8 + r() * 3) * m, (10 + r() * 3) * m, rot, { storeys: r() < 0.6 ? 2 : 1, chimney: r() < 0.7, pitch: 1.15 + r() * 0.3, roof: MAT.thatch });
  if (r() < 0.65) {
    const b = place(x, z, rot, 11 * m, 3 * m), bw = (10 + r() * 4) * m, bd = (15 + r() * 5) * m, base = baseUnder(c, b[0], b[1], bw, bd, rot + Math.PI / 2);
    const v = r() * 0.85, size = bd;
    box(c.solids, b[0], b[1], bw, bd, base, 5.5 * m, rot + Math.PI / 2, { mat: MAT.wood, v, size, base });
    gableRoof(c.solids, b[0], b[1], bw, bd, base + 5.5 * m, base + 5.5 * m + bd * 0.42, rot + Math.PI / 2, { mat: MAT.thatch, v, size, base }, { mat: MAT.wood, v, size, base }, 0.6 * m, base);
  } else {
    const s = place(x, z, rot, 9 * m, 7 * m), base = baseUnder(c, s[0], s[1], 5 * m, 6 * m, rot), v = r() * 0.85;
    box(c.solids, s[0], s[1], 5 * m, 6 * m, base, 3 * m, rot, { mat: MAT.wood, v, size: 7 * m, base });
    gableRoof(c.solids, s[0], s[1], 5 * m, 6 * m, base + 3 * m, base + 5 * m, rot, { mat: MAT.thatch, v, size: 7 * m, base }, { mat: MAT.wood, v, size: 7 * m, base }, 0.5 * m, base);
  }
  const g = place(x, z, rot, -6 * m, 15 * m);
  if (r() < 0.6) patch(c, g[0], g[1], 16 * m, 9 * m, rot, MAT.grass, 0.9);

  if (r() < 0.6) {
    const v = r(), stone = v < 0.45;
    for (const [ax, az, len, turn] of [[4, -9, 34, 0], [4, 15, 34, 0], [-13, 3, 24, 1], [21, 3, 24, 1]] as const) {
      const q = place(x, z, rot, ax * m, az * m), fr = rot + (turn ? Math.PI / 2 : 0), fb = baseUnder(c, q[0], q[1], len * m, 0.3 * m, fr);
      if (stone) box(c.solids, q[0], q[1], len * m, 0.7 * m, fb, 1.0 * m, fr, { mat: MAT.stone, v: v * 0.6, size: 4 * m, base: fb }, { mat: MAT.stone, v: v * 0.6, size: 4 * m, base: fb });
      else box(c.solids, q[0], q[1], len * m, 0.25 * m, fb, 1.1 * m, fr, { mat: MAT.wood, v, size: 4 * m, base: fb });
    }
  }
  for (let k = Math.floor(r() * 3); k > 0; k--) {
    const q = place(x, z, rot, (8 + r() * 10) * m, (6 + r() * 6) * m), hb = c.ground.at(c.cx + q[0], c.cz + q[1]) - 0.2 * m;
    cone(c.solids, q[0], q[1], 1.9 * m, hb, hb + 3.6 * m, { mat: MAT.straw, v: r(), size: 5 * m, base: hb }, 9, 0.1 * m);
  }
  const trees = 1 + Math.floor(r() * 3);
  for (let k = 0; k < trees; k++) {
    const q = place(x, z, rot, (r() < 0.5 ? -1 : 1) * (16 + r() * 6) * m, (r() - 0.5) * 26 * m);
    const a = r(), b = r();   // (the same draws as before the cypresses, so the layout stays)
    if (a < 0.35) cypress(c, q[0], q[1], (1.3 + a) * m, (9 + b * 4) * m);
    else tree(c, q[0], q[1], (3 + a * 1.6) * m, (6 + b * 4) * m);
  }
}

function cypress(c: Ctx, x: number, z: number, r: number, h: number, base?: number) {
  const m = c.m, v = c.r() * 0.3, b = base ?? c.ground.at(c.cx + x, c.cz + z) - 0.2 * m, size = h;
  box(c.solids, x, z, 0.5 * m, 0.5 * m, b, h * 0.15, c.r() * 3, { mat: MAT.trunk, v, size, base: b });
  if (c.leafy) {
    foliage(c.solids, x, b + h * 0.52, z, r * 0.95, h * 0.5, { mat: MAT.foliage, v, size, base: b }, m, leafRng(c, x, z), Math.round(14 + h / m * 2.4), 1.4, true);
    return;
  }
  ball(c.solids, x, b + h * 0.55, z, r, h * 0.46, { mat: MAT.leaf, v, size, base: b }, 1);
}

function knightHouse(c: Ctx, x: number, z: number): V2 {
  // square to the fields, the quarter turn whose front (local +z) faces the sun most: the anime paints the front and

  const sa = (STYLE.sun.azimuthDeg * Math.PI) / 180, sun: V2 = [Math.sin(sa), -Math.cos(sa)];
  const rot = [0, 1, 2, 3].map(k => c.shape.fieldAngle + 0.2 + (k * Math.PI) / 2)
    .reduce((best, r) => (-Math.sin(r) * sun[0] + Math.cos(r) * sun[1] > -Math.sin(best) * sun[0] + Math.cos(best) * sun[1] ? r : best));
  const { m } = c;
  type V3 = [number, number, number];
  const L = (lx: number, lz: number): V2 => place(x, z, rot, lx * m, lz * m);
  const P3 = (lx: number, lz: number, y: number): V3 => { const q = L(lx, lz); return [q[0], y, q[1]]; };
  const at = (lx: number, lz: number) => { const q = L(lx, lz); return c.ground.at(c.cx + q[0], c.cz + q[1]); };
  const S = (mat: number, v: number, size: number, base: number): Part => ({ mat, v, size, base });
  const yard = L(3, -1);
  c.occ.mark(yard[0], yard[1], 50 * m, 40 * m, rot);
  // the ground: the lawn, the training ground, the garden
  { const q = L(3, 3); patch(c, q[0], q[1], 42 * m, 26 * m, rot, MAT.grass, 0.55); }
  { const q = L(13, 6); patch(c, q[0], q[1], 11 * m, 9 * m, rot, MAT.earth, 0.35); }
  { const q = L(-12, 8); patch(c, q[0], q[1], 9 * m, 9 * m, rot, MAT.earth, 0.6); }

  // --- the house -----------------------------------------------------------------------------------------------
  const hc = L(0, -8), base = baseUnder(c, hc[0], hc[1], 20 * m, 8 * m, rot), size = 22 * m, v = 0.95;
  const wall = S(MAT.cottage, v, size, base), timber = S(MAT.timber, 0.3, size, base), thatch = S(MAT.thatch, 0.55, size, base);
  const glass = S(MAT.leaded, 0.5, size, base), stone = S(MAT.stone, 0.45, size, base), wood = S(MAT.wood, 0.25, size, base);
  const eave = base + 4.5 * m, slope = 1.35, top = eave + 4 * slope * m, oh = 0.55;
  box(c.solids, hc[0], hc[1], 20 * m, 8 * m, base, eave - base, rot, wall);
  gableRoof(c.solids, hc[0], hc[1], 20 * m, 8 * m, eave, top, rot, thatch, wall, oh * m, base);

  tube(c.solids, P3(-10.4, -8, top + 0.05 * m), P3(10.4, -8, top + 0.05 * m), 0.32 * m, 0.32 * m, S(MAT.leaf, 0.2, size, base), 6);
  { const q = L(7, -8), bp = S(MAT.brick, 0.5, size, base);
    box(c.solids, q[0], q[1], 1.1 * m, 1.1 * m, top - 1.4 * m, 2.9 * m, rot, bp, bp);
    box(c.solids, q[0], q[1], 1.45 * m, 1.45 * m, top + 1.5 * m, 0.22 * m, rot, stone, stone);
    cylinder(c.solids, q[0], q[1], 0.22 * m, top + 1.72 * m, 0.45 * m, bp, 8); }

  const outF = (nx: number, nz: number): V3 => { const q = place(0, 0, rot, nx, nz); return [q[0], 0, q[1]]; };
  // timbering and windows on a wall from local (ax, az) to (bx, bz), facing out (nx, nz): posts every `step` metres,
  // rails at the foot, under the windows and at the top, braces in the panels listed, leaded windows in the others
  const beam = (a: V3, b: V3, w = 0.2) => tube(c.solids, a, b, w * 0.5 * m, w * 0.5 * m, timber, 4);
  const frame = (ax: number, az: number, bx: number, bz: number, y0: number, H: number, nx: number, nz: number,
    panels: number, wins: number[], braces: number[], winY: [number, number] = [1.1, 2.5], door = -1) => {
    const len = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / len, uz = (bz - az) / len, o = 0.07;
    const W = (s: number, y: number, off = o): V3 => P3(ax + ux * s + nx * off, az + uz * s + nz * off, y0 + y * m);
    const step = len / panels;
    for (let k = 0; k <= panels; k++) beam(W(k * step, 0.05), W(k * step, H - 0.05), k === 0 || k === panels ? 0.28 : 0.2);
    for (const y of [0.3, winY[0] - 0.1, winY[1] + 0.1, H - 0.12]) beam(W(0, y), W(len, y), 0.22);
    for (let k = 0; k < panels; k++) {
      const s0 = k * step, s1 = s0 + step, mid = (s0 + s1) / 2;
      if (braces.includes(k)) beam(W(k % 2 ? s0 + 0.1 : s1 - 0.1, 0.35), W(k % 2 ? s1 - 0.1 : s0 + 0.1, winY[0] - 0.15), 0.18);
      // the upper panels, between the rail over the windows and the top: a brace in every other one
      if (k % 3 !== 1 && H - winY[1] > 1.2) beam(W(k % 2 ? s0 + 0.1 : s1 - 0.1, winY[1] + 0.15), W(k % 2 ? s1 - 0.1 : s0 + 0.1, H - 0.18), 0.16);
      if (k === door) {
        const q = L(ax + ux * mid + nx * 0.06, az + uz * mid + nz * 0.06);
        box(c.solids, q[0], q[1], 1.25 * m, 0.08 * m, y0 + 0.45 * m, 2.3 * m, rot + Math.atan2(uz, ux), S(MAT.wood, 0.05, size, base));
        beam(W(mid - 0.72, 0.45), W(mid - 0.72, 2.85), 0.18); beam(W(mid + 0.72, 0.45), W(mid + 0.72, 2.85), 0.18); beam(W(mid - 0.75, 2.85), W(mid + 0.75, 2.85), 0.2);
        continue;
      }
      if (!wins.includes(k)) continue;
      const hw = Math.min(0.6, step * 0.36), a = W(mid - hw, winY[0], 0.04), b = W(mid + hw, winY[0], 0.04), cc = W(mid + hw, winY[1], 0.04), d = W(mid - hw, winY[1], 0.04);
      c.solids.quad(a, b, cc, d, [0, 0], [2 * hw * m, 0], [2 * hw * m, (winY[1] - winY[0]) * m], [0, (winY[1] - winY[0]) * m], glass, outF(nx, nz));
      for (const [p0, p1] of [[a, b], [b, cc], [cc, d], [d, a]] as [V3, V3][]) beam([p0[0], p0[1], p0[2]], [p1[0], p1[1], p1[2]], 0.13);
      beam(W(mid, winY[0]), W(mid, winY[1]), 0.08);   // the mullion
    }
  };
  const H0 = 4.5;
  frame(-10, -4, 10, -4, base, H0, 0, 1, 12, [1, 3, 9, 11], [0, 5, 8], [1.1, 2.5], 7);   // the front, the door in panel 7
  frame(10, -12, -10, -12, base, H0, 0, -1, 12, [2, 5, 9], [0, 7, 11]);                  // the back
  // the east gable over the annex: a collar, a king post and struts, a small window
  { const gx = 10.08, g0 = eave + 0.05 * m, gt = top - 0.4 * m;
    beam(P3(gx, -12, g0), P3(gx, -4, g0), 0.22); beam(P3(gx, -8, g0), P3(gx, -8, gt), 0.2);
    beam(P3(gx, -11, g0), P3(gx, -8, gt - 1.2 * m), 0.16); beam(P3(gx, -5, g0), P3(gx, -8, gt - 1.2 * m), 0.16);
    const a = P3(gx + 0.02, -8.55, g0 + 0.6 * m), b = P3(gx + 0.02, -7.45, g0 + 0.6 * m), cc = P3(gx + 0.02, -7.45, g0 + 1.6 * m), d = P3(gx + 0.02, -8.55, g0 + 1.6 * m);
    c.solids.quad(a, b, cc, d, [0, 0], [1.1 * m, 0], [1.1 * m, 1 * m], [0, 1 * m], glass, outF(1, 0)); }

  // and eases back into the roof up the slope; under its thick lip the window, framed in timber
  const eyebrow = (xc: number, side: number) => {
    const Wb = 2.1, Hb = 2.3, Lr = 3.6, ze = -8 + side * (4 + oh), yLow = eave - oh * slope * m, ns = 12, nu = 7;
    const bell = (t: number) => Math.abs(t) >= 1 ? 0 : Math.pow(1 - t * t, 1.5);
    const sm = (t: number) => { const k = Math.min(1, Math.max(0, t)); return k * k * (3 - 2 * k); };
    const Y = (sx: number, u: number) => yLow + slope * u * m + Hb * m * bell(sx / Wb) * (1 - sm(u / Lr)) + 0.03 * m;
    const Pt = (sx: number, u: number): V3 => P3(xc + sx, ze - side * u, Y(sx, u));
    const Nm = (sx: number, u: number): V3 => {
      const e = 0.05, a = Pt(sx + e, u), b = Pt(sx - e, u), cc = Pt(sx, u + e), d = Pt(sx, u - e);
      const ds: V3 = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], du: V3 = [cc[0] - d[0], cc[1] - d[1], cc[2] - d[2]];
      let n: V3 = [ds[1] * du[2] - ds[2] * du[1], ds[2] * du[0] - ds[0] * du[2], ds[0] * du[1] - ds[1] * du[0]];
      if (n[1] < 0) n = [-n[0], -n[1], -n[2]];
      const l = Math.hypot(...n); return [n[0] / l, n[1] / l, n[2] / l];
    };
    const sl = Math.hypot(4 + oh, 4 * slope + oh * slope) * m;
    for (let j = 0; j < nu; j++) for (let i = 0; i < ns; i++) {
      const s0 = -Wb + (2 * Wb * i) / ns, s1 = -Wb + (2 * Wb * (i + 1)) / ns, u0 = (Lr * j) / nu, u1 = (Lr * (j + 1)) / nu;
      const A = Pt(s0, u0), B = Pt(s1, u0), C = Pt(s1, u1), D = Pt(s0, u1);
      const uv = (sx: number, u: number): V2 => [(xc + sx + 10) * m, sl - u * Math.hypot(1, slope) * m];
      c.solids.tri(A, B, C, uv(s0, u0), uv(s1, u0), uv(s1, u1), thatch, [0, 1, 0], [Nm(s0, u0), Nm(s1, u0), Nm(s1, u1)]);
      c.solids.tri(A, C, D, uv(s0, u0), uv(s1, u1), uv(s0, u1), thatch, [0, 1, 0], [Nm(s0, u0), Nm(s1, u1), Nm(s0, u1)]);
    }
    // the thick lip of the thatch over the window, and its underside back to the wall
    const lip = (sx: number) => 0.5 * m * Math.pow(bell(sx / Wb), 0.6);
    const outv = place(0, 0, rot, 0, side), out: V3 = [outv[0], 0, outv[1]];
    for (let i = 0; i < ns; i++) {
      const s0 = -Wb + (2 * Wb * i) / ns, s1 = -Wb + (2 * Wb * (i + 1)) / ns;
      const T0 = Pt(s0, 0), T1 = Pt(s1, 0), B0: V3 = [T0[0], T0[1] - lip(s0), T0[2]], B1: V3 = [T1[0], T1[1] - lip(s1), T1[2]];
      c.solids.quad(B0, B1, T1, T0, [s0 * m, 0], [s1 * m, 0], [s1 * m, lip(s1)], [s0 * m, lip(s0)], thatch, out);
      const W0 = Pt(s0, oh), W1 = Pt(s1, oh), WB0: V3 = [W0[0], W0[1] - lip(s0), W0[2]], WB1: V3 = [W1[0], W1[1] - lip(s1), W1[2]];
      c.solids.quad(B0, B1, WB1, WB0, [s0 * m, 0], [s1 * m, 0], [s1 * m, oh * m], [s0 * m, oh * m], S(MAT.thatch, 0.2, size, base), [0, -1, 0]);
      // the face under the eyebrow at the wall, from the roof up to the thatch's underside
      const F0: V3 = P3(xc + s0, ze - side * oh + side * 0.02, eave), F1: V3 = P3(xc + s1, ze - side * oh + side * 0.02, eave);
      if (WB0[1] > eave + 0.05 * m || WB1[1] > eave + 0.05 * m)
        c.solids.quad(F0, F1, [F1[0], Math.max(eave, WB1[1]), F1[2]], [F0[0], Math.max(eave, WB0[1]), F0[2]], [s0 * m, 0], [s1 * m, 0], [s1 * m, 1 * m], [s0 * m, 1 * m], wall, out);
    }
    // the window, as high as the thatch's underside lets it
    const wz = ze - side * oh + side * 0.05, wt = Math.min(Y(-0.65, oh), Y(0.65, oh)) - lip(0.65) - 0.12 * m;
    if (wt > eave + 0.6 * m) {
      const a = P3(xc - 0.65, wz, eave + 0.1 * m), b = P3(xc + 0.65, wz, eave + 0.1 * m), cc: V3 = [b[0], wt, b[2]], d: V3 = [a[0], wt, a[2]];
      c.solids.quad(a, b, cc, d, [0, 0], [1.3 * m, 0], [1.3 * m, wt - eave], [0, wt - eave], glass, out);
      const fo = (p: V3): V3 => [p[0] + outv[0] * 0.04 * m, p[1], p[2] + outv[1] * 0.04 * m];
      for (const [p0, p1] of [[a, b], [b, cc], [cc, d], [d, a]] as [V3, V3][]) beam(fo(p0), fo(p1), 0.13);
      beam(fo([(a[0] + b[0]) / 2, a[1], (a[2] + b[2]) / 2]), fo([(a[0] + b[0]) / 2, wt, (a[2] + b[2]) / 2]), 0.08);
    }
  };
  for (const xc of [-6.2, 0, 5.6]) eyebrow(xc, 1);
  for (const xc of [-4, 4]) eyebrow(xc, -1);

  { const q = L(-11, -5.5), cb = baseUnder(c, q[0], q[1], 6 * m, 13 * m, rot), ce = cb + 4.5 * m, ct = ce + 3 * 1.5 * m;
    const cw = S(MAT.cottage, v, size, cb);
    box(c.solids, q[0], q[1], 6 * m, 13 * m, cb, ce - cb, rot, cw);
    gableRoof(c.solids, q[0], q[1], 13 * m, 6 * m, ce, ct, rot + Math.PI / 2, S(MAT.thatch, 0.5, size, cb), cw, 0.8 * m, cb);
    frame(-14, 1, -8, 1, cb, 4.5, 0, 1, 4, [1, 2], [0, 3]);
    frame(-8, 1, -8, -4, cb, 4.5, 1, 0, 3, [1], [0]);
    const gz = 1.08, g0 = ce + 0.05 * m;
    beam(P3(-14, gz, g0), P3(-8, gz, g0), 0.22); beam(P3(-11, gz, g0), P3(-11, gz, ct - 0.3 * m), 0.2);
    beam(P3(-13.4, gz, g0), P3(-11, gz, ct - 1.4 * m), 0.16); beam(P3(-8.6, gz, g0), P3(-11, gz, ct - 1.4 * m), 0.16);
    const a = P3(-11.5, gz + 0.02, g0 + 0.7 * m), b = P3(-10.5, gz + 0.02, g0 + 0.7 * m), cc = P3(-10.5, gz + 0.02, g0 + 1.7 * m), d = P3(-11.5, gz + 0.02, g0 + 1.7 * m);
    const o = place(0, 0, rot, 0, 1);
    c.solids.quad(a, b, cc, d, [0, 0], [1 * m, 0], [1 * m, 1 * m], [0, 1 * m], glass, [o[0], 0, o[1]]);
    tube(c.solids, P3(-11, -12.4, ct + 0.04 * m), P3(-11, 1.4, ct + 0.04 * m), 0.28 * m, 0.28 * m, S(MAT.leaf, 0.2, size, cb), 6); }
  // the plank annex at the east end under thatch
  { const q = L(12.5, -7.5), ab = baseUnder(c, q[0], q[1], 5 * m, 7 * m, rot), ae = ab + 2.7 * m;
    box(c.solids, q[0], q[1], 5 * m, 7 * m, ab, ae - ab, rot, S(MAT.wood, 0.4, size, ab));
    gableRoof(c.solids, q[0], q[1], 7 * m, 5 * m, ae, ae + 2.5 * 1.3 * m, rot + Math.PI / 2, S(MAT.thatch, 0.65, size, ab), S(MAT.wood, 0.4, size, ab), 0.6 * m, ab); }

  { const q = L(2.5, -2.9), pb = at(2.5, -2.9) - 0.1 * m;
    box(c.solids, q[0], q[1], 3.4 * m, 2.2 * m, pb, 0.55 * m, rot, stone, stone);
    const st = L(2.5, -1.55); box(c.solids, st[0], st[1], 1.8 * m, 0.55 * m, pb, 0.3 * m, rot, stone, stone);
    const py = pb + 0.55 * m, hy = eave - 1.55 * m;
    for (const px of [1.0, 4.0]) beam(P3(px, -1.95, py), P3(px, -1.95, hy), 0.2);
    beam(P3(1.0, -1.95, py + 0.95 * m), P3(1.0, -3.95, py + 0.95 * m), 0.12);
    beam(P3(0.75, -1.95, hy), P3(4.25, -1.95, hy), 0.18);
    const h0 = P3(0.55, -3.2, hy + 0.35 * m), h1 = P3(4.45, -3.2, hy + 0.35 * m), h2 = P3(4.45, -1.7, hy - 0.05 * m), h3 = P3(0.55, -1.7, hy - 0.05 * m);
    c.solids.quad(h0, h1, h2, h3, [0, 0], [3.9 * m, 0], [3.9 * m, 1.6 * m], [0, 1.6 * m], thatch, [0, 1, 0]);
    c.solids.quad(h0, h1, h2, h3, [0, 0], [3.9 * m, 0], [3.9 * m, 1.6 * m], [0, 1.6 * m], S(MAT.thatch, 0.2, size, base), [0, -1, 0]);
    const bn = L(-0.4, -2.7), bb = at(-0.4, -2.7);
    box(c.solids, bn[0], bn[1], 1.7 * m, 0.45 * m, bb + 0.42 * m, 0.07 * m, rot, wood, wood);
    for (const lx of [-1.1, 0.3]) { const lq = L(lx, -2.7); box(c.solids, lq[0], lq[1], 0.12 * m, 0.4 * m, bb, 0.42 * m, rot, wood); }
    const bk = L(-0.4, -2.92); box(c.solids, bk[0], bk[1], 1.7 * m, 0.06 * m, bb + 0.5 * m, 0.5 * m, rot, wood); }

  const rose = S(MAT.roses, 0.4, 6 * m, base);
  for (const [rx, hgt] of [[-8.9, 3.6], [-3.3, 3.3], [9.2, 3.8]] as [number, number][]) {
    for (let k = 0; k * 0.62 < hgt; k++) { const q = P3(rx + Math.sin(k * 1.7) * 0.25, -3.62, base + (0.45 + k * 0.62) * m); ball(c.solids, q[0], q[1], q[2], 0.52 * m, 0.42 * m, rose); }
  }
  for (let k = 0; k < 9; k++) { const q = P3(-9.4 + k * 0.85, -3.35, at(-9.4 + k * 0.85, -3.35) + 0.25 * m); ball(c.solids, q[0], q[1], q[2], 0.5 * m, 0.36 * m, rose); }

  { const q = L(-4, 4.5), fb = at(-4, 4.5) - 0.1 * m, ring = Array.from({ length: 16 }, (_, k): V2 => { const a = (k / 16) * Math.PI * 2; return [Math.cos(a) * 2.4 * m, Math.sin(a) * 2.4 * m]; });
    prism(c.solids, q[0], q[1], ring, fb, 0.75 * m, S(MAT.stone, 0.6, 6 * m, fb), S(MAT.earth, 0.3, 6 * m, fb));
    mound(c.solids, q[0], q[1], 2.15 * m, fb + 0.75 * m, 0.6 * m, S(MAT.roses, 0.7, 6 * m, fb), 14, 3); }
  for (let k = 0; k <= 12; k++) {
    const t = k / 12, sx = 2.5 + (6 - 2.5) * t + Math.sin(k * 2.3) * 0.35, sz = -1.1 + (15 - -1.1) * t;
    const q = L(sx, sz), r0 = (0.36 + 0.08 * Math.sin(k * 5.1)) * m, ring = Array.from({ length: 7 }, (_, i): V2 => { const a = (i / 7) * Math.PI * 2 + k; return [Math.cos(a) * r0, Math.sin(a) * r0 * 0.8]; });
    prism(c.solids, q[0], q[1], ring, at(sx, sz) - 0.05 * m, 0.2 * m, S(MAT.stone, 0.7, 3 * m, at(sx, sz)), S(MAT.stone, 0.7, 3 * m, at(sx, sz)));
  }

  cypress(c, ...L(-2.4, -2.9), 0.95 * m, 4.6 * m);
  for (const [bx, bz, br] of [[-0.6, -1.5, 0.8], [5.3, -2.2, 1.0], [7.6, -3.1, 0.8]] as [number, number, number][]) { const q = P3(bx, bz, at(bx, bz) + br * 0.7 * m); foliage(c.solids, q[0], q[1], q[2], br * m, br * 0.8 * m, S(MAT.foliage, 0.35, 4 * m, base), m, leafRng(c, q[0], q[2]), 8, 1.2); }

  // --- the yard ---------------------------------------------------------------------------------------------------

  { const q = L(17, -11), sb = baseUnder(c, q[0], q[1], 9 * m, 5.5 * m, rot), se = sb + 3.1 * m, sz = 10 * m;
    box(c.solids, q[0], q[1], 9.1 * m, 5.6 * m, sb, 0.55 * m, rot, S(MAT.stone, 0.5, sz, sb), S(MAT.stone, 0.5, sz, sb));
    box(c.solids, q[0], q[1], 9 * m, 5.5 * m, sb + 0.5 * m, se - sb - 0.5 * m, rot, S(MAT.wood, 0.3, sz, sb));
    gableRoof(c.solids, q[0], q[1], 9 * m, 5.5 * m, se, se + 2.75 * 1.3 * m, rot, S(MAT.thatch, 0.6, sz, sb), S(MAT.wood, 0.3, sz, sb), 0.6 * m, sb);
    const o = place(0, 0, rot, 0, 1);
    for (const dx of [14.6, 19.4]) {
      const a = P3(dx - 0.7, -8.22, sb + 0.55 * m), b = P3(dx + 0.7, -8.22, sb + 0.55 * m);
      c.solids.quad(a, b, [b[0], sb + 2.5 * m, b[2]], [a[0], sb + 2.5 * m, a[2]], [0, 0], [1.4 * m, 0], [1.4 * m, 2 * m], [0, 2 * m], S(MAT.dark, 0.3, sz, sb), [o[0], 0, o[1]]);
      const hd = L(dx, -8.18); box(c.solids, hd[0], hd[1], 1.4 * m, 0.08 * m, sb + 0.55 * m, 0.95 * m, rot, S(MAT.wood, 0.15, sz, sb));
      beam(P3(dx - 0.75, -8.15, sb + 0.55 * m), P3(dx - 0.75, -8.15, sb + 2.55 * m), 0.16); beam(P3(dx + 0.75, -8.15, sb + 0.55 * m), P3(dx + 0.75, -8.15, sb + 2.55 * m), 0.16);
    }
    const oct = (r0: number) => Array.from({ length: 9 }, (_, i): V2 => { const a = (i / 9) * Math.PI * 2; return [Math.cos(a) * r0 * m, Math.sin(a) * r0 * m]; });
    for (const [bx, bz] of [[12.3, -7.7], [13.2, -7.3]] as V2[]) { const bq = L(bx, bz), bb = at(bx, bz); prism(c.solids, bq[0], bq[1], oct(0.42), bb, 0.95 * m, S(MAT.wood, 0.45, 2 * m, bb), S(MAT.wood, 0.2, 2 * m, bb)); }
    const tq = L(21.2, -7.6), tb = at(21.2, -7.6); box(c.solids, tq[0], tq[1], 2.2 * m, 0.7 * m, tb, 0.55 * m, rot, S(MAT.wood, 0.3, 3 * m, tb), S(MAT.water, 0.4, 3 * m, tb)); }

  { const q = L(19, 4), wb = at(19, 4) - 0.05 * m, ring = Array.from({ length: 12 }, (_, k): V2 => { const a = (k / 12) * Math.PI * 2; return [Math.cos(a) * 0.95 * m, Math.sin(a) * 0.95 * m]; });
    prism(c.solids, q[0], q[1], ring, wb, 0.85 * m, S(MAT.stone, 0.55, 4 * m, wb), S(MAT.water, 0.2, 4 * m, wb));
    for (const dx of [-0.85, 0.85]) beam(P3(19 + dx, 4, wb), P3(19 + dx, 4, wb + 2.3 * m), 0.16);
    tube(c.solids, P3(18.1, 4, wb + 1.9 * m), P3(19.9, 4, wb + 1.9 * m), 0.08 * m, 0.08 * m, S(MAT.wood, 0.3, 4 * m, wb), 6);
    gableRoof(c.solids, q[0], q[1], 2.2 * m, 1.6 * m, wb + 2.3 * m, wb + 2.95 * m, rot, S(MAT.shingle, 0.4, 4 * m, wb), S(MAT.wood, 0.3, 4 * m, wb), 0.2 * m, wb); }

  { const leafy = S(MAT.leaf, 0.55, 3 * m, base);
    for (let row = 0; row < 5; row++) for (let k = 0; k < 7; k++) {
      const gx = -15.6 + k * 1.15, gz = 4.6 + row * 1.6, gy = at(gx, gz);
      if (row === 4) { beam(P3(gx, gz, gy), P3(gx, gz, gy + 1.8 * m), 0.05); const q = P3(gx, gz, gy + 1.3 * m); ball(c.solids, q[0], q[1], q[2], 0.42 * m, 0.6 * m, leafy); }
      else { const q = P3(gx, gz, gy + 0.12 * m); ball(c.solids, q[0], q[1], q[2], 0.38 * m, 0.22 * m, leafy); }
    }
    const wat = S(MAT.wood, 0.12, 4 * m, base);
    for (const [ax, az, bx, bz] of [[-17, 3, -7.5, 3], [-7.5, 3, -7.5, 13], [-7.5, 13, -17, 13], [-17, 13, -17, 3]] as [number, number, number, number][]) {
      const q = L((ax + bx) / 2, (az + bz) / 2), ln = Math.hypot(bx - ax, bz - az), fr = rot + Math.atan2(bz - az, bx - ax);
      box(c.solids, q[0], q[1], ln * m, 0.12 * m, at((ax + bx) / 2, (az + bz) / 2) - 0.05 * m, 0.95 * m, fr, wat);
    }
    const tq = L(-14.8, 11); tree(c, tq[0], tq[1], 2.3 * m, 5.2 * m); }

  { const lb = at(2, -15.5);
    beam(P3(-3, -15.5, lb), P3(-3, -15.5, lb + 2.1 * m), 0.14); beam(P3(7, -15.5, lb), P3(7, -15.5, lb + 2.1 * m), 0.14);
    tube(c.solids, P3(-3, -15.5, lb + 1.95 * m), P3(7, -15.5, lb + 1.95 * m), 0.025 * m, 0.025 * m, S(MAT.wood, 0.2, 3 * m, lb), 4);
    for (const lx of [-1.2, 1.4, 4.2]) { const q = L(lx, -15.5); box(c.solids, q[0], q[1], 1.5 * m, 0.03 * m, lb + 0.85 * m, 1.05 * m, rot, S(MAT.cloth, 0.6, 3 * m, lb)); } }

  // --- the boundaries ---------------------------------------------------------------------------------------------

  const dryWall = (ax: number, az: number, bx: number, bz: number) => {
    const ln = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(ln / 6));
    for (let k = 0; k < n; k++) {
      const t0 = k / n, t1 = (k + 1) / n, mx = ax + (bx - ax) * (t0 + t1) / 2, mz = az + (bz - az) * (t0 + t1) / 2;
      const q = L(mx, mz), fr = rot + Math.atan2(bz - az, bx - ax), wb = at(mx, mz) - 0.15 * m, sv = 0.5 + 0.2 * Math.sin(k * 3.1);
      box(c.solids, q[0], q[1], (ln / n + 0.1) * m, 0.8 * m, wb, 1.2 * m, fr, S(MAT.cobble, sv, 5 * m, wb), S(MAT.cobble, sv * 0.9, 5 * m, wb));
    }
  };
  dryWall(-18, 15, 4, 15); dryWall(8, 15, 24, 15); dryWall(-18, -16, -18, 15);
  for (const gx of [4, 8]) { const q = L(gx, 15), gb = at(gx, 15) - 0.15 * m;
    box(c.solids, q[0], q[1], 1.05 * m, 1.05 * m, gb, 1.85 * m, rot, S(MAT.stone, 0.45, 5 * m, gb), S(MAT.stone, 0.45, 5 * m, gb));
    box(c.solids, q[0], q[1], 1.3 * m, 1.3 * m, gb + 1.85 * m, 0.22 * m, rot, S(MAT.stone, 0.3, 5 * m, gb), S(MAT.stone, 0.3, 5 * m, gb)); }

  const fence = (ax: number, az: number, bx: number, bz: number) => {
    const ln = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.round(ln / 2.6)), fw = S(MAT.wood, 0.35, 4 * m, base);
    for (let k = 0; k <= n; k++) { const fx = ax + (bx - ax) * k / n, fz = az + (bz - az) * k / n; beam(P3(fx, fz, at(fx, fz) - 0.1 * m), P3(fx, fz, at(fx, fz) + 1.25 * m), 0.17); }
    for (let k = 0; k < n; k++) for (const ry of [0.55, 1.05]) {
      const f0 = [ax + (bx - ax) * k / n, az + (bz - az) * k / n], f1 = [ax + (bx - ax) * (k + 1) / n, az + (bz - az) * (k + 1) / n];
      tube(c.solids, P3(f0[0], f0[1], at(f0[0], f0[1]) + ry * m), P3(f1[0], f1[1], at(f1[0], f1[1]) + ry * m), 0.06 * m, 0.06 * m, fw, 4);
    }
  };
  fence(-18, -16.5, 24, -16.5); fence(24, -16.5, 24, 15);

  for (const [tx, tz, tr, th] of [[1.2, 17.2, 0.95, 9.5], [10.8, 17.6, 1.05, 10.5], [-20.5, 7, 0.9, 8.5], [26, 9, 0.9, 9]] as [number, number, number, number][]) { const q = L(tx, tz); cypress(c, q[0], q[1], tr * m, th * m); }
  for (const [tx, tz, tr, th] of [[-11, -23.5, 4.8, 9.5], [9, -24.5, 4.4, 8.5], [21.5, 9.5, 2.4, 5.2]] as [number, number, number, number][]) { const q = L(tx, tz); tree(c, q[0], q[1], tr * m, th * m); }
  return L(6, 15.6);
}

function loneTreeHill(c: Ctx, x: number, z: number) {
  const { m } = c, rr = 70 * m, base = baseUnder(c, x, z, rr, rr, 0), h = 11 * m, v = c.r();
  type V3 = [number, number, number];
  c.occ.disc(x, z, rr);
  mound(c.solids, x, z, rr, base, h, { mat: MAT.grass, v, size: 2 * rr, base }, 24, 7);
  const top = base + h, size = 40 * m, bark: Part = { mat: MAT.trunk, v: 0.35, size, base };

  const tm = 1.3 * m, P = (dx: number, dy: number, dz: number): V3 => [x + dx * tm, top + dy * tm, z + dz * tm];
  // the trunk, flared at the foot by roots, and its limbs: each from the trunk's head out and up, bending once
  tube(c.solids, P(0, -0.6, 0), P(0.4, 4.6, 0.2), 1.7 * tm, 1.25 * tm, bark, 9);
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + 0.4;
    tube(c.solids, P(Math.cos(a) * 0.6, 0.9, Math.sin(a) * 0.6), P(Math.cos(a) * 2.6, -0.4, Math.sin(a) * 2.6), 0.6 * tm, 0.2 * tm, bark, 6);
  }
  const crown: [number, number, number, number][] = [];
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + 0.9 + 0.3 * Math.sin(k * 2.7), out = 7 + 2 * Math.sin(k * 1.9), up = 9.5 + 1.5 * Math.cos(k * 2.3);
    const mid = P(Math.cos(a) * out * 0.45 + 0.3, 7 + 0.8 * Math.sin(k), Math.sin(a) * out * 0.45);
    tube(c.solids, P(0.4, 4.2, 0.2), mid, 0.85 * tm, 0.55 * tm, bark, 7);
    const end = P(Math.cos(a + 0.25) * out, up, Math.sin(a + 0.25) * out);
    tube(c.solids, mid, end, 0.55 * tm, 0.22 * tm, bark, 6);
    crown.push([Math.cos(a + 0.25) * out, up + 1.5, Math.sin(a + 0.25) * out, 5.2 + 0.8 * Math.cos(k * 3.1)]);
  }
  // the crown: a wide dome of clumps over the limbs' ends, the middle highest, darker underneath
  crown.push([0.5, 14.5, 0, 7.5], [3.5, 12.5, -3, 5.5], [-3.5, 12.8, 2.5, 5.8]);
  for (let k = 0; k < 4; k++) { const a = (k / 4) * Math.PI * 2 + 0.2; crown.push([Math.cos(a) * 5, 10.2, Math.sin(a) * 5, 4.6]); }
  for (const [k, [dx, dy, dz, r0]] of crown.entries()) {
    const q = P(dx, dy, dz);
    foliage(c.solids, q[0], q[1], q[2], r0 * tm, r0 * 0.68 * tm, { mat: MAT.foliage, v: 0.5, size, base }, m, leafRng(c, q[0] + k * m, q[2]), 10, 1.1);
  }

  { const a = 2.3, d0 = 21, dx = Math.cos(a), dz = Math.sin(a), tx = -dz, tz = dx;
    // the mound's height there (townmesh.ts mound: h (1 - (r / rr)^2)^0.8)
    const hy = (d: number, s0: number) => base + h * Math.pow(Math.max(0, 1 - (Math.hypot(dx * d + tx * s0, dz * d + tz * s0) / 70) ** 2), 0.8);
    const A: V3 = [x + (dx * d0 - tx * 3.2) * m, hy(d0, -3.2) + 0.4 * m, z + (dz * d0 - tz * 3.2) * m];
    const B: V3 = [x + (dx * d0 + tx * 3.2) * m, hy(d0, 3.2) + 0.4 * m, z + (dz * d0 + tz * 3.2) * m];
    tube(c.solids, A, B, 0.5 * m, 0.45 * m, bark, 8);
    tube(c.solids, [A[0] + (B[0] - A[0]) * 0.6, A[1] + 0.2 * m, A[2] + (B[2] - A[2]) * 0.6], [A[0] + (B[0] - A[0]) * 0.65 + dx * 1.2 * m, A[1] + 1.1 * m, A[2] + (B[2] - A[2]) * 0.65 + dz * 1.2 * m], 0.16 * m, 0.08 * m, bark, 5); }
}

function fieldTree(c: Ctx, x: number, z: number) {
  const { m } = c, base = baseUnder(c, x, z, 6 * m, 6 * m, 0) - 0.3 * m, size = 30 * m;
  type V3 = [number, number, number];
  const bark: Part = { mat: MAT.trunk, v: 0.2, size, base }, P = (dx: number, dy: number, dz: number): V3 => [x + dx * m, base + dy * m, z + dz * m];
  const rnd = leafRng(c, x, z), crown: [number, number, number, number][] = [];
  // the foot, one swollen stool the trunks rise from
  tube(c.solids, P(0, -0.4, 0), P(0, 1.0, 0), 1.9 * m, 1.5 * m, bark, 9);
  for (let k = 0; k < 5; k++) {
    // thick trunks leaning out round the foot (@17:18: a fan of five), forking low under the crown (@17:31)
    const a = (k / 5) * Math.PI * 2 + 0.5 + 0.35 * (rnd() - 0.5), lean = 2.6 + 1.2 * rnd(), up = 6.4 + 1.2 * rnd();
    const foot = P(Math.cos(a) * 0.8, 0.8, Math.sin(a) * 0.8), head = P(Math.cos(a) * lean, up, Math.sin(a) * lean);
    tube(c.solids, foot, head, 0.85 * m, 0.55 * m, bark, 8);
    // three limbs from each trunk's head, out wide and a little up, bending once
    for (const s of [-0.6, 0, 0.6]) {
      const b = a + s, out = lean + 4.6 + 2.2 * rnd(), mid: V3 = [head[0] + Math.cos(b) * 2.2 * m, head[1] + 1.5 * m, head[2] + Math.sin(b) * 2.2 * m];
      tube(c.solids, head, mid, 0.55 * m, 0.36 * m, bark, 6);
      const end = P(Math.cos(b) * out, up + 2.6 + rnd(), Math.sin(b) * out);
      tube(c.solids, mid, end, 0.36 * m, 0.14 * m, bark, 5);
      crown.push([Math.cos(b) * out, up + 3.4 + rnd(), Math.sin(b) * out, 3.6 + 1.0 * rnd()]);
      crown.push([Math.cos(b) * out * 0.6, up + 4.6 + rnd(), Math.sin(b) * out * 0.6, 3.8 + 0.8 * rnd()]);
    }
  }
  // the crown: clumps over the limbs' ends and higher in the middle, a broad loose dome wider than tall (@17:31)
  crown.push([0, 13.4, 0, 5.0], [2.6, 12.6, -2, 4.2], [-2.6, 12.8, 1.8, 4.4], [0.8, 12, 3.2, 4.0], [-1, 12.2, -3.2, 4.0]);
  for (const [k, [dx, dy, dz, r0]] of crown.entries()) {
    const q = P(dx, dy, dz);
    foliage(c.solids, q[0], q[1], q[2], r0 * m, r0 * 0.66 * m, { mat: MAT.foliage, v: 0.45 + 0.1 * rnd(), size, base }, m, leafRng(c, q[0] + k * m, q[2]), 9, 1.1);
  }
}

function watchtower(c: Ctx, x: number, z: number) {
  const { r, m } = c, rot = r() * Math.PI, base = baseUnder(c, x, z, 5 * m, 5 * m, rot), v = r(), size = 16 * m;
  const P = (mat: number): Part => ({ mat, v, size, base });
  for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const q = place(x, z, rot, a * 2 * m, b * 2 * m);
    box(c.solids, q[0], q[1], 0.6 * m, 0.6 * m, base, 12 * m, rot, P(MAT.timber));
  }
  box(c.solids, x, z, 5.2 * m, 5.2 * m, base + 9 * m, 1.4 * m, rot, P(MAT.wood), P(MAT.wood));
  pyramid(c.solids, x, z, 5.4 * m, 5.4 * m, base + 12 * m, base + 15 * m, rot, P(MAT.shingle), 0.6 * m);
  c.occ.disc(x, z, 6 * m);
}

// --- Crater city (Rikarisu) -------------------------------------------------------------------------------------

function craterCity(c: Ctx) {
  const { t, shape, r, m } = c, R = t.radius;
  const ringAt = (th: number) => R * wallRing(shape, th);
  const gates = ringGates(c, ringAt, 3, 3);
  craterRim(c, ringAt, gates);

  const castle = t.landmarks.find(l => l.kind === 'ruined-castle' && l.at);
  const cr = castle ? ruinedCastle(c, castle.at![0], castle.at![1]) : 0;
  const middle = cr + 9 * m;
  // boulevards from the cracks to the castle; ring streets round the castle and at three steps out; between the rings

  const streets: { pts: V2[]; hw: number }[] = [];
  for (const g of gates) {
    const bend = (r() - 0.5) * 0.35, pts: V2[] = [];
    for (let i = 0; i <= 10; i++) {
      const k = i / 10, rad = (ringAt(g) + 30 * m) * (1 - k) + middle * k, th = g + bend * Math.sin(Math.PI * k);
      pts.push([Math.cos(th) * rad, Math.sin(th) * rad]);
    }
    streets.push({ pts, hw: 4.5 * m });
  }
  const ring = (rad: (th: number) => number, n = 90): V2[] => Array.from({ length: n + 1 }, (_, i) => {
    const th = (i / n) * Math.PI * 2;
    return [Math.cos(th) * rad(th), Math.sin(th) * rad(th)] as V2;
  });
  const steps = [0.3, 0.53, 0.76], ph = [r() * 6.283, r() * 6.283];
  const out = (f: number, th: number) => middle + (ringAt(th) - middle) * f + (f > 0 && f < 1 ? 3 * m * Math.sin(5 * th + ph[0] + f * 9) : 0);
  streets.push({ pts: ring(() => middle + 2 * m), hw: 4 * m });
  for (const f of steps) streets.push({ pts: ring(th => out(f, th)), hw: (f === 0.53 ? 2.4 : 1.6) * m });
  const fs = [0, ...steps, 1];
  for (let i = 0; i < fs.length - 1; i++) {
    const rm = middle + (R - middle) * (fs[i] + fs[i + 1]) / 2, n = Math.round((2 * Math.PI * rm) / (36 * m)), p0 = r() * 6.283;
    for (let k = 0; k < n; k++) {
      const th = p0 + ((k + (r() - 0.5) * 0.5) / n) * Math.PI * 2, th2 = th + ((r() - 0.5) * 14 * m) / rm;
      if (r() < 0.18 || gates.some(g => angGap(g, th) * rm < 14 * m)) continue;
      const blind = r() < 0.25, f1 = fs[i + 1] === 1 ? 0.97 : fs[i + 1];
      const a: V2 = [Math.cos(th) * (out(fs[i], th) + (i === 0 ? 2 * m : 0)), Math.sin(th) * (out(fs[i], th) + (i === 0 ? 2 * m : 0))];
      const e = blind ? 0.55 : 1, rb = out(fs[i], th2) + (out(f1, th2) - 4 * m - out(fs[i], th2)) * e;
      streets.push({ pts: [a, [Math.cos(th2) * rb, Math.sin(th2) * rb]], hw: (1.0 + r() * 0.5) * m });
    }
  }
  for (const s of streets) c.occ.line(s.pts, s.hw);

  // the market by the first entrance: stalls along the boulevard, cloth strung across it overhead
  marketStalls(c, streets[0].pts.slice(1, 5));

  // houses: along every street first, front to front and facing it, then smaller ones filling the blocks behind; a

  const slum = gates.length > 1 ? (gates[1] + angGap(gates[1], gates[2 % gates.length]) / 2) : r() * 6.283;
  const inSlum = (x: number, z: number) => angGap(Math.atan2(z, x), slum) < 0.5 && Math.hypot(x, z) > ringAt(Math.atan2(z, x)) * 0.55;
  const tryAt = (x: number, z: number, w: number, d: number, rot: number, poor: boolean, row: boolean) => {
    const dc = Math.hypot(x, z), ext = Math.max(w, d) / 2;
    if (dc + ext > ringAt(Math.atan2(z, x)) - 2 * m || dc - ext < middle) return false;
    const pad = (poor ? 0.5 : 0.2) * m;
    if (!c.occ.free(x, z, w, d, rot, pad)) return false;
    c.occ.mark(x, z, w, d, rot, pad);
    adobeHouse(c, x, z, w, d, rot, row || poor ? 1 : 1 + Math.floor(r() * 2.3), poor, undefined, false, MAT.adobe, 0.35);
    return true;
  };
  for (const s of streets) {
    for (let k = 0; k < s.pts.length - 1; k++) {
      const a = s.pts[k], b = s.pts[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
      for (const side of [-1, 1]) {
        let u = r() * 2 * m;
        while (u < len) {
          const px = a[0] + ux * u, pz = a[1] + uz * u, poor = inSlum(px, pz), row = !poor && r() < 0.1;
          const w = row ? (18 + r() * 10) * m : (poor ? 4 + r() * 2.5 : 5.5 + r() * 4.5) * m;
          const d = row ? (7 + r() * 1.5) * m : (poor ? 4.5 + r() * 2.5 : 6.5 + r() * 4.5) * m;
          const off = (s.hw + 0.6 * m + d / 2) * side;
          if (tryAt(px + ux * w / 2 - uz * off, pz + uz * w / 2 + ux * off, w, d, rot, poor, row)) u += w + 0.35 * m;
          else u += 1.5 * m;
        }
      }
    }
  }
  for (let k = 0; k < 30000; k++) {
    const th = r() * Math.PI * 2, rad = Math.sqrt(r()) * ringAt(th), x = Math.cos(th) * rad, z = Math.sin(th) * rad, poor = inSlum(x, z);
    const w = (poor ? 3.5 + r() * 2.5 : 4.5 + r() * 3.5) * m, d = (poor ? 3.5 + r() * 2.5 : 4.5 + r() * 3.5) * m;
    tryAt(x, z, w, d, th + (r() < 0.5 ? 0 : Math.PI / 2) + (r() - 0.5) * 0.2, poor, false);
  }
}

function marketStalls(c: Ctx, mk: V2[], cloth = true) {
  const { r, m } = c;
  for (let i = 0; i < mk.length - 1; i++) {
    const a = mk[i], b = mk[i + 1], rot = Math.atan2(b[1] - a[1], b[0] - a[0]), len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let u = 2 * m; u < len - 2 * m; u += 6.5 * m) {
      const x = a[0] + ((b[0] - a[0]) * u) / len, z = a[1] + ((b[1] - a[1]) * u) / len;
      for (const side of [-1, 1]) {
        const q = place(x, z, rot, 0, side * 3.2 * m), sv = r(), sb = baseUnder(c, q[0], q[1], 4 * m, 3 * m, rot);
        box(c.solids, q[0], q[1], 3.4 * m, 2.2 * m, sb, 1.1 * m, rot, { mat: MAT.wood, v: sv, size: 6 * m, base: sb });
        const cl = place(q[0], q[1], rot, 0, -side * 0.4 * m);
        gableRoof(c.solids, cl[0], cl[1], 4 * m, 3.2 * m, sb + 2.3 * m, sb + 2.8 * m, rot, { mat: MAT.cloth, v: sv, size: 6 * m, base: sb }, null, 0.3 * m);
      }
      if (cloth && r() < 0.6) {   // a sheet of cloth across the street, sagging a little, from roof to roof
        const sb = c.ground.at(c.cx + x, c.cz + z), sv = r(), y = sb + (6 + r() * 2) * m, hw = 9 * m, wd = (1.6 + r()) * m;
        const P = (along: number, across: number, dy: number): [number, number, number] => {
          const q = place(x, z, rot, along, across);
          return [q[0], y + dy, q[1]];
        };
        const part: Part = { mat: MAT.cloth, v: sv, size: 2 * hw, base: sb };
        for (const [s0, s1] of [[-1, 0], [0, 1]]) {
          const d0 = s0 === 0 ? -0.8 * m : 0, d1 = s1 === 0 ? -0.8 * m : 0;
          c.solids.quad(P(-wd, s0 * hw, d0), P(wd, s0 * hw, d0), P(wd, s1 * hw, d1), P(-wd, s1 * hw, d1),
            [0, 0], [2 * wd, 0], [2 * wd, hw], [0, hw], part, [0, 1, 0]);
        }
      }
    }
  }
}

function craterRim(c: Ctx, ringAt: (th: number) => number, gates: number[]) {
  const { r, m } = c, R = c.t.radius;
  const crack = 7 * m;

  const layers = [

    { a: -3, b: 34, lo: 90, hi: 150, w: 42, flat: 0.78 },
    { a: 24, b: 66, lo: 50, hi: 95, w: 50, flat: 0.8 },
    { a: 56, b: 100, lo: 12, hi: 34, w: 56, flat: 0.8 },
  ];
  for (const L of layers) {
    const n = Math.round((2 * Math.PI * R) / (L.w * m)), ph = r() * 6.283;
    for (let k = 0; k < n; k++) {
      const th = ph + ((k + (r() - 0.5) * 0.3) / n) * Math.PI * 2, dth = (Math.PI / n) * (1.15 + r() * 0.25);
      // the cracks: a shard reaching into one is cut back to the crack's side
      let t0 = th - dth, t1 = th + dth;
      for (const g of gates) {
        const dg = Math.atan2(Math.sin(g - th), Math.cos(g - th)), gap = crack / R;
        if (Math.abs(dg) > dth + gap) continue;
        if (dg <= 0) t0 = Math.max(t0, th + dg + gap); else t1 = Math.min(t1, th + dg - gap);
      }
      if (t1 - t0 < dth * 0.5) continue;
      const tm = (t0 + t1) / 2, r0 = ringAt(tm) + L.a * m, r1 = ringAt(tm) + (L.b + r() * 8) * m;
      const P = (a: number, rad: number): V2 => [Math.cos(a) * rad, Math.sin(a) * rad];
      const cx = Math.cos(tm) * (r0 + r1) / 2, cz = Math.sin(tm) * (r0 + r1) / 2;
      const ringPts = [P(t0, r0), P(tm, r0 - 2 * m), P(t1, r0), P(t1 + 0.1 * dth, r1), P(tm, r1 + 4 * m), P(t0 - 0.1 * dth, r1)]
        .map(([x, z]): V2 => [x - cx, z - cz]);
      const base = baseUnder(c, cx, cz, r1 - r0, (t1 - t0) * r0, tm) - 1 * m;
      const h = (L.lo + r() * (L.hi - L.lo)) * m;
      // the top leans a little down and outwards, the inner edge highest; a low ridge, not a point
      const f = L.flat, tops = [f + (1 - f) * r(), 0.95 + 0.05 * r(), f + (1 - f) * r(), f * 0.8 + 0.1 * r(), f * 0.85 + 0.1 * r(), f * 0.8 + 0.1 * r()].map(k => base + h * k);
      const inward: V2 = [-Math.cos(tm) * (r1 - r0) * 0.15, -Math.sin(tm) * (r1 - r0) * 0.15];
      shard(c.solids, cx, cz, ringPts, base, tops, base + h * (1.0 + 0.04 * r()), { mat: MAT.crag, v: r(), size: h, base }, 0.86, inward);
    }
  }
  // nothing is built under the rim
  for (let k = 0; k < 180; k++) {
    const th = (k / 180) * Math.PI * 2, rr = ringAt(th);
    c.occ.line([[Math.cos(th) * (rr - 2 * m), Math.sin(th) * (rr - 2 * m)], [Math.cos(th) * (rr + 100 * m), Math.sin(th) * (rr + 100 * m)]], 2 * m);
  }
}

function ruinedCastle(c: Ctx, x: number, z: number): number {
  const { r, m } = c, v = r(), size = 120 * m;
  const rr = 44 * m, ringPts: V2[] = [];
  for (let k = 0; k < 14; k++) {
    const th = (k / 14) * Math.PI * 2, j = 0.9 + 0.16 * r();
    ringPts.push([Math.cos(th) * rr * j, Math.sin(th) * rr * j]);
  }

  const base = baseUnder(c, x, z, 2 * rr, 2 * rr, 0) - 0.5 * m, rockH = 35 * m, top = base + rockH;
  prism(c.solids, x, z, ringPts.map(([a, b]): V2 => [a * 1.18, b * 1.18]), base, rockH * 0.45, { mat: MAT.rock, v, size, base }, { mat: MAT.rock, v, size, base }, 0.86);
  prism(c.solids, x, z, ringPts, base + rockH * 0.45 - 0.3 * m, rockH * 0.55 + 0.3 * m, { mat: MAT.rock, v: v * 0.8, size, base }, { mat: MAT.black, v: 0.2, size, base }, 0.95);
  c.occ.disc(x, z, rr * 1.27 + 3 * m);
  const P = (mat: number, vv = v): Part => ({ mat, v: vv, size, base: top });
  // the thick curtain wall round the platform's rim, broken in places (half-destroyed)
  const wallR = rr * 0.86;
  const nW = 18;
  for (let k = 0; k < nW; k++) {
    const a0 = (k / nW) * Math.PI * 2, a1 = ((k + 1) / nW) * Math.PI * 2;
    const pa: V2 = [x + Math.cos(a0) * wallR, z + Math.sin(a0) * wallR], pb: V2 = [x + Math.cos(a1) * wallR, z + Math.sin(a1) * wallR];
    const broken = r() < 0.22, h = (broken ? 3 + r() * 4 : 13 + r() * 3) * m;
    const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) + 2 * m;
    box(c.solids, (pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, len, 7 * m, top - 0.5 * m, h, Math.atan2(pb[1] - pa[1], pb[0] - pa[0]), P(MAT.black), P(MAT.black, 0.3));
    if (k % 3 === 0 && !broken) {
      const tb = top - 0.5 * m, th = 20 * m;
      box(c.solids, pa[0], pa[1], 10 * m, 10 * m, tb, th, a0, P(MAT.black));
      pyramid(c.solids, pa[0], pa[1], 10 * m, 10 * m, tb + th, tb + th + 7 * m, a0, P(MAT.gold), 0.5 * m);
    }
  }
  // the keep: a great hall and a crowd of towers, tall and thin, black; the whole ones capped in gold, the broken
  // ones ending in jagged stumps
  const rot = r() * Math.PI;
  box(c.solids, x, z, 30 * m, 20 * m, top - 0.5 * m, 22 * m, rot, P(MAT.black), P(MAT.black, 0.4));
  hipRoof(c.solids, x, z, 30 * m, 20 * m, top + 21.5 * m, top + 31 * m, rot, P(MAT.gold, 0.3), 0.8 * m);
  const towers = 13;
  for (let k = 0; k < towers; k++) {
    const a = r() * Math.PI * 2, d = (6 + r() * 22) * m;
    const tx = x + Math.cos(a) * d, tz = z + Math.sin(a) * d, s2 = (5 + r() * 5) * m;
    const broken = r() < 0.4, h = (broken ? 18 + r() * 22 : 34 + r() * 46) * m, tr = r() * Math.PI;
    box(c.solids, tx, tz, s2, s2, top - 0.5 * m, h, tr, P(MAT.black, r()));
    if (!broken) {
      pyramid(c.solids, tx, tz, s2 + 1 * m, s2 + 1 * m, top - 0.5 * m + h, top - 0.5 * m + h + s2 * (1.6 + r()), tr, P(MAT.gold, r()), 0.4 * m);
    } else {
      // a broken top: a few jagged teeth of the walls left standing
      const y0 = top - 0.5 * m + h;
      for (let j = 0; j < 3; j++) {
        const q = place(tx, tz, tr, (r() - 0.5) * s2 * 0.6, (r() - 0.5) * s2 * 0.6), e = s2 * 0.22;
        const pts: V2[] = [[-e, -e], [e, -e], [e, e], [-e, e]];
        shard(c.solids, q[0], q[1], pts, y0 - 0.2 * m, pts.map(() => y0 + (1 + r() * 3) * m), y0 + (3 + r() * 5) * m, P(MAT.black, 0.1), 0.6);
      }
    }
  }
  return rr;
}

function adobeHouse(c: Ctx, x: number, z: number, w: number, d: number, rot: number, storeys: number, poor: boolean, variant?: number, hill = false, mat: number = MAT.adobe, awning = 0) {
  const { r, m } = c, v = variant ?? (poor ? r() * 0.25 : 0.3 + r() * 0.7), base = baseUnder(c, x, z, w, d, rot);

  const h = storeys * 3.2 * m + 0.6 * m + (hill ? riseUnder(c, x, z, w, d, rot) : 0), size = Math.max(w, d, h);
  const wall: Part = { mat, v, size, base };
  box(c.solids, x, z, w, d, base, h, rot, wall, wall);
  if (poor && r() < 0.5) {   // a lean-to of boards over part of it
    const q = place(x, z, rot, 0, d * 0.25);
    gableRoof(c.solids, q[0], q[1], w * 0.9, d * 0.5, base + h, base + h + 0.6 * m, rot, { mat: MAT.shingle, v: r() * 0.3, size, base }, null, 0.3 * m);
  } else if (!poor && storeys >= 1 && r() < 0.45) {   // an upper storey set back, leaving a roof terrace
    const uw = w * (0.45 + r() * 0.3), ud = d * (0.5 + r() * 0.3);
    const q = place(x, z, rot, (r() - 0.5) * (w - uw), (r() - 0.5) * (d - ud));
    box(c.solids, q[0], q[1], uw, ud, base + h - 0.1 * m, 3.2 * m, rot, wall, wall);
  } else if (!poor && awning > 0 && r() < awning) {   // a cloth on four poles over part of the roof, sloping a little
    const aw = w * (0.45 + r() * 0.3), ad = d * (0.45 + r() * 0.3), y = base + h + 2.3 * m, sv = r();
    const q = place(x, z, rot, (r() - 0.5) * (w - aw), (r() - 0.5) * (d - ad));
    const P = (a: number, b: number, dy: number): [number, number, number] => {
      const p = place(q[0], q[1], rot, a, b);
      return [p[0], y + dy, p[1]];
    };
    c.solids.quad(P(-aw / 2, -ad / 2, 0), P(aw / 2, -ad / 2, 0), P(aw / 2, ad / 2, -0.5 * m), P(-aw / 2, ad / 2, -0.5 * m),
      [0, 0], [aw, 0], [aw, ad], [0, ad], { mat: MAT.cloth, v: sv, size, base }, [0, 1, 0]);
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = place(q[0], q[1], rot, (a * aw) / 2.1, (b * ad) / 2.1);
      box(c.solids, p[0], p[1], 0.25 * m, 0.25 * m, base + h, y - base - h - (b > 0 ? 0.5 * m : 0), rot, { mat: MAT.wood, v: sv, size, base });
    }
  }
}

// --- Demon Continent city (the cities on the road from Rikarisu to Wind Port) ------------------------------------

function demonLand(c: Ctx, ringAt: (th: number) => number, gates: number[]) {
  const { r, m } = c, R = c.t.radius;
  const at = (x: number, z: number) => c.ground.at(c.cx + x, c.cz + z);
  const placed: [number, number, number][] = [];
  const clear = (x: number, z: number, s: number) => {
    const th = Math.atan2(z, x), d = Math.hypot(x, z);
    if (d - s < ringAt(th) + 30 * m) return false;
    if (gates.some(g => angGap(g, th) * d < s + 50 * m + 0.12 * d)) return false;   // the road out of each gate
    if (c.roads.some(sg => segDist([x, z], sg.a, sg.b) < s + 40 * m)) return false;
    if (c.ground.canopyAt(c.cx + x, c.cz + z) > 0) return false;   // the official map's forests
    return placed.every(([px, pz, ps]) => Math.hypot(px - x, pz - z) > ps + s + 15 * m);
  };
  // an irregular outline: n points, half size s, stretched by el, turned by ph; lumpy (bays and spurs)
  const blob = (s: number, n: number, el: number, ph: number): V2[] => {
    const k1 = r() * 6.3, k2 = r() * 6.3;
    return Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2, j = s * (0.86 + 0.16 * Math.sin(3 * a + k1) + 0.1 * Math.sin(5 * a + k2) + 0.12 * (r() - 0.5));
      const u = Math.cos(a) * j * el, v = Math.sin(a) * j;
      return [u * Math.cos(ph) - v * Math.sin(ph), u * Math.sin(ph) + v * Math.cos(ph)];
    });
  };
  const low = (x: number, z: number, foot: V2[]) => Math.min(at(x, z), ...foot.map(([u, v]) => at(x + u, z + v))) - 1 * m;
  // a table of rock: a slope of scree, then a cliff to a flat top (the shader lays the rock's bands on its faces)
  const table = (x: number, z: number, foot: V2[], H: number, scree: number, taper: number) => {
    const b = low(x, z, foot), v = r(), sh = scree * H;
    const lo: Part = { mat: MAT.desertrock, v, size: H, base: b }, hi: Part = { mat: MAT.desertrock, v: (v + 0.37) % 1, size: H, base: b };
    prism(c.solids, x, z, foot.map(([u, w]): V2 => [u * 1.2, w * 1.2]), b, sh, lo, lo, 0.76);
    prism(c.solids, x, z, foot.map(([u, w]): V2 => [u * 0.9, w * 0.9]), b + sh - 0.3 * m, H - sh, hi, hi, taper);
  };
  for (let k = 0, n = 0, want = 6 + Math.floor(r() * 4); k < 500 && n < want; k++) {   // mesas
    const th = r() * Math.PI * 2, d = R * (1.5 + r() * 3.5), x = Math.cos(th) * d, z = Math.sin(th) * d;
    const s = (30 + r() * 40) * m, el = 1.2 + r() * 1.3;
    if (!clear(x, z, s * el * 1.15)) continue;
    placed.push([x, z, s * el * 1.15]); n++;
    table(x, z, blob(s, 18, el, r() * Math.PI), (50 + r() * 60) * m, 0.25 + r() * 0.1, 0.95);
  }
  for (let k = 0, n = 0, want = 2 + Math.floor(r() * 3); k < 300 && n < want; k++) {   // buttes: tall and narrow
    const th = r() * Math.PI * 2, d = R * (1.8 + r() * 3.5), x = Math.cos(th) * d, z = Math.sin(th) * d, s = (12 + r() * 12) * m;
    if (!clear(x, z, s * 1.4)) continue;
    placed.push([x, z, s * 1.4]); n++;
    table(x, z, blob(s, 12, 1 + r() * 0.5, r() * Math.PI), (60 + r() * 55) * m, 0.3, 0.9);
  }
  // broken ridges further out along the ring: overlapping tables and spires of uneven height, a ragged skyline
  for (let k = 0, n = 0, want = 2 + Math.floor(r() * 2); k < 300 && n < want; k++) {
    const th = r() * Math.PI * 2, d = R * (4.5 + r() * 2.3), len = 8 + Math.floor(r() * 8);
    const parts: [number, number, number][] = [];
    let a = th - (len * 22 * m) / 2 / d;
    for (let i = 0; i < len; i++) {
      const s = (16 + r() * 22) * m, dd = d + (r() - 0.5) * 40 * m;
      a += (s * 1.1) / d;
      const x = Math.cos(a) * dd, z = Math.sin(a) * dd;
      if (!clear(x, z, s * 0.7)) { parts.length = 0; break; }
      parts.push([x, z, s]);
    }
    if (parts.length < 5) continue;
    n++;
    for (const [x, z, s] of parts) placed.push([x, z, s * 0.7]);
    parts.forEach(([x, z, s], i) => {
      const mid = 1 - Math.abs(i / (parts.length - 1) - 0.5) * 1.3, H = (30 + r() * 60) * m * (0.45 + 0.55 * mid);
      if (r() < 0.3) {   // a broken spire
        const foot = blob(s * 0.8, 9, 1 + r() * 0.4, r() * Math.PI), b = low(x, z, foot);
        shard(c.solids, x, z, foot, b, foot.map(() => b + H * (0.55 + 0.3 * r())), b + H * 1.15, { mat: MAT.desertrock, v: r(), size: H, base: b }, 0.55, [(r() - 0.5) * s * 0.4, (r() - 0.5) * s * 0.4]);
      } else table(x, z, blob(s, 12, 1.2 + r() * 0.8, a + Math.PI / 2 + (r() - 0.5) * 0.6), H, 0.3 + r() * 0.15, 0.8 + r() * 0.15);
    });
  }
  // boulders on the stony ground round the wall
  for (let k = 0, n = 0; k < 600 && n < 60; k++) {
    const th = r() * Math.PI * 2, d = R * (1.15 + r() * 2.6), x = Math.cos(th) * d, z = Math.sin(th) * d, s = (1.5 + r() * 4.5) * m;
    if (!clear(x, z, s)) continue;
    n++;
    const foot = blob(s, 7, 1 + r() * 0.5, r() * Math.PI), b = low(x, z, foot) + 0.5 * m, h = s * (0.8 + r() * 0.8);
    shard(c.solids, x, z, foot, b, foot.map(() => b + h * (0.55 + 0.3 * r())), b + h, { mat: MAT.desertrock, v: r(), size: 2 * s, base: b }, 0.6, [0, 0]);
  }
}

function demonCity(c: Ctx) {
  const { t, shape, r, m } = c, R = t.radius;
  const ringAt = (th: number) => R * wallRing(shape, th);
  const at = (th: number): V2 => [Math.cos(th) * ringAt(th), Math.sin(th) * ringAt(th)];
  const inTown = (x: number, z: number, pad = 0) => Math.hypot(x, z) < ringAt(Math.atan2(z, x)) - pad;
  const gates = ringGates(c, ringAt, 2, 4);

  // the wall: mud and stone 4.5 m tall, a squat square tower about every 60 m; at each gate two towers with a
  // lintel between them, the road running through the opening
  const wallH = 4.5 * m, thick = 2.2 * m, gw = 7 * m;
  const nT = Math.max(6, Math.round((2 * Math.PI * R) / (60 * m)));
  const marks: { th: number; gate: boolean }[] = gates.map(th => ({ th, gate: true }));
  for (let k = 0; k < nT; k++) {
    const th = Math.atan2(Math.sin((k / nT) * Math.PI * 2 + shape.phases[0]), Math.cos((k / nT) * Math.PI * 2 + shape.phases[0]));
    if (!gates.some(g => angGap(g, th) * R < 26 * m)) marks.push({ th, gate: false });
  }
  marks.sort((a, b) => a.th - b.th);
  for (let k = 0; k < marks.length; k++) {
    const A = marks[k], B = marks[(k + 1) % marks.length];
    let th1 = B.th;
    if (th1 <= A.th) th1 += Math.PI * 2;
    const t0 = A.th + (A.gate ? gw / R : 0), t1 = th1 - (B.gate ? gw / R : 0);
    const pieces = Math.max(1, Math.ceil(((t1 - t0) * R) / (10 * m)));   // short pieces, stepping on a slope
    for (let i = 0; i < pieces; i++) {
      const ta = t0 + ((t1 - t0) * i) / pieces, tb = t0 + ((t1 - t0) * (i + 1)) / pieces;
      const pa = at(ta), pb = at(tb), mx = (pa[0] + pb[0]) / 2, mz = (pa[1] + pb[1]) / 2;
      const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) + 0.5 * m, rot = Math.atan2(pb[1] - pa[1], pb[0] - pa[0]);
      const base = baseUnder(c, mx, mz, len, thick, rot), v = 0.25 + r() * 0.2, size = Math.max(len * 0.5, wallH * 1.6);
      const part: Part = { mat: MAT.mudwall, v, size, base };
      box(c.solids, mx, mz, len, thick, base, wallH + riseUnder(c, mx, mz, len, thick, rot), rot, part, part);
      c.occ.line([pa, pb], thick / 2 + 3.5 * m);   // the wall and the lane inside it
    }
  }
  for (const k of marks) {
    const p = at(k.th), rot = k.th + Math.PI / 2, v = 0.2 + r() * 0.2;
    if (k.gate) {
      const base = baseUnder(c, p[0], p[1], 2 * gw, 7 * m, rot), rise = riseUnder(c, p[0], p[1], 2 * gw, 7 * m, rot);
      const size = 12 * m, part: Part = { mat: MAT.mudwall, v, size, base };
      for (const s of [-1, 1]) {
        const q = place(p[0], p[1], rot, s * (gw - 2.4 * m), 0);
        box(c.solids, q[0], q[1], 4.8 * m, 7 * m, base, 7.5 * m + rise, rot, part, part);
      }
      box(c.solids, p[0], p[1], 2 * gw - 9.6 * m, 6 * m, base + rise + 4.6 * m, 2.2 * m, rot, part, part);   // the lintel
      c.occ.disc(p[0], p[1], gw + 2 * m);
    } else {
      const base = baseUnder(c, p[0], p[1], 4.4 * m, 4.4 * m, rot), part: Part = { mat: MAT.mudwall, v, size: 9 * m, base };
      box(c.solids, p[0], p[1], 4.4 * m, 4.4 * m, base, 6.4 * m + riseUnder(c, p[0], p[1], 4.4 * m, 4.4 * m, rot), rot, part, part);
    }
  }

  // the market square in the middle: stalls in a ring round it; the guild on its edge, facing in
  const sq = 0.14 * R;
  const ring = (rad: (th: number) => number, n = 72): V2[] => Array.from({ length: n + 1 }, (_, i) => {
    const th = (i / n) * Math.PI * 2;
    return [Math.cos(th) * rad(th), Math.sin(th) * rad(th)] as V2;
  });
  marketStalls(c, ring(() => sq * 0.6, 9), false);   // nine sides, each long enough for a stall each side
  c.occ.disc(0, 0, sq);
  // the guild between two gates (the widest gap), at the square's edge
  let gth = r() * Math.PI * 2, best = -1;
  for (let k = 0; k < 24; k++) {
    const th = (k / 24) * Math.PI * 2, gap = Math.min(...gates.map(g => angGap(g, th)));
    if (gap > best) { best = gap; gth = th; }
  }
  {
    const W = 24 * m, D = 16 * m, d = sq + D / 2 + 3 * m, x = Math.cos(gth) * d, z = Math.sin(gth) * d, rot = gth + Math.PI / 2;
    const base = baseUnder(c, x, z, W, D, rot), v = 0.55 + r() * 0.2, part: Part = { mat: MAT.adobe, v, size: W, base };
    const gh = 10.2 * m + riseUnder(c, x, z, W, D, rot);
    box(c.solids, x, z, W, D, base, gh, rot, part, part);
    const q = place(x, z, rot, (r() - 0.5) * 6 * m, 2 * m);
    box(c.solids, q[0], q[1], 10 * m, 8 * m, base + gh - 0.1 * m, 3.2 * m, rot, part, part);   // a room on the roof terrace
    const door = place(x, z, rot, 0, -D / 2 - 0.05 * m);
    box(c.solids, door[0], door[1], 3.6 * m, 0.1 * m, base, 4 * m, rot, { mat: MAT.dark, v, size: W, base });
    c.occ.mark(x, z, W, D, rot, 1.5 * m);
  }

  // streets: from each gate to the square, a ring street half way out, lanes from the square outwards
  const streets: { pts: V2[]; hw: number }[] = [];
  for (const g of gates) {
    const bend = (r() - 0.5) * 0.4, pts: V2[] = [];
    for (let i = 0; i <= 10; i++) {
      const k = i / 10, rad = (ringAt(g) + 12 * m) * (1 - k) + sq * k, th = g + bend * Math.sin(Math.PI * k);
      pts.push([Math.cos(th) * rad, Math.sin(th) * rad]);
    }
    streets.push({ pts, hw: 3.6 * m });
  }
  streets.push({ pts: ring(() => sq + 1 * m), hw: 3 * m });
  streets.push({ pts: ring(th => sq + (ringAt(th) - sq) * 0.52), hw: 2.4 * m });
  const al = Math.round((2 * Math.PI * R) / (30 * m));
  for (let k = 0; k < al; k++) {
    const th0 = (k / al) * Math.PI * 2 + r() * 0.12, pts: V2[] = [];
    if (gates.some(g => angGap(g, th0) * R < 14 * m)) continue;
    let th = th0, rad = sq + 3 * m;
    while (rad < ringAt(th0) - 6 * m) {
      pts.push([Math.cos(th) * rad, Math.sin(th) * rad]);
      rad += (9 + r() * 6) * m;
      th += ((r() - 0.5) * 14 * m) / rad;
    }
    if (pts.length > 1) streets.push({ pts, hw: (1.1 + r() * 0.5) * m });
  }
  for (const s of streets) c.occ.line(s.pts, s.hw);

  // the houses: along every street first, facing it, then smaller ones filling the blocks behind
  const tryAt = (x: number, z: number, w: number, d: number, rot: number) => {
    if (!inTown(x, z, Math.max(w, d) / 2 + 3 * m)) return false;
    if (!c.occ.free(x, z, w, d, rot, 0.3 * m)) return false;
    c.occ.mark(x, z, w, d, rot, 0.3 * m);
    adobeHouse(c, x, z, w, d, rot, 1 + Math.floor(r() * 2.2), false, undefined, true, MAT.adobe, 0.35);
    return true;
  };
  for (const s of streets) {
    for (let k = 0; k < s.pts.length - 1; k++) {
      const a = s.pts[k], b = s.pts[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
      if (len < 1e-9) continue;
      const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
      for (const sd of [-1, 1]) {
        let u = r() * 2 * m;
        while (u < len) {
          const w = (5.5 + r() * 4.5) * m, d = (6 + r() * 4.5) * m, off = (s.hw + 0.6 * m + d / 2) * sd;
          if (tryAt(a[0] + ux * (u + w / 2) - uz * off, a[1] + uz * (u + w / 2) + ux * off, w, d, rot)) u += w + 0.4 * m; else u += 1.6 * m;
        }
      }
    }
  }
  for (let k = 0; k < 14000; k++) {
    const th = r() * Math.PI * 2, rad = Math.sqrt(r()) * ringAt(th), s0 = 4.5 + r() * 3.5;
    tryAt(Math.cos(th) * rad, Math.sin(th) * rad, s0 * m, s0 * m * (0.9 + r() * 0.3), th + (r() < 0.5 ? 0 : Math.PI / 2) + (r() - 0.5) * 0.3);
  }
  demonLand(c, ringAt, gates);
}

// --- Port town (Wind Port, Zant Port, West Port, East Port) -----------------------------------------------------

/** How far the land reaches from (cx, cz) in each of n directions (cells; Infinity when there is no sea within
 *  reach): where the ground as drawn first goes under the sea's level. */
function shoreDistances(ground: Ground, cx: number, cz: number, n: number, reach: number, step: number): number[] {
  const out: number[] = [], sea = ground.sea;
  for (let k = 0; k < n; k++) {
    const th = (k / n) * Math.PI * 2, dx = Math.cos(th), dz = Math.sin(th);
    let s = Infinity;
    for (let d = 0; d <= reach; d += step) {
      if (ground.at(cx + dx * d, cz + dz * d) >= sea) continue;
      let lo = Math.max(0, d - step), hi = d;
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        if (ground.at(cx + dx * mid, cz + dz * mid) >= sea) lo = mid; else hi = mid;
      }
      s = (lo + hi) / 2;
      break;
    }
    out.push(s);
  }
  return out;
}

/** Where a port stands as the ground is drawn: the land mesh has a vertex only every 0.03 cells, so its waterline can
 *  lie a few hundred town metres off the traced coast the port was placed by (place_pos.py shore). A port whose drawn
 *  shore lies beyond its edge moves towards it until the harbour is at its edge again (the place's data stay). */
function portCentre(ground: Ground, t: TownInfo): [number, number] {
  const R = t.radius, n = 120, sd = shoreDistances(ground, t.x, t.y, n, 5 * R, 3 * STYLE.towns.unitCells);
  let k0 = 0;
  for (let k = 1; k < n; k++) if (sd[k] < sd[k0]) k0 = k;
  if (!(sd[k0] > 0.85 * R) || sd[k0] === Infinity) return [t.x, t.y];
  const th = (k0 / n) * Math.PI * 2, shift = sd[k0] - 0.65 * R;
  return [t.x + Math.cos(th) * shift, t.y + Math.sin(th) * shift];
}

function portTown(c: Ctx) {
  const { t, r, m } = c, R = t.radius, sea = c.ground.sea, stone = t.look === 'mud-stone';

  // low houses under dark tiled roofs, tiered pagodas, a palace of tiered halls on a walled terrace above the town
  const east = t.look === 'king-dragon';

  // farmland round it over the low coastal plain the bake had made one wide beach (paint fields 6), the

  const bh = t.look === 'biheiril';
  const ringAt = (th: number) => R * wallRing(c.shape, th);
  const n = 120, sd = shoreDistances(c.ground, c.cx, c.cz, n, 2.6 * R, 1.5 * m);
  const dirOf = (k: number): V2 => [Math.cos((k / n) * Math.PI * 2), Math.sin((k / n) * Math.PI * 2)];
  // the harbour faces the nearest sea
  let fx = 0, fz = 0;
  sd.forEach((s, k) => { if (s < 1.8 * R) { const w = 1.8 * R - s, d = dirOf(k); fx += d[0] * w; fz += d[1] * w; } });
  const face = Math.atan2(fz, fx), kf = ((Math.round((face / (Math.PI * 2)) * n) % n) + n) % n;
  // the waterfront: the run of directions round the face where the shore lies inside the town
  const run: number[] = [kf];
  for (const dk of [-1, 1]) {
    for (let i = 1; i < n / 2; i++) {
      const k = (((kf + dk * i) % n) + n) % n;
      if (!(sd[k] < 1.15 * ringAt((k / n) * Math.PI * 2))) break;
      if (dk < 0) run.unshift(k); else run.push(k);
    }
  }
  const shore: V2[] = run.filter(k => sd[k] < Infinity).map(k => [dirOf(k)[0] * sd[k], dirOf(k)[1] * sd[k]]);
  const isLand = (x: number, z: number, pad = 0.6 * m) => c.ground.at(c.cx + x, c.cz + z) > sea + pad;
  const inTown = (x: number, z: number) => Math.hypot(x, z) < ringAt(Math.atan2(z, x));

  // the town's frame: F towards the sea, the streets up from the harbour along -F, the rest across
  const F: V2 = [Math.cos(face), Math.sin(face)];
  const inward = (p: V2, d: number): V2 => [p[0] - F[0] * d, p[1] - F[1] * d];
  // each stretch of shore: its normal towards the water
  const segs = shore.slice(0, -1).map((a, i) => {
    const b = shore[i + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let nx = -(b[1] - a[1]) / (len || 1), nz = (b[0] - a[0]) / (len || 1);
    if (nx * F[0] + nz * F[1] < 0) { nx = -nx; nz = -nz; }
    return { a, b, len, nx, nz, rot: Math.atan2(b[1] - a[1], b[0] - a[0]) };
  }).filter(g => g.len > 0.3 * m && g.len < 40 * m);

  // and its church; from here on the town stands on the hill
  if (t.look === 'zant' && shore.length > 8 && segs.length > 4) c = zantShore(c, F, shore, segs, R, inTown);

  // the quay: stone along the shore, its top a little over the water; the strip behind it kept open
  const quayTop = sea + 1.8 * m;
  for (const g of segs) {
    const mx = (g.a[0] + g.b[0]) / 2, mz = (g.a[1] + g.b[1]) / 2, v = r();
    const part: Part = { mat: MAT.stone, v, size: 30 * m, base: sea - 4 * m };
    box(c.solids, mx + g.nx * 1.5 * m, mz + g.nz * 1.5 * m, g.len + 1.2 * m, 8 * m, sea - 4 * m, quayTop - sea + 4 * m, g.rot, part, { mat: MAT.cobble, v, size: 30 * m, base: sea - 4 * m });
    c.occ.line([[g.a[0] - g.nx * 12 * m, g.a[1] - g.nz * 12 * m], [g.b[0] - g.nx * 12 * m, g.b[1] - g.nz * 12 * m]], 9 * m);
  }

  // piers out into the water every 30 to 45 m along the quay, ships moored at them, more at anchor in the bay
  const shipAt = (x: number, z: number, rot: number, len: number) => {
    const hb = len * 0.3;
    for (const [a, b] of [[0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5], [0, 0]]) {
      const q = place(x, z, rot, a * len, b * hb * 2);
      if (isLand(q[0], q[1], -0.8 * m) || !c.occ.free(q[0], q[1], 1 * m, 1 * m, 0)) return false;
    }
    ship(c, x, z, rot, len);
    c.occ.mark(x, z, len, hb * 2, rot, 1 * m);
    return true;
  };
  const big = t.size === 'city' || t.size === 'capital';
  let along = 10 * m + r() * 10 * m, piers = 0;
  for (const g of segs) {
    while (along < g.len) {
      const u = along / g.len, px = g.a[0] + (g.b[0] - g.a[0]) * u, pz = g.a[1] + (g.b[1] - g.a[1]) * u, o = Math.atan2(g.nz, g.nx);
      const L = (big ? 40 + r() * 30 : 28 + r() * 20) * m;
      // out over the water, as far as it stays water
      let reach = 0;
      for (let d = 4 * m; d <= L; d += 2 * m) { if (isLand(px + g.nx * d, pz + g.nz * d, 0)) break; reach = d; }
      if (reach > 16 * m) {
        pier(c, px, pz, o, reach);
        if (++piers % 2 === 0) { const cq = place(px, pz, o, reach * 0.78, 0); treadCrane(c, cq[0], cq[1], o); }   // every other pier (no draw, so the layout stays)
        for (const side of [-1, 1]) {
          if (r() < 0.25) continue;
          const sl = (big ? 20 + r() * 16 : 14 + r() * 12) * m, sq = place(px, pz, o, reach * (0.5 + r() * 0.25), side * (2.5 * m + sl * 0.16 + 1.2 * m));
          shipAt(sq[0], sq[1], o + (r() < 0.5 ? 0 : Math.PI), sl);
        }
      }
      along += (big ? 30 : 38) * m + r() * 14 * m;
    }
    along -= g.len;
  }
  for (let k = 0, made = 0; k < 60 && made < (big ? 7 : 3); k++) {   // at anchor further out
    const th = face + (r() - 0.5) * 1.4, d = ringAt(th) * (1.4 + r() * 0.9);
    if (shipAt(Math.cos(th) * d, Math.sin(th) * d, face + Math.PI / 2 + (r() - 0.5) * 0.8, (16 + r() * 18) * m)) made++;
  }

  if (bh && shore.length > 2) {

    // Latakia's tan stone, a lantern room under a cone, our judgment); its own draws
    const lr = rng(seedOf(t.id + '/light'));
    if (t.landmarks.some(l => l.kind === 'lighthouse')) {
      const end = lr() < 0.5 ? shore[0] : shore[shore.length - 1], q: V2 = [end[0] - F[0] * 6 * m, end[1] - F[1] * 6 * m];
      const b = Math.max(quayTop, c.ground.at(c.cx + q[0], c.cz + q[1])) - 0.3 * m, h = 28 * m, size = 40 * m;
      c.occ.disc(q[0], q[1], 9 * m);
      cylinder(c.solids, q[0], q[1], 6.5 * m, b - 3 * m, 4.5 * m, { mat: MAT.stone, v: 0.5, size, base: b }, 16);
      cylinder(c.solids, q[0], q[1], 4.6 * m, b, h, { mat: MAT.sandstone, v: 0.4, size, base: b }, 16);
      cylinder(c.solids, q[0], q[1], 5.6 * m, b + h, 0.8 * m, { mat: MAT.stone, v: 0.4, size, base: b }, 16);   // the gallery
      cylinder(c.solids, q[0], q[1], 3.2 * m, b + h + 0.8 * m, 3.6 * m, { mat: MAT.gold, v: 0.6, size, base: b }, 12);   // the lamp's glass
      cone(c.solids, q[0], q[1], 3.8 * m, b + h + 4.4 * m, b + h + 8 * m, { mat: MAT.slate, v: 0.4, size, base: b }, 12, 0.3 * m);
    }

    // houses, a fence of posts and rails round it
    if (t.landmarks.some(l => l.kind === 'fenced-wood')) for (let k = 0; k < 40; k++) {
      const th = face + Math.PI + (lr() - 0.5) * 1.6, d = ringAt(th) + (70 + lr() * 30) * m, x = Math.cos(th) * d, z = Math.sin(th) * d, fr = (55 + lr() * 15) * m;
      if (!isLand(x, z, 3 * m) || c.roads.some(sg => segDist([x, z], sg.a, sg.b) < fr + 8 * m)) continue;
      c.occ.disc(x, z, fr + 3 * m);
      const np = Math.round((2 * Math.PI * fr) / (3 * m));
      for (let i = 0; i < np; i++) {
        const a0 = (i / np) * Math.PI * 2, a1 = ((i + 1) / np) * Math.PI * 2, p0: V2 = [x + Math.cos(a0) * fr, z + Math.sin(a0) * fr], p1: V2 = [x + Math.cos(a1) * fr, z + Math.sin(a1) * fr];
        const b = c.ground.at(c.cx + p0[0], c.cz + p0[1]) - 0.2 * m, wood: Part = { mat: MAT.wood, v: 0.3 + lr() * 0.3, size: 6 * m, base: b };
        box(c.solids, p0[0], p0[1], 0.3 * m, 0.3 * m, b, 1.7 * m, a0, wood);
        const mid: V2 = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2], rot = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]), len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
        for (const y of [0.6, 1.3]) box(c.solids, mid[0], mid[1], len, 0.12 * m, b + y * m, 0.16 * m, rot, wood);
      }
      for (let i = 0; i < 260; i++) {
        const a = lr() * Math.PI * 2, rr = Math.sqrt(lr()) * (fr - 4 * m), tx = x + Math.cos(a) * rr, tz = z + Math.sin(a) * rr;
        if (lr() < 0.4) snowConifer(c, tx, tz, (2.6 + lr()) * m, (9 + lr() * 5) * m);
        else tree(c, tx, tz, (3.2 + lr() * 1.6) * m, (8 + lr() * 4) * m);
      }
      break;
    }
  }

  // streets: along the waterfront behind the quay, up from the harbour into the town, across at steps inland; the
  // road in from the land
  const streets: { pts: V2[]; hw: number }[] = [];
  streets.push({ pts: shore.map(p => inward(p, 17 * m)), hw: 4.5 * m });
  for (const step of [56, 104, 152, 200, 248]) {
    const pts = shore.map(p => inward(p, step * m)).filter(p => Math.hypot(p[0], p[1]) < 1.3 * R);
    if (pts.length > 2) streets.push({ pts, hw: 2.8 * m });
  }
  const ups: V2[] = [];   // where streets go up from the harbour: every 40 m or so along the shore
  for (let i = 0, acc = 20 * m; i < shore.length - 1; i++) {
    const a = shore[i], b = shore[i + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; acc < len; acc += (36 + r() * 10) * m) ups.push([a[0] + ((b[0] - a[0]) * acc) / len, a[1] + ((b[1] - a[1]) * acc) / len]);
    acc -= len;
  }
  for (const p of ups) {
    const pts: V2[] = [];
    for (let d = 17 * m; d < 2.5 * R; d += 10 * m) {
      const q = inward(p, d);
      if (!inTown(q[0], q[1])) { if (pts.length) break; else continue; }
      pts.push(q);
    }
    if (pts.length > 1) streets.push({ pts, hw: 2.4 * m });
  }
  for (const s of c.roads) streets.push({ pts: [s.a, s.b], hw: 4 * m });
  if (east) {
    const er = rng(seedOf(t.id + '/east'));
    for (let k = 0; k < 160; k++) {
      const th = face + Math.PI + (er() - 0.5) * 0.9, d = R * (0.45 + er() * 0.2), x = Math.cos(th) * d, z = Math.sin(th) * d;
      if (!inTown(x, z) || !isLand(x, z, 40 * m) || !c.occ.free(x, z, 96 * EAST_PALACE * m, 70 * EAST_PALACE * m, th + Math.PI / 2, 2 * m)) continue;
      c.occ.mark(x, z, 96 * EAST_PALACE * m, 70 * EAST_PALACE * m, th + Math.PI / 2, 2 * m);
      eastPalace(c, x, z, th + Math.PI / 2);
      break;
    }
  }
  for (const s of streets) c.occ.line(s.pts, s.hw);

  // the guild on the waterfront street where the road comes down to it (or mid-harbour), then the warehouses along it
  const front = streets[0].pts, mid = front[Math.floor(front.length / 2)];
  if (mid) {
    const o = Math.atan2(mid[1], mid[0]), q = inward(mid, 4.5 * m + 11 * m);
    if (c.occ.free(q[0], q[1], 26 * m, 18 * m, o + Math.PI / 2, 0.5 * m)) guildHall(c, q[0], q[1], o + Math.PI / 2);
  }

  const tr = rng(seedOf(t.id + '/tower'));   // its own draws, so the town's layout stays
  if (stone) for (let k = 0; k < 80; k++) {
    const th = face + Math.PI + (tr() - 0.5) * 1.6, d = R * (0.25 + tr() * 0.35), x = Math.cos(th) * d, z = Math.sin(th) * d;
    if (!inTown(x, z) || !isLand(x, z, 1.5 * m) || !c.occ.free(x, z, 9 * m, 9 * m, face, 0.5 * m)) continue;
    c.occ.mark(x, z, 9 * m, 9 * m, face, 0.5 * m);
    squareTower(c, x, z, face);
    break;
  }
  const fronts = (s: { pts: V2[]; hw: number }, pick: () => { w: number; d: number; build: (x: number, z: number, w: number, d: number, rot: number) => void }, sides = [-1, 1]) => {
    for (let k = 0; k < s.pts.length - 1; k++) {
      const a = s.pts[k], b = s.pts[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
      if (len < 1e-9) continue;
      const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
      for (const side of sides) {
        let u = r() * 2 * m;
        while (u < len) {
          const h = pick(), off = (s.hw + 0.6 * m + h.d / 2) * side;
          const x = a[0] + ux * (u + h.w / 2) - uz * off, z = a[1] + uz * (u + h.w / 2) + ux * off;
          if (tryAt(x, z, h.w, h.d, rot, h.build)) u += h.w + 0.4 * m; else u += 1.6 * m;
        }
      }
    }
  };
  const tryAt = (x: number, z: number, w: number, d: number, rot: number, build: (x: number, z: number, w: number, d: number, rot: number) => void) => {
    if (!inTown(x, z)) return false;
    for (const [a, b] of [[0.5, 0.5], [-0.5, 0.5], [0.5, -0.5], [-0.5, -0.5]]) {
      const q = place(x, z, rot, a * w, b * d);
      if (!isLand(q[0], q[1], 1.2 * m)) return false;
    }
    if (!c.occ.free(x, z, w, d, rot, 0.25 * m)) return false;
    c.occ.mark(x, z, w, d, rot, 0.25 * m);
    build(x, z, w, d, rot);
    return true;
  };
  const warehouse = () => ({ w: (16 + r() * 16) * m, d: (11 + r() * 5) * m, build: (x: number, z: number, w: number, d: number, rot: number) => storeHouse(c, x, z, w, d, rot) });

  if (east) {
    const er = rng(seedOf(t.id + '/east2'));
    let placed = 0;
    for (let k = 0; k < 400 && placed < 5; k++) {
      const th = er() * Math.PI * 2, d = R * (0.2 + er() * 0.7), x = Math.cos(th) * d, z = Math.sin(th) * d;
      if (!inTown(x, z) || !isLand(x, z, 8 * m) || !c.occ.free(x, z, 16 * m, 16 * m, th, 2 * m)) continue;
      c.occ.mark(x, z, 16 * m, 16 * m, th, 2 * m);
      pagoda(c, x, z, th, 5 + Math.floor(er() * 3), (9 + er() * 3) * m);
      placed++;
    }
    const sh = shore[Math.min(shore.length - 1, Math.floor(er() < 0.5 ? 1 : shore.length - 2))];
    if (sh) { const q = inward(sh, 9 * m); if (c.occ.free(q[0], q[1], 14 * m, 14 * m, face, 1 * m)) { c.occ.mark(q[0], q[1], 14 * m, 14 * m, face, 1 * m); pagoda(c, q[0], q[1], face, 6, 9 * m); } }
  }
  const home = () => {
    const w = (6 + r() * 4) * m, d = (8 + r() * 4) * m, wood = !stone || r() < 0.12;
    if (east) return { w, d, build: (x: number, z: number, ww: number, dd: number, rot: number) => eastHouse(c, x, z, ww, dd, rot) };
    if (bh) return { w, d, build: (x: number, z: number, ww: number, dd: number, rot: number) => biheirilHouse(c, x, z, ww, dd, rot, Math.hypot(x, z) / R, 1) };
    return { w, d, build: (x: number, z: number, ww: number, dd: number, rot: number) => wood
      ? woodHouse(c, x, z, ww, dd, rot, 2 + Math.floor(r() * 1.7), stone)
      : adobeHouse(c, x, z, ww, dd, rot, 1 + Math.floor(r() * 2.2), false, undefined, false, MAT.medina) };
  };

  if (stone) windPortShore(c, face, R);
  // the side of the waterfront street away from the water: the one towards the middle
  const s0 = streets[0];
  if (s0.pts.length > 1) {
    const a = s0.pts[0], b = s0.pts[1], side = ((b[0] - a[0]) * a[1] - (b[1] - a[1]) * a[0]) > 0 ? -1 : 1;
    fronts(s0, warehouse, [side]);
  }
  for (const s of streets.slice(1)) fronts(s, home);
  for (let k = 0; k < 16000; k++) {
    const th = r() * Math.PI * 2, rad = Math.sqrt(r()) * ringAt(th), h = home();
    tryAt(Math.cos(th) * rad, Math.sin(th) * rad, h.w * 0.85, h.d * 0.85, face + (r() < 0.5 ? 0 : Math.PI / 2) + (r() - 0.5) * 0.15, h.build);
  }
  // stalls and cargo on the quay
  for (let i = 1; i < shore.length - 1; i += 2) {
    const p = inward(shore[i], 6 * m), o = Math.atan2(p[1], p[0]) + Math.PI / 2, sb = Math.max(quayTop, c.ground.at(c.cx + p[0], c.cz + p[1]));
    if (r() < 0.5) {
      const sv = r();
      box(c.solids, p[0], p[1], 3.4 * m, 2.2 * m, sb, 1.1 * m, o, { mat: MAT.wood, v: sv, size: 6 * m, base: sb });
      gableRoof(c.solids, p[0], p[1], 4 * m, 3.2 * m, sb + 2.3 * m, sb + 2.8 * m, o, { mat: MAT.cloth, v: sv, size: 6 * m, base: sb }, null, 0.3 * m);
    } else {
      for (let j = 0; j < 3; j++) {
        const q = place(p[0], p[1], o, (r() - 0.5) * 6 * m, (r() - 0.5) * 3 * m), e = (0.9 + r() * 0.6) * m;
        box(c.solids, q[0], q[1], e, e, sb, e, o + r(), { mat: MAT.wood, v: r() * 0.6, size: 3 * m, base: sb }, { mat: MAT.wood, v: 0.3, size: 3 * m, base: sb });
      }
    }
  }

  if (!stone && !east) {
    for (const s of c.roads) {
      const len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
      for (let u = 0; u < len; u += 11 * m) {
        const x = s.a[0] + ((s.b[0] - s.a[0]) * u) / len, z = s.a[1] + ((s.b[1] - s.a[1]) * u) / len;
        if (inTown(x, z) || Math.hypot(x, z) > 2.6 * R) continue;
        const nx = -(s.b[1] - s.a[1]) / len, nz = (s.b[0] - s.a[0]) / len;
        for (const side of [-1, 1]) {
          const tx = x + nx * side * 7 * m, tz = z + nz * side * 7 * m;
          if (isLand(tx, tz, 1 * m) && c.occ.free(tx, tz, 4 * m, 4 * m, 0)) { c.occ.mark(tx, tz, 4 * m, 4 * m, 0); tree(c, tx, tz, (2.8 + r() * 1.2) * m, (7 + r() * 2) * m); }
        }
      }
    }
  }
}

function eastHouse(c: Ctx, x: number, z: number, w: number, d: number, rot: number) {
  const { r, m } = c, base = baseUnder(c, x, z, w, d, rot), v = r(), h = (r() < 0.6 ? 3.4 : 6.4) * m;
  const wall: Part = { mat: r() < 0.55 ? MAT.plaster : MAT.wood, v: 0.75 + 0.25 * v, size: Math.max(w, d), base };
  box(c.solids, x, z, w, d, base, h, rot, wall);
  hipRoof(c.solids, x, z, w, d, base + h, base + h + Math.min(w, d) * 0.32, rot, { mat: MAT.slate, v: 0.1 + 0.2 * r(), size: Math.max(w, d), base }, 1.2 * m);
}

function pagoda(c: Ctx, x: number, z: number, rot: number, tiers: number, w0: number, hs = 1, y0?: number) {

  const { m } = c, base = y0 ?? baseUnder(c, x, z, w0, w0, rot), wall: Part = { mat: MAT.plaster, v: 0.9, size: 40 * hs * m, base }, roof: Part = { mat: MAT.slate, v: 0.15, size: 40 * hs * m, base };
  let y = base;
  for (let i = 0; i < tiers; i++) {
    const w = w0 * (1 - 0.09 * i), h = (i === 0 ? 6 : 4.2) * hs * m;
    box(c.solids, x, z, w, w, y, h, rot, wall);
    hipRoof(c.solids, x, z, w + 4 * hs * m, w + 4 * hs * m, y + h, y + h + 2.2 * hs * m, rot, roof, 0.6 * hs * m);
    y += h + 1.6 * hs * m;
  }
  cone(c.solids, x, z, 0.8 * hs * m, y, y + 7 * hs * m, { mat: MAT.gold, v: 0.5, size: 10 * hs * m, base }, 8, 0);
}

const EAST_PALACE = 2.6;
function eastPalace(c: Ctx, x: number, z: number, rot: number) {
  const { r, m } = c, S = EAST_PALACE, W = 90 * S * m, D = 64 * S * m, base = baseUnder(c, x, z, W, D, rot), terr = 11 * S * m;
  const stone: Part = { mat: MAT.stone, v: 0.4, size: 60 * S * m, base }, wall: Part = { mat: MAT.plaster, v: 0.85, size: 60 * S * m, base }, roof: Part = { mat: MAT.slate, v: 0.12, size: 60 * S * m, base };
  box(c.solids, x, z, W, D, base, terr, rot, stone, { mat: MAT.cobble, v: 0.6, size: 60 * S * m, base });
  const top = base + terr, P = (a: number, b: number) => place(x, z, rot, a, b);
  // battlements round the terrace's edge, a square bastion at each corner a storey over it
  for (const [len, off, rr] of [[W, D / 2, rot], [W, -D / 2, rot], [D, W / 2, rot + Math.PI / 2], [D, -W / 2, rot + Math.PI / 2]]) {
    const n = Math.round(len / (4 * m));
    for (let k = 0; k < n; k++) { const q = place(x, z, rr, ((k + 0.5) / n - 0.5) * len, off); box(c.solids, q[0], q[1], 2 * m, 1.2 * m, top, 2 * m, rr, stone); }
  }
  for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const q = P(a * (W / 2 - 6 * m), b * (D / 2 - 6 * m));
    box(c.solids, q[0], q[1], 12 * m, 12 * m, base, terr + 9 * m, rot, stone, { mat: MAT.cobble, v: 0.6, size: 30 * m, base });
    hipRoof(c.solids, q[0], q[1], 12 * m, 12 * m, top + 9 * m, top + 14 * m, rot, roof, 1.2 * m);
  }
  // the upper terrace and the great hall on it, its roofs in three tiers
  const ut = 8 * m, top2 = top + ut;
  box(c.solids, x, z, 58 * S * m, 38 * S * m, top - 0.2 * m, ut + 0.2 * m, rot, stone, { mat: MAT.cobble, v: 0.6, size: 60 * S * m, base });
  box(c.solids, x, z, 44 * S * m, 24 * S * m, top2, 10 * S * m, rot, wall);
  hipRoof(c.solids, x, z, 50 * S * m, 30 * S * m, top2 + 10 * S * m, top2 + 16 * S * m, rot, roof, 1.5 * S * m);
  box(c.solids, x, z, 30 * S * m, 16 * S * m, top2 + 15 * S * m, 6 * S * m, rot, wall);
  hipRoof(c.solids, x, z, 36 * S * m, 22 * S * m, top2 + 21 * S * m, top2 + 27 * S * m, rot, roof, 1.2 * S * m);
  box(c.solids, x, z, 16 * S * m, 9 * S * m, top2 + 26 * S * m, 4 * S * m, rot, wall);
  hipRoof(c.solids, x, z, 21 * S * m, 13 * S * m, top2 + 30 * S * m, top2 + 34 * S * m, rot, roof, 1 * S * m);
  cone(c.solids, x, z, 0.8 * S * m, top2 + 34 * S * m - 0.5 * m, top2 + 38 * S * m, { mat: MAT.gold, v: 0.5, size: 10 * S * m, base }, 8, 0);
  for (const sd of [-1, 1]) {
    const q = P(sd * 32 * S * m, 10 * S * m);
    box(c.solids, q[0], q[1], 16 * S * m, 20 * S * m, top, 7 * S * m, rot, wall);
    hipRoof(c.solids, q[0], q[1], 20 * S * m, 24 * S * m, top + 7 * S * m, top + 11 * S * m, rot, roof, 1 * S * m);
  }
  // a pagoda at each front corner of the upper terrace, of nine tiers and of seven
  for (const [a, b, n] of [[-34, -24, 9], [34, -24, 7]]) {
    const q = P(a * S * m, b * S * m);
    pagoda(c, q[0], q[1], rot, n, 10 * S * 0.85 * m, S * 0.85, top);
  }
  for (let k = 0; k < 6; k++) { const q = P((r() - 0.5) * W * 0.8, D / 2 - 6 * m); tree(c, q[0], q[1], (3 + r()) * m, (7 + r() * 2) * m, top); }
}

function windPortShore(c: Ctx, face: number, R: number) {
  const { m } = c, r = rng(seedOf(c.t.id + '/shore')), sea = c.ground.sea;
  const at = (x: number, z: number) => c.ground.at(c.cx + x, c.cz + z);
  const F: V2 = [Math.cos(face), Math.sin(face)], T: V2 = [-F[1], F[0]];
  // the waterline on the line across the coast at s along it: the first water marching seaward along F
  const shoreOn = (s: number): V2 | null => {
    const bx = T[0] * s, bz = T[1] * s, step = 3 * m;
    let prev = -3 * R;
    if (at(bx + F[0] * prev, bz + F[1] * prev) < sea) return null;
    for (let d = prev + step; d <= 3 * R; d += step) {
      if (at(bx + F[0] * d, bz + F[1] * d) >= sea) { prev = d; continue; }
      let lo = prev, hi = d;
      for (let i = 0; i < 10; i++) { const mid = (lo + hi) / 2; if (at(bx + F[0] * mid, bz + F[1] * mid) >= sea) lo = mid; else hi = mid; }
      return [bx + F[0] * lo, bz + F[1] * lo];
    }
    return null;
  };
  // the coast from s0 towards s1: each point with its normal towards the water and its distance along
  const trace = (s0: number, s1: number, step: number) => {
    const pts: V2[] = [], dir = Math.sign(s1 - s0);
    for (let s = s0; dir * (s1 - s) >= 0; s += dir * step) { const p = shoreOn(s); if (!p) break; pts.push(p); }
    return pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      let nx = -(b[1] - a[1]) / len, nz = (b[0] - a[0]) / len;
      if (nx * F[0] + nz * F[1] < 0) { nx = -nx; nz = -nz; }
      return { p, n: [nx, nz] as V2, t: i / Math.max(1, pts.length - 1) };
    });
  };
  const off = (q: { p: V2; n: V2 }, d: number): V2 => [q.p[0] + q.n[0] * d, q.p[1] + q.n[1] * d];   // d > 0: seaward
  // the headland goes where the land behind the shore stands higher
  const rise = (sd: number) => { const p = shoreOn(sd * 2.2 * R); return p ? at(p[0] - F[0] * 90 * m, p[1] - F[1] * 90 * m) : -Infinity; };
  const hl = rise(-1), hr = rise(1), side = Math.abs(hl - hr) > 2 * m ? (hr > hl ? 1 : -1) : (r() < 0.5 ? 1 : -1);
  const stone = (v: number, base: number): Part => ({ mat: MAT.sandstone, v, size: 30 * m, base });

  // the headland: a cliff from the water up to a narrow green top, its back sloping down to the ground, the top rising
  // from the town's end and the last of it jutting out to sea as the point; a lofted section along the traced coast
  const head = trace(side * 1.2 * R, side * (1.2 * R + 300 * m), 10 * m);
  if (head.length > 6) {
    const rock = (v: number, base: number, H: number): Part => ({ mat: MAT.desertrock, v, size: H, base });
    const sm = (e0: number, e1: number, x: number) => { const k = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return k * k * (3 - 2 * k); };
    const topAt = (t: number) => sea + (8 + 24 * sm(0, 0.5, t)) * m, outAt = (t: number) => (4 + 60 * sm(0.62, 1, t)) * m;
    const base = sea - 3 * m, v = r(), face = rock(v, base, 36 * m), back = rock((v + 0.4) % 1, base, 36 * m);
    const green: Part = { mat: MAT.grass, v: 0.3, size: 30 * m, base };
    type Sec = { A: [number, number, number]; B: [number, number, number]; C: [number, number, number]; D: [number, number, number]; u: number };
    let u = 0;
    const secs: Sec[] = head.map((q, i) => {
      if (i) u += Math.hypot(q.p[0] - head[i - 1].p[0], q.p[1] - head[i - 1].p[1]);
      const top = topAt(q.t), o = outAt(q.t), w = (24 + 10 * Math.sin(i * 1.7)) * m;
      const a = off(q, o), b2 = off(q, o - 1.2 * m), c2 = off(q, o - w);
      let k = o - w, g = top;
      while (k > o - w - 120 * m && (g = at(...off(q, k))) < top - 2 * m - (o - w - k) / 1.5) k -= 4 * m;
      const d2 = off(q, k);
      return { A: [a[0], base, a[1]], B: [b2[0], top, b2[1]], C: [c2[0], top - 0.8 * m, c2[1]], D: [d2[0], Math.min(at(d2[0], d2[1]), top) - 1 * m, d2[1]], u };
    });
    for (let i = 0; i < secs.length - 1; i++) {
      const s0 = secs[i], s1 = secs[i + 1], sea3: [number, number, number] = [head[i].n[0], 0, head[i].n[1]], land: [number, number, number] = [-sea3[0], 0, -sea3[2]];
      c.solids.quad(s0.A, s1.A, s1.B, s0.B, [s0.u, 0], [s1.u, 0], [s1.u, s1.B[1] - base], [s0.u, s0.B[1] - base], face, sea3);
      c.solids.quad(s0.B, s1.B, s1.C, s0.C, [s0.B[0], s0.B[2]], [s1.B[0], s1.B[2]], [s1.C[0], s1.C[2]], [s0.C[0], s0.C[2]], green, [0, 1, 0]);
      c.solids.quad(s0.C, s1.C, s1.D, s0.D, [s0.u, s0.C[1] - base], [s1.u, s1.C[1] - base], [s1.u, s1.D[1] - base], [s0.u, s0.D[1] - base], back, [land[0], 1, land[2]]);
      c.occ.line([head[i].p, head[i + 1].p], 40 * m);
    }
    for (const [s0, dir] of [[secs[0], -1], [secs[secs.length - 1], 1]] as const) {   // the two ends
      const q = head[dir < 0 ? 0 : head.length - 1], t: [number, number, number] = [-q.n[1] * dir * side, 0, q.n[0] * dir * side];
      c.solids.quad(s0.A, s0.B, s0.C, [s0.C[0], base, s0.C[2]], [0, 0], [0, s0.B[1] - base], [1, s0.C[1] - base], [1, 0], face, t);
      c.solids.tri([s0.C[0], base, s0.C[2]], s0.C, s0.D, [0, 0], [0, 1], [1, 0], back, t);
    }
    for (let i = 0; i < 30; i++) {   // fallen rock at the cliff's foot, in the water
      const j = 1 + Math.floor(r() * (head.length - 2)), q = head[j], p = off(q, outAt(q.t) + (3 + r() * 14) * m), s = (2 + r() * 4) * m;
      ball(c.solids, p[0], sea - s * 0.3, p[1], s, s * 0.6, rock(r(), sea - 3 * m, 10 * m));
    }
    // the wall along the cliff's edge, 5 m in from it, up to the fort
    for (let i = 1; i < head.length - 3; i++) {
      const p0 = off(head[i], outAt(head[i].t) - 5 * m), p1 = off(head[i + 1], outAt(head[i + 1].t) - 5 * m);
      const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), wr = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]), b = Math.min(secs[i].B[1], secs[i + 1].B[1]);
      box(c.solids, (p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, len + 0.6 * m, 2.6 * m, b - 0.5 * m, 6 * m, wr, stone(0.7, b), stone(0.55, b));
    }
    // the fort on the point: the keep on the cliff top, the bastion out on the rocks in the water before it
    const end = head[head.length - 1], tb = topAt(1), o = outAt(1), rot = Math.atan2(end.n[1], end.n[0]) + Math.PI / 2;
    const kp = off(end, o - 18 * m), bp = off(end, o + 7 * m);
    box(c.solids, kp[0], kp[1], 30 * m, 24 * m, tb - 1 * m, 15 * m, rot, stone(0.75, tb), stone(0.6, tb));
    box(c.solids, kp[0], kp[1], 12 * m, 12 * m, tb + 14 * m, 7 * m, rot, stone(0.8, tb), stone(0.6, tb));
    box(c.solids, bp[0], bp[1], 26 * m, 18 * m, sea - 3 * m, tb - sea + 9 * m, rot, stone(0.8, sea), stone(0.6, sea));
    for (let j = 0; j < 9; j++) for (const e of [-1, 1]) {   // merlons along the bastion's two long sides
      const q = place(bp[0], bp[1], rot, (j / 8 - 0.5) * 24 * m, e * 8.4 * m);
      box(c.solids, q[0], q[1], 1.4 * m, 1 * m, tb + 6 * m, 1.6 * m, rot, stone(0.8, sea));
    }
    c.occ.disc(kp[0], kp[1], 30 * m);
  }

  // the beach of dark sand on the other side, from the town's edge round the bay; a wall with arched gates along its
  // back, square towers at its ends
  const bay = trace(-side * 1.05 * R, -side * (1.05 * R + 280 * m), 12 * m);
  if (bay.length > 3) {
    const sand: Part = { mat: MAT.reefrock, v: 0.35, size: -60 * m, base: 0 };
    const gy = (q: V2): [number, number, number] => [q[0], at(q[0], q[1]) + 0.04 * m, q[1]];
    const reachAt = (i: number) => {
      const t = i / (bay.length - 1), endFade = Math.min(1, (1 - t) * 4.5);
      return (36 + 7 * Math.sin(i * 1.35 + 0.6)) * m * (0.25 + 0.75 * endFade);
    };
    for (let i = 0; i < bay.length - 1; i++) {
      const w0 = reachAt(i), w1 = reachAt(i + 1);
      for (let k = 0; k < 3; k++) {
        const f0 = k / 3, f1 = (k + 1) / 3;
        const s0a = -0.3 * m - f0 * w0, s0b = -0.3 * m - f1 * w0;
        const s1a = -0.3 * m - f0 * w1, s1b = -0.3 * m - f1 * w1;
        const A = gy(off(bay[i], s0a)), B = gy(off(bay[i + 1], s1a)), C = gy(off(bay[i + 1], s1b)), D = gy(off(bay[i], s0b));
        c.decals.quad(A, B, C, D, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], [D[0], D[2]], sand, [0, 1, 0]);
      }
    }
    const W = 46 * m, H = 9 * m;
    const arch = (x: number, z: number, wr: number, nside: number, b: number, w: number, h: number) => archFace(c, x, z, wr, nside, b, w, h);
    let since = 18 * m;
    for (let i = 0; i < bay.length - 1; i++) {
      const p0 = off(bay[i], -W), p1 = off(bay[i + 1], -W), len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), wr = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
      const mx = (p0[0] + p1[0]) / 2, mz = (p0[1] + p1[1]) / 2, b = baseUnder(c, mx, mz, len, 3.4 * m, wr);
      box(c.solids, mx, mz, len + 0.6 * m, 3.4 * m, b, H, wr, stone(0.7, b), stone(0.55, b));
      since += len;
      if (since > 30 * m) {   // a round-arched gate through it, on both faces
        since = 0;
        for (const e of [-1, 1]) { const q = place(mx, mz, wr, 0, e * 1.7 * m); arch(q[0], q[1], wr, e, b, 4.4 * m, 6.4 * m); }
      }
      c.occ.line([p0, p1], 4 * m);
    }
    for (const q of [bay[0], bay[bay.length - 1]]) {   // square towers at its ends
      const p = off(q, -W), b = baseUnder(c, p[0], p[1], 10 * m, 10 * m, 0), rot = Math.atan2(q.n[1], q.n[0]);
      box(c.solids, p[0], p[1], 10 * m, 10 * m, b, 16 * m, rot, stone(0.8, b), stone(0.6, b));
      c.occ.disc(p[0], p[1], 8 * m);
    }
  }
}

function archFace(c: Ctx, x: number, z: number, wr: number, nside: number, b: number, w: number, h: number) {
  const m = c.m, u: V2 = [Math.cos(wr), Math.sin(wr)], nn: V2 = [-u[1] * nside, u[0] * nside], o = 0.06 * m;
  const P = (a: number, y: number): [number, number, number] => [x + u[0] * a + nn[0] * o, b + y, z + u[1] * a + nn[1] * o];
  const dark: Part = { mat: MAT.dark, v: 0.1, size: 8 * m, base: b }, out: [number, number, number] = [nn[0], 0, nn[1]], rr = w / 2, hs = h - rr;
  c.solids.quad(P(-rr, 0), P(rr, 0), P(rr, hs), P(-rr, hs), [0, 0], [w, 0], [w, hs], [0, hs], dark, out);
  for (let j = 0; j < 8; j++) {
    const a0 = (j / 8) * Math.PI, a1 = ((j + 1) / 8) * Math.PI;
    c.solids.tri(P(0, hs), P(Math.cos(a0) * rr, hs + Math.sin(a0) * rr), P(Math.cos(a1) * rr, hs + Math.sin(a1) * rr), [0, 0], [1, 0], [0, 1], dark, out);
  }
}

function zantShore(c: Ctx, F: V2, shore: V2[], segs: { a: V2; b: V2; len: number; nx: number; nz: number; rot: number }[], R: number,
  inTown: (x: number, z: number) => boolean): Ctx {
  const { m } = c, sea = c.ground.sea, zr = rng(seedOf(c.t.id + '/zant'));
  const T: V2 = [-F[1], F[0]], dot = (p: V2, q: V2) => p[0] * q[0] + p[1] * q[1];
  const sand = (v: number, base: number, size = 40 * m): Part => ({ mat: MAT.sandstone, v, size, base });
  const quayTop = sea + 1.8 * m, wallTop = quayTop + 13 * m;
  const water = (x: number, z: number) => c.ground.at(c.cx + x, c.cz + z) < sea - 0.5 * m;
  const merlons = (x: number, z: number, w: number, d: number, rot: number, y: number, p: Part) => {   // round a flat top
    for (const [len, off, rr] of [[w, d / 2, rot], [w, -d / 2, rot], [d, w / 2, rot + Math.PI / 2], [d, -w / 2, rot + Math.PI / 2]]) {
      const n = Math.max(2, Math.round(len / (3 * m)));
      for (let k = 0; k < n; k++) { const q = place(x, z, rr, ((k + 0.5) / n - 0.5) * len, off); box(c.solids, q[0], q[1], 1.5 * m, 0.9 * m, y, 1.6 * m, rr, p); }
    }
  };
  const tower = (x: number, z: number, rot: number, s: number, top: number) => {
    const v = 0.6 + 0.25 * zr(), p = sand(v, sea - 3 * m, top - sea);
    box(c.solids, x, z, s, s, sea - 3 * m, top - sea + 3 * m, rot, p, sand(v * 0.8, sea));
    merlons(x, z, s - 1 * m, s - 1 * m, rot, top, p);
  };

  // the sea wall: 2.4 to 5.6 m behind the shore line (the quay's back), merlons along its sea edge; towers every 70 to
  // 85 m; gates between them
  let acc = 0, nextTower = 24 * m, lastTower = -Infinity, nextGate = 48 * m, nextMerlon = 1 * m;
  for (const g of segs) {
    const mx = (g.a[0] + g.b[0]) / 2 - g.nx * 4 * m, mz = (g.a[1] + g.b[1]) / 2 - g.nz * 4 * m, v = 0.6 + 0.2 * zr();
    box(c.solids, mx, mz, g.len + 0.8 * m, 3.2 * m, sea - 1 * m, wallTop - sea + 1 * m, g.rot, sand(v, sea), sand(v * 0.8, sea));
    const ux = (g.b[0] - g.a[0]) / g.len, uz = (g.b[1] - g.a[1]) / g.len, at = (u: number, back: number): V2 => [g.a[0] + ux * u - g.nx * back, g.a[1] + uz * u - g.nz * back];
    for (; nextMerlon < acc + g.len; nextMerlon += 3.2 * m) {
      const q = at(nextMerlon - acc, 2.9 * m);
      box(c.solids, q[0], q[1], 1.6 * m, 0.9 * m, wallTop - 0.1 * m, 1.6 * m, g.rot, sand(v, sea));
    }
    if (nextTower < acc + g.len) {
      const q = at(nextTower - acc, 4 * m);
      tower(q[0], q[1], g.rot, 10 * m, quayTop + 24 * m);
      lastTower = nextTower;
      nextTower += (70 + 15 * zr()) * m;
    }
    if (nextGate < acc + g.len) {   // a gate in the sea face, clear of the towers
      if (nextGate - lastTower > 12 * m && nextTower - nextGate > 12 * m) {
        const q = at(nextGate - acc, 2.4 * m);
        archFace(c, q[0], q[1], g.rot, -uz * g.nx + ux * g.nz > 0 ? 1 : -1, quayTop, 5 * m, 8.5 * m);
        nextGate += (38 + 14 * zr()) * m;
      } else nextGate += 14 * m;
    }
    acc += g.len;
  }

  // the moles: from each end of the harbour straight out past the piers' reach, then curving in towards the middle; a
  // parapet on the open side, a square tower on the head
  for (const [i0, i1] of [[0, Math.min(6, shore.length - 1)], [shore.length - 1, Math.max(0, shore.length - 7)]]) {
    const E = shore[i0], tl = Math.hypot(shore[i1][0] - E[0], shore[i1][1] - E[1]) || 1;
    const tv: V2 = [(shore[i1][0] - E[0]) / tl, (shore[i1][1] - E[1]) / tl];
    let n: V2 = [-tv[1], tv[0]];
    if (dot(n, F) < 0) n = [-n[0], -n[1]];
    const pts: V2[] = [], L = 118 * m, N = 14;
    for (let k = 0; k <= N; k++) {
      const s = k / N, e = Math.min(1, Math.max(0, (s - 0.5) / 0.5)), off = 34 * m * e * e * (3 - 2 * e);
      const p: V2 = [E[0] + n[0] * L * s + tv[0] * off, E[1] + n[1] * L * s + tv[1] * off];
      if (k > 1 && !water(p[0], p[1])) break;
      pts.push(p);
    }
    if (pts.length < 6) continue;
    const v = 0.6 + 0.2 * zr();
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k], b = pts[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2, ox = -Math.sin(rot), oz = Math.cos(rot);
      box(c.solids, mx, mz, len + 1 * m, 10 * m, sea - 4 * m, quayTop + 0.6 * m - sea + 4 * m, rot, sand(v, sea - 4 * m), { mat: MAT.cobble, v, size: 30 * m, base: sea });
      const out = ox * tv[0] + oz * tv[1] > 0 ? -1 : 1;   // the parapet on the side away from the harbour
      box(c.solids, mx + ox * out * 4.3 * m, mz + oz * out * 4.3 * m, len + 1 * m, 1.4 * m, quayTop + 0.5 * m, 2.6 * m, rot, sand(v, sea));
    }
    c.occ.line(pts, 9 * m);
    const h = pts[pts.length - 1], hr = Math.atan2(h[1] - pts[pts.length - 2][1], h[0] - pts[pts.length - 2][0]);
    tower(h[0], h[1], hr, 12 * m, quayTop + 27 * m);
    c.occ.disc(h[0], h[1], 14 * m);
  }

  // the island: in the bay off the harbour's middle-right, past the moored ships; low, wooded, rocks at its foot, a long
  // house under a red tile roof on its top
  let sx = 0, sz = 0;
  for (const p of shore) { sx += p[0]; sz += p[1]; }
  const mid: V2 = [sx / shore.length, sz / shore.length], lat = (p: V2) => dot([p[0] - mid[0], p[1] - mid[1]], T);
  const ir = 30 * m, ih = 12 * m, ib = sea - 3.5 * m;
  for (const want of [0.3 * R, -0.3 * R, 0]) {
    let S = shore[0];
    for (const p of shore) if (Math.abs(lat(p) - want) < Math.abs(lat(S) - want)) S = p;
    const I: V2 = [S[0] + F[0] * 112 * m, S[1] + F[1] * 112 * m];
    let ok = water(I[0], I[1]);
    for (let k = 0; k < 8 && ok; k++) ok = water(I[0] + Math.cos(k * 0.785) * (ir + 6 * m), I[1] + Math.sin(k * 0.785) * (ir + 6 * m));
    if (!ok || !c.occ.free(I[0], I[1], 2 * ir + 8 * m, 2 * ir + 8 * m, 0)) continue;
    const hy = (x: number, z: number) => ib + ih * Math.pow(Math.max(0, 1 - (Math.hypot(x - I[0], z - I[1]) / ir) ** 2), 0.8);
    mound(c.solids, I[0], I[1], ir, ib, ih, { mat: MAT.grass, v: 0.12, size: 2 * ir, base: ib }, 24, 7);
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2 + 0.3 * zr(), d = ir * (0.84 + 0.1 * zr()), s = (2.5 + 3 * zr()) * m;
      ball(c.solids, I[0] + Math.cos(a) * d, sea - 0.3 * s, I[1] + Math.sin(a) * d, s, s * 0.6, { mat: MAT.rock, v: 0.4 + 0.3 * zr(), size: 10 * m, base: sea - 3 * m });
    }
    const hq = place(I[0], I[1], Math.atan2(T[1], T[0]), 0.28 * ir, 0), hrot = Math.atan2(T[1], T[0]);
    const hw = 19 * m, hd = 10 * m, hbase = Math.min(...[[0.5, 0.5], [-0.5, 0.5], [0.5, -0.5], [-0.5, -0.5]].map(([a, b]) => { const q = place(hq[0], hq[1], hrot, a * hw, b * hd); return hy(q[0], q[1]); })) - 0.3 * m;
    const wallP: Part = { mat: MAT.plaster, v: 0.8, size: hw, base: hbase };
    box(c.solids, hq[0], hq[1], hw, hd, hbase, hy(hq[0], hq[1]) - hbase + 6.5 * m, hrot, wallP);
    const eave = hy(hq[0], hq[1]) + 6.5 * m;
    hipRoof(c.solids, hq[0], hq[1], hw, hd, eave, eave + 4.2 * m, hrot, { mat: MAT.roof, v: 0.55, size: hw, base: hbase }, 0.9 * m);
    const zc: Ctx = { ...c, r: zr };
    for (let k = 0, made = 0; k < 120 && made < 28; k++) {
      const a = zr() * Math.PI * 2, d = Math.sqrt(zr()) * ir * 0.72, x = I[0] + Math.cos(a) * d, z = I[1] + Math.sin(a) * d;
      const lx = dot([x - hq[0], z - hq[1]], T), lz = dot([x - hq[0], z - hq[1]], F);
      if (Math.abs(lx) < hw / 2 + 3 * m && Math.abs(lz) < hd / 2 + 3 * m) continue;
      tree(zc, x, z, (3 + 1.6 * zr()) * m, (6 + 3 * zr()) * m, hy(x, z) - 0.3 * m);
      made++;
    }
    c.occ.disc(I[0], I[1], ir + 10 * m);
    break;
  }

  // the hill: an oval rising from just behind the waterfront to a top well inland, its back running out past the town;
  // a bell shape, so it meets the flat ground smoothly at its edge
  let fmin = Infinity;
  for (const p of shore) fmin = Math.min(fmin, dot(p, F));
  const a = 1.1 * R, b = 0.7 * R, H = 50 * m, front = fmin - 0.12 * R;
  const C: V2 = [mid[0] + F[0] * (front - b - dot(mid, F)), mid[1] + F[1] * (front - b - dot(mid, F))];
  const g0 = c.ground, hb = g0.at(c.cx + C[0], c.cz + C[1]) - 0.5 * m;
  const hill = (x: number, z: number) => {
    const u = dot([x - C[0], z - C[1]], T) / a, w = dot([x - C[0], z - C[1]], F) / b, q = u * u + w * w;
    return q < 1 ? H * Math.pow(1 - q, 1.6) : 0;
  };
  // packed earth under the town (the streets between the houses), grass where the hill runs on past it
  const NU = 44, NW = 28, hp: Part = { mat: MAT.grass, v: 0.45, size: 2 * a, base: hb }, he: Part = { mat: MAT.earth, v: 0.5, size: 2 * a, base: hb };
  const V = (i: number, j: number): [number, number, number] => {
    const u = (i / NU) * 2 - 1, w = (j / NW) * 2 - 1, x = C[0] + T[0] * u * a + F[0] * w * b, z = C[1] + T[1] * u * a + F[1] * w * b;
    return [x, hb + hill(x, z), z];
  };
  const nrm = (p: [number, number, number]): [number, number, number] => {
    const e = 2 * m, dx = (hill(p[0] + e, p[2]) - hill(p[0] - e, p[2])) / (2 * e), dz = (hill(p[0], p[2] + e) - hill(p[0], p[2] - e)) / (2 * e), l = Math.hypot(dx, 1, dz);
    return [-dx / l, 1 / l, -dz / l];
  };
  for (let j = 0; j < NW; j++) for (let i = 0; i < NU; i++) {
    const A = V(i, j), B = V(i + 1, j), D = V(i + 1, j + 1), E = V(i, j + 1);
    if (Math.max(A[1], B[1], D[1], E[1]) <= hb + 0.01 * m) continue;
    if ([A, B, D, E].some(p => g0.at(c.cx + p[0], c.cz + p[2]) < sea)) continue;
    const pp = inTown((A[0] + D[0]) / 2, (A[2] + D[2]) / 2) ? he : hp;
    c.solids.tri(A, B, D, [A[0], A[2]], [B[0], B[2]], [D[0], D[2]], pp, [0, 1, 0], [nrm(A), nrm(B), nrm(D)]);
    c.solids.tri(A, D, E, [A[0], A[2]], [D[0], D[2]], [E[0], E[2]], pp, [0, 1, 0], [nrm(A), nrm(D), nrm(E)]);
  }
  const g = Object.create(g0) as Ground;
  g.at = (x: number, z: number) => { const y = g0.at(x, z), h = hill(x - c.cx, z - c.cz); return h > 0 && y >= sea ? Math.max(y, hb + h) : y; };
  const hc: Ctx = { ...c, ground: g };

  // the church on the top: a nave along the slope, its tower and tall spire at the end towards the sea (wiki 07: a pale
  // church with a slender spire over the town)
  const crot = Math.atan2(F[1], F[0]), cb = baseUnder(hc, C[0], C[1], 34 * m, 14 * m, crot);
  const cw: Part = { mat: MAT.sandstone, v: 0.9, size: 60 * m, base: cb }, cr: Part = { mat: MAT.slate, v: 0.3, size: 60 * m, base: cb };
  box(c.solids, C[0], C[1], 34 * m, 14 * m, cb, 13 * m, crot, cw);
  gableRoof(c.solids, C[0], C[1], 34 * m, 14 * m, cb + 13 * m, cb + 20 * m, crot, cr, cw, 0.6 * m, cb);
  const tq = place(C[0], C[1], crot, 21 * m, 0), tb = baseUnder(hc, tq[0], tq[1], 8 * m, 8 * m, crot);
  box(c.solids, tq[0], tq[1], 8 * m, 8 * m, tb, cb - tb + 28 * m, crot, cw, cw);
  box(c.solids, tq[0], tq[1], 9 * m, 9 * m, cb + 28 * m, 1 * m, crot, cw, cw);
  pyramid(c.solids, tq[0], tq[1], 7 * m, 7 * m, cb + 29 * m, cb + 52 * m, crot, cr, 0.3 * m);
  const cm = place(C[0], C[1], crot, 4 * m, 0);
  c.occ.mark(cm[0], cm[1], 46 * m, 20 * m, crot, 2 * m);
  return hc;
}

function squareTower(c: Ctx, x: number, z: number, rot: number) {
  const { m } = c, base = baseUnder(c, x, z, 6 * m, 6 * m, rot), h = 30 * m, size = h;
  const P: Part = { mat: MAT.medina, v: 0.55, size, base };
  box(c.solids, x, z, 5.6 * m, 5.6 * m, base, h, rot, P, P);
  box(c.solids, x, z, 6.6 * m, 6.6 * m, base + h, 0.9 * m, rot, P, P);
  box(c.solids, x, z, 3.6 * m, 3.6 * m, base + h + 0.9 * m, 4 * m, rot, P, P);
  pyramid(c.solids, x, z, 3.8 * m, 3.8 * m, base + h + 4.9 * m, base + h + 7.2 * m, rot, { mat: MAT.roof, v: 0.3, size, base });
}

function treadCrane(c: Ctx, x: number, z: number, rot: number) {
  const { m } = c, sea = c.ground.sea, deck = sea + 1.2 * m, R = 2.3 * m, ay = deck + R + 0.5 * m, size = 9 * m;
  const P: Part = { mat: MAT.timber, v: 0.4, size, base: sea - 2 * m };
  const at = (u: number, w: number, y: number): [number, number, number] => { const q = place(x, z, rot, u, w); return [q[0], y, q[1]]; };
  const n = 14;
  for (const w of [-0.55 * m, 0.55 * m]) {   // the wheel's two rims and its spokes
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
      tube(c.solids, at(Math.cos(a0) * R, w, ay + Math.sin(a0) * R), at(Math.cos(a1) * R, w, ay + Math.sin(a1) * R), 0.12 * m, 0.12 * m, P, 4);
    }
    for (let k = 0; k < 4; k++) { const a = (k / 4) * Math.PI; tube(c.solids, at(Math.cos(a) * R, w, ay + Math.sin(a) * R), at(-Math.cos(a) * R, w, ay - Math.sin(a) * R), 0.08 * m, 0.08 * m, P, 4); }
  }
  for (const w of [-1.2 * m, 1.2 * m]) {   // the frames either side, the axle across
    tube(c.solids, at(-1.4 * m, w, deck), at(0, w, ay + 0.2 * m), 0.16 * m, 0.14 * m, P, 4);
    tube(c.solids, at(1.4 * m, w, deck), at(0, w, ay + 0.2 * m), 0.16 * m, 0.14 * m, P, 4);
  }
  tube(c.solids, at(0, -1.3 * m, ay), at(0, 1.3 * m, ay), 0.14 * m, 0.14 * m, P, 5);
  const top = at(0, 5.5 * m, ay + 3.5 * m);   // the jib out over the water and its rope
  tube(c.solids, at(0, 1.2 * m, deck), top, 0.2 * m, 0.14 * m, P, 5);
  tube(c.solids, top, [top[0], deck - 0.5 * m, top[2]], 0.05 * m, 0.05 * m, { mat: MAT.wood, v: 0.1, size, base: sea - 2 * m }, 3);
}

/** A wooden pier on posts, from the quay out over the water along `rot` (radians), `len` long. */
function pier(c: Ctx, x: number, z: number, rot: number, len: number) {
  const { r, m } = c, sea = c.ground.sea, v = r(), w = 5 * m, deck = sea + 1.2 * m;
  const q = place(x, z, rot, len / 2, 0), part: Part = { mat: MAT.wood, v, size: len, base: sea - 2 * m };
  box(c.solids, q[0], q[1], len, w, deck - 0.5 * m, 0.5 * m, rot, part, { mat: MAT.wood, v: v * 0.5, size: len, base: sea - 2 * m });
  for (let d = 3 * m; d < len; d += 6 * m) for (const s of [-1, 1]) {
    const p = place(x, z, rot, d, s * (w / 2 - 0.3 * m));
    box(c.solids, p[0], p[1], 0.5 * m, 0.5 * m, sea - 2 * m, deck - sea + 1.2 * m, rot, { mat: MAT.timber, v, size: len, base: sea - 2 * m });
  }
  c.occ.line([[x, z], place(x, z, rot, len, 0)], w / 2 + 0.5 * m);
}

function ship(c: Ctx, x: number, z: number, rot: number, len: number) {
  const { r, m } = c, sea = c.ground.sea, v = r(), size = len, L = len / 2, B = len * (0.15 + r() * 0.03);
  const hull: V2[] = ([[L, 0], [L * 0.55, B * 0.9], [-L * 0.25, B], [-L, B * 0.82], [-L, -B * 0.82], [-L * 0.25, -B], [L * 0.55, -B * 0.9]] as V2[])
    .map(([a, b]) => place(0, 0, rot, a, b));
  const y0 = sea - 1.5 * m, deck = sea + (1.4 + len / m * 0.05) * m;
  const P = (mat: number, vv = v): Part => ({ mat, v: vv, size, base: y0 });
  const at = (u: number, w: number, y: number): [number, number, number] => { const q = place(x, z, rot, u, w); return [q[0], y, q[1]]; };
  prism(c.solids, x, z, hull, y0, deck - y0, P(MAT.timber), P(MAT.wood, 0.4), 1.08);
  const sc = place(x, z, rot, -L * 0.72, 0);
  box(c.solids, sc[0], sc[1], L * 0.5, B * 1.6, deck, 2.3 * m, rot, P(MAT.timber), P(MAT.wood, 0.4));
  const masts = len > 28 * m ? 3 : len > 17 * m ? 2 : 1, furled = r() < 0.45, canvas = P(MAT.cloth, 0.92);
  if (masts > 1) {   // the forecastle
    const fc: V2[] = ([[L * 0.42, -B * 0.9], [L * 0.62, -B * 0.78], [L * 0.82, -B * 0.45], [L * 0.82, B * 0.45], [L * 0.62, B * 0.78], [L * 0.42, B * 0.9]] as V2[])
      .map(([a, b]) => place(0, 0, rot, a, b));
    prism(c.solids, x, z, fc, deck, 1.5 * m, P(MAT.timber), P(MAT.wood, 0.4));
  }
  const tops: [number, number, number][] = [];
  for (let i = 0; i < masts; i++) {
    const mu = L * (masts === 1 ? 0.1 : 0.42 - (i * 0.95) / (masts - 0.4)), mp = place(x, z, rot, mu, 0), mh = len * (0.95 - i * 0.12);
    cylinder(c.solids, mp[0], mp[1], 0.3 * m, deck, mh, P(MAT.timber), 6);
    tops.push(at(mu, 0, deck + mh));
    for (let j = 0; j < 2; j++) {
      const y1 = deck + mh * (0.93 - j * 0.38), y2 = y1 - mh * 0.3, wd = B * (2.6 - j * 0.3) * (1 - i * 0.12);
      tube(c.solids, at(mu + 0.5 * m, -wd * 0.53, y1), at(mu + 0.5 * m, wd * 0.53, y1), 0.17 * m, 0.17 * m, P(MAT.timber), 5);   // the yard
      if (furled) box(c.solids, mp[0], mp[1], 0.7 * m, wd, y1 - 0.7 * m, 0.7 * m, rot, canvas);
      else squareSail(c, mu, (u, w, y) => at(u, w, y), y1, y2, wd, canvas);
    }
  }
  if (masts > 1) {   // the bowsprit, the jib and the stays
    const tip = at(L * 1.32, 0, deck + 3.2 * m), fore = tops[0];
    tube(c.solids, at(L * 0.8, 0, deck + 1.2 * m), tip, 0.22 * m, 0.14 * m, P(MAT.timber), 5);
    if (!furled) jib(c, tip, [fore[0] + (tip[0] - fore[0]) * 0.2, deck + (fore[1] - deck) * 0.58, fore[2] + (tip[2] - fore[2]) * 0.2], at(L * 0.8, 0, deck + 1.8 * m), place(0, 0, rot, 0, 1), canvas);
    const stay = (p0: [number, number, number], p1: [number, number, number]) => tube(c.solids, p0, p1, 0.07 * m, 0.07 * m, P(MAT.timber, 0.2), 3);
    stay(fore, tip);
    for (let i = 1; i < tops.length; i++) stay(tops[i - 1], tops[i]);
    stay(tops[tops.length - 1], at(-L * 0.95, 0, deck + 2.3 * m));
  }
}

function squareSail(c: Ctx, mu: number, at: (u: number, w: number, y: number) => [number, number, number], y1: number, y2: number, wd: number, p: Part) {
  const m = c.m, nu = 6, nv = 4, bel = wd * 0.17, hgt = y1 - y2;
  const S = (iu: number, it: number): [number, number, number] => {
    const u = iu / nu, t = it / nv, s = 2 * u - 1, half = (wd / 2) * (0.86 + 0.14 * t);
    return at(mu + 0.6 * m + bel * (1 - s * s) * Math.sin(Math.PI * t * 0.75), s * half, y1 - hgt * t + hgt * 0.07 * t * t * (1 - s * s));
  };
  const bow = (() => { const a = at(mu, 0, 0), b = at(mu + 1, 0, 0); return [b[0] - a[0], 0, b[2] - a[2]] as [number, number, number]; })();
  const N = (iu: number, it: number): [number, number, number] => {   // the front face's normal, from the neighbours
    const a = S(Math.max(0, iu - 1), it), b = S(Math.min(nu, iu + 1), it), e = S(iu, Math.max(0, it - 1)), f = S(iu, Math.min(nv, it + 1));
    const su = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], st = [f[0] - e[0], f[1] - e[1], f[2] - e[2]];
    let n: [number, number, number] = [su[1] * st[2] - su[2] * st[1], su[2] * st[0] - su[0] * st[2], su[0] * st[1] - su[1] * st[0]];
    if (n[0] * bow[0] + n[2] * bow[2] < 0) n = [-n[0], -n[1], -n[2]];
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    return [n[0] / l, n[1] / l, n[2] / l];
  };
  const back = (q: [number, number, number], n: [number, number, number]): [number, number, number] => [q[0] - n[0] * 0.06 * m, q[1] - n[1] * 0.06 * m, q[2] - n[2] * 0.06 * m];
  const neg = (n: [number, number, number]): [number, number, number] => [-n[0], -n[1], -n[2]];
  for (let it = 0; it < nv; it++) for (let iu = 0; iu < nu; iu++) {
    const cs: [number, number][] = [[iu, it], [iu + 1, it], [iu + 1, it + 1], [iu, it + 1]];
    const q = cs.map(([a, b]) => S(a, b)), n = cs.map(([a, b]) => N(a, b)), uv = cs.map(([a, b]): V2 => [(a / nu) * wd, (b / nv) * hgt]);
    const mid = n.reduce((o, k) => [o[0] + k[0], o[1] + k[1], o[2] + k[2]], [0, 0, 0]) as [number, number, number];
    for (const [i, j, k] of [[0, 1, 2], [0, 2, 3]]) {
      c.solids.tri(q[i], q[j], q[k], uv[i], uv[j], uv[k], p, mid, [n[i], n[j], n[k]]);
      c.solids.tri(back(q[i], n[i]), back(q[j], n[j]), back(q[k], n[k]), uv[i], uv[j], uv[k], p, neg(mid), [neg(n[i]), neg(n[j]), neg(n[k])]);
    }
  }
}

function jib(c: Ctx, tip: [number, number, number], head: [number, number, number], tack: [number, number, number], side: V2, p: Part) {
  const m = c.m, span = Math.hypot(head[0] - tip[0], head[1] - tip[1], head[2] - tip[2]), b = span * 0.08;
  const mid: [number, number, number] = [(tip[0] + head[0] + tack[0]) / 3 + side[0] * b, (tip[1] + head[1] + tack[1]) / 3, (tip[2] + head[2] + tack[2]) / 3 + side[1] * b];
  const u = [head[0] - tip[0], head[1] - tip[1], head[2] - tip[2]], w = [tack[0] - tip[0], tack[1] - tip[1], tack[2] - tip[2]];
  let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  if (n[0] * side[0] + n[2] * side[1] < 0) n = n.map(k => -k);
  const nl = Math.hypot(n[0], n[1], n[2]) || 1, out: [number, number, number] = [n[0] / nl, n[1] / nl, n[2] / nl];
  const edge = (q: [number, number, number]): [number, number, number] => {   // the edges lean back from the belly
    const d = [q[0] - mid[0], q[1] - mid[1], q[2] - mid[2]], dl = Math.hypot(d[0], d[1], d[2]) || 1, k = 0.35;
    const e = [out[0] + k * d[0] / dl, out[1] + k * d[1] / dl, out[2] + k * d[2] / dl], el = Math.hypot(e[0], e[1], e[2]);
    return [e[0] / el, e[1] / el, e[2] / el];
  };
  const neg = (q: [number, number, number]): [number, number, number] => [-q[0], -q[1], -q[2]];
  const off = (q: [number, number, number]): [number, number, number] => [q[0] - out[0] * 0.06 * m, q[1] - out[1] * 0.06 * m, q[2] - out[2] * 0.06 * m];
  for (const [a, e] of [[tip, head], [head, tack], [tack, tip]] as [number, number, number][][]) {
    c.solids.tri(a, e, mid, [0, 0], [span, 0], [span / 2, span / 3], p, out, [edge(a), edge(e), out]);
    c.solids.tri(off(a), off(e), off(mid), [0, 0], [span, 0], [span / 2, span / 3], p, neg(out), [neg(edge(a)), neg(edge(e)), neg(out)]);
  }
}

/** A warehouse on the waterfront: long, of stone or timber, two storeys, a gable roof with its ridge along the street. */
function storeHouse(c: Ctx, x: number, z: number, w: number, d: number, rot: number) {
  const { r, m } = c, v = r(), base = baseUnder(c, x, z, w, d, rot), h = (6.5 + r() * 2.5) * m, size = Math.max(w, d);
  const wall: Part = { mat: r() < 0.5 ? MAT.stone : MAT.wood, v: 0.2 + v * 0.6, size, base };
  box(c.solids, x, z, w, d, base, h, rot, wall);
  gableRoof(c.solids, x, z, w, d, base + h, base + h + d * 0.36, rot, { mat: r() < 0.6 ? MAT.roof : MAT.slate, v, size, base }, wall, 0.7 * m, base);
}

function guildHall(c: Ctx, x: number, z: number, rot: number) {
  const { r, m } = c, v = r(), W = 26 * m, D = 18 * m, base = baseUnder(c, x, z, W, D, rot), size = W;
  c.occ.mark(x, z, W, D, rot, 1 * m);
  box(c.solids, x, z, W, D, base, 11 * m, rot, { mat: MAT.stone, v, size, base });
  hipRoof(c.solids, x, z, W, D, base + 11 * m, base + 18 * m, rot, { mat: MAT.slate, v, size, base }, 0.9 * m);
}

function woodHouse(c: Ctx, x: number, z: number, w: number, d: number, rot: number, storeys: number, plain = false) {
  const { r } = c, rv = r();

  house(c, x, z, w, d, rot, {
    storeys, gableFront: r() < 0.35, chimney: r() < 0.4, pitch: 0.9 + r() * 0.35, wall: plain ? MAT.wood : MAT.painted, v: plain ? 0.9 + r() * 0.1 : r(),
    roof: plain ? MAT.shingle : rv < 0.5 ? MAT.roof : rv < 0.75 ? MAT.slate : MAT.shingle,
  });
}

// --- Beastfolk village (Doldia) ---------------------------------------------------------------------------------

function beastVillage(c: Ctx) {
  const { t, r, m } = c, R = t.radius;
  let inTh = r() * Math.PI * 2;
  for (const s of c.roads) {
    const far = Math.hypot(s.a[0], s.a[1]) > Math.hypot(s.b[0], s.b[1]) ? s.a : s.b;
    inTh = Math.atan2(far[1], far[0]);
    break;
  }
  const sacred = t.landmarks.find(l => l.kind === 'sacred-tree');
  const sp: V2 = sacred?.at ?? [Math.cos(inTh + Math.PI) * R * 0.6, Math.sin(inTh + Math.PI) * R * 0.6];
  const fence = 42 * m;   // the Sacred Tree's restricted ground (sacredTree)
  if (sacred) sacredTree(c, sp[0], sp[1]);

  for (const s of c.roads) c.occ.line([s.a, s.b], 4 * m);
  const trees: GiantAt[] = [];
  for (let k = 0; k < 900; k++) {
    const th = r() * Math.PI * 2, rad = Math.sqrt(r()) * R * 1.05, x = Math.cos(th) * rad, z = Math.sin(th) * rad;
    const tr = (5 + r() * 2.5) * m, h = (64 + r() * 26) * m;
    if (sacred && Math.hypot(sp[0] - x, sp[1] - z) < 66 * m) continue;
    if (trees.some(q => Math.hypot(q.x - x, q.z - z) < q.tr + tr + 24 * m)) continue;
    if (!c.occ.free(x, z, 2 * tr + 4 * m, 2 * tr + 4 * m, 0)) continue;
    c.occ.disc(x, z, tr * 1.5);
    trees.push({ x, z, tr, h, base: c.ground.at(c.cx + x, c.cz + z), levels: [], ways: [] });
  }
  for (const q of trees) giantTree(c, q.x, q.z, q.tr, q.h);
  // the scaffolding: a platform round each trunk (the chief's one broad one), a second higher up on some
  const chief = t.landmarks.some(l => l.kind === 'chief-house')
    ? trees.reduce((b, q) => (Math.hypot(q.x, q.z) < Math.hypot(b.x, b.z) ? q : b), trees[0]) : null;
  for (const q of trees) {
    if (q === chief) { q.levels.push({ y: q.base + 20 * m, pr: q.tr + 12 * m }); continue; }
    const n = r() < 0.6 ? 1 : 2;
    for (let i = 0; i < n; i++) q.levels.push({ y: q.base + (14 + i * 10 + r() * 6) * m, pr: q.tr + (4.6 + r() * 1.8) * m });
  }
  // the bridges: neighbouring trees' lowest platforms joined, a tree of the shortest spans over the whole village
  // (none over the Sacred Tree's ground, none past another trunk, none crossing another), then a few more for loops
  const cand: { i: number; j: number; d: number }[] = [];
  const clear = (a: GiantAt, b: GiantAt) => trees.every(o => o === a || o === b || segDist([o.x, o.z], [a.x, a.z], [b.x, b.z]) > o.tr + 2.5 * m)
    && (!sacred || segDist(sp, [a.x, a.z], [b.x, b.z]) > fence + 4 * m);
  for (let i = 0; i < trees.length; i++) for (let j = i + 1; j < trees.length; j++) {
    const a = trees[i], b = trees[j], d = Math.hypot(a.x - b.x, a.z - b.z);
    if (d < 75 * m && d - a.levels[0].pr - b.levels[0].pr > 6 * m && clear(a, b)) cand.push({ i, j, d });
  }
  cand.sort((p, q) => p.d - q.d);
  const root = trees.map((_, i) => i), find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])));
  const laid: [number, number][] = [], deg = trees.map(() => 0), at = (i: number): V2 => [trees[i].x, trees[i].z];
  const crosses = (i: number, j: number) => laid.some(([p, q]) => p !== i && p !== j && q !== i && q !== j && segCross(at(i), at(j), at(p), at(q)) !== null);
  const lay = (i: number, j: number) => {
    const a = trees[i], b = trees[j];
    laid.push([i, j]); deg[i]++; deg[j]++;
    const ang = Math.atan2(b.z - a.z, b.x - a.x);
    a.ways.push(ang); b.ways.push(ang + Math.PI);
    bridge(c, a, b, r() < 0.35 ? 0.8 * m : 1.6 * m);
  };
  for (const e of cand) {
    if (find(e.i) === find(e.j) || crosses(e.i, e.j)) continue;
    root[find(e.i)] = find(e.j);
    lay(e.i, e.j);
  }
  for (const e of cand) {
    if (laid.some(([p, q]) => (p === e.i && q === e.j) || (p === e.j && q === e.i))) continue;
    if (deg[e.i] >= 3 || deg[e.j] >= 3 || r() > 0.35 || crosses(e.i, e.j)) continue;
    lay(e.i, e.j);
  }
  // the houses on the platforms, turned away from the bridges: the chief's hall, elsewhere round huts under conical

  const entry = trees.reduce((b, q) => (Math.hypot(q.x - Math.cos(inTh) * R, q.z - Math.sin(inTh) * R)
    < Math.hypot(b.x - Math.cos(inTh) * R, b.z - Math.sin(inTh) * R) ? q : b), trees[0]);
  const away = (ways: number[], tries: number) => {   // an angle far from every bridge's
    let best = r() * Math.PI * 2, gap = -1;
    for (let k = 0; k < tries; k++) {
      const a = r() * Math.PI * 2, g = Math.min(Math.PI, ...ways.map(w => Math.abs(angDiff(a, w))));
      if (g > gap) { gap = g; best = a; }
    }
    return best;
  };
  for (const q of trees) {
    q.levels.forEach((lv, i) => {
      const ways = i === 0 ? q.ways : [];
      let foot: { x: number; z: number; w: number; d: number; rot: number } | null = null;
      const huts: { x: number; z: number; r: number }[] = [];
      let face = 0;
      if (q === chief) {
        const rot = away(ways, 8), hp = place(q.x, q.z, rot, q.tr + 7.5 * m, 0);
        treeHouse(c, hp[0], hp[1], 13 * m, 10 * m, rot + Math.PI / 2, lv.y, 3, q.base, 'hip');
        foot = { x: hp[0], z: hp[1], w: 13 * m, d: 10 * m, rot: rot + Math.PI / 2 };
        face = rot;
      } else {
        const rot = away(ways, 8), n = i > 0 ? 1 : 1 + (r() < 0.45 ? 1 : 0) + (r() < 0.15 ? 1 : 0);
        for (let k = 0; k < n; k++) {
          const hr = Math.min((1.9 + r() * 0.8) * m, (lv.pr - q.tr) / 2 - 0.3 * m), rc = q.tr + hr + 0.4 * m;
          const a = rot + (k === 0 ? 0 : (k === 1 ? 1 : -1) * (2 * hr + 1.2 * m) / rc);
          const hp = place(q.x, q.z, a, rc, 0);
          roundHut(c, hp[0], hp[1], hr, lv.y, q.base, a);
          huts.push({ x: hp[0], z: hp[1], r: hr * 1.3 });
        }
        face = rot;
      }
      const up = i === 0 && (q === entry || !q.ways.length || r() < 0.6) ? away([...ways, face], 8) : null;
      platform(c, q, lv, ways, foot, up, huts);
      if (up !== null) {

        if (q !== entry && r() < 0.6) spiralStair(c, q, lv.y, up);
        else ladder(c, place(q.x, q.z, up, lv.pr + 1.4 * m, 0), place(q.x, q.z, up, lv.pr + 0.15 * m, 0), q.base - 0.2 * m, lv.y + 1.1 * m, up, q.base);
      }
      if (i > 0) {   // up the trunk from the platform below
        const a = away([face], 6), at = place(q.x, q.z, a, q.tr + 0.35 * m, 0);
        ladder(c, at, at, q.levels[i - 1].y, lv.y - 0.8 * m, a, q.base);
      }
    });
  }

  for (let k = 0; k < 200; k++) {
    const th = inTh + (r() - 0.5) * 2.4, rad = R * (0.3 + r() * 0.5), x = Math.cos(th) * rad, z = Math.sin(th) * rad, rot = r() * Math.PI;
    if (sacred && Math.hypot(sp[0] - x, sp[1] - z) < fence + 14 * m) continue;
    if (!c.occ.free(x, z, 30 * m, 18 * m, rot, 2 * m)) continue;
    oldField(c, x, z, 18 * m, 12 * m, rot);
    shack(c, ...place(x, z, rot, 13 * m, (r() - 0.5) * 6 * m), rot + (r() - 0.5) * 0.4);
    c.occ.mark(x, z, 30 * m, 18 * m, rot);
    break;
  }

  // their crowns stand over the forest's canopy round the village
  const outer: { x: number; z: number; tr: number }[] = [];
  for (let k = 0; k < 2200; k++) {
    const th = r() * Math.PI * 2, rad = R * (1.12 + r() * 1.9), x = Math.cos(th) * rad, z = Math.sin(th) * rad;
    const fall = 1 - 0.5 * (rad / R - 1.12) / 1.9;   // lower and slimmer outwards, so the giants sink into the canopy
    const tr = (4.5 + r() * 2.5) * m * (0.6 + 0.4 * fall), h = (58 + r() * 28) * m * fall;
    if (trees.some(q => Math.hypot(q.x - x, q.z - z) < q.tr + tr + 26 * m)) continue;
    if (outer.some(q => Math.hypot(q.x - x, q.z - z) < q.tr + tr + 28 * m)) continue;
    if (!c.occ.free(x, z, 2 * tr + 6 * m, 2 * tr + 6 * m, 0)) continue;
    c.occ.disc(x, z, tr * 1.5);
    outer.push({ x, z, tr });
    giantTree(c, x, z, tr, h, true);
  }
  // the undergrowth: clumps of bushes on the open forest floor between the village's giants and at its edge, where

  for (let k = 0, nb = 0; k < 2000 && nb < 70; k++) {
    const th = r() * Math.PI * 2, rad = R * Math.sqrt(0.04 + r() * 1.5), x = Math.cos(th) * rad, z = Math.sin(th) * rad;
    if (sacred && Math.hypot(sp[0] - x, sp[1] - z) < fence + 3 * m) continue;
    if (!c.occ.free(x, z, 7 * m, 7 * m, 0)) continue;
    bushes(c, x, z, (2.2 + r() * 2.2) * m);
    c.occ.disc(x, z, 3 * m);
    nb++;
  }
}

function bushes(c: Ctx, x: number, z: number, s: number) {
  const { r, m } = c, b = c.ground.at(c.cx + x, c.cz + z) - 0.3 * m, n = 2 + Math.floor(r() * 3);
  for (let k = 0; k < n; k++) {
    const a = r() * Math.PI * 2, d = k ? s * (0.4 + r() * 0.4) : 0, cr = s * (k ? 0.45 + r() * 0.25 : 0.62);
    ball(c.solids, x + Math.cos(a) * d, b + cr * 0.75, z + Math.sin(a) * d, cr, cr * 0.8, { mat: MAT.leaf, v: r(), size: s, base: b }, 1);
  }
}

interface GiantAt {
  x: number; z: number; tr: number; h: number; base: number;
  levels: { y: number; pr: number }[];   // the platforms round the trunk, lowest first: the top's height, radius
  ways: number[];                        // the angles the bridges leave its lowest platform at
}

const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

function giantTree(c: Ctx, x: number, z: number, tr: number, h: number, low = false) {
  const { r, m } = c, b = c.ground.at(c.cx + x, c.cz + z) - 1 * m, v = r(), size = h;
  const T: Part = { mat: MAT.bark, v, size, base: b }, L = (vv: number): Part => ({ mat: MAT.leaf, v: vv, size, base: b });
  cylinder(c.solids, x, z, tr * 1.35, b, 4 * m, T, 10);
  cylinder(c.solids, x, z, tr, b + 3.5 * m, h * 0.78, T, 10);
  for (let k = 0; k < 4; k++) {   // root flares
    const a = r() * Math.PI * 2, q = place(x, z, a, tr * 1.3, 0);
    shard(c.solids, q[0], q[1], [[-tr * 0.5, -tr * 0.25], [tr * 0.5, -tr * 0.25], [tr * 0.5, tr * 0.25], [-tr * 0.5, tr * 0.25]].map(([u, w]) => place(0, 0, a, u, w)),
      b, [b + 2 * m, b + 0.5 * m, b + 0.5 * m, b + 2 * m], b + 2.5 * m, T, 0.6, place(0, 0, a, -tr * 0.3, 0));
  }
  const lean = { mid: [x, b + h * 0.85, z] as [number, number, number], r: h * 0.3, h: h * 0.16, k: 0.45 };
  ball(c.solids, x, b + h * 0.85, z, h * 0.2, h * 0.13, L(r()), 2, lean);
  const clumps = 9 + Math.floor(r() * 3);
  for (let k = 0; k < clumps; k++) {
    const a = (k / clumps) * Math.PI * 2 + (r() - 0.5) * 0.5, el = k % 2 ? 0.02 + r() * 0.07 : -0.05 + r() * 0.05;
    const d = h * (0.17 + r() * 0.08), cr = h * (0.085 + r() * 0.04);
    ball(c.solids, x + Math.cos(a) * d, b + h * (0.84 + el), z + Math.sin(a) * d, cr, cr * 0.78, L(r()), 2, lean);
  }
  ball(c.solids, x + (r() - 0.5) * h * 0.06, b + h * 0.95, z + (r() - 0.5) * h * 0.06, h * 0.13, h * 0.09, L(r()), 2, lean);
  for (let k = 0; k < 2; k++) {   // limbs below the crown, above the houses
    const a = r() * Math.PI * 2, d = tr + h * (0.08 + r() * 0.05), cr = h * (0.06 + r() * 0.03);
    ball(c.solids, x + Math.cos(a) * d, b + h * (0.68 + r() * 0.06), z + Math.sin(a) * d, cr, cr * 0.7, L(r()), 2);
  }

  // of the giants at every height)
  if (low) for (let k = 0, n = 2 + Math.floor(r() * 3); k < n; k++) {
    const a = r() * Math.PI * 2, d = tr + h * (0.03 + r() * 0.04), cr = h * (0.05 + r() * 0.03);
    ball(c.solids, x + Math.cos(a) * d, b + h * (0.22 + r() * 0.36), z + Math.sin(a) * d, cr, cr * 0.75, L(r()), 1);
  }
}

function platform(c: Ctx, q: GiantAt, lv: { y: number; pr: number }, ways: number[], foot: { x: number; z: number; w: number; d: number; rot: number } | null, up: number | null,
  huts: { x: number; z: number; r: number }[] = []) {
  const { r, m } = c, v = r(), { x, z } = q, { y, pr } = lv, ring: V2[] = [], n = 12;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2;
    ring.push([Math.cos(a) * pr, Math.sin(a) * pr]);
  }
  const P: Part = { mat: MAT.wood, v, size: 2 * pr, base: q.base };
  prism(c.solids, x, z, ring, y - 0.8 * m, 0.8 * m, P, { mat: MAT.wood, v: v * 0.5, size: 2 * pr, base: q.base });
  const rail: Part = { mat: MAT.wood, v: v * 0.7, size: 2 * pr, base: q.base }, rope: Part = { mat: MAT.wood, v: 0.05, size: 2 * pr, base: q.base };
  const gaps = [...ways, ...(up === null ? [] : [up])];
  for (let k = 0; k < n; k++) {
    const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2, am = (a0 + a1) / 2;
    if (gaps.some(g => Math.abs(angDiff(am, g)) < Math.PI / n + 0.04)) continue;
    const pa = place(x, z, a0, pr - 0.2 * m, 0), pb = place(x, z, a1, pr - 0.2 * m, 0), pm = place(x, z, am, pr - 0.2 * m, 0);
    if (foot) {
      const dx = pm[0] - foot.x, dz = pm[1] - foot.z, cs = Math.cos(foot.rot), sn = Math.sin(foot.rot);
      if (Math.abs(dx * cs + dz * sn) < foot.w / 2 + 0.6 * m && Math.abs(-dx * sn + dz * cs) < foot.d / 2 + 0.6 * m) continue;
    }
    if (huts.some(h => Math.hypot(pm[0] - h.x, pm[1] - h.z) < h.r + 0.6 * m)) continue;

    const hy = y + 1.0 * m, sg = 0.28 * m, rp = (t: number): [number, number, number] => [pa[0] + (pb[0] - pa[0]) * t, hy - sg * 4 * t * (1 - t), pa[1] + (pb[1] - pa[1]) * t];
    for (let j = 0; j < 3; j++) tube(c.solids, rp(j / 3), rp((j + 1) / 3), 0.06 * m, 0.06 * m, rope, 4);
    cylinder(c.solids, pa[0], pa[1], 0.13 * m, y, 1.2 * m, rail, 6);
    cylinder(c.solids, pb[0], pb[1], 0.13 * m, y, 1.2 * m, rail, 6);
  }
  const ph = r() * Math.PI;   // struts from the trunk out under the floor
  for (let k = 0; k < 5; k++) {
    const a = ph + (k / 5) * Math.PI * 2, f = place(x, z, a, q.tr * 0.9, 0), e = place(x, z, a, pr * 0.82, 0);
    tube(c.solids, [f[0], y - 0.8 * m - (pr - q.tr) * 0.75, f[1]], [e[0], y - 0.9 * m, e[1]], 0.2 * m, 0.16 * m, P, 5);
  }
}

function bridge(c: Ctx, a: GiantAt, b: GiantAt, w: number) {
  const { r, m } = c, la = a.levels[0], lb = b.levels[0], v = r();
  const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz), ux = dx / L, uz = dz / L, nx = -uz, nz = ux;
  const s0 = la.pr - 0.3 * m, s1 = L - lb.pr + 0.3 * m, span = s1 - s0, sag = Math.min(0.08 * span, 3.2 * m);
  const base = Math.min(a.base, b.base), size = span;
  const at = (t: number, side: number, lift: number): [number, number, number] => {
    const s = s0 + span * t;
    return [a.x + ux * s + nx * side * w / 2, la.y + (lb.y - la.y) * t - sag * 4 * t * (1 - t) + lift, a.z + uz * s + nz * side * w / 2];
  };
  const n = Math.max(6, Math.ceil(span / (1.1 * m))), th = 0.2 * m;
  for (let k = 0; k < n; k++) {   // planks: top, underside and the two edges
    const t0 = k / n, t1 = (k + 0.92) / n, p: Part = { mat: MAT.wood, v: (v + (k % 3) * 0.17) % 1, size, base };
    const A = at(t0, -1, 0), B = at(t1, -1, 0), C = at(t1, 1, 0), D = at(t0, 1, 0);
    const lo = (q: [number, number, number]): [number, number, number] => [q[0], q[1] - th, q[2]];
    c.solids.quad(A, B, C, D, [0, 0], [1, 0], [1, 1], [0, 1], p, [0, 1, 0]);
    c.solids.quad(lo(A), lo(B), lo(C), lo(D), [0, 0], [1, 0], [1, 1], [0, 1], p, [0, -1, 0]);
    c.solids.quad(A, B, lo(B), lo(A), [0, 0], [1, 0], [1, 1], [0, 1], p, [-nx, 0, -nz]);
    c.solids.quad(D, C, lo(C), lo(D), [0, 0], [1, 0], [1, 1], [0, 1], p, [nx, 0, nz]);
  }
  const rope: Part = { mat: MAT.wood, v: v * 0.4, size, base };
  for (const side of [-1, 1]) {   // the hand ropes, a hanger down to the planks every few steps, a post at each end
    const sd = side * 1.05, rp = (t: number) => { const q = at(t, sd, 0); q[1] += 1.05 * m + sag * 4 * t * (1 - t) * 0.25; return q; };
    for (let k = 0; k < n; k++) tube(c.solids, rp(k / n), rp((k + 1) / n), 0.09 * m, 0.09 * m, rope, 4);
    for (let k = 2; k < n - 1; k += 3) tube(c.solids, rp(k / n), at(k / n, sd, 0), 0.06 * m, 0.06 * m, rope, 3);
    for (const t of [0, 1]) { const q = at(t, sd, 0); box(c.solids, q[0], q[2], 0.26 * m, 0.26 * m, q[1] - 0.3 * m, 1.6 * m, Math.atan2(uz, ux), rope, rope); }
  }
}

function ladder(c: Ctx, foot: V2, top: V2, y0: number, y1: number, a: number, base: number) {
  const { m } = c, p: Part = { mat: MAT.wood, v: 0.35, size: y1 - y0, base }, tx = -Math.sin(a), tz = Math.cos(a), hw = 0.3 * m;
  for (const s of [-1, 1]) tube(c.solids, [foot[0] + tx * hw * s, y0, foot[1] + tz * hw * s], [top[0] + tx * hw * s, y1, top[1] + tz * hw * s], 0.08 * m, 0.08 * m, p, 4);
  const n = Math.floor((y1 - y0) / (0.45 * m));
  for (let k = 1; k < n; k++) {
    const t = k / n, x = foot[0] + (top[0] - foot[0]) * t, z = foot[1] + (top[1] - foot[1]) * t;
    box(c.solids, x, z, 0.08 * m, 2 * hw, y0 + (y1 - y0) * t - 0.04 * m, 0.08 * m, a, p, p);
  }
}

function shack(c: Ctx, x: number, z: number, rot: number) {
  const { m } = c, w = 4.2 * m, d = 3.2 * m, base = baseUnder(c, x, z, w, d, rot), eave = base + 2.3 * m;
  const wall: Part = { mat: MAT.wood, v: 0.2, size: w, base }, roof: Part = { mat: MAT.shingle, v: 0.85, size: w, base };
  box(c.solids, x, z, w, d, base, eave - base, rot, wall);
  gableRoof(c.solids, x, z, w, d, eave, eave + d * 0.35, rot, roof, wall, 0.35 * m, base);
}

function oldField(c: Ctx, x: number, z: number, w: number, d: number, rot: number) {
  const { r, m } = c, rows = 7, band = d / rows, fw = 0.8 * m;
  for (let k = 0; k < rows; k++) {
    const off = ((k + 0.5) / rows - 0.5) * d, gv = 0.1 + r() * 0.3;
    const g = place(x, z, rot, 0, off - fw / 2);   // the grass between this row and the last
    patch(c, g[0], g[1], w, band - fw, rot, MAT.grass, gv);
    let u = -w / 2;
    while (u < w / 2 - 0.01 * m) {   // the row in pieces: earth, or grass where it has grown over
      const len = Math.min(w / 2 - u, (2 + r() * 5) * m), mid = place(x, z, rot, u + len / 2, off + band / 2 - fw / 2);
      const bare = r() < 0.65;
      patch(c, mid[0], mid[1], len, fw, rot, bare ? MAT.earth : MAT.grass, bare ? r() * 0.3 : gv);
      u += len;
    }
  }
}

function roundHut(c: Ctx, x: number, z: number, hr: number, y: number, base: number, a: number) {
  const { r, m } = c, v = r(), eave = y + 2.5 * m, size = 2 * hr;
  const wall: Part = { mat: MAT.logs, v, size, base }, top: Part = { mat: MAT.thatch, v, size, base };
  cylinder(c.solids, x, z, hr, y, eave - y, wall, 12);
  cone(c.solids, x, z, hr, eave, eave + hr * 1.05, top, 12, hr * 0.32);
  cone(c.solids, x, z, hr * 0.42, eave + hr * 0.62, eave + hr * 1.25, top, 8, 0.15 * m);   // the tuft at the top
  const d = place(x, z, a, hr - 0.05 * m, 0);   // the door: a dark opening facing out
  box(c.solids, d[0], d[1], 0.25 * m, 1.1 * m, y, 1.9 * m, a, { mat: MAT.wood, v: 0.02, size, base });
}

function spiralStair(c: Ctx, q: GiantAt, y: number, up: number) {
  const { m } = c, rs = q.tr * 1.08 + 1.1 * m, wd = 1.5 * m, rise = 0.36 * m, run = 0.8 * m;
  const n = Math.max(4, Math.ceil((y - q.base) / rise)), da = run / rs, a0 = up - n * da;
  const P: Part = { mat: MAT.wood, v: 0.4, size: y - q.base, base: q.base }, rope: Part = { mat: MAT.wood, v: 0.05, size: y - q.base, base: q.base };
  const edge = (k: number, out: number): [number, number, number] => {
    const a = a0 + k * da, p = place(q.x, q.z, a, rs + out, 0);
    return [p[0], q.base + Math.min(k, n) * rise + 1.0 * m, p[1]];
  };
  for (let k = 0; k < n; k++) {
    const a = a0 + (k + 0.5) * da, p = place(q.x, q.z, a, rs, 0), yt = q.base + (k + 1) * rise;
    box(c.solids, p[0], p[1], run * 1.06, wd, yt - 0.16 * m, 0.16 * m, a + Math.PI / 2, P, P);
    tube(c.solids, edge(k, wd / 2 - 0.1 * m), edge(k + 1, wd / 2 - 0.1 * m), 0.06 * m, 0.06 * m, rope, 4);
    if (k % 3 === 0) {
      const pp = place(q.x, q.z, a, rs + wd / 2 - 0.1 * m, 0);
      cylinder(c.solids, pp[0], pp[1], 0.1 * m, yt - 0.1 * m, 1.15 * m, P, 5);
    }
    if (k % 5 === 2 && yt - q.base > 2.5 * m) {   // a strut from the trunk under the step
      const f = place(q.x, q.z, a, q.tr * 0.95, 0), e = place(q.x, q.z, a, rs + wd * 0.35, 0);
      tube(c.solids, [f[0], yt - 1.8 * m, f[1]], [e[0], yt - 0.2 * m, e[1]], 0.12 * m, 0.1 * m, P, 4);
    }
  }
}

function treeHouse(c: Ctx, x: number, z: number, w: number, d: number, rot: number, y: number, storeys: number, base: number, roof: 'gable' | 'hip' | 'pyramid') {
  const { r, m } = c, v = r(), eave = y + storeys * 3.1 * m, size = Math.max(w, d, eave - y);
  const wall: Part = { mat: MAT.logs, v, size, base }, top: Part = { mat: MAT.thatch, v, size, base };
  box(c.solids, x, z, w, d, y, eave - y, rot, wall);
  if (roof === 'hip') hipRoof(c.solids, x, z, w, d, eave, eave + d * 0.45, rot, top, 0.7 * m);
  else if (roof === 'pyramid') pyramid(c.solids, x, z, w, d, eave, eave + w * 0.7, rot, top, 0.5 * m);
  else gableRoof(c.solids, x, z, w, d, eave, eave + d * 0.5, rot, top, wall, 0.5 * m, y);
}

function sacredTree(c: Ctx, x: number, z: number) {
  const { m } = c;
  giantTree(c, x, z, 11 * m, 124 * m);
  const { r } = c, b = c.ground.at(c.cx + x, c.cz + z), v = r(), fr = 42 * m, n = 34;
  for (let k = 0; k < n; k++) {
    const a0 = (k / n) * Math.PI * 2, a1 = ((k + 0.8) / n) * Math.PI * 2;
    const pa: V2 = [x + Math.cos(a0) * fr, z + Math.sin(a0) * fr], pb: V2 = [x + Math.cos(a1) * fr, z + Math.sin(a1) * fr];
    const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]), fb = Math.min(c.ground.at(c.cx + pa[0], c.cz + pa[1]), c.ground.at(c.cx + pb[0], c.cz + pb[1])) - 0.2 * m;
    box(c.solids, (pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, len, 0.3 * m, fb, 1.6 * m, Math.atan2(pb[1] - pa[1], pb[0] - pa[0]), { mat: MAT.wood, v, size: 2 * fr, base: b });
  }
  c.occ.disc(x, z, fr + 4 * m);
}

// --- Millis city (Millishion) -----------------------------------------------------------------------------------

function millisCity(c: Ctx) {
  const { t, shape, r, m } = c, R = t.radius;
  const ringAt = (th: number) => R * wallRing(shape, th);
  const inTown = (x: number, z: number, pad = 0) => Math.hypot(x, z) < ringAt(Math.atan2(z, x)) - pad;

  // islands, embankments and bridges over it
  const water = t.ground + 0.6 * m, isle = water + 1.6 * m;

  // Lake to L, the outer ring to the town's edge
  const I0 = 0.24 * R, I1 = 0.33 * R, I2 = 0.5 * R, L = 0.72 * R;
  const inBand = (x: number, z: number, pad = 0) => Math.hypot(x, z) > L + pad && inTown(x, z, pad);
  const at = (th: number, rad: number): V2 => [Math.cos(th) * rad, Math.sin(th) * rad];

  // the water: one sheet out to the outer ring's shore; the islands stand in it
  waterFan(c, 0, 0, () => L, water);

  // the Nicolaus: in from the north, out to the south-west, a channel with its embankments through the outer ring
  const north = -Math.PI / 2, southwest = Math.PI * 0.75;
  const river = (wob: number, to: number): V2[] => {
    const pts: V2[] = [];
    for (let i = 0; i <= 8; i++) {
      const k = i / 8, rad = L - 4 * m + (ringAt(to) * 1.08 - L + 4 * m) * k;
      pts.push(at(to + wob * 0.05 * Math.sin(k * Math.PI * 1.6), rad));
    }
    return pts;
  };
  const rivers = [river(1, north), river(-1, southwest)];
  const quayPart: Part = { mat: MAT.cobble, v: 0.6, size: -80 * m, base: 0 };
  const qy = (q: V2): [number, number, number] => [q[0], c.ground.at(c.cx + q[0], c.cz + q[1]) + 0.05 * m, q[1]];
  for (const pts of rivers) {
    waterStrip(c, pts, 9 * m, water);
    for (const side of [-1, 1]) {
      embank(c, offsetLine(pts, side * 9.5 * m), water, false);
      const a = offsetLine(pts, side * 9.6 * m), b = offsetLine(pts, side * 42 * m);
      for (let i = 0; i < pts.length - 1; i++) {
        const mx = (pts[i][0] + pts[i + 1][0]) / 2, mz = (pts[i][1] + pts[i + 1][1]) / 2;
        if (Math.hypot(mx, mz) > ringAt(Math.atan2(mz, mx)) * 1.02) continue;
        const A = qy(a[i]), B = qy(a[i + 1]), C = qy(b[i + 1]), D = qy(b[i]);
        c.decals.quad(A, B, C, D, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], [D[0], D[2]], quayPart, [0, 1, 0]);
      }
    }
    c.occ.line(pts, 13 * m);
  }
  // the shore's stone embankment, open where the river comes in and goes out
  const mouths = [north, southwest], gap = (11 * m) / L;
  for (let k = 0; k < 2; k++) {
    const a0 = mouths[k] + gap, a1 = mouths[(k + 1) % 2] - gap + (k === 1 ? Math.PI * 2 : 0), n = Math.ceil((a1 - a0) / 0.05);
    embank(c, Array.from({ length: n + 1 }, (_, i) => at(a0 + ((a1 - a0) * i) / n, L)), water, false);
  }

  // the White Palace on its island, a hill of white terraces
  palace(c, 0, 0, I0);

  // the inner ring: eight islands of houses round the palace's island, white stone walls out of the water, a narrow
  // canal between each two, a bridge over each canal; four bridges in to the palace's island
  const ph = r() * 6.283, nb = 8, mid = (I1 + I2) / 2, canal = (8 * m) / mid;
  const wallP: Part = { mat: MAT.marble, v: 0.35, size: 140 * m, base: water }, topP: Part = { mat: MAT.cobble, v: 0.65, size: 140 * m, base: water };
  const blocks: [number, number][] = [];
  for (let b = 0; b < nb; b++) {
    const a0 = ph + (b / nb) * Math.PI * 2 + canal / 2, a1 = ph + ((b + 1) / nb) * Math.PI * 2 - canal / 2;
    blocks.push([a0, a1]);
    const n = 6;
    for (let k = 0; k < n; k++) {   // in slices (a prism's top is a fan, so each piece must be convex)
      const s0 = a0 + ((a1 - a0) * k) / n, s1 = a0 + ((a1 - a0) * (k + 1)) / n, q = at((s0 + s1) / 2, mid);
      const ring: V2[] = [at(s0, I1), at(s0, I2), at(s1, I2), at(s1, I1)].map(p => [p[0] - q[0], p[1] - q[1]] as V2);
      prism(c.solids, q[0], q[1], ring, water - 2 * m, isle - water + 2 * m, wallP, topP, 1);
    }
    const cb = ph + ((b + 1) / nb) * Math.PI * 2;   // the canal after this island
    stoneBridge(c, at(cb - canal / 2 - (3 * m) / mid, mid), at(cb + canal / 2 + (3 * m) / mid, mid), 5 * m, water, isle + 0.3 * m);
    if (b % 2 === 0) {
      const th = (a0 + a1) / 2;
      stoneBridge(c, at(th, I0 - 2 * m), at(th, I1 + 3 * m), 7 * m, water, isle + 0.3 * m);
    }
  }

  const nc = 16, causeways: number[] = [];
  for (let k = 0; k < nc; k++) {
    const th = ph + ((k + 0.5) / nc) * Math.PI * 2;
    if (mouths.some(mo => angGap(th, mo) < 0.14)) continue;
    causeways.push(th);
  }
  const grand = causeways.reduce((best, th) => (angGap(th, Math.PI / 2) < angGap(best, Math.PI / 2) ? th : best), causeways[0]);
  for (const th of causeways) causeway(c, at(th, I2 - 8 * m), at(th, L + 11 * m), (th === grand ? 10 : 6) * m, water, isle);

  // the outer ring's streets: a grid aligned with the compass (the districts lie by it), avenues every third line, a
  // street along the shore
  const step = 34 * m, half = Math.ceil((1.15 * R) / step);
  const streets: { pts: V2[]; hw: number }[] = [];
  const runs = (pts: V2[], hw: number) => {   // the parts of a line in the outer ring
    let run: V2[] = [];
    for (const p of [...pts, [Infinity, Infinity] as V2]) {
      if (Number.isFinite(p[0]) && inTown(p[0], p[1], -6 * m) && Math.hypot(p[0], p[1]) > L + 4 * m) run.push(p);
      else { if (run.length > 1) streets.push({ pts: run, hw }); run = []; }
    }
  };
  for (let i = -half; i <= half; i++) {
    const avenue = i % 3 === 0, hw = (avenue ? 4.5 : 2.2) * m, u = i * step;
    for (const along of [0, 1]) runs(Array.from({ length: half * 8 + 1 }, (_, j) => { const v = ((j - half * 4) / 4) * step; return (along ? [u, v] : [v, u]) as V2; }), hw);
  }
  runs(Array.from({ length: 145 }, (_, i) => at((i / 144) * Math.PI * 2, L + 9 * m)), 3.5 * m);
  for (const s of c.roads) runs(Array.from({ length: 33 }, (_, k) => [s.a[0] + ((s.b[0] - s.a[0]) * k) / 32, s.a[1] + ((s.b[1] - s.a[1]) * k) / 32] as V2), 4.5 * m);
  for (const s of streets) c.occ.line(s.pts, s.hw);
  // the river's bridges where the streets cross it
  for (const pts of rivers) for (const i of [1, 4]) {
    const a = pts[i - 1], b = pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
    const nx = -dz / l, nz = dx / l, p = pts[i];
    stoneBridge(c, [p[0] - nx * 13 * m, p[1] - nz * 13 * m], [p[0] + nx * 13 * m, p[1] + nz * 13 * m], 6 * m, water);
  }

  // the districts by their compass point from the lake
  const district = (x: number, z: number) => {
    const th = Math.atan2(z, x);   // 0 east, pi/2 south
    return th > -Math.PI * 0.75 && th <= -Math.PI * 0.25 ? 'north' : th > -Math.PI * 0.25 && th <= Math.PI * 0.25 ? 'east'
      : th > Math.PI * 0.25 && th <= Math.PI * 0.75 ? 'south' : 'west';
  };
  // landmarks first, in the outer ring: the cathedral by the river on its west bank, its square towards the river; the
  // guild headquarters on the south bank; the Holy Knights' headquarters and the graveyard in the west; the seven
  // towers at the edge; a gate where each road comes in
  const band = (L + R) / 2 + 2 * m;
  const cth = southwest + 0.36, cat = at(cth, band);
  cathedral(c, cat[0], cat[1], cth + Math.PI / 2);
  const gth = southwest - 0.28, gd = at(gth, band);
  guildHq(c, gd[0], gd[1], gth);
  const knights = at(Math.PI + 0.25, band), grave = at(Math.PI - 0.17, band);
  knightsHq(c, knights[0], knights[1]);
  graveyard(c, grave[0], grave[1], 34 * m, 50 * m);
  let tph = r() * 6.283;
  for (let k = 0; k < 20 && Array.from({ length: 7 }, (_, j) => tph + (j / 7) * Math.PI * 2).some(th => mouths.some(mo => angGap(th, mo) < 0.1)); k++) tph = r() * 6.283;
  for (let k = 0; k < 7; k++) {
    const th = tph + (k / 7) * Math.PI * 2, p = at(th, ringAt(th));
    barrierTower(c, p[0], p[1]);
  }
  for (const g of ringGates(c, ringAt, 1, 4)) {
    const p = at(g, ringAt(g)), rot = g + Math.PI / 2, base = baseUnder(c, p[0], p[1], 14 * m, 8 * m, rot), v = r();
    const part: Part = { mat: MAT.marble, v, size: 20 * m, base };
    for (const s of [-1, 1]) {
      const q = place(p[0], p[1], rot, s * 6.5 * m, 0);
      box(c.solids, q[0], q[1], 4 * m, 7 * m, base, 12 * m, rot, part);
      pyramid(c.solids, q[0], q[1], 4 * m, 7 * m, base + 12 * m, base + 16 * m, rot, { mat: MAT.slate, v, size: 20 * m, base }, 0.3 * m);
    }
    box(c.solids, p[0], p[1], 9 * m, 7 * m, base + 8 * m, 3 * m, rot, part, part);
  }

  // the inner ring's houses: three rows round each island, lanes between them, white walls under teal roofs, taller

  for (const [a0, a1] of blocks) for (const rr of [I1 + 6.5 * m, mid, I2 - 6.5 * m]) {
    let a = a0 + (2.5 * m) / rr;
    for (;;) {
      const w = (7 + r() * 4) * m, d = (8 + r() * 2.5) * m, da = (w + 0.5 * m) / rr;
      if (a + da > a1 - (2.5 * m) / rr) break;
      const th = a + da / 2, [x, z] = at(th, rr), rot = th + Math.PI / 2, rv = r();
      if (c.occ.free(x, z, w, d, rot, 0.25 * m)) {
        c.occ.mark(x, z, w, d, rot, 0.25 * m);
        house(c, x, z, w, d, rot, { base: isle - 0.25 * m, storeys: 3 + (r() < 0.3 ? 1 : 0), wall: r() < 0.5 ? MAT.marble : MAT.plaster,
          v: 0.8 + r() * 0.2, roof: rv < 0.88 ? MAT.teal : MAT.roof, pitch: 0.9 + r() * 0.3, gableFront: r() < 0.3, chimney: r() < 0.3 });
      }
      a += da;
    }
  }
  for (let k = 0; k < 2500; k++) {   // and smaller houses in the gaps
    const [a0, a1] = blocks[Math.floor(r() * nb)], th = a0 + (a1 - a0) * r(), rr = I1 + 4 * m + (I2 - I1 - 8 * m) * r();
    const w = (6 + r() * 3) * m, d = (6 + r() * 3) * m, rot = th + Math.PI / 2, [x, z] = at(th, rr);
    if (th - a0 < (w / 2 + 2 * m) / rr || a1 - th < (w / 2 + 2 * m) / rr || rr - d / 2 < I1 + 1.5 * m || rr + d / 2 > I2 - 1.5 * m) continue;
    if (!c.occ.free(x, z, w, d, rot, 1.5 * m)) continue;
    c.occ.mark(x, z, w, d, rot, 0.25 * m);
    house(c, x, z, w, d, rot, { base: isle - 0.25 * m, storeys: 2 + (r() < 0.5 ? 1 : 0), wall: r() < 0.5 ? MAT.marble : MAT.plaster,
      v: 0.8 + r() * 0.2, roof: r() < 0.88 ? MAT.teal : MAT.roof, pitch: 0.9 + r() * 0.3, gableFront: r() < 0.3, chimney: r() < 0.3 });
  }

  // the outer ring's houses along every street, front to front, by district
  const tryAt = (x: number, z: number, w: number, d: number, rot: number) => {
    if (!inBand(x, z, Math.max(w, d) / 2 + 2 * m)) return false;
    if (!c.occ.free(x, z, w, d, rot, 0.25 * m)) return false;
    c.occ.mark(x, z, w, d, rot, 0.25 * m);
    const dist = district(x, z), near = Math.hypot(x, z) < L + 30 * m, edge = Math.hypot(x, z) > ringAt(Math.atan2(z, x)) * 0.9;
    const v = 0.76 + r() * 0.24, rv = r();
    if (dist === 'east' && w > 12 * m) {   // the commercial district's larger enterprises
      const base = baseUnder(c, x, z, w, d, rot), h = (9 + r() * 4) * m;
      box(c.solids, x, z, w, d, base, h, rot, { mat: MAT.stone, v: r(), size: Math.max(w, d), base });
      hipRoof(c.solids, x, z, w, d, base + h, base + h + d * 0.3, rot, { mat: rv < 0.85 ? MAT.teal : MAT.roof, v: r(), size: Math.max(w, d), base }, 0.6 * m);
    } else if (dist === 'south' && edge && r() < 0.6) {   // the slums of failed adventurers
      const base = baseUnder(c, x, z, w, d, rot);
      box(c.solids, x, z, w * 0.8, d * 0.8, base, 3 * m, rot, { mat: MAT.wood, v: r() * 0.4, size: w, base });
      gableRoof(c.solids, x, z, w * 0.8, d * 0.8, base + 3 * m, base + 4 * m, rot, { mat: MAT.shingle, v: r() * 0.3, size: w, base }, null, 0.3 * m);
    } else {
      const rich = dist === 'north' && near;
      house(c, x, z, w, d, rot, { storeys: rich ? 3 : 2 + Math.floor(r() * 1.8), wall: rich && r() < 0.5 ? MAT.marble : MAT.plaster, v,
        roof: rv < 0.85 ? MAT.teal : MAT.roof, pitch: 0.9 + r() * 0.3, gableFront: r() < 0.3, chimney: r() < 0.4 });
    }
    return true;
  };
  for (const s of streets) {
    for (let k = 0; k < s.pts.length - 1; k++) {
      const a = s.pts[k], b = s.pts[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
      if (len < 1e-9) continue;
      const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
      for (const sd of [-1, 1]) {
        let u = r() * 2 * m;
        while (u < len) {
          const px = a[0] + ux * u, pz = a[1] + uz * u, big = district(px, pz) === 'east' && r() < 0.35;
          const w = (big ? 14 + r() * 8 : 7 + r() * 4) * m, d = (big ? 12 + r() * 4 : 9 + r() * 3) * m, off = (s.hw + 0.6 * m + d / 2) * sd;
          if (tryAt(px + ux * w / 2 - uz * off, pz + uz * w / 2 + ux * off, w, d, rot)) u += w + 0.4 * m; else u += 1.8 * m;
        }
      }
    }
  }
  for (let k = 0; k < 9000; k++) {
    const x = (r() * 2 - 1) * R, z = (r() * 2 - 1) * R;
    tryAt(x, z, (6 + r() * 3) * m, (7 + r() * 3) * m, r() < 0.5 ? 0 : Math.PI / 2);
  }

  for (const s of c.roads) {
    const len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
    if (len < 1e-9) continue;
    const ux = (s.b[0] - s.a[0]) / len, uz = (s.b[1] - s.a[1]) / len;
    for (let u = r() * 6 * m; u < len; u += (13 + r() * 4) * m) for (const sd of [-1, 1]) {
      const x = s.a[0] + ux * u - uz * sd * 9 * m, z = s.a[1] + uz * u + ux * sd * 9 * m, d = Math.hypot(x, z);
      if (d < ringAt(Math.atan2(z, x)) * 1.12 || d > (t.fields_paint ?? t.fields) * 0.92 || r() < 0.12) continue;
      tree(c, x, z, (2.6 + r() * 1.2) * m, (7 + r() * 3) * m);
    }
  }
}

function causeway(c: Ctx, a: V2, b: V2, w: number, water: number, top: number) {
  const { m } = c, len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const deck = water + 4.5 * m, white: Part = { mat: MAT.marble, v: 0.25, size: len, base: water - 1 * m };
  const paving: Part = { mat: MAT.cobble, v: 0.75, size: len, base: water - 1 * m };
  const shore = c.ground.at(c.cx + b[0], c.cz + b[1]), sa = 6 * m, sb = 9 * m, steps = 4;
  const mid = place(a[0], a[1], rot, sa + (len - sa - sb) / 2, 0);
  box(c.solids, mid[0], mid[1], len - sa - sb, w, deck - 1.4 * m, 1.4 * m, rot, white, paving);
  for (const sd of [-1, 1]) {   // the balustrade and its posts
    const q = place(mid[0], mid[1], rot, 0, sd * (w / 2 - 0.25 * m));
    box(c.solids, q[0], q[1], len - sa - sb, 0.4 * m, deck, 1.1 * m, rot, white);
    for (let d = sa; d <= len - sb + 1e-9; d += 5 * m) {
      const p = place(a[0], a[1], rot, d, sd * (w / 2 - 0.25 * m));
      box(c.solids, p[0], p[1], 0.7 * m, 0.7 * m, deck, 1.6 * m, rot, white);
    }
  }
  for (let d = sa + 4 * m; d < len - sb - 2 * m; d += 9 * m) {   // the piers: the gaps between them read as arches
    const q = place(a[0], a[1], rot, d, 0);
    box(c.solids, q[0], q[1], 2 * m, w + 0.6 * m, water - 1 * m, deck - 1.4 * m - water + 1 * m + 0.3 * m, rot, white);
  }
  for (const [x0, len0, y0] of [[0, sa, top], [len - sb, sb, shore]] as const) {   // the steps at each end
    for (let k = 0; k < steps; k++) {
      const f = (k + 1) / steps, toDeck = x0 === 0 ? f : 1 - f + 1 / steps;
      const q = place(a[0], a[1], rot, x0 + (k + 0.5) * (len0 / steps), 0), h = y0 + (deck - y0) * Math.min(1, toDeck) - (y0 - 0.5 * m);
      box(c.solids, q[0], q[1], len0 / steps + 0.05 * m, w, y0 - 0.5 * m, h, rot, white, paving);
    }
  }
  c.occ.line([a, b], w / 2 + 1 * m);
}

/** A line moved sideways by off (cells; > 0 to its left looking along it). */
function offsetLine(pts: V2[], off: number): V2[] {
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [p[0] - ((b[1] - a[1]) / l) * off, p[1] + ((b[0] - a[0]) / l) * off] as V2;
  });
}

/** A flat water surface at height y over the round rad(th) round (x, z). */
function waterFan(c: Ctx, x: number, z: number, rad: (th: number) => number, y: number) {
  const n = 48, part: Part = { mat: MAT.water, v: 0.5, size: 2 * rad(0), base: y };
  for (let k = 0; k < n; k++) {
    const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
    const p0: [number, number, number] = [x, y, z];
    const p1: [number, number, number] = [x + Math.cos(a0) * rad(a0), y, z + Math.sin(a0) * rad(a0)];
    const p2: [number, number, number] = [x + Math.cos(a1) * rad(a1), y, z + Math.sin(a1) * rad(a1)];
    c.solids.tri(p0, p1, p2, [p0[0], p0[2]], [p1[0], p1[2]], [p2[0], p2[2]], part, [0, 1, 0]);
  }
}

/** A strip of water w wide along a line, at height y. */
function waterStrip(c: Ctx, pts: V2[], hw: number, y: number) {
  const L = offsetLine(pts, hw), Rr = offsetLine(pts, -hw), part: Part = { mat: MAT.water, v: 0.5, size: 2 * hw * pts.length, base: y };
  for (let i = 0; i < pts.length - 1; i++) {
    const A: [number, number, number] = [L[i][0], y, L[i][1]], B: [number, number, number] = [L[i + 1][0], y, L[i + 1][1]];
    const C: [number, number, number] = [Rr[i + 1][0], y, Rr[i + 1][1]], D: [number, number, number] = [Rr[i][0], y, Rr[i][1]];
    c.solids.quad(A, B, C, D, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], [D[0], D[2]], part, [0, 1, 0]);
  }
}

function pool(c: Ctx, x: number, z: number, rad: (th: number) => number, lift: number) {
  const n = 48, rings = 8, part: Part = { mat: MAT.water, v: 0.5, size: -2 * rad(0), base: 0 };
  const P = (k: number, j: number): [number, number, number] => {
    const th = (k / n) * Math.PI * 2, d = rad(th) * (j / rings), px = x + Math.cos(th) * d, pz = z + Math.sin(th) * d;
    return [px, c.ground.at(c.cx + px, c.cz + pz) + lift, pz];
  };
  for (let k = 0; k < n; k++) for (let j = 0; j < rings; j++) {
    const A = P(k, j), B = P(k, j + 1), C = P(k + 1, j + 1), D = P(k + 1, j);
    if (j === 0) c.decals.tri(A, B, C, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], part, [0, 1, 0]);
    else c.decals.quad(A, B, C, D, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], [D[0], D[2]], part, [0, 1, 0]);
  }
}

function footBridge(c: Ctx, a: V2, b: V2, w: number) {
  const { m, r } = c, len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
  const y = Math.max(c.ground.at(c.cx + a[0], c.cz + a[1]), c.ground.at(c.cx + b[0], c.cz + b[1]), c.ground.at(c.cx + mx, c.cz + mz)) + 0.8 * m;
  const wood: Part = { mat: MAT.wood, v: r(), size: len, base: y - 1.5 * m };
  box(c.solids, mx, mz, len, w, y - 0.3 * m, 0.3 * m, rot, wood, wood);
  const posts = Math.max(2, Math.round(len / (2.6 * m)));
  for (const sd of [-1, 1]) {
    const o = place(mx, mz, rot, 0, sd * (w / 2 - 0.1 * m));
    box(c.solids, o[0], o[1], len, 0.14 * m, y + 0.8 * m, 0.16 * m, rot, wood, wood);
    for (let k = 0; k <= posts; k++) {
      const q = place(mx, mz, rot, (k / posts - 0.5) * (len - 0.3 * m), sd * (w / 2 - 0.1 * m));
      box(c.solids, q[0], q[1], 0.16 * m, 0.16 * m, y - (k === 0 || k === posts ? 0.6 : 1.8) * m, (k === 0 || k === posts ? 1.56 : 2.76) * m, rot, wood, wood);
    }
  }
  c.occ.mark(mx, mz, len, w, rot, 0.5 * m);
}

function segCross(a: V2, b: V2, p: V2, q: V2): V2 | null {
  const rx = b[0] - a[0], rz = b[1] - a[1], sx = q[0] - p[0], sz = q[1] - p[1], den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-18) return null;
  const t = ((p[0] - a[0]) * sz - (p[1] - a[1]) * sx) / den, u = ((p[0] - a[0]) * rz - (p[1] - a[1]) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [a[0] + rx * t, a[1] + rz * t] : null;
}

function polyDist(p: V2, pts: V2[]): number {
  let d = Infinity;
  for (let i = 0; i < pts.length - 1; i++) d = Math.min(d, segDist(p, pts[i], pts[i + 1]));
  return d;
}

/** A stone embankment along a line (closed: a ring), from under the water up to the ground. */
function embank(c: Ctx, pts: V2[], water: number, closed: boolean) {
  const { r, m } = c, v = r();
  const n = closed ? pts.length - 1 : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[i + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) continue;
    const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2, top = Math.max(water + 1.4 * m, c.ground.at(c.cx + mx, c.cz + mz) + 0.8 * m);
    box(c.solids, mx, mz, len + 0.8 * m, 1.6 * m, water - 1.5 * m, top - water + 1.5 * m, Math.atan2(b[1] - a[1], b[0] - a[0]),
      { mat: MAT.stone, v, size: 30 * m, base: water - 1.5 * m }, { mat: MAT.stone, v: v * 0.7, size: 30 * m, base: water - 1.5 * m });
  }
}

function stoneBridge(c: Ctx, a: V2, b: V2, w: number, water: number, deckAt?: number) {
  const { r, m } = c, v = r(), len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const deck = deckAt ?? Math.max(water + 5 * m, c.ground.at(c.cx + a[0], c.cz + a[1]) + 0.4 * m, c.ground.at(c.cx + b[0], c.cz + b[1]) + 0.4 * m);
  const mid: V2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], part: Part = { mat: MAT.stone, v, size: len, base: water - 1 * m };
  box(c.solids, mid[0], mid[1], len, w, deck - 1.2 * m, 1.2 * m, rot, part, { mat: MAT.cobble, v, size: len, base: water - 1 * m });
  for (const s of [-1, 1]) {   // parapets
    const q = place(mid[0], mid[1], rot, 0, s * (w / 2 - 0.3 * m));
    box(c.solids, q[0], q[1], len, 0.5 * m, deck, 1 * m, rot, part);
  }
  for (let d = 9 * m; d < len - 4 * m; d += 14 * m) {   // piers under the arches
    const q = place(a[0], a[1], rot, d, 0);
    box(c.solids, q[0], q[1], 2.4 * m, w, water - 1 * m, deck - water - 0.2 * m, rot, part);
  }
  c.occ.line([a, b], w / 2 + 1 * m);
}

function palace(c: Ctx, x: number, z: number, ir: number) {
  const { r, m } = c, v = r(), water = c.t.ground + 0.6 * m, isle = water + 1.6 * m, size = 140 * m;
  const ringOf = (rad: number, n = 24): V2[] => Array.from({ length: n }, (_, k) => { const a = (k / n) * Math.PI * 2; return [Math.cos(a) * rad, Math.sin(a) * rad] as V2; });
  prism(c.solids, x, z, ringOf(ir, 16), water - 2 * m, isle - water + 2 * m, { mat: MAT.marble, v: 0.3, size, base: water }, { mat: MAT.cobble, v: 0.6, size, base: water }, 1);
  // the terraces: rings of white wall, each with white houses round its edge (their own draws: the layout stays)
  const pr = rng(seedOf(c.t.id + '/palace-hill')), tiers = [[0.97, 7], [0.84, 9], [0.71, 9], [0.58, 9], [0.46, 9], [0.35, 8]];
  let top = isle;
  tiers.forEach(([f, h], i) => {
    const rad = ir * f, y0 = top;
    prism(c.solids, x, z, ringOf(rad), y0 - 0.5 * m, h * m + 0.5 * m, { mat: MAT.marble, v: 0.4, size, base: water }, { mat: MAT.cobble, v: 0.7, size, base: water }, 1);
    top = y0 + h * m;
    const next = i + 1 < tiers.length ? ir * tiers[i + 1][0] : rad * 0.6, hr = (rad + next) / 2, n = Math.max(6, Math.floor((Math.PI * 2 * hr) / (8.5 * m)));
    if (i + 1 < tiers.length) for (let k = 0; k < n; k++) {
      const a = (k + 0.5 * (i % 2)) / n * Math.PI * 2, q: V2 = [x + Math.cos(a) * hr, z + Math.sin(a) * hr];
      const w = (5 + pr() * 2) * m, d = (rad - next) * 0.75, hh = (6 + pr() * 6) * m, rot = a + Math.PI / 2, hv = pr();
      box(c.solids, q[0], q[1], w, d, top - 0.3 * m, hh, rot, { mat: MAT.marble, v: 0.5 + hv * 0.5, size: 40 * m, base: water });
      hipRoof(c.solids, q[0], q[1], w, d, top - 0.3 * m + hh, top - 0.3 * m + hh + d * 0.35, rot, { mat: hv < 0.8 ? MAT.teal : MAT.roof, v: hv, size: 40 * m, base: water }, 0.4 * m);
    }
  });
  const base = top, s = 0.7;
  const P = (mat: number, vv = v): Part => ({ mat, v: vv, size, base: water });
  const rot = r() * 0.3;
  box(c.solids, x, z, 34 * s * m, 22 * s * m, base, 30 * m, rot, P(MAT.marble));
  hipRoof(c.solids, x, z, 34 * s * m, 22 * s * m, base + 30 * m, base + 40 * m, rot, P(MAT.teal), 1 * m);
  const keep = place(x, z, rot, 0, -4 * s * m);
  box(c.solids, keep[0], keep[1], 14 * s * m, 14 * s * m, base, 52 * m, rot, P(MAT.marble));
  pyramid(c.solids, keep[0], keep[1], 14 * s * m, 14 * s * m, base + 52 * m, base + 72 * m, rot, P(MAT.teal), 0.8 * m);
  for (const sd of [-1, 1]) {
    const q = place(x, z, rot, sd * 16 * m, 4 * m);
    box(c.solids, q[0], q[1], 9 * m, 20 * m, base, 20 * m, rot, P(MAT.marble));
    hipRoof(c.solids, q[0], q[1], 20 * m, 9 * m, base + 20 * m, base + 26 * m, rot + Math.PI / 2, P(MAT.teal), 0.8 * m);
  }
  for (let k = 0; k < 6; k++) {
    const a = rot + (k / 6) * Math.PI * 2 + 0.3, q: V2 = [x + Math.cos(a) * ir * 0.3, z + Math.sin(a) * ir * 0.3];
    cylinder(c.solids, q[0], q[1], 3.6 * m, base, 34 * m, P(MAT.marble), 14);
    cone(c.solids, q[0], q[1], 3.6 * m, base + 34 * m, base + 50 * m, P(MAT.teal), 14, 0.6 * m);
  }
  c.occ.disc(x, z, ir + 2 * m);
}

function cathedral(c: Ctx, x: number, z: number, rot: number) {
  const { r, m } = c, v = r(), L = 70 * m, W = 24 * m, base = baseUnder(c, x, z, L, W, rot), size = 90 * m;
  c.occ.mark(x, z, L + 16 * m, W + 30 * m, rot, 2 * m);
  const P = (mat: number, vv = v): Part => ({ mat, v: vv, size, base });
  box(c.solids, x, z, L, W, base, 26 * m, rot, P(MAT.marble));
  gableRoof(c.solids, x, z, L, W, base + 26 * m, base + 38 * m, rot, P(MAT.gold), P(MAT.marble), 1 * m, base);
  const tr = place(x, z, rot, L * 0.12, 0);
  box(c.solids, tr[0], tr[1], 18 * m, W + 26 * m, base, 24 * m, rot, P(MAT.marble));
  gableRoof(c.solids, tr[0], tr[1], W + 26 * m, 18 * m, base + 24 * m, base + 35 * m, rot + Math.PI / 2, P(MAT.gold), P(MAT.marble), 1 * m, base);

  // on its two front towers
  cylinder(c.solids, tr[0], tr[1], 7 * m, base + 35 * m, 6 * m, P(MAT.marble), 16);
  onionDome(c, tr[0], tr[1], base + 41 * m, 8 * m, P(MAT.gold));
  for (const s of [-1, 1]) {
    const q = place(x, z, rot, -L / 2 + 6 * m, s * (W / 2 - 5 * m));
    box(c.solids, q[0], q[1], 12 * m, 12 * m, base, 46 * m, rot, P(MAT.marble));
    cylinder(c.solids, q[0], q[1], 4.6 * m, base + 46 * m, 4 * m, P(MAT.marble), 14);
    onionDome(c, q[0], q[1], base + 50 * m, 5.2 * m, P(MAT.gold));
  }
  const sq = place(x, z, rot, -L / 2 - 18 * m, 0);   // the square before its doors
  patch(c, sq[0], sq[1], 30 * m, 40 * m, rot, MAT.cobble, 0.8);
}

function onionDome(c: Ctx, x: number, z: number, y: number, rd: number, p: Part) {
  const n = 16, prof: [number, number][] = [[0.75, 0], [1.0, 0.35], [1.04, 0.62], [0.92, 0.95], [0.6, 1.3], [0.25, 1.62], [0.05, 1.9]];
  for (let i = 0; i < prof.length - 1; i++) {   // a lathe of the profile: rings of quads, normals from the ring's slope
    const [r0, h0] = prof[i], [r1, h1] = prof[i + 1];
    const dr = r1 - r0, dh = h1 - h0, nl = Math.hypot(dr, dh) || 1;
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
      const P = (rr: number, hh: number, a: number): [number, number, number] => [x + Math.cos(a) * rr * rd, y + hh * rd, z + Math.sin(a) * rr * rd];
      const N = (a: number): [number, number, number] => [Math.cos(a) * dh / nl, -dr / nl, Math.sin(a) * dh / nl];
      const A = P(r0, h0, a0), B = P(r0, h0, a1), C = P(r1, h1, a1), D = P(r1, h1, a0), na = N(a0), nb = N(a1);
      const out: [number, number, number] = [Math.cos((a0 + a1) / 2), 0.2, Math.sin((a0 + a1) / 2)];
      c.solids.tri(A, B, C, [0, 0], [1, 0], [1, 1], p, out, [na, nb, nb]);
      c.solids.tri(A, C, D, [0, 0], [1, 1], [0, 1], p, out, [na, nb, na]);
    }
  }
  cone(c.solids, x, z, 0.08 * rd, y + 1.85 * rd, y + 2.4 * rd, p, 6, 0);
}

function guildHq(c: Ctx, x: number, z: number, face: number) {
  const { r, m } = c, v = r(), W = 56 * m, D = 40 * m, rot = face + Math.PI / 2, base = baseUnder(c, x, z, W, D, rot), size = 60 * m;
  c.occ.mark(x, z, W + 8 * m, D + 16 * m, rot, 2 * m);
  const P = (mat: number, vv = v): Part => ({ mat, v: vv, size, base });
  for (const [ox, oz, w, d] of [[0, -D / 2 + 7 * m, W, 14 * m], [0, D / 2 - 7 * m, W, 14 * m], [-W / 2 + 7 * m, 0, 14 * m, D - 28 * m], [W / 2 - 7 * m, 0, 14 * m, D - 28 * m]] as const) {
    const q = place(x, z, rot, ox, oz);
    box(c.solids, q[0], q[1], w, d, base, 12 * m, rot, P(MAT.marble, 0.2));
    if (w >= d) gableRoof(c.solids, q[0], q[1], w, d, base + 12 * m, base + 18 * m, rot, P(MAT.silver), P(MAT.marble, 0.2), 0.8 * m, base);
    else gableRoof(c.solids, q[0], q[1], d, w, base + 12 * m, base + 18 * m, rot + Math.PI / 2, P(MAT.silver), P(MAT.marble, 0.2), 0.8 * m, base);
  }
  const g = place(x, z, rot, 0, D / 2 + 2 * m);   // the front gate
  box(c.solids, g[0], g[1], 12 * m, 5 * m, base, 16 * m, rot, P(MAT.marble, 0.2));
  pyramid(c.solids, g[0], g[1], 12 * m, 5 * m, base + 16 * m, base + 21 * m, rot, P(MAT.silver), 0.4 * m);
  box(c.solids, g[0], g[1], 5 * m, 5.2 * m, base, 7 * m, rot, P(MAT.dark));
}

function knightsHq(c: Ctx, x: number, z: number) {
  const { r, m } = c, v = r(), S = 50 * m, base = baseUnder(c, x, z, S, S, 0), size = 60 * m;
  c.occ.mark(x, z, S + 6 * m, S + 6 * m, 0, 1 * m);
  const P = (mat: number): Part => ({ mat, v, size, base });
  for (const [ox, oz, w, d] of [[0, -S / 2, S, 2 * m], [0, S / 2, S, 2 * m], [-S / 2, 0, 2 * m, S], [S / 2, 0, 2 * m, S]] as const) {
    box(c.solids, x + ox, z + oz, w, d, base, 7 * m, 0, P(MAT.stone), P(MAT.stone));
  }
  box(c.solids, x - 8 * m, z - 6 * m, 16 * m, 16 * m, base, 26 * m, 0, P(MAT.stone));
  pyramid(c.solids, x - 8 * m, z - 6 * m, 16 * m, 16 * m, base + 26 * m, base + 36 * m, 0, P(MAT.slate), 0.6 * m);
  box(c.solids, x + 10 * m, z + 8 * m, 22 * m, 12 * m, base, 9 * m, 0, P(MAT.stone));
  gableRoof(c.solids, x + 10 * m, z + 8 * m, 22 * m, 12 * m, base + 9 * m, base + 14 * m, 0, P(MAT.slate), P(MAT.stone), 0.6 * m, base);
}

function graveyard(c: Ctx, x: number, z: number, W: number, D: number) {
  const { r, m } = c, base = baseUnder(c, x, z, W, D, 0), v = r();
  c.occ.mark(x, z, W, D, 0, 1 * m);
  patch(c, x, z, W, D, 0, MAT.grass, 0.6);
  for (let i = 0; i < Math.floor(W / (3 * m)) - 1; i++) for (let j = 0; j < Math.floor(D / (4 * m)) - 1; j++) {
    if (r() < 0.2) continue;
    box(c.solids, x - W / 2 + (i + 1) * 3 * m, z - D / 2 + (j + 1) * 4 * m, 0.8 * m, 0.3 * m, base, 1 * m, 0, { mat: MAT.marble, v: r(), size: 2 * m, base });
  }
  for (const [ox, oz, w, d] of [[0, -D / 2, W, 0.6 * m], [0, D / 2, W, 0.6 * m], [-W / 2, 0, 0.6 * m, D], [W / 2, 0, 0.6 * m, D]] as const) {
    box(c.solids, x + ox, z + oz, w, d, base, 1.4 * m, 0, { mat: MAT.stone, v, size: W, base });
  }
}

function barrierTower(c: Ctx, x: number, z: number) {
  const { r, m } = c, v = r(), base = baseUnder(c, x, z, 16 * m, 16 * m, 0), size = 90 * m;
  const P: Part = { mat: MAT.marble, v: 0.3 + v * 0.2, size, base };
  const sq = (h: number): V2[] => [[-h, -h], [h, -h], [h, h], [-h, h]];
  prism(c.solids, x, z, sq(8 * m), base, 3 * m, P, P, 1);
  prism(c.solids, x, z, sq(6 * m), base + 3 * m, 3 * m, P, P, 1);
  prism(c.solids, x, z, sq(4.2 * m), base + 6 * m, 70 * m, P, P, 0.62);
  pyramid(c.solids, x, z, 5.2 * m, 5.2 * m, base + 76 * m, base + 84 * m, 0, P, 0);
  c.occ.disc(x, z, 9 * m);
}

// --- Northern town (Sharia, Rosenburg) --------------------------------------------------------------------------

function shariaHill(c: Ctx, U: V2): { steep: (x: number, z: number) => boolean; trees: () => void } {
  // its own random numbers: the town's sequence (c.r) is left as it was, so no house moves (LESSONS B4 "A new place
  // inside an approved town reshuffles the whole town")
  const { m, t } = c, r = rng(seedOf(t.id + '/hill')), Rs = 0.7 * t.radius;
  const p1 = r() * 6.283, p2 = r() * 6.283, p3 = r() * 6.283, p4 = r() * 6.283, p5 = r() * 6.283;
  const jag = (th: number) => 1 + 0.1 * Math.sin(3 * th + p1) + 0.06 * Math.sin(5 * th + p2) + 0.03 * Math.sin(9 * th + p3);
  const sOf = (x: number, z: number) => Math.hypot(x - U[0], z - U[1]) / (Rs * jag(Math.atan2(z - U[1], x - U[0])));
  const ease = (k: number) => k * k * (3 - 2 * k), band = (s: number, a: number, b: number) => ease(Math.min(1, Math.max(0, (a - s) / (a - b))));
  // from the plain in: the wooded foot (s 1.4 to 1), the shelf's cliff (1 to 0.9), the town rising on the shelf (0.9 to
  // 0.58), the rock's two broken cliffs with a ledge between (0.58 to 0.42), the summit the University stands on; the

  const H0 = 9 * m, H1 = 18 * m, HR = 12 * m, H2 = 26 * m, HL = 3 * m, H3 = 16 * m;
  // the cliffs' faces broken by a few crossed ridges and hollows some 6 to 16 m across, strongest mid-face
  const wv = Array.from({ length: 6 }, () => { const a = r() * Math.PI, l = (6 + 10 * r()) * m; return [Math.cos(a) * 6.283 / l, Math.sin(a) * 6.283 / l, r() * 6.283]; });
  const bump = (x: number, z: number) => wv.reduce((sum, [kx, kz, ph]) => sum + Math.sin(kx * x + kz * z + ph), 0) / 6;
  const mid = (b: number) => 4 * b * (1 - b);
  const prof = (s: number, th: number, x: number, z: number) => {
    const q = s * (1 + 0.07 * Math.sin(7 * th + p4) + 0.04 * Math.sin(11 * th + p5));
    const b1 = band(s, 1, 0.9), b2 = band(q, 0.58, 0.5), b3 = band(q, 0.47, 0.42);
    return H0 * band(s, 1.4, 1) + H1 * b1 + HR * Math.pow(Math.min(1, Math.max(0, (0.9 - s) / 0.32)), 0.8)
      + H2 * b2 + HL * band(q, 0.5, 0.47) + H3 * b3 + 1.5 * m * band(q, 0.42, 0)
      + 3.5 * m * bump(x, z) * Math.max(mid(b1), mid(b2), mid(b3));
  };
  const hill00 = (x: number, z: number) => prof(sOf(x, z), Math.atan2(z - U[1], x - U[0]), x, z);

  // middle); before it a cleft cut into the rock and beyond it a spur of rock at the summit's height, the bridge from

  const gA = Math.round(Math.atan2(-U[1], -U[0]) / (Math.PI / 8)) * (Math.PI / 8), gc = Math.cos(gA), gs = Math.sin(gA);
  const hTop = hill00(U[0], U[1]);
  const gate = (x: number, z: number) => { const dx = x - U[0], dz = z - U[1]; return [dx * gc + dz * gs, Math.abs(dz * gc - dx * gs)]; };
  const SP0 = 80 * m, SP1 = 102 * m, SPW = 16 * m, CL0 = 58 * m, CLW = 13 * m;
  const edge = (v: number, a: number, b: number, e: number) => ease(Math.min(1, Math.max(0, (v - a) / e))) * ease(Math.min(1, Math.max(0, (b - v) / e)));
  const hill0 = (x: number, z: number) => {
    let h = hill00(x, z);
    const [d, w] = gate(x, z);
    const sp = edge(d, SP0, SP1, 8 * m) * ease(Math.min(1, Math.max(0, (SPW - w) / (8 * m))));   // a broad buttress, its sides sloping
    if (sp > 0) h = Math.max(h, h + (hTop - 1 * m - h) * sp);
    const cl = edge(d, CL0, SP0, 2.5 * m) * ease(Math.min(1, Math.max(0, (CLW - w) / (3 * m))));
    if (cl > 0) h = Math.min(h, h + (hTop - 14 * m - h) * cl);
    return h;
  };

  // ground on its downhill side under the guild and its yard (magesGuild: 46 x 34 m, the yard 10 m wider), a cut rock
  // face behind it, so no part of it is buried in the cliff
  const gl = t.landmarks.find(l => l.kind === 'mages-guild'), G: V2 | null = gl ? (gl.at ?? [0, 0]) : null, GR = 37 * m;
  let hG = 0;
  if (G) { const gd = Math.hypot(G[0] - U[0], G[1] - U[1]) || 1; hG = hill0(G[0] + ((G[0] - U[0]) / gd) * GR, G[1] + ((G[1] - U[1]) / gd) * GR); }
  const hill = (x: number, z: number) => {
    const h = hill0(x, z);
    if (!G) return h;
    const k = ease(Math.min(1, Math.max(0, (Math.hypot(x - G[0], z - G[1]) - GR) / (10 * m))));
    return Math.min(h, hG + (h - hG) * k);
  };
  const g0 = c.ground, hb = g0.at(c.cx + U[0], c.cz + U[1]) - 0.5 * m;
  const half = 1.4 * 1.2 * Rs, n = Math.ceil((2 * half) / (3 * m)), step = (2 * half) / n;
  const V = (i: number, j: number): [number, number, number] => {
    const x = U[0] - half + i * step, z = U[1] - half + j * step;
    return [x, hb + hill(x, z), z];
  };
  const nrm = (p: [number, number, number]): [number, number, number] => {
    const e = 1.5 * m, dx = (hill(p[0] + e, p[2]) - hill(p[0] - e, p[2])) / (2 * e), dz = (hill(p[0], p[2] + e) - hill(p[0], p[2] - e)) / (2 * e), l = Math.hypot(dx, 1, dz);
    return [-dx / l, 1 / l, -dz / l];
  };
  const size = 2 * half;
  const rock: Part = { mat: MAT.sandrock, v: 0.55, size: 60 * m, base: hb }, grass: Part = { mat: MAT.grass, v: 0.5, size, base: hb };
  const cob: Part = { mat: MAT.cobble, v: 0.5, size, base: hb };
  const inTown = (x: number, z: number) => Math.hypot(x, z) < t.radius * wallRing(c.shape, Math.atan2(z, x)) - 3 * m;
  // each triangle: rock where it is steep, shaded by its own face so the cliffs break into facets; on the gentle
  // ground cobbles where the town stands on the shelf, grass elsewhere, shaded smooth
  const face = (a: [number, number, number], b: [number, number, number], d: [number, number, number]) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
    const l = Math.hypot(nx, ny, nz); return [nx / l, ny / l, nz / l] as [number, number, number];
  };
  const tri = (a: [number, number, number], b: [number, number, number], d: [number, number, number]) => {
    const f = face(a, b, d), cx = (a[0] + b[0] + d[0]) / 3, cz = (a[2] + b[2] + d[2]) / 3, sc = sOf(cx, cz);
    if (f[1] < 0.72) { c.solids.tri(a, b, d, [a[0], a[2]], [b[0], b[2]], [d[0], d[2]], rock, [0, 1, 0], [f, f, f]); return; }
    c.solids.tri(a, b, d, [a[0], a[2]], [b[0], b[2]], [d[0], d[2]], sc < 0.9 && sc > 0.5 && inTown(cx, cz) ? cob : grass, [0, 1, 0], [nrm(a), nrm(b), nrm(d)]);
  };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const A = V(i, j), B = V(i + 1, j), D = V(i + 1, j + 1), E = V(i, j + 1);
    if (Math.max(A[1], B[1], D[1], E[1]) <= hb + 0.02 * m) continue;
    tri(A, B, D); tri(A, D, E);
  }

  for (let k = 0; k < 110; k++) {
    const th = r() * Math.PI * 2, s = r() < 0.55 ? 0.9 + 0.14 * r() : 0.42 + 0.18 * r(), d = s * Rs * jag(th), x = U[0] + Math.cos(th) * d, z = U[1] + Math.sin(th) * d, br = (3 + 4 * r()) * m;
    ball(c.solids, x, hb + hill(x, z) - 0.4 * br, z, br, br * 0.75, { mat: MAT.sandrock, v: 0.4 + 0.3 * r(), size: 12 * m, base: hb });
  }
  const g = Object.create(g0) as Ground;
  g.at = (x: number, z: number) => { const y = g0.at(x, z), h = hill(x - c.cx, z - c.cz); return h > 0 ? Math.max(y, hb + h) : y; };
  c.ground = g;

  // houses, tufts of trees on the cliffs' ledges, as the anime paints the woods round and under the rock

  const trees = () => {
    const r0 = c.r;
    c.r = r;   // tree() draws from c.r
    for (let k = 0; k < 9000; k++) {
      const th = r() * Math.PI * 2, s = 0.4 + 1.05 * Math.sqrt(r()), d = s * Rs * jag(th), x = U[0] + Math.cos(th) * d, z = U[1] + Math.sin(th) * d;
      const town = inTown(x, z), ledge = (s > 0.42 && s < 0.6) || (s > 0.86 && s < 1.02);
      if (town && !ledge && s < 1.0) continue;   // the shelf and the rock's top keep their houses and the campus
      if (r() > (town ? 0.35 : ledge ? 0.6 : 0.9) || !c.occ.free(x, z, 6 * m, 6 * m, 0, 0.6 * m, true)) continue;
      c.occ.mark(x, z, 6 * m, 6 * m, 0);
      tree(c, x, z, (3 + r() * 1.8) * m, (6.5 + r() * 4) * m);
    }

    for (let k = 0; k < 6000; k++) {
      const th = r() * Math.PI * 2, s = r() < 0.7 ? 0.4 + 0.22 * r() : 0.86 + 0.19 * r(), d = s * Rs * jag(th), x = U[0] + Math.cos(th) * d, z = U[1] + Math.sin(th) * d;
      const [gd, gw] = gate(x, z);
      if (gd > CL0 - 6 * m && gd < SP1 + 4 * m && gw < 9 * m) continue;
      if (r() > 0.9 || !c.occ.free(x, z, 5 * m, 5 * m, 0, 0.4 * m, true)) continue;
      c.occ.mark(x, z, 5 * m, 5 * m, 0);
      tree(c, x, z, (2.6 + r() * 1.6) * m, (5 + r() * 3) * m);
    }
    c.r = r0;
  };
  const onSpur = (x: number, z: number) => { const [d, w] = gate(x, z); return d > CL0 - 4 * m && d < SP1 + 6 * m && w < CLW + 4 * m; };
  return { steep: (x, z) => { const s = sOf(x, z); return (s > 0.86 && s < 1.05) || s < 0.62 || onSpur(x, z); }, trees };
}

function northTown(c: Ctx) {
  const { t, shape, r, m } = c, R = t.radius;
  const ringAt = (th: number) => R * wallRing(shape, th);
  const inTown = (x: number, z: number, pad = 0) => Math.hypot(x, z) < ringAt(Math.atan2(z, x)) - pad;
  const rows = t.look === 'basherant';

  const wooden = t.look === 'biheiril', brickShare = t.size === 'capital' ? 0.03 : 0.25;

  const uniLm = !rows && !wooden ? t.landmarks.find(l => l.kind === 'university') : undefined;
  const hill = uniLm ? shariaHill(c, uniLm.at ?? [0, 0]) : null;
  // landmarks first, they keep their ground
  let middle = 14 * m;
  for (const lm of t.landmarks) {
    const at: V2 = lm.at ?? [0, 0];

    // as asura-town builds it, in Latakia's tan stone (its look is not told: our judgment)
    if (lm.kind === 'royal-castle') middle = Math.max(middle, royalPalace(c, at[0], at[1], false, wooden ? MAT.sandstone : MAT.stone) + 8 * m);
    if (lm.kind === 'mages-guild') middle = Math.max(middle, magesGuild(c, at[0], at[1]) + 6 * m);
    if (lm.kind === 'university') university(c, at[0], at[1]);
    if (lm.kind === 'workshop') workshop(c, at[0], at[1]);
  }

  if (rows) middle = Math.max(middle, rosenburgHall(c, 0, 0) + 24 * m);
  // streets: in from each road and the four ways, a ring street round the middle and one half way out, alleys
  const gates = ringGates(c, ringAt, 4, 6);
  const streets: { pts: V2[]; hw: number }[] = [];
  for (const g of gates) {
    const bend = (r() - 0.5) * 0.4, pts: V2[] = [];
    for (let i = 0; i <= 10; i++) {
      const k = i / 10, rad = (ringAt(g) + 10 * m) * (1 - k) + middle * k, th = g + bend * Math.sin(Math.PI * k);
      pts.push([Math.cos(th) * rad, Math.sin(th) * rad]);
    }
    streets.push({ pts, hw: 3.6 * m });
  }
  const ring = (rad: (th: number) => number, n = 80): V2[] => Array.from({ length: n + 1 }, (_, i) => {
    const th = (i / n) * Math.PI * 2;
    return [Math.cos(th) * rad(th), Math.sin(th) * rad(th)] as V2;
  });
  streets.push({ pts: ring(() => middle), hw: 3.2 * m });
  streets.push({ pts: ring(th => middle + (ringAt(th) - middle) * 0.55), hw: 2.6 * m });
  const per = 2 * Math.PI * R, al = Math.round(per / (40 * m));
  for (let k = 0; k < al; k++) {
    const th0 = (k / al) * Math.PI * 2 + r() * 0.15;
    if (gates.some(g => angGap(g, th0) * R < 20 * m)) continue;
    const pts: V2[] = [];
    let th = th0, rad = middle + 4 * m;
    while (rad < ringAt(th0) - 6 * m) {
      pts.push([Math.cos(th) * rad, Math.sin(th) * rad]);
      rad += (9 + r() * 7) * m;
      th += ((r() - 0.5) * 18 * m) / rad;
    }
    if (pts.length > 1) streets.push({ pts, hw: (1.3 + r() * 0.6) * m });
  }
  for (const s of streets) c.occ.line(s.pts, s.hw + (rows ? 3 * m : 0));

  // the main way in (the river is not drawn)
  const slumAt = wooden && t.size === 'capital' ? gates[0] + Math.PI : null;
  const inSlum = (x: number, z: number) => slumAt !== null && Math.hypot(x, z) > middle + 30 * m && angGap(Math.atan2(z, x), slumAt) < 0.55;
  if (wooden && t.size === 'capital') for (let k = 0, n = 0; k < 600 && n < 26; k++) {
    const th = r() * Math.PI * 2, rr = middle + (14 + r() * 46) * m, x = Math.cos(th) * rr, z = Math.sin(th) * rr;
    const w = (16 + r() * 7) * m, d = (13 + r() * 5) * m, rot = th + Math.PI / 2 + (r() - 0.5) * 0.2;
    if (inSlum(x, z) || !c.occ.free(x, z, w + 8 * m, d + 8 * m, rot, 0.5 * m)) continue;
    c.occ.mark(x, z, w + 8 * m, d + 8 * m, rot, 0.5 * m);
    patch(c, x, z, w + 8 * m, d + 8 * m, rot, MAT.grass, 0.55);
    const base = baseUnder(c, x, z, w, d, rot), h = (2 + Math.floor(r() * 1.6)) * 3.4 * m, wall: Part = { mat: MAT.plank, v: 0.92 + 0.08 * r(), size: w, base };
    box(c.solids, x, z, w, d, base, h, rot, wall, wall);
    hipRoof(c.solids, x, z, w + 1.4 * m, d + 1.4 * m, base + h, base + h + d * 0.36, rot, { mat: MAT.plankroof, v: 0.3 + 0.5 * r(), size: w, base }, 0.9 * m);
    for (let j = 0; j < 2; j++) { const q = place(x, z, rot, (j ? -1 : 1) * (w / 2 + 2.5 * m), (r() - 0.5) * d); tree(c, q[0], q[1], (2.6 + r()) * m, (6 + r() * 2) * m); }
    n++;
  }
  if (rows) {
    rosenburgWall(c, ringAt, gates);

    const mk: V2[] = Array.from({ length: 9 }, (_, k) => { const a = Math.PI * (0.15 + 0.7 * k / 8), d = middle - 12 * m; return [Math.cos(a) * d, Math.sin(a) * d] as V2; });
    marketStalls(c, mk, false);
    c.occ.line(mk, 6 * m);

    // south gate, the way to Asura (@21:48, @22:18)
    rosenburgObelisk(c, 0, 36 * m);
    const south = gates.reduce((b, g) => (angGap(g, Math.PI / 2) < angGap(b, Math.PI / 2) ? g : b));
    rosenburgBridge(c, south, ringAt(south) * 1.03 + 9 * m);
  }

  if (rows) for (const s of streets) {
    if (s.hw < 2.5 * m) continue;
    for (let k = 0; k < s.pts.length - 1; k++) {
      const a = s.pts[k], b = s.pts[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-9) continue;
      const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
      for (let u = 4 * m; u < len; u += 11 * m) for (const sd of [-1, 1]) {
        const x = a[0] + ux * u - uz * (s.hw + 1.6 * m) * sd, z = a[1] + uz * u + ux * (s.hw + 1.6 * m) * sd;
        if (inTown(x, z, 4 * m) && c.occ.free(x, z, 3 * m, 3 * m, 0, 0)) bareTree(c, x, z, (7 + r() * 2) * m);
      }
    }
  }

  if (wooden) for (let k = 0; k < 400; k++) {
    const th = r() * Math.PI * 2, rad = middle + Math.sqrt(r()) * (ringAt(th) - middle), x = Math.cos(th) * rad, z = Math.sin(th) * rad;
    if (r() < 0.5 || !c.occ.free(x, z, 7 * m, 7 * m, 0, 1 * m)) continue;
    c.occ.mark(x, z, 7 * m, 7 * m, 0, 1 * m);
    if (r() < 0.3) snowConifer(c, x, z, (2.4 + r()) * m, (8 + r() * 4) * m);
    else tree(c, x, z, (3 + r() * 1.6) * m, (7 + r() * 3.5) * m);
  }

  const tryAt = (x: number, z: number, w: number, d: number, rot: number) => {
    if (!inTown(x, z, Math.max(w, d) / 2 + 3 * m) || Math.hypot(x, z) < middle) return false;
    if (!c.occ.free(x, z, w, d, rot, 0.25 * m)) return false;

    // and its chimney's two), so every other house stays where it was (LESSONS B4 "A new place inside an approved
    // town reshuffles the whole town")
    if (hill && hill.steep(x, z)) { c.occ.mark(x, z, w, d, rot, 0.25 * m, 2); r(); r(); r(); r(); r(); if (r() < 0.6) { r(); r(); } return true; }
    c.occ.mark(x, z, w, d, rot, 0.25 * m);

    // three to five storeys, gable ends to the street, pale stone, plaster and brick, dark slate roofs, some under snow
    if (rows) {
      const k = r();
      house(c, x, z, w, d, rot, { storeys: 3 + Math.floor(r() * 2.6), wall: k < 0.3 ? MAT.brick : k < 0.55 ? MAT.stone : MAT.plaster, v: 0.6 + r() * 0.4,
        roof: r() < 0.8 ? MAT.snowroof : MAT.slate, pitch: 1.25 + r() * 0.4, gableFront: r() < 0.7, chimney: r() < 0.7 });
      return true;
    }
    if (wooden) {
      biheirilHouse(c, x, z, w, d, rot, Math.hypot(x, z) / ringAt(Math.atan2(z, x)), inSlum(x, z) ? -1 : r() < brickShare ? 2 : 1);
      return true;
    }
    house(c, x, z, w, d, rot, { storeys: 2 + Math.floor(r() * 1.8), wall: r() < 0.3 ? MAT.stone : MAT.plaster, v: 0.74 + r() * 0.26,
      roof: MAT.roof, pitch: 1.0 + r() * 0.35, gableFront: r() < 0.35, chimney: r() < 0.6 });
    return true;
  };
  for (const s of streets) {
    for (let k = 0; k < s.pts.length - 1; k++) {
      const a = s.pts[k], b = s.pts[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
      if (len < 1e-9) continue;
      const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len, hw = s.hw + (rows ? 3 * m : 0);
      for (const sd of [-1, 1]) {
        let u = r() * 2 * m;
        while (u < len) {
          const w = (6.5 + r() * 4) * m, d = (8.5 + r() * 3.5) * m, off = (hw + 0.6 * m + d / 2) * sd;
          if (tryAt(a[0] + ux * (u + w / 2) - uz * off, a[1] + uz * (u + w / 2) + ux * off, w, d, rot)) u += w + 0.4 * m; else u += 1.8 * m;
        }
      }
    }
  }
  for (let k = 0; k < 9000; k++) {
    const th = r() * Math.PI * 2, rad = Math.sqrt(r()) * ringAt(th);
    tryAt(Math.cos(th) * rad, Math.sin(th) * rad, (6 + r() * 3) * m, (7.5 + r() * 3) * m, th + (r() < 0.5 ? 0 : Math.PI / 2) + (r() - 0.5) * 0.3);
  }
  for (let k = 0; k < 1400; k++) {
    const th = r() * Math.PI * 2, rad = Math.sqrt(r()) * ringAt(th) * 1.02, x = Math.cos(th) * rad, z = Math.sin(th) * rad;
    if (r() > (wooden ? 0.7 : 0.45) || !c.occ.free(x, z, 6 * m, 6 * m, 0, 0.5 * m)) continue;
    if (hill && hill.steep(x, z)) { c.occ.mark(x, z, 6 * m, 6 * m, 0, 0, 2); r(); r(); r(); r(); continue; }
    c.occ.mark(x, z, 6 * m, 6 * m, 0);
    if (wooden && r() < 0.35) snowConifer(c, x, z, (2.4 + r()) * m, (8 + r() * 4) * m);
    else if (!rows) tree(c, x, z, (2.8 + r() * 1.6) * m, (6.5 + r() * 3.5) * m);
    else if (r() < 0.5) snowConifer(c, x, z, (2.4 + r()) * m, (8 + r() * 4) * m);
    else bareTree(c, x, z, (7 + r() * 3) * m);
  }

  // stays as laid; off the woods, the rock and the water, and off anything laid
  if (t.cypresses) {
    const cr = rng(seedOf(t.id + '/cypress')), F = t.fields;
    for (let k = 0; k < 110; k++) {
      // most south of the town, where the anime looks from (z: south)
      const th = cr() < 0.65 ? cr() * Math.PI : cr() * Math.PI * 2, d = 1.5 * R + cr() * (F - 1.5 * R), x = Math.cos(th) * d, z = Math.sin(th) * d;
      for (let j = 2 + Math.floor(cr() * 3); j > 0; j--) {
        const qx = x + (cr() - 0.5) * 10 * m, qz = z + (cr() - 0.5) * 10 * m, cv = c.ground.cover(c.cx + qx, c.cz + qz);
        const h = (14 + cr() * 6) * m, rr = (1.7 + cr() * 0.8) * m;
        if (c.ground.material(c.cx + qx, c.cz + qz) === TMAT.forest || cv[1] > 0.3 || cv[3] > 0.1 || !c.occ.free(qx, qz, 3 * m, 3 * m, 0)) continue;
        cypress(c, qx, qz, rr, h);
      }
    }
  }
  hill?.trees();
}

function biheirilHouse(c: Ctx, x: number, z: number, w: number, d: number, rot: number, out: number, kind: number) {
  const { r, m } = c;
  if (kind < 0) {   // a shack: one storey of weathered boards, a low plank roof
    house(c, x, z, w * 0.7, d * 0.7, rot, { storeys: 1, wall: MAT.plank, v: 0.2 + r() * 0.5, roof: MAT.plankroof, pitch: 0.55 + r() * 0.25, gableFront: r() < 0.5 });
    return;
  }
  if (r() > 0.25 + out * 0.6) {   // Latakia's block
    const base = baseUnder(c, x, z, w, d, rot), h = (2 + Math.floor(r() * (out < 0.45 ? 2.8 : 1.6))) * 3.2 * m + riseUnder(c, x, z, w, d, rot);
    const wall: Part = kind === 2 ? { mat: MAT.brick, v: r(), size: Math.max(w, h), base } : { mat: MAT.plank, v: 0.9 + 0.1 * r(), size: Math.max(w, h), base };
    box(c.solids, x, z, w, d, base, h, rot, wall, wall);
    const k = r();
    if (k < 0.35) pyramid(c.solids, x, z, w + 1.2 * m, d + 1.2 * m, base + h, base + h + Math.min(w, d) * 0.28, rot, { mat: MAT.plankroof, v: 0.2 + 0.4 * r(), size: w, base }, 0.6 * m);
    else {
      box(c.solids, x, z, w + 1 * m, d + 1 * m, base + h, 0.5 * m, rot, { mat: MAT.plank, v: 0.2, size: w, base });
      if (k > 0.85) for (let i = 0; i < 3; i++) { const q = place(x, z, rot, (r() - 0.5) * w * 0.6, (r() - 0.5) * d * 0.6); ball(c.solids, q[0], base + h + 1.2 * m, q[1], 1.4 * m, 1.1 * m, { mat: MAT.leaf, v: r(), size: 4 * m, base }); }
    }
    return;
  }
  const logs = r() < 0.45;
  house(c, x, z, w, d, rot, { storeys: 1 + Math.floor(r() * 1.8), wall: kind === 2 ? MAT.brick : logs ? MAT.logs : MAT.plank, v: logs ? 0.5 + r() * 0.45 : 0.9 + 0.1 * r(),
    roof: MAT.plankroof, pitch: 0.65 + r() * 0.3, gableFront: r() < 0.45, chimney: r() < 0.4 });
}

function rosenburgObelisk(c: Ctx, x: number, z: number) {
  const { m } = c, base = baseUnder(c, x, z, 6 * m, 6 * m, 0);
  c.occ.disc(x, z, 15 * m);
  const st: Part = { mat: MAT.stone, v: 0.8, size: 12 * m, base }, vg: Part = { mat: MAT.verdigris, v: 0.5, size: 24 * m, base };
  // the round place: rings of paving, a darker band round the steps (the anime's rings on the ground)
  for (const [rr, mat, v] of [[14, MAT.cobble, 0.7], [7.5, MAT.stone, 0.35], [6.2, MAT.cobble, 0.8]] as [number, number, number][]) {
    const n = 28, p: Part = { mat, v, size: -2 * rr * m, base: 0 }, P = (k: number): [number, number, number] => {
      const a = (k / n) * Math.PI * 2, px = x + Math.cos(a) * rr * m, pz = z + Math.sin(a) * rr * m;
      return [px, c.ground.at(c.cx + px, c.cz + pz), pz];
    };
    const o: [number, number, number] = [x, c.ground.at(c.cx + x, c.cz + z), z];
    for (let k = 0; k < n; k++) { const A = P(k), B = P(k + 1); c.decals.tri(o, B, A, [o[0], o[2]], [B[0], B[2]], [A[0], A[2]], p, [0, 1, 0]); }
  }
  box(c.solids, x, z, 5.4 * m, 5.4 * m, base, 0.4 * m, 0, st, st);
  box(c.solids, x, z, 4.3 * m, 4.3 * m, base + 0.4 * m, 0.4 * m, 0, st, st);
  box(c.solids, x, z, 2.7 * m, 2.7 * m, base + 0.8 * m, 2.6 * m, 0, st, st);
  box(c.solids, x, z, 3.1 * m, 3.1 * m, base + 3.4 * m, 0.35 * m, 0, st, st);
  const sq = (h: number): V2[] => [[-h, -h], [h, -h], [h, h], [-h, h]].map(([a, b]) => [a * m, b * m] as V2);
  prism(c.solids, x, z, sq(0.78), base + 3.75 * m, 16 * m, vg, vg, 0.62);
  pyramid(c.solids, x, z, 0.97 * m, 0.97 * m, base + 19.75 * m, base + 21.1 * m, 0, vg, 0);
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2 + 0.1, bx = x + Math.cos(a) * 11.5 * m, bz = z + Math.sin(a) * 11.5 * m, bb = c.ground.at(c.cx + bx, c.cz + bz) - 0.1 * m;
    cylinder(c.solids, bx, bz, 0.15 * m, bb, 1.0 * m, { mat: MAT.dark, v: 0.3, size: 2 * m, base: bb }, 6);
    cylinder(c.solids, bx, bz, 0.19 * m, bb + 1.0 * m, 0.1 * m, { mat: MAT.dark, v: 0.6, size: 2 * m, base: bb }, 6);
  }
}

function rosenburgBridge(c: Ctx, th: number, r0: number) {
  const { m } = c;
  type V3 = [number, number, number];
  const ux = Math.cos(th), uz = Math.sin(th), nx = -uz, nz = ux;
  const L = 86 * m, hw = 4 * m, ramp = 13 * m, spans = 6, span = (L - 2 * ramp) / spans, pier = 1.8 * m;
  const X = (u: number, s: number) => ux * (r0 + u) + nx * s, Z = (u: number, s: number) => uz * (r0 + u) + nz * s;
  const gy = (u: number, s = 0) => c.ground.at(c.cx + X(u, s), c.cz + Z(u, s));
  let low = Infinity, high = -Infinity;
  for (let k = 0; k <= 20; k++) { const g = gy(ramp + ((L - 2 * ramp) * k) / 20); low = Math.min(low, g); high = Math.max(high, g); }
  const deck = high + 5.4 * m, foot = low - 0.6 * m, spring = low + 0.9 * m, slab = 1.1 * m;
  const P = (u: number, s: number, y: number): V3 => [X(u, s), y, Z(u, s)];
  const side = (sd: number): V3 => { const o = place(0, 0, th, 0, sd); return [o[0], 0, o[1]]; };
  const stone: Part = { mat: MAT.bluestone, v: 0.55, size: 40 * m, base: foot }, snow: Part = { mat: MAT.snowroof, v: 0.5, size: 20 * m, base: foot };
  const deckAt = (u: number) => u < ramp ? gy(0) + (deck - gy(0)) * (u / ramp) : u > L - ramp ? gy(L) + (deck - gy(L)) * ((L - u) / ramp) : deck;
  // the stream under the middle spans, pale ice and snow along its banks, wandering off both ways
  { const mu = L / 2, w = span * 1.1;
    for (const [half, mat, v] of [[w / 2 + 2 * m, MAT.snowroof, 0.2], [w / 2, MAT.water, 0.3]] as [number, number, number][]) {
      const p: Part = { mat, v, size: -w, base: 0 }, n = 32, ext = 130 * m;
      // it winds, and narrows to nothing at both ends, where it runs on under the snow
      const wig = (sv: number) => Math.sin(sv / (17 * m)) * 5 * m + Math.sin(sv / (7 * m) + 1) * 1.5 * m, hf = (sv: number) => half * (1 - (sv / ext) ** 4);
      for (let k = 0; k < n; k++) {
        const s0 = -ext + (2 * ext * k) / n, s1 = -ext + (2 * ext * (k + 1)) / n, w0 = wig(s0), w1 = wig(s1), h0 = hf(s0), h1 = hf(s1);
        const A = P(mu - h0 + w0, s0, gy(mu - h0 + w0, s0)), B = P(mu + h0 + w0, s0, gy(mu + h0 + w0, s0));
        const C = P(mu + h1 + w1, s1, gy(mu + h1 + w1, s1)), D = P(mu - h1 + w1, s1, gy(mu - h1 + w1, s1));
        c.decals.quad(A, B, C, D, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], [D[0], D[2]], p, [0, 1, 0]);
      }
    }
  }
  // the ramps up from the road at each end: a sloping deck on solid walls
  for (const [ua, ub] of [[0, ramp], [L, L - ramp]]) {
    const ya = deckAt(ua) + 0.05 * m;
    c.solids.quad(P(ua, -hw, ya), P(ub, -hw, deck), P(ub, hw, deck), P(ua, hw, ya), [0, -hw], [ramp, -hw], [ramp, hw], [0, hw], stone, [0, 1, 0]);
    for (const sd of [-1, 1])
      c.solids.quad(P(ua, sd * hw, foot), P(ub, sd * hw, foot), P(ub, sd * hw, deck), P(ua, sd * hw, ya), [0, 0], [ramp, 0], [ramp, deck - foot], [0, ya - foot], stone, side(sd));
  }
  // the deck over the arches, the piers, and the arches between them: each span's two faces from its arch up to the
  // deck and the arch's underside
  { const q: V2 = [X(L / 2, 0), Z(L / 2, 0)];
    box(c.solids, q[0], q[1], L - 2 * ramp + 0.2 * m, 2 * hw, deck - slab, slab, th, stone, stone); }
  for (let k = 0; k <= spans; k++) {
    const u = ramp + k * span, q: V2 = [X(u, 0), Z(u, 0)];
    box(c.solids, q[0], q[1], pier, 2 * hw + 0.6 * m, foot, deck - slab - foot, th, stone, stone);
  }
  const clear = span - pier, rise = Math.min(clear / 2, deck - slab - 0.3 * m - spring), nA = 12, top = deck - slab;
  const ay = (t: number) => spring + rise * Math.sin(Math.PI * t);
  for (let k = 0; k < spans; k++) {
    const u0 = ramp + k * span + pier / 2;
    for (let i = 0; i < nA; i++) {
      const t0 = i / nA, t1 = (i + 1) / nA, ua = u0 + clear * t0, ub = u0 + clear * t1;
      for (const sd of [-1, 1]) {
        const sx = sd * hw;
        c.solids.quad(P(ua, sx, ay(t0)), P(ub, sx, ay(t1)), P(ub, sx, top), P(ua, sx, top), [ua, ay(t0)], [ub, ay(t1)], [ub, top], [ua, top], stone, side(sd));
      }
      c.solids.quad(P(ua, -hw, ay(t0)), P(ub, -hw, ay(t1)), P(ub, hw, ay(t1)), P(ua, hw, ay(t0)), [ua, -hw], [ub, -hw], [ub, hw], [ua, hw], { ...stone, v: 0.3 }, [0, -1, 0]);
    }
  }
  // the parapet: square posts every two metres and a broad top rail with snow on it, up the ramps as along the deck
  for (const sd of [-1, 1]) {
    const s0 = sd * (hw - 0.25 * m), n = Math.round(L / (2.1 * m));
    for (let k = 0; k <= n; k++) {
      const u = (L * k) / n, q: V2 = [X(u, s0), Z(u, s0)];
      box(c.solids, q[0], q[1], 0.38 * m, 0.38 * m, deckAt(u), 1.0 * m, th, stone, stone);
    }
    for (let k = 0; k < n; k++) {
      const ua = (L * k) / n, ub = (L * (k + 1)) / n;
      tube(c.solids, P(ua, s0, deckAt(ua) + 1.08 * m), P(ub, s0, deckAt(ub) + 1.08 * m), 0.3 * m, 0.3 * m, stone, 4);
      tube(c.solids, P(ua, s0, deckAt(ua) + 1.3 * m), P(ub, s0, deckAt(ub) + 1.3 * m), 0.22 * m, 0.22 * m, snow, 6);
      tube(c.solids, P(ua, s0, deckAt(ua) + 0.25 * m), P(ub, s0, deckAt(ub) + 0.25 * m), 0.16 * m, 0.16 * m, stone, 4);
    }
  }
  const mid: V2 = [X(L / 2, 0), Z(L / 2, 0)];
  c.occ.mark(mid[0], mid[1], L + 4 * m, 2 * hw + 4 * m, th);
}

function bareTree(c: Ctx, x: number, z: number, h: number, base?: number) {
  const m = c.m, r = c.r, b = base ?? c.ground.at(c.cx + x, c.cz + z) - 0.2 * m, p: Part = { mat: MAT.bark, v: 0.2 + 0.2 * r(), size: h, base: b };
  const top: [number, number, number] = [x, b + h * 0.5, z];
  tube(c.solids, [x, b, z], top, 0.4 * m, 0.3 * m, p, 6);
  const a0 = r() * Math.PI * 2;
  for (let k = 0; k < 5; k++) {
    const a = a0 + (k / 5) * Math.PI * 2 + (r() - 0.5) * 0.5, out = h * (0.22 + 0.12 * r()), y0 = b + h * (0.38 + 0.12 * r());
    const end: [number, number, number] = [x + Math.cos(a) * out, b + h * (0.82 + 0.18 * r()), z + Math.sin(a) * out];
    tube(c.solids, [x, y0, z], end, 0.22 * m, 0.08 * m, p, 5);
    for (let j = 0; j < 2; j++) {
      const t = 0.45 + 0.3 * j, s: [number, number, number] = [x + (end[0] - x) * t, y0 + (end[1] - y0) * t, z + (end[2] - z) * t];
      const b2 = a + (j ? 0.7 : -0.7);
      tube(c.solids, s, [s[0] + Math.cos(b2) * h * 0.14, s[1] + h * 0.16, s[2] + Math.sin(b2) * h * 0.14], 0.09 * m, 0.04 * m, p, 4);
    }
  }
}

function rosenburgHall(c: Ctx, x: number, z: number): number {
  const { m, r } = c, W = 66 * m, D = 26 * m, H = 18 * m, rot = 0;
  const base = baseUnder(c, x, z, W + 12 * m, D + 12 * m, rot), v = r();
  const stone: Part = { mat: MAT.bluestone, v, size: 40 * m, base };
  c.occ.mark(x, z, W + 14 * m, D + 14 * m, rot, 2 * m);
  box(c.solids, x, z, W, D, base, H, rot, stone);
  hipRoof(c.solids, x, z, W, D, base + H, base + H + 13 * m, rot, { mat: MAT.snowroof, v, size: 40 * m, base }, 0.8 * m);
  for (let k = 0; k <= 8; k++) for (const sd of [-1, 1]) {   // buttresses
    const q = place(x, z, rot, (k / 8 - 0.5) * (W - 4 * m), sd * (D / 2 + 0.9 * m));
    box(c.solids, q[0], q[1], 1.6 * m, 1.8 * m, base, H - 2 * m, rot, stone);
  }
  for (const [ox, rr, th] of [[-W / 2 + 2 * m, 5 * m, 28 * m], [0, 5.6 * m, 32 * m], [W / 2 - 2 * m, 5 * m, 28 * m]] as const) {
    const q = place(x, z, rot, ox, D / 2 + 1 * m);
    cylinder(c.solids, q[0], q[1], rr, base, th, stone, 16);
    cylinder(c.solids, q[0], q[1], rr + 0.6 * m, base + th, 1.2 * m, stone, 16);
    for (let j = 0; j < 12; j++) {
      const a = (j / 12) * Math.PI * 2;
      box(c.solids, q[0] + Math.cos(a) * (rr + 0.2 * m), q[1] + Math.sin(a) * (rr + 0.2 * m), 1.3 * m, 0.8 * m, base + th + 1.2 * m, 1.4 * m, a + Math.PI / 2, stone);
    }
    cone(c.solids, q[0], q[1], rr * 0.86, base + th + 1.2 * m, base + th + 1.2 * m + rr * 2.6, { mat: MAT.slate, v, size: 30 * m, base }, 16, 0.3 * m);
  }
  const door = place(x, z, rot, 0, D / 2 + 6.7 * m);
  box(c.solids, door[0], door[1], 4 * m, 0.4 * m, base, 6 * m, rot, { mat: MAT.dark, v, size: 10 * m, base });
  return Math.hypot(W + 14 * m, D + 14 * m) / 2;
}

function rosenburgWall(c: Ctx, ringAt: (th: number) => number, gates: number[]) {
  const { m, shape } = c, r = rng(seedOf(c.t.id + '/wall')), R = c.t.radius;
  const at = (th: number, k = 1.03): V2 => [Math.cos(th) * ringAt(th) * k, Math.sin(th) * ringAt(th) * k];
  const H = 10 * m, thick = 3 * m;
  const P = (b: number, v = 0.5): Part => ({ mat: MAT.bluestone, v, size: 30 * m, base: b });
  const nT = Math.max(10, Math.round((2 * Math.PI * R) / (70 * m)));
  const marks: { th: number; gate: boolean }[] = gates.map(th => ({ th, gate: true }));
  for (let k = 0; k < nT; k++) {
    const th = Math.atan2(Math.sin((k / nT) * Math.PI * 2 + shape.phases[0]), Math.cos((k / nT) * Math.PI * 2 + shape.phases[0]));
    if (!gates.some(g => angGap(g, th) * R < 34 * m)) marks.push({ th, gate: false });
  }
  marks.sort((a, b) => a.th - b.th);
  for (let k = 0; k < marks.length; k++) {
    const A = marks[k], B = marks[(k + 1) % marks.length];
    let th1 = B.th;
    if (th1 <= A.th) th1 += Math.PI * 2;
    const t0 = A.th + (A.gate ? 16 * m / R : 0), t1 = th1 - (B.gate ? 16 * m / R : 0);
    const pieces = Math.max(1, Math.ceil(((t1 - t0) * R) / (14 * m)));
    for (let i = 0; i < pieces; i++) {
      const pa = at(t0 + ((t1 - t0) * i) / pieces), pb = at(t0 + ((t1 - t0) * (i + 1)) / pieces);
      const mx = (pa[0] + pb[0]) / 2, mz = (pa[1] + pb[1]) / 2, len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) + 0.6 * m, rot = Math.atan2(pb[1] - pa[1], pb[0] - pa[0]);
      const base = baseUnder(c, mx, mz, len, thick, rot) - 0.5 * m;
      box(c.solids, mx, mz, len, thick, base, H, rot, P(base), P(base));
      for (let j = 0; j < Math.floor(len / (3.2 * m)); j++) {   // battlements on the outer edge
        const q = place(mx, mz, rot, (j + 0.5) * 3.2 * m - len / 2, thick / 2 - 0.4 * m);
        box(c.solids, q[0], q[1], 1.6 * m, 0.8 * m, base + H, 1.4 * m, rot, P(base));
      }
      c.occ.line([pa, pb], thick / 2 + 2 * m);
    }
  }
  for (const k of marks) {
    const p = at(k.th), tr = k.th + Math.PI / 2;
    if (!k.gate) {   // a round tower with battlements
      const b = baseUnder(c, p[0], p[1], 10 * m, 10 * m, 0) - 0.5 * m;
      cylinder(c.solids, p[0], p[1], 5 * m, b, H + 5 * m, P(b, 0.4), 16);
      cylinder(c.solids, p[0], p[1], 5.6 * m, b + H + 5 * m, 1.2 * m, P(b, 0.4), 16);
      for (let j = 0; j < 12; j++) { const a = (j / 12) * Math.PI * 2; box(c.solids, p[0] + Math.cos(a) * 5.2 * m, p[1] + Math.sin(a) * 5.2 * m, 1.6 * m, 0.8 * m, b + H + 6.2 * m, 1.4 * m, a + Math.PI / 2, P(b, 0.4)); }
      c.occ.disc(p[0], p[1], 7 * m);
      continue;
    }
    // the gate: two great round towers under tall slate spires, a gatehouse between them with its arch both ways
    const gb = baseUnder(c, p[0], p[1], 34 * m, 16 * m, tr) - 0.5 * m;
    for (const e of [-1, 1]) {
      const q = place(p[0], p[1], tr, e * 11 * m, 0), tH = H + 12 * m;
      cylinder(c.solids, q[0], q[1], 8 * m, gb, tH, P(gb, 0.6), 20);
      cylinder(c.solids, q[0], q[1], 8.8 * m, gb + tH, 1.6 * m, P(gb, 0.6), 20);
      for (let j = 0; j < 16; j++) { const a = (j / 16) * Math.PI * 2; box(c.solids, q[0] + Math.cos(a) * 8.4 * m, q[1] + Math.sin(a) * 8.4 * m, 1.8 * m, 0.9 * m, gb + tH + 1.6 * m, 1.6 * m, a + Math.PI / 2, P(gb, 0.6)); }
      cone(c.solids, q[0], q[1], 7.4 * m, gb + tH + 1.6 * m, gb + tH + 22 * m, { mat: MAT.slate, v: 0.4, size: 30 * m, base: gb }, 20, 0.3 * m);
      c.occ.disc(q[0], q[1], 10 * m);
    }
    box(c.solids, p[0], p[1], 14 * m, 12 * m, gb, H + 4 * m, tr, P(gb, 0.55), P(gb, 0.55));
    for (const e of [-1, 1]) {
      const q = place(p[0], p[1], tr, 0, e * 6.05 * m);
      box(c.solids, q[0], q[1], 6 * m, 0.1 * m, gb, 7 * m, tr, { mat: MAT.dark, v: 0.1, size: 12 * m, base: gb });
      const top = place(q[0], q[1], tr, 0, e * 0.05 * m);
      ball(c.solids, top[0], gb + 7 * m, top[1], 3 * m, 2.2 * m, { mat: MAT.dark, v: 0.1, size: 12 * m, base: gb }, 1);
    }
  }
}

function magesGuild(c: Ctx, x: number, z: number): number {
  const { r, m } = c, v = r(), W = 46 * m, D = 34 * m, rot = r() * 0.3, base = baseUnder(c, x, z, W, D, rot), size = 60 * m;
  c.occ.mark(x, z, W + 8 * m, D + 8 * m, rot, 2 * m);
  patch(c, x, z, W + 10 * m, D + 10 * m, rot, MAT.cobble, 0.7);
  const P = (mat: number, vv = v): Part => ({ mat, v: vv, size, base });
  for (const [ox, oz, w, d] of [[0, -D / 2 + 6 * m, W, 12 * m], [0, D / 2 - 6 * m, W, 12 * m], [-W / 2 + 6 * m, 0, 12 * m, D - 24 * m], [W / 2 - 6 * m, 0, 12 * m, D - 24 * m]] as const) {
    const q = place(x, z, rot, ox, oz);
    box(c.solids, q[0], q[1], w, d, base, 16 * m, rot, P(MAT.brick));
    if (w >= d) gableRoof(c.solids, q[0], q[1], w, d, base + 16 * m, base + 23 * m, rot, P(MAT.slate), P(MAT.brick), 0.8 * m, base);
    else gableRoof(c.solids, q[0], q[1], d, w, base + 16 * m, base + 23 * m, rot + Math.PI / 2, P(MAT.slate), P(MAT.brick), 0.8 * m, base);
  }
  const tw = place(x, z, rot, 0, D / 2 - 6 * m);
  box(c.solids, tw[0], tw[1], 11 * m, 11 * m, base, 36 * m, rot, P(MAT.brick));
  pyramid(c.solids, tw[0], tw[1], 11 * m, 11 * m, base + 36 * m, base + 50 * m, rot, P(MAT.slate), 0.6 * m);
  return Math.hypot(W, D) / 2 + 5 * m;
}

function university(c: Ctx, x: number, z: number) {

  // the town's shelf below), far taller, as the anime draws it; the campus stands on the summit.

  // disc kept as it was, so every house round it stays where it was (LESSONS B4 "A new place inside an approved town
  // reshuffles the whole town")
  const r0 = c.r;
  for (let k = 0; k < 120; k++) r0();
  const r = (c.r = rng(seedOf(c.t.id + '/university'))), m = c.m, v = r(), rr = 62 * m, size = 120 * m, ring: V2[] = [];
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2, j = 0.9 + 0.14 * r();
    ring.push([Math.cos(a) * rr * j, Math.sin(a) * rr * j]);
  }
  let top = c.ground.at(c.cx + x, c.cz + z);
  for (let k = 0; k < 12; k++) top = Math.min(top, c.ground.at(c.cx + x + Math.cos(k * 0.5236) * rr * 0.85, c.cz + z + Math.sin(k * 0.5236) * rr * 0.85));
  top -= 0.3 * m;
  c.occ.disc(x, z, rr * 1.06 + 3 * m);
  const P = (mat: number, vv = v): Part => ({ mat, v: vv, size, base: top });

  const CS = (vv = v): Part => P(MAT.creamstone, vv), ROOF = (vv = 0.75): Part => P(MAT.roof, vv);
  const towerAt = (tx: number, tz: number, tr: number, th: number, cap: boolean) => {
    cylinder(c.solids, tx, tz, tr, top - 0.3 * m, th, CS(0.5 + 0.4 * r()), 16);
    let ct = top + th - 0.3 * m, cr = tr;
    if (cap) { cylinder(c.solids, tx, tz, tr * 1.18, ct - 2.2 * m, 2.6 * m, CS(0.4), 16); ct += 0.3 * m; cr = tr * 1.2; }
    cone(c.solids, tx, tz, cr * 1.08, ct, ct + cr * (2.4 + 0.8 * r()), ROOF(0.65 + 0.3 * r()), 16, 0.5 * m);
  };
  // the campus wall on the rim, crenellated, a round tower at every other bend
  const rim = ring.map(([a, b]): V2 => [a * 0.9, b * 0.9]);
  const toTown = Math.atan2(-z, -x);
  let gateK = 0;
  for (let k = 0; k < rim.length; k++) if (angGap(Math.atan2(rim[k][1], rim[k][0]), toTown) < angGap(Math.atan2(rim[gateK][1], rim[gateK][0]), toTown)) gateK = k;
  const keepK = (gateK + rim.length - 2) % rim.length;
  for (let k = 0; k < rim.length; k++) {
    const a = rim[k], b = rim[(k + 1) % rim.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const mx = x + (a[0] + b[0]) / 2, mz = z + (a[1] + b[1]) / 2;
    box(c.solids, mx, mz, len + 1 * m, 2.4 * m, top - 0.3 * m, 9 * m, rot, CS(), CS(0.3));
    for (let u = -len / 2 + 1 * m; u < len / 2; u += 2.4 * m) {
      const q = place(mx, mz, rot, u, 0);
      box(c.solids, q[0], q[1], 1.2 * m, 2.4 * m, top + 8.7 * m, 1.3 * m, rot, CS(), CS(0.3));
    }
    if (k % 2 === 0 && k !== gateK && k !== keepK) towerAt(x + a[0], z + a[1], (3.6 + 1.2 * r()) * m, (16 + 9 * r()) * m, r() < 0.5);
  }
  // the gatehouse towards the town, two round towers either side, and a short causeway stepping down from its gate
  const g0: V2 = [x + rim[gateK][0], z + rim[gateK][1]], gr = Math.atan2(rim[gateK][1], rim[gateK][0]);
  const gp = (u: number, w: number): V2 => [g0[0] + Math.cos(gr) * u - Math.sin(gr) * w, g0[1] + Math.sin(gr) * u + Math.cos(gr) * w];
  box(c.solids, g0[0], g0[1], 9 * m, 12 * m, top - 0.3 * m, 15 * m, gr, CS(0.6));
  pyramid(c.solids, g0[0], g0[1], 9.6 * m, 12.6 * m, top + 14.7 * m, top + 21 * m, gr, P(MAT.slate, 0.4), 0.5 * m);
  for (const sd of [-1, 1]) { const q = gp(1 * m, sd * 8 * m); towerAt(q[0], q[1], 4.2 * m, 22 * m, true); }

  // the spur from 80 m out), a level paved causeway with parapets, on a pier only where the cleft is shallow (a pier

  const rimR = Math.hypot(rim[gateK][0], rim[gateK][1]), u0 = 4.5 * m, L = 84 * m - rimR - u0, bq = gp(u0 + L / 2, 0);
  box(c.solids, bq[0], bq[1], L, 6.4 * m, top - 1.9 * m, 1.6 * m, gr, CS(0.35), P(MAT.cobble, 0.5));
  for (const sd of [-1, 1]) { const pq = gp(u0 + L / 2, sd * 2.9 * m); box(c.solids, pq[0], pq[1], L, 0.6 * m, top - 0.3 * m, 1.1 * m, gr, CS(0.3)); }
  const pf = c.ground.at(c.cx + bq[0], c.cz + bq[1]);
  if (pf < top - 3 * m && pf > top - 18 * m) box(c.solids, bq[0], bq[1], 4.4 * m, 6.4 * m, pf - 1 * m, top - 0.9 * m - pf, gr, P(MAT.sandrock, 0.5));
  // the long castle-like hall in the middle under slate, two square towers with spires, a lower wing across its end
  const rot = gr + Math.PI / 2;
  const hall = place(x, z, rot, 0, 4 * m);
  box(c.solids, hall[0], hall[1], 54 * m, 20 * m, top - 0.3 * m, 26 * m, rot, CS(0.7));
  gableRoof(c.solids, hall[0], hall[1], 54 * m, 20 * m, top + 25.7 * m, top + 38 * m, rot, P(MAT.slate, 0.55), CS(0.7), 0.8 * m, top);
  for (const sd of [-1, 1]) {
    const q = place(x, z, rot, sd * 22 * m, 4 * m);
    box(c.solids, q[0], q[1], 9 * m, 9 * m, top - 0.3 * m, 40 * m, rot, CS(0.6));
    pyramid(c.solids, q[0], q[1], 9.6 * m, 9.6 * m, top + 39.7 * m, top + 58 * m, rot, P(MAT.slate, 0.45), 0.5 * m);
  }
  const wing = place(x, z, rot, 30 * m, -12 * m);
  box(c.solids, wing[0], wing[1], 16 * m, 26 * m, top - 0.3 * m, 20 * m, rot, CS(0.5));
  gableRoof(c.solids, wing[0], wing[1], 26 * m, 16 * m, top + 19.7 * m, top + 28 * m, rot + Math.PI / 2, P(MAT.slate, 0.5), CS(0.5), 0.8 * m, top);

  const kk = ring[keepK], kq: V2 = [x + kk[0], z + kk[1]];
  let kb = c.ground.at(c.cx + kq[0], c.cz + kq[1]);
  for (let k = 0; k < 12; k++) kb = Math.min(kb, c.ground.at(c.cx + kq[0] + Math.cos(k * 0.5236) * 12 * m, c.cz + kq[1] + Math.sin(k * 0.5236) * 12 * m));
  // (its cone to 68 m over the summit, so the rock still stands 1.2 times the castle's height or more: 85 m to 68)
  cylinder(c.solids, kq[0], kq[1], 12 * m, kb - 1 * m, top + 46 * m - kb, CS(0.45), 24);
  cylinder(c.solids, kq[0], kq[1], 13.8 * m, top + 40.5 * m, 4 * m, CS(0.35), 24);
  cone(c.solids, kq[0], kq[1], 15 * m, top + 44.5 * m, top + 68 * m, ROOF(0.7), 24, 0.8 * m);

  const dq = place(x, z, rot, -14 * m, -26 * m);
  cylinder(c.solids, dq[0], dq[1], 10 * m, top - 0.3 * m, 16 * m, CS(0.8), 22);
  ball(c.solids, dq[0], top + 15.7 * m, dq[1], 10.4 * m, 8.5 * m, P(MAT.jade, 0.5));
  // halls round the courts, cream stone under slate and tile, stepping in height
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + gr + 0.5, d = rr * 0.6, q: V2 = [x + Math.cos(a) * d, z + Math.sin(a) * d], hr = a + Math.PI / 2;
    if (Math.hypot(q[0] - dq[0], q[1] - dq[1]) < 22 * m || Math.hypot(q[0] - kq[0], q[1] - kq[1]) < 20 * m || Math.hypot(q[0] - g0[0], q[1] - g0[1]) < 16 * m) continue;
    const w = (18 + r() * 10) * m, dd = (10 + r() * 4) * m, h = (13 + r() * 7) * m;
    box(c.solids, q[0], q[1], w, dd, top - 0.3 * m, h, hr, CS(r()));
    gableRoof(c.solids, q[0], q[1], w, dd, top + h - 0.3 * m, top + h + dd * 0.6, hr, r() < 0.5 ? P(MAT.slate, r()) : ROOF(r()), CS(), 0.7 * m, top);
  }
  for (let k = 0; k < 12; k++) {
    const a = r() * Math.PI * 2, d = rr * (0.25 + r() * 0.5), tx = x + Math.cos(a) * d, tz = z + Math.sin(a) * d;
    if (Math.hypot(tx - hall[0], tz - hall[1]) < 30 * m) continue;
    tree(c, tx, tz, (3 + r()) * m, (7 + r() * 2) * m, top - 0.3 * m);
  }
  c.r = r0;
}

function workshop(c: Ctx, x: number, z: number) {
  const { r, m } = c, v = r(), rot = r() * Math.PI, base = baseUnder(c, x, z, 50 * m, 40 * m, rot), size = 50 * m;
  c.occ.mark(x, z, 50 * m, 40 * m, rot, 2 * m);
  patch(c, x, z, 50 * m, 40 * m, rot, MAT.earth, 0.5);
  for (const s of [-1, 1]) {
    const q = place(x, z, rot, 0, s * 13 * m);
    box(c.solids, q[0], q[1], 44 * m, 12 * m, base, 9 * m, rot, { mat: MAT.brick, v, size, base });
    gableRoof(c.solids, q[0], q[1], 44 * m, 12 * m, base + 9 * m, base + 14 * m, rot, { mat: MAT.slate, v, size, base }, { mat: MAT.brick, v, size, base }, 0.6 * m, base);
    for (let k = 0; k < 3; k++) {
      const ch = place(q[0], q[1], rot, (k - 1) * 13 * m, s * 3 * m);
      box(c.solids, ch[0], ch[1], 1.6 * m, 1.6 * m, base + 8 * m, 10 * m, rot, { mat: MAT.brick, v: 0.2, size, base });
    }
  }
}

// --- Desert city (Rapan, Bazaar) --------------------------------------------------------------------------------

function desertCity(c: Ctx) {
  const { t, shape, r, m } = c, R = t.radius;
  const ringAt = (th: number) => R * wallRing(shape, th);
  const inTown = (x: number, z: number, pad = 0) => Math.hypot(x, z) < ringAt(Math.atan2(z, x)) - pad;
  const pillars = t.landmarks.find(l => l.kind === 'bone-pillars');
  const oasis = t.landmarks.find(l => l.kind === 'oasis');
  const ringTown = !!oasis && Math.hypot(...(oasis.at ?? [0, 0])) < 0.2 * R;   // Bazaar: a town round its lake
  const onStream = (x: number, z: number, pad: number) => c.streams.some(s => polyDist([x, z], s.pts) < s.hw + pad);
  for (const s of c.streams) c.occ.line(s.pts, s.hw + 2.5 * m);
  const cage = pillars ? ribCage(c, ringAt) : null;
  if (cage) rapanPieces(c, ringAt, cage);
  // the oasis: a lake with a sandy rim, palms round it
  let lake: { x: number; z: number; rad: number } | null = null;
  if (oasis) {
    const at: V2 = oasis.at ?? [0, 0], rad = (ringTown ? 0.42 : 0.2) * R, ph = r() * 6.283;
    const edge = (th: number) => rad * (1 + 0.07 * Math.sin(3 * th + ph));
    // (no sandy patch over a stream: the terrain draws the stream under the town's pieces of ground)
    if (!c.streams.length) patch(c, at[0], at[1], rad * 2.5, rad * 2.5, 0, MAT.earth, 0.95);
    pool(c, at[0], at[1], edge, 0.35 * m);
    c.occ.disc(at[0], at[1], rad * 1.12);
    const palms = ringTown ? 26 : 18;
    for (let k = 0; k < palms; k++) {
      const th = (k / palms) * Math.PI * 2 + r() * 0.2, d = edge(th) + (3 + r() * 6) * m;
      palm(c, at[0] + Math.cos(th) * d, at[1] + Math.sin(th) * d);
    }
    lake = { x: at[0], z: at[1], rad };
  }

  // the middle of the city, grass and palms at their edges)
  if (pillars && oasis && !ringTown) {
    const at: V2 = oasis.at ?? [0, 0];
    for (const t of [0.4, 0.64, 0.88]) {
      const x = at[0] * (1 - 2 * t) + (r() - 0.5) * 0.24 * R, z = at[1] * (1 - 2 * t) + (r() - 0.5) * 0.24 * R;
      const rad = (0.07 + r() * 0.04) * R, el = 1 + r() * 0.6, ph = r() * 6.283, k1 = r() * 6.283;
      const edge = (th: number) => rad * (1 + 0.16 * Math.sin(3 * th + k1) + 0.08 * Math.sin(5 * th + ph)) * (1 + (el - 1) * Math.cos(th - ph) ** 2);
      if (!c.occ.free(x, z, 2 * rad * el, 2 * rad * el, 0, 2 * m)) continue;   // clear of the rock hill
      blob(c, x, z, rad * el * 1.45, MAT.grass);
      pool(c, x, z, edge, 0.35 * m);
      c.occ.disc(x, z, rad * el * 1.15);
      for (let k = 0; k < 6; k++) {
        const th = r() * Math.PI * 2, d = edge(th) + (2 + r() * 4) * m;
        palm(c, x + Math.cos(th) * d, z + Math.sin(th) * d);
      }
    }
  }
  // streets in from the roads to the middle (round Bazaar's lake), a ring street, lanes; no street in along a stream
  const inlets = c.streams.flatMap(s => {
    const p = s.pts.slice().reverse().find(q => Math.hypot(q[0], q[1]) > ringAt(Math.atan2(q[1], q[0])));
    return p && s.pts.some(q => inTown(q[0], q[1])) ? [Math.atan2(p[1], p[0])] : [];
  });
  const gates = ringGates(c, ringAt, 3, 5).filter(g => !inlets.some(a => angGap(a, g) < 0.3));
  const middle = ringTown && lake ? lake.rad * 1.2 + 4 * m : 10 * m;
  const streets: { pts: V2[]; hw: number }[] = [];
  for (const g of gates) {
    const pts: V2[] = [];
    for (let i = 0; i <= 8; i++) {
      const k = i / 8, rad = (ringAt(g) + 8 * m) * (1 - k) + middle * k;
      pts.push([Math.cos(g) * rad, Math.sin(g) * rad]);
    }
    streets.push({ pts, hw: 3.4 * m });
  }
  const ring = (rad: (th: number) => number, n = 72): V2[] => Array.from({ length: n + 1 }, (_, i) => {
    const th = (i / n) * Math.PI * 2;
    return [Math.cos(th) * rad(th), Math.sin(th) * rad(th)] as V2;
  });
  streets.push({ pts: ring(() => middle), hw: 3 * m });
  if (!ringTown) {
    streets.push({ pts: ring(th => middle + (ringAt(th) - middle) * 0.5), hw: 2.4 * m });
    const al = Math.round((2 * Math.PI * R) / (34 * m));
    for (let k = 0; k < al; k++) {
      const th0 = (k / al) * Math.PI * 2 + r() * 0.12, pts: V2[] = [];
      let th = th0, rad = middle + 3 * m;
      while (rad < ringAt(th0) - 5 * m) {
        pts.push([Math.cos(th) * rad, Math.sin(th) * rad]);
        rad += (9 + r() * 6) * m;
        th += ((r() - 0.5) * 16 * m) / rad;
      }
      if (pts.length > 1) streets.push({ pts, hw: (1.1 + r() * 0.5) * m });
    }
  }
  for (const s of streets) c.occ.line(s.pts, s.hw);

  const bridged: V2[] = [];
  for (const st of streets) for (const sm of c.streams) {
    for (let i = 0; i < st.pts.length - 1; i++) for (let j = 0; j < sm.pts.length - 1; j++) {
      const X = segCross(st.pts[i], st.pts[i + 1], sm.pts[j], sm.pts[j + 1]);
      if (!X || (lake && Math.hypot(X[0] - lake.x, X[1] - lake.z) < lake.rad * 1.15) || bridged.some(b => Math.hypot(b[0] - X[0], b[1] - X[1]) < 12 * m)) continue;
      bridged.push(X);
      const dx = sm.pts[j + 1][0] - sm.pts[j][0], dz = sm.pts[j + 1][1] - sm.pts[j][1], l = Math.hypot(dx, dz), o = sm.hw + 3 * m;
      footBridge(c, [X[0] + (dz / l) * o, X[1] - (dx / l) * o], [X[0] - (dz / l) * o, X[1] + (dx / l) * o], Math.min(2 * st.hw * 0.8, 4 * m));
    }
  }

  const tryAt = (x: number, z: number, w: number, d: number, rot: number) => {
    if (!inTown(x, z, Math.max(w, d) / 2 + 2 * m)) return false;
    if (ringTown && lake && Math.hypot(x - lake.x, z - lake.z) > ringAt(Math.atan2(z, x)) * 0.86) return false;   // the green outskirts
    if (!c.occ.free(x, z, w, d, rot, 0.4 * m)) return false;
    c.occ.mark(x, z, w, d, rot, 0.4 * m);
    if (ringTown) {
      if (r() < 0.62) tent(c, x, z, Math.min(w, d), r() < 0.5);
      else adobeHouse(c, x, z, w, d, rot, 1 + Math.floor(r() * 1.5), false, 0.85 + r() * 0.15);
    } else {

      const inner = !!cage && Math.hypot(x, z) < 0.62 * ringAt(Math.atan2(z, x));
      if (inner && r() < 0.8) {
        const base = baseUnder(c, x, z, w, d, rot), h = (4 + Math.floor(r() * 3.6)) * 3.2 * m + 0.6 * m, W: Part = { mat: MAT.medina, v: 0.3 + 0.7 * r(), size: Math.max(w, h), base };
        box(c.solids, x, z, w, d, base, h, rot, W, W);
        box(c.solids, x, z, w + 0.4 * m, d + 0.4 * m, base + h, 0.7 * m, rot, { mat: MAT.adobe, v: 0.9, size: w, base });   // a pale parapet
      } else adobeHouse(c, x, z, w, d, rot, inner ? 2 + Math.floor(r() * 3) : 1 + Math.floor(r() * 2.4), false, 0.18 + r() * 0.8);
      if (r() < 0.12) {   // a hide drawn over part of the roof
        const base = baseUnder(c, x, z, w, d, rot), q = place(x, z, rot, 0, d * 0.2);
        gableRoof(c.solids, q[0], q[1], w * 0.7, d * 0.5, base + 4 * m, base + 4.8 * m, rot, { mat: MAT.cloth, v: 0.5 + r() * 0.3, size: w, base }, null, 0.2 * m);
      }
    }
    return true;
  };
  for (const s of streets) {
    for (let k = 0; k < s.pts.length - 1; k++) {
      const a = s.pts[k], b = s.pts[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), rot = Math.atan2(b[1] - a[1], b[0] - a[0]);
      if (len < 1e-9) continue;
      const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
      for (const sd of [-1, 1]) {
        let u = r() * 2 * m;
        while (u < len) {
          const w = (ringTown ? 5 + r() * 3 : 6 + r() * 4.5) * m, d = (ringTown ? 5 + r() * 3 : 6.5 + r() * 4.5) * m, off = (s.hw + 0.8 * m + d / 2) * sd;
          if (tryAt(a[0] + ux * (u + w / 2) - uz * off, a[1] + uz * (u + w / 2) + ux * off, w, d, rot)) u += w + 0.6 * m; else u += 1.8 * m;
        }
      }
    }
  }
  for (let k = 0; k < 14000; k++) {
    const th = r() * Math.PI * 2, rad = Math.sqrt(r()) * ringAt(th), s0 = ringTown ? 4.5 + r() * 2.5 : 4.5 + r() * 3.5;
    tryAt(Math.cos(th) * rad, Math.sin(th) * rad, s0 * m, s0 * m * (0.9 + r() * 0.3), th + (r() < 0.5 ? 0 : Math.PI / 2) + (r() - 0.5) * 0.4);
  }

  if (ringTown) {
    for (let k = 0; k < 90; k++) {
      const th = (k / 90) * Math.PI * 2 + r() * 0.1, d = ringAt(th) * (0.88 + r() * 0.16), x = Math.cos(th) * d, z = Math.sin(th) * d;
      const rad = (3.5 + r() * 3.5) * m;
      if (onStream(x, z, rad + 1.5 * m)) continue;
      blob(c, x, z, rad, MAT.grass);
      if (r() < 0.25) palm(c, x + (r() - 0.5) * 6 * m, z + (r() - 0.5) * 6 * m);
    }
    for (const sm of c.streams) {
      for (let j = 0; j < sm.pts.length - 1; j++) {
        const a = sm.pts[j], b = sm.pts[j + 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (l < 1e-9) continue;
        for (let u = r() * 8 * m; u < l; u += (7 + r() * 9) * m) {
          const x = a[0] + (b[0] - a[0]) * (u / l), z = a[1] + (b[1] - a[1]) * (u / l), dc = Math.hypot(x, z);
          if (dc < ringAt(Math.atan2(z, x)) * 0.84 || dc > 2.3 * R) continue;
          for (const sd of [-1, 1]) {
            if (r() < 0.3) continue;
            const o = (sm.hw + (3.5 + r() * 7) * m) * sd, px = x - ((b[1] - a[1]) / l) * o, pz = z + ((b[0] - a[0]) / l) * o;
            if (!c.occ.free(px, pz, 3 * m, 3 * m, 0)) continue;
            c.occ.mark(px, pz, 3 * m, 3 * m, 0);
            palm(c, px, pz);
          }
        }
      }
    }
  } else {
    for (let k = 0; k < 40; k++) {
      const th = r() * Math.PI * 2, d = ringAt(th) * (1.04 + r() * 0.12), x = Math.cos(th) * d, z = Math.sin(th) * d;
      if (c.occ.free(x, z, 6 * m, 6 * m, 0)) { c.occ.mark(x, z, 6 * m, 6 * m, 0); tent(c, x, z, (4 + r() * 2) * m, r() < 0.5); }
    }
  }
}

function ribCage(c: Ctx, ringAt: (th: number) => number): { P: (s: number, l: number) => V2; sNeck: number } {
  const { r, m } = c, R = c.t.radius, ax = r() * Math.PI * 2, A: V2 = [Math.cos(ax), Math.sin(ax)], N: V2 = [-A[1], A[0]];
  const gAt = (x: number, z: number) => c.ground.at(c.cx + x, c.cz + z);
  const P = (s: number, l: number): V2 => [A[0] * s + N[0] * l, A[1] * s + N[1] * l];
  const bone = (v: number, base: number, size: number): Part => ({ mat: MAT.bone, v, size, base });
  const g0 = gAt(0, 0), H0 = 1.1 * R, sNeck = -1.55 * R, sTail = 1.5 * R;
  // the spine: high over the cage, down to the sand at the neck and the tail
  const spineY = (s: number) => {
    const k = s < 0 ? s / sNeck : s / sTail, gs = gAt(...P(s, 0));
    return gs + (g0 + H0 - gs) * Math.sqrt(Math.max(0, 1 - Math.pow(k, 2.6)));
  };
  const ns = 64, sp: [number, number, number][] = [];
  for (let i = 0; i <= ns; i++) { const s = sNeck + (sTail - sNeck) * (i / ns), q = P(s, 0); sp.push([q[0], spineY(s) + 3 * m, q[1]]); }
  for (let i = 0; i < ns; i++) {
    const s0 = sNeck + (sTail - sNeck) * (i / ns), rr = (k: number) => (s0 > 0 ? 6.5 - 4 * Math.min(1, Math.max(0, (s0 - 0.9 * R) / (sTail - 0.9 * R))) : 6.5) * m * k;
    tube(c.solids, sp[i], sp[i + 1], rr(1), rr(i + 1 < ns ? 1 : 0.6), bone(0.3, g0, 40 * m), 10);
  }
  for (let i = 1; i < ns; i += 2) {   // the vertebrae: knobs along it, a spike on each
    const q = sp[i], s = sNeck + (sTail - sNeck) * (i / ns), k = s > 0.9 * R ? Math.max(0.35, 1 - (s - 0.9 * R) / (sTail - 0.9 * R)) : 1;
    ball(c.solids, q[0], q[1] + 1 * m, q[2], 9 * m * k, 7.5 * m * k, bone(r(), g0, 30 * m), 1);
    tube(c.solids, [q[0], q[1] + 5 * m * k, q[2]], [q[0], q[1] + 15 * m * k, q[2]], 3.5 * m * k, 1 * m * k, bone(r(), g0, 30 * m), 6);
  }
  // the twelve ribs, six pairs along the cage: from a foot outside the city's edge, nearly upright, then over to the
  // spine; thick and uneven, two of them broken off partway up (the anime's stump standing by the city)
  const broken = new Set<number>();
  while (broken.size < 2) broken.add(Math.floor(r() * 12));
  for (let k = 0; k < 6; k++) {
    const s = (-0.74 + 0.296 * k) * R;
    for (const side of [-1, 1]) {
      const id = k * 2 + (side > 0 ? 1 : 0), lean = (r() - 0.5) * 0.06 * R, top = spineY(s + lean) - 2 * m;
      let w = Math.sqrt(Math.max(R * R - s * s, 0.09 * R * R));
      for (let it = 0; it < 3; it++) { const q = P(s, side * w), rho = ringAt(Math.atan2(q[1], q[0])); w = Math.sqrt(Math.max(rho * rho - s * s, 0.09 * R * R)); }
      w += (24 + r() * 16) * m;
      const foot = P(s, side * w), gf = gAt(foot[0], foot[1]) - 4 * m, v = r(), n = 34, t0 = (12 + r() * 4) * m, t1 = (6.5 + r() * 2) * m;
      const at = (f: number): [number, number, number] => {
        const ph = f * Math.PI / 2, l = side * (w * Math.cos(ph) + 0.1 * w * Math.sin(2 * ph)), q = P(s + lean * Math.sin(ph), l);
        return [q[0], gf + (top - gf) * Math.sin(ph), q[1]];
      };
      const end = broken.has(id) ? Math.round(n * (0.3 + r() * 0.15)) : n;
      for (let i = 0; i < end; i++) {
        const k0 = i / n, k1 = (i + 1) / n, bulge = (f: number) => 1 + 0.1 * Math.sin(f * 17 + v * 9);   // weathered, uneven
        tube(c.solids, at(k0), at(k1), (t0 + (t1 - t0) * k0) * bulge(k0), (t0 + (t1 - t0) * k1) * bulge(k1), bone(v, gf, 60 * m), 10);
      }
      if (end < n) { const q = at(end / n), tr = t0 + (t1 - t0) * (end / n); ball(c.solids, q[0], q[1], q[2], tr * 1.05, tr * 0.6, bone(v, gf, 60 * m), 1); }
      ball(c.solids, foot[0], gf + 4 * m, foot[1], t0 * 1.4, t0 * 0.7, bone(v, gf, 60 * m), 1);   // half sunk in the sand
      c.occ.disc(foot[0], foot[1], t0 * 1.5);
    }
  }

  // bone with big dark openings towards the city, the snout out to one side, the jaw and its teeth below it, horns
  // swept back
  {
    const sd = r() < 0.5 ? -1 : 1, s0 = sNeck - 0.3 * R, q = P(s0, 0), g = gAt(q[0], q[1]) - 8 * m;
    const sk = bone(0.55, g, 120 * m), dark: Part = { mat: MAT.dark, v: 0.1, size: 40 * m, base: g };
    // u along the snout, w towards the city, y up
    const L = (u: number, w: number, y: number): [number, number, number] => { const p = P(s0 + w, sd * u); return [p[0], g + y, p[1]]; };
    ball(c.solids, ...L(0, 0, 40 * m), 70 * m, 56 * m, sk, 2);   // the vault
    ball(c.solids, ...L(-42 * m, -6 * m, 30 * m), 50 * m, 44 * m, sk, 2);   // the back of the skull
    tube(c.solids, L(45 * m, 0, 40 * m), L(170 * m, 0, 20 * m), 44 * m, 22 * m, sk, 14);   // the snout
    ball(c.solids, ...L(172 * m, 0, 20 * m), 23 * m, 20 * m, sk, 1);
    tube(c.solids, L(30 * m, 0, 6 * m), L(165 * m, 0, 2 * m), 18 * m, 11 * m, sk, 12);   // the lower jaw
    ball(c.solids, ...L(30 * m, 52 * m, 48 * m), 27 * m, 23 * m, dark, 1);   // the eye socket
    ball(c.solids, ...L(-30 * m, 46 * m, 36 * m), 22 * m, 27 * m, dark, 1);   // the hole behind it
    ball(c.solids, ...L(148 * m, 18 * m, 26 * m), 10 * m, 8 * m, dark, 1);   // the nostril
    tube(c.solids, L(55 * m, 16 * m, 14 * m), L(160 * m, 10 * m, 9 * m), 7 * m, 4 * m, dark, 8);   // the gap between the jaws
    for (let j = 0; j < 9; j++) {
      const u = (62 + j * 11) * m;
      tube(c.solids, L(u, 20 * m, 18 * m), L(u, 21 * m, 7 * m), 3.6 * m, 0.8 * m, sk, 6);   // the teeth
    }
    for (const e of [-1, 1]) tube(c.solids, L(-30 * m, e * 34 * m, 82 * m), L(-140 * m, e * 58 * m, 112 * m), 15 * m, 3 * m, sk, 10);   // the horns
    c.occ.disc(q[0], q[1], 110 * m);
  }
  return { P, sNeck };
}

function rapanPieces(c: Ctx, ringAt: (th: number) => number, cage: { P: (s: number, l: number) => V2; sNeck: number }) {
  const { m } = c, r = rng(seedOf(c.t.id + '/rapan')), R = c.t.radius, { P } = cage;
  const gAt = (x: number, z: number) => c.ground.at(c.cx + x, c.cz + z);
  const inTown = (x: number, z: number, pad = 0) => Math.hypot(x, z) < ringAt(Math.atan2(z, x)) - pad;
  const rock = (v: number, base: number, size: number): Part => ({ mat: MAT.desertrock, v, size, base });
  const jag = (rad: number, n: number, el = 1): V2[] => Array.from({ length: n }, (_, i): V2 => {
    const a = (i / n) * Math.PI * 2, j = rad * (0.82 + 0.3 * r());
    return [Math.cos(a) * j * el, Math.sin(a) * j];
  });
  const wallOf = (b: number, size: number): Part => ({ mat: MAT.adobe, v: 0.3 + 0.65 * r(), size, base: b });
  // the rock hill: a rugged crag of banded tan rock with a lower shoulder beside it, faceted faces, rising out of the
  // houses (the anime draws houses up its lower slopes; ours stop at its foot)
  {
    const side = r() < 0.5 ? -1 : 1, [x, z] = P(-0.5 * R, side * 0.18 * R), g = gAt(x, z) - 3 * m, Rb = 48 * m;
    // a cluster of crags of uneven height round the main peak, so its outline is broken, not a cone
    const H = (78 + r() * 10) * m;
    const parts: [number, number, number, number][] = [[0, 0, Rb * 0.62, H]];
    for (let k = 0; k < 7; k++) {
      const a = (k / 7) * Math.PI * 2 + r() * 0.5, d = Rb * (0.35 + r() * 0.35);
      parts.push([Math.cos(a) * d, Math.sin(a) * d, Rb * (0.3 + r() * 0.22), H * (0.3 + r() * 0.42)]);
    }
    for (const [dx, dz, rad, h] of parts) {
      const foot = jag(rad, 9, 1 + r() * 0.4), px = x + dx, pz = z + dz;
      shard(c.solids, px, pz, foot, g, foot.map(() => g + h * (0.45 + 0.3 * r())), g + h, rock(r(), g, H), 0.5 + 0.2 * r(), [(r() - 0.5) * rad * 0.4, (r() - 0.5) * rad * 0.4]);
    }

    // opening: the hill covered with houses)
    const slopeAt = (d: number) => H * 0.42 * Math.min(1, Math.max(0, (1.12 * Rb - d) / (0.62 * Rb)));
    for (let k = 0, made = 0; k < 400 && made < 34; k++) {
      const a = r() * Math.PI * 2, d = Rb * (0.62 + r() * 0.55), hx = x + Math.cos(a) * d, hz = z + Math.sin(a) * d, w = (6 + r() * 3) * m, dd = (6 + r() * 3) * m;
      if (!inTown(hx, hz, 6 * m) || !c.occ.free(hx, hz, w, dd, a, 0.3 * m)) continue;
      c.occ.mark(hx, hz, w, dd, a, 0.3 * m);
      const top = g + slopeAt(d) + (2 + Math.floor(r() * 3)) * 3.2 * m, W: Part = { mat: MAT.medina, v: 0.3 + 0.7 * r(), size: 12 * m, base: g };
      box(c.solids, hx, hz, w, dd, g, top - g, a, W, W);
      box(c.solids, hx, hz, w + 0.4 * m, dd + 0.4 * m, top, 0.7 * m, a, { mat: MAT.adobe, v: 0.9, size: w, base: g });
      made++;
    }
    c.occ.disc(x, z, Rb * 1.25);
  }
  // round towers with battlements, and domed halls, among the houses
  const spot = (pad: number, lo: number, hi: number): V2 | null => {
    for (let k = 0; k < 200; k++) {
      const th = r() * Math.PI * 2, d = (lo + r() * (hi - lo)) * ringAt(th), x = Math.cos(th) * d, z = Math.sin(th) * d;
      if (inTown(x, z, pad) && c.occ.free(x, z, 2 * pad, 2 * pad, 0, 3 * m)) { c.occ.disc(x, z, pad + 2 * m); return [x, z]; }
    }
    return null;
  };
  for (let k = 0; k < 5; k++) {
    const q = spot(9 * m, 0.25, 0.85);
    if (!q) continue;
    const rad = (5 + r() * 2.5) * m, h = (20 + r() * 12) * m, b = baseUnder(c, q[0], q[1], 2 * rad, 2 * rad, 0) - 0.5 * m, W = wallOf(b, h);
    cylinder(c.solids, q[0], q[1], rad, b, h, W, 16);
    cylinder(c.solids, q[0], q[1], rad + 0.6 * m, b + h, 1.2 * m, W, 16);
    for (let j = 0; j < 14; j++) { const a = (j / 14) * Math.PI * 2; box(c.solids, q[0] + Math.cos(a) * (rad + 0.2 * m), q[1] + Math.sin(a) * (rad + 0.2 * m), 1.5 * m, 0.9 * m, b + h + 1.2 * m, 1.5 * m, a + Math.PI / 2, W); }
  }
  for (let k = 0; k < 4; k++) {
    const q = spot(13 * m, 0.2, 0.8);
    if (!q) continue;
    const rad = (8 + r() * 4) * m, b = baseUnder(c, q[0], q[1], 2 * rad, 2 * rad, 0) - 0.5 * m, W: Part = { mat: MAT.sandstone, v: 0.5 + 0.3 * r(), size: 24 * m, base: b };
    cylinder(c.solids, q[0], q[1], rad, b, 5 * m, W, 20);
    ball(c.solids, q[0], b + 5 * m, q[1], rad, rad * 1.25, W, 2);
  }
  // pools outside the city at the tail end, grass, scrub and slim trees round them
  for (let k = 0; k < 3; k++) {
    const [x, z] = P((1.12 + r() * 0.3) * R, (r() - 0.5) * 0.9 * R), rad = (0.05 + r() * 0.035) * R, el = 1.2 + r() * 0.6, ph = r() * 6.283;
    if (inTown(x, z, -rad * el) || !c.occ.free(x, z, 2 * rad * el, 2 * rad * el, 0, 0)) continue;
    const edge = (th: number) => rad * (1 + 0.15 * Math.sin(3 * th + ph)) * (1 + (el - 1) * Math.cos(th - ph) ** 2);
    blob(c, x, z, rad * el * 1.5, MAT.grass);
    pool(c, x, z, edge, 0.35 * m);
    c.occ.disc(x, z, rad * el * 1.2);
    for (let j = 0; j < 7; j++) {
      const th = r() * Math.PI * 2, d = edge(th) + (2 + r() * 5) * m;
      if (r() < 0.6) bushes(c, x + Math.cos(th) * d, z + Math.sin(th) * d, (1.5 + r() * 1.5) * m);
      else tree(c, x + Math.cos(th) * d, z + Math.sin(th) * d, (1.3 + r() * 0.6) * m, (8 + r() * 4) * m);
    }
  }
  // outcrops of rock round it, off the roads and the skull
  const clear = (x: number, z: number, s: number) => !inTown(x, z, -s - 30 * m) && c.roads.every(sg => segDist([x, z], sg.a, sg.b) > s + 25 * m) && c.occ.free(x, z, 2 * s, 2 * s, 0, 5 * m);
  for (let k = 0, made = 0; k < 300 && made < 6; k++) {
    const th = r() * Math.PI * 2, d = (1.15 + r() * 1.2) * R, x = Math.cos(th) * d, z = Math.sin(th) * d, sz = (10 + r() * 16) * m;
    if (!clear(x, z, sz)) continue;
    made++;
    c.occ.disc(x, z, sz * 1.2);
    const foot = jag(sz, 9, 1 + r() * 0.5), b = gAt(x, z) - 2 * m, h = (8 + r() * 18) * m;
    shard(c.solids, x, z, foot, b, foot.map(() => b + h * (0.6 + 0.4 * r())), b + h * 1.05, rock(r(), b, 30 * m), 0.68);
  }
}

function palm(c: Ctx, x: number, z: number) {
  const { r, m } = c, b = c.ground.at(c.cx + x, c.cz + z) - 0.3 * m, h = (9 + r() * 6) * m, lean = r() * Math.PI * 2, tilt = (0.08 + r() * 0.14) * h;
  const top: [number, number, number] = [x + Math.cos(lean) * tilt, b + h, z + Math.sin(lean) * tilt];
  const part: Part = { mat: MAT.trunk, v: r(), size: h, base: b }, leaf: Part = { mat: MAT.leaf, v: 0.6 + r() * 0.4, size: h, base: b };
  tube(c.solids, [x, b, z], [x + Math.cos(lean) * tilt * 0.4, b + h * 0.5, z + Math.sin(lean) * tilt * 0.4], 0.45 * m, 0.35 * m, part, 6);
  tube(c.solids, [x + Math.cos(lean) * tilt * 0.4, b + h * 0.5, z + Math.sin(lean) * tilt * 0.4], top, 0.35 * m, 0.28 * m, part, 6);
  const fronds = 7;
  for (let k = 0; k < fronds; k++) {
    const a = (k / fronds) * Math.PI * 2 + r() * 0.4, L = (4 + r() * 2) * m, wd = 0.9 * m;
    const tip: [number, number, number] = [top[0] + Math.cos(a) * L, top[1] - L * 0.45, top[2] + Math.sin(a) * L];
    const mid: [number, number, number] = [top[0] + Math.cos(a) * L * 0.5, top[1] + 0.4 * m, top[2] + Math.sin(a) * L * 0.5];
    const sx = -Math.sin(a) * wd, sz = Math.cos(a) * wd;
    for (const up of [1, -1]) {   // both faces
      c.solids.tri(top, [mid[0] + sx, mid[1], mid[2] + sz], tip, [0, 0], [L * 0.5, wd], [L, 0], leaf, [0, up, 0]);
      c.solids.tri(top, tip, [mid[0] - sx, mid[1], mid[2] - sz], [0, 0], [L, 0], [L * 0.5, -wd], leaf, [0, up, 0]);
    }
  }
}

/** A tent of white cloth: round with a pointed top, or square with a low pyramid roof on short walls. */
function tent(c: Ctx, x: number, z: number, s: number, round: boolean) {
  const { r, m } = c, b = c.ground.at(c.cx + x, c.cz + z) - 0.2 * m, v = 0.82 + r() * 0.18, part: Part = { mat: MAT.cloth, v, size: s, base: b };
  if (round) cone(c.solids, x, z, s / 2, b, b + s * 0.8, part, 10, 0.1 * m);
  else {
    const rot = r() * Math.PI;
    box(c.solids, x, z, s, s, b, 1.6 * m, rot, part);
    pyramid(c.solids, x, z, s, s, b + 1.6 * m, b + 1.6 * m + s * 0.45, rot, part, 0.2 * m);
  }
}

// --- The Fittoa refugee camp --------------------------------------------------------------------------------------

function refugeeCamp(c: Ctx) {
  const { r, m } = c, R = Math.min(c.t.radius, 150 * m), fa = faceToRoad(c), rot = fa + Math.PI / 2;
  const at = (u: number, v: number): V2 => place(0, 0, rot, u, v);   // v towards the road, u across
  const cloth = (x: number, z: number, s: number): Part => ({ mat: MAT.cloth, v: 0.86 + r() * 0.14, size: s, base: c.ground.at(c.cx + x, c.cz + z) });
  // trodden earth where people walk, and the lane in from the road with two lanes across it
  for (let k = 0; k < 10; k++) {
    const th = r() * Math.PI * 2, d = Math.sqrt(r()) * R * 0.75;
    blob(c, Math.cos(th) * d, Math.sin(th) * d, (12 + r() * 12) * m, MAT.earth);
  }
  const lanes: [V2, V2][] = [[at(0, R * 1.05), at(0, -R * 0.85)], [at(-R * 0.55, R * 0.25), at(R * 0.55, R * 0.25)], [at(-R * 0.5, -R * 0.35), at(R * 0.5, -R * 0.35)]];
  for (const [a, b] of lanes) { lane(c, a, b, 4.5 * m); c.occ.line([a, b], 4 * m); }
  // the big tent where the camp is run, by the middle
  {
    const q = at(9 * m, R * 0.05), w = 16 * m, d = 11 * m, b = baseUnder(c, q[0], q[1], w, d, rot) - 0.2 * m, p = cloth(q[0], q[1], w);
    c.occ.mark(q[0], q[1], w + 3 * m, d + 3 * m, rot);
    box(c.solids, q[0], q[1], w, d, b, 2.6 * m, rot, { ...p, base: b });
    gableRoof(c.solids, q[0], q[1], w, d, b + 2.6 * m, b + 6.2 * m, rot, { ...p, base: b }, { ...p, base: b }, 0.5 * m, b);
  }
  // a few rough log houses near the middle
  for (let k = 0; k < 6; k++) {
    for (let tries = 0; tries < 12; tries++) {
      const q = at((r() - 0.5) * R * 0.9, (r() - 0.5) * R * 0.9), w = (7 + r() * 3) * m, d = (5 + r() * 2) * m, hr = rot + (r() < 0.5 ? 0 : Math.PI / 2);
      if (!c.occ.free(q[0], q[1], w, d, hr, 2 * m)) continue;
      c.occ.mark(q[0], q[1], w, d, hr, 2 * m);
      house(c, q[0], q[1], w, d, hr, { storeys: 1, wall: MAT.wood, roof: MAT.shingle, pitch: 0.7, v: 0.2 + r() * 0.3 });
      break;
    }
  }
  // the tents: loose rows across the lanes, ridge tents mostly, a round tent here and there
  for (let v = -R * 0.85; v < R * 0.95; v += (8 + r() * 2) * m) {
    for (let u = -R; u < R; u += (7 + r() * 3) * m) {
      const uu = u + (r() - 0.5) * 2 * m, vv = v + (r() - 0.5) * 2 * m;

      // the tents thinning out towards it
      const th = Math.atan2(vv, uu), edge = R * (0.62 + 0.38 * wallRing(c.shape, th)) * (0.9 + 0.12 * Math.sin(3 * th + c.shape.phases[0]) + 0.08 * Math.sin(5 * th + c.shape.phases[1]));
      const e = Math.hypot(uu / 0.78, vv / 1.2) / edge;
      if (e > 1 || r() < 0.15 + 0.6 * Math.max(0, e - 0.6)) continue;
      const q = at(uu, vv), round = r() < 0.18, w = (round ? 5.5 : 4 + r() * 1.5) * m, d = (round ? 5.5 : 5.5 + r() * 2.5) * m;
      const tr = rot + (r() - 0.5) * 0.25;
      if (!c.occ.free(q[0], q[1], w, d, tr, 1 * m)) continue;
      c.occ.mark(q[0], q[1], w, d, tr, 1 * m);
      if (round) { tent(c, q[0], q[1], w, true); continue; }
      const b = baseUnder(c, q[0], q[1], w, d, tr) - 0.15 * m, p = cloth(q[0], q[1], d);
      gableRoof(c.solids, q[0], q[1], d, w, b, b + w * (0.75 + r() * 0.2), tr + Math.PI / 2, { ...p, base: b }, { ...p, base: b }, 0.1 * m, b);
    }
  }
}

// --- The Sword Sanctum ------------------------------------------------------------------------------------------

function swordSanctum(c: Ctx) {
  const { t, r, m } = c, R = t.radius;
  // the compound faces where the road comes in
  let face = r() * Math.PI * 2;
  for (const s of c.roads) {
    const far = Math.hypot(s.a[0], s.a[1]) > Math.hypot(s.b[0], s.b[1]) ? s.a : s.b;
    face = Math.atan2(far[1], far[0]);
    break;
  }
  const rot = face + Math.PI / 2, W = Math.min(120 * m, R * 1.5), D = Math.min(100 * m, R * 1.3);
  const at = (u: number, v: number): V2 => place(0, 0, rot, u, -v);   // u across, v towards the gate
  // the courtyard and the paths, stone slabs half under snow
  const cy = at(0, 8 * m);
  patch(c, cy[0], cy[1], 46 * m, 38 * m, rot, MAT.stone, 0.75);
  const path = at(0, D / 2 - 14 * m);
  patch(c, path[0], path[1], 8 * m, 28 * m, rot, MAT.stone, 0.75);
  // the main hall at the head, facing the gate
  const mh = at(0, -D / 2 + 22 * m);
  dojoHall(c, mh[0], mh[1], 38 * m, 24 * m, rot + Math.PI, 10 * m, true, 0.15);
  // the long halls either side of the courtyard, the lodgings behind them
  for (const sd of [-1, 1]) {
    const q = at(sd * 34 * m, 6 * m);
    dojoHall(c, q[0], q[1], 32 * m, 13 * m, rot + Math.PI / 2 * sd, 7 * m, false, 0.6 + r() * 0.3);
    for (let k = 0; k < 3; k++) {
      const q2 = at(sd * (W / 2 - 12 * m), (k - 1) * 26 * m - 4 * m);
      dojoHall(c, q2[0], q2[1], 18 * m, 10 * m, rot + Math.PI / 2 * sd, 5.5 * m, false, 0.5 + r() * 0.4);
    }
  }
  // the wall round the compound: a timber fence on a stone foot under a little snowy roof; the gate where the road comes
  const corners: V2[] = [at(-W / 2, -D / 2), at(W / 2, -D / 2), at(W / 2, D / 2), at(-W / 2, D / 2)];
  for (let k = 0; k < 4; k++) {
    const a = corners[k], b = corners[(k + 1) % 4], len = Math.hypot(b[0] - a[0], b[1] - a[1]), rr = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const pieces = Math.ceil(len / (12 * m));
    for (let i = 0; i < pieces; i++) {
      const u0 = i / pieces, u1 = (i + 1) / pieces;
      const mx = a[0] + (b[0] - a[0]) * (u0 + u1) / 2, mz = a[1] + (b[1] - a[1]) * (u0 + u1) / 2;
      if (k === 2 && Math.abs((u0 + u1) / 2 - 0.5) < 0.06) continue;   // the gate's opening
      const pl = len / pieces + 0.3 * m, base = baseUnder(c, mx, mz, pl, 1 * m, rr), v = r();
      box(c.solids, mx, mz, pl, 0.9 * m, base, 1.2 * m, rr, { mat: MAT.stone, v, size: 14 * m, base });
      box(c.solids, mx, mz, pl, 0.6 * m, base + 1.2 * m, 1.8 * m, rr, { mat: MAT.dojowall, v: 0.2, size: 14 * m, base });
      gableRoof(c.solids, mx, mz, pl, 1.8 * m, base + 3 * m, base + 3.7 * m, rr, { mat: MAT.snowroof, v, size: 14 * m, base }, null, 0.3 * m);
    }
  }
  const g = at(0, D / 2), gb = baseUnder(c, g[0], g[1], 10 * m, 4 * m, rot);
  for (const sd of [-1, 1]) {
    const q = place(g[0], g[1], rot, sd * 4 * m, 0);
    box(c.solids, q[0], q[1], 0.7 * m, 0.7 * m, gb, 5.5 * m, rot, { mat: MAT.dojowall, v: 0.1, size: 12 * m, base: gb });
  }
  hipRoof(c.solids, g[0], g[1], 11 * m, 4.5 * m, gb + 5.5 * m, gb + 7.5 * m, rot, { mat: MAT.snowroof, v: 0.5, size: 12 * m, base: gb }, 0.6 * m);
  c.occ.mark(0, 0, W + 4 * m, D + 4 * m, rot, 1 * m);
  // snowy shrubs and a few trees round the courtyard and outside the wall
  for (let k = 0; k < 40; k++) {
    const u = (r() - 0.5) * W * 0.9, v = (r() - 0.5) * D * 0.9, q = at(u, v);
    if (Math.abs(u) < 26 * m && v > -6 * m && v < 26 * m) continue;   // not on the courtyard
    const b0 = c.ground.at(c.cx + q[0], c.cz + q[1]), s0 = (1.2 + r()) * m;
    ball(c.solids, q[0], b0 + s0 * 0.4, q[1], s0 * 1.2, s0 * 0.7, { mat: MAT.snowroof, v: r(), size: 3 * m, base: b0 });
  }

  // (forest.ts, terrain.geojson sword-sanctum-woods), which keep out of the town's radius
  const half = Math.hypot(W, D) / 2 + 4 * m;
  for (let k = 0; k < 60; k++) {
    const th = r() * Math.PI * 2, d = half + r() * Math.max(0, R * 0.92 - half), x = Math.cos(th) * d, z = Math.sin(th) * d;
    const tr = (2 + r() * 1.2) * m;
    if (!c.occ.free(x, z, 2 * tr, 2 * tr, 0)) continue;
    snowConifer(c, x, z, tr, (9 + r() * 5) * m);
    c.occ.disc(x, z, tr);
  }
}

function dojoHall(c: Ctx, x: number, z: number, w: number, d: number, rot: number, h: number, main: boolean, tone: number) {
  const { r, m } = c, base = baseUnder(c, x, z, w + 6 * m, d + 6 * m, rot), size = Math.max(w, d) * 1.4;
  const floor = base + 1.8 * m, v = r();
  const wall: Part = { mat: MAT.dojowall, v: tone, size, base }, deck: Part = { mat: MAT.wood, v: 0.3 * tone, size, base };
  const snow: Part = { mat: MAT.snowroof, v, size, base };
  c.occ.mark(x, z, w + 8 * m, d + 10 * m, rot, 1 * m);
  // posts under the veranda, the veranda, its railing
  box(c.solids, x, z, w + 5 * m, d + 5 * m, base, 1.8 * m, rot, { mat: MAT.dojowall, v: tone * 0.5, size, base }, deck);
  for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const q = place(x, z, rot, sx * (w / 2 + 2.3 * m), sz * (d / 2 + 2.3 * m)), long = sx === 0;
    box(c.solids, q[0], q[1], long ? w + 4.6 * m : 0.25 * m, long ? 0.25 * m : d + 4.6 * m, floor, 1.1 * m, rot, { mat: MAT.dojowall, v: tone * 0.7, size, base });
  }
  // the walls and the roof: a hip below, a small gable above, all under snow
  box(c.solids, x, z, w, d, floor, h, rot, wall);
  const eave = floor + h, ridge = eave + d * 0.55;
  hipRoof(c.solids, x, z, w + 3 * m, d + 3 * m, eave, eave + (ridge - eave) * 0.62, rot, snow, 1.2 * m);
  gableRoof(c.solids, x, z, w * 0.62, d * 0.5, eave + (ridge - eave) * 0.55, ridge, rot, snow, { mat: MAT.dojowall, v: 0.05, size, base }, 0.4 * m, eave);
  // stairs up to the veranda at the front, under a porch roof on the main hall
  const st = place(x, z, rot, 0, d / 2 + 2.5 * m + 2 * m);
  for (let k = 0; k < 4; k++) {
    const q = place(st[0], st[1], rot, 0, (3 - k) * 0.9 * m - 1.2 * m);
    box(c.solids, q[0], q[1], (main ? 9 : 5) * m, 0.9 * m, base, (k + 1) * 0.45 * m, rot, deck, deck);
  }
  if (main) {
    const pq = place(x, z, rot, 0, d / 2 + 3.5 * m);
    for (const sd of [-1, 1]) {
      const q = place(pq[0], pq[1], rot, sd * 5 * m, 2 * m);
      box(c.solids, q[0], q[1], 0.8 * m, 0.8 * m, base, h + 2 * m, rot, { mat: MAT.dojowall, v: 0.1, size, base });
    }
    gableRoof(c.solids, pq[0], pq[1], 12 * m, 9 * m, floor + h + 0.2 * m, floor + h + 4.5 * m, rot + Math.PI / 2, snow, { mat: MAT.dojowall, v: 0.05, size, base }, 0.8 * m, floor);
  }
}

export function reefLayout(t: TownInfo) {
  const r = rng(seedOf(t.id + '/reef')), m = STYLE.towns.unitCells;
  const patches: [number, number, number][] = [], rocks: [number, number, number, number][] = [];
  const n = 7, a0 = r() * Math.PI * 2;
  for (let k = 0; k < n; k++) {
    const th = a0 + (k / n) * Math.PI * 2 + (r() - 0.5) * 0.6, d = (50 + r() * 70) * m, rad = (8 + r() * 10) * m;
    const x = Math.cos(th) * d, z = Math.sin(th) * d;
    patches.push([x, z, rad]);
    const nr = 1 + Math.floor(r() * 3);
    for (let j = 0; j < nr; j++) {
      const ra = r() * Math.PI * 2, rd = Math.sqrt(r()) * rad * 0.45;
      rocks.push([x + Math.cos(ra) * rd, z + Math.sin(ra) * rd, (1.2 + r() * 2.4) * m, (0.6 + r() * 1.8) * m]);
    }
  }
  for (let k = 0; k < 3; k++) {
    const th = r() * Math.PI * 2, d = (45 + r() * 80) * m;
    rocks.push([Math.cos(th) * d, Math.sin(th) * d, (0.9 + r() * 1.3) * m, (0.4 + r() * 0.9) * m]);
  }
  return { patches, rocks, hole: 25 * m };
}

function seaHole(c: Ctx) {
  const { r, m } = c, sea = c.ground.sea, under = sea - 1.5 * m, L = reefLayout(c.t), R = L.hole;
  // the hole: a disc of dark water just over the sea, a little uneven at its edge
  {
    const n = 48, ph = r() * 6.283, part: Part = { mat: MAT.abyss, v: r(), size: 2 * R, base: under }, y = sea + 0.3 * m;
    const edge = (a: number) => R * (1 + 0.012 * Math.sin(5 * a + ph) + 0.008 * Math.sin(11 * a + 2 * ph));
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
      for (const [f0, f1] of [[0, 0.5], [0.5, 1]] as const) {
        const A: [number, number, number] = [Math.cos(a0) * edge(a0) * f0, y, Math.sin(a0) * edge(a0) * f0];
        const B: [number, number, number] = [Math.cos(a0) * edge(a0) * f1, y, Math.sin(a0) * edge(a0) * f1];
        const C: [number, number, number] = [Math.cos(a1) * edge(a1) * f1, y, Math.sin(a1) * edge(a1) * f1];
        const D: [number, number, number] = [Math.cos(a1) * edge(a1) * f0, y, Math.sin(a1) * edge(a1) * f0];
        const ua: V2 = [edge(a0) * f0, a0 * R], ub: V2 = [edge(a0) * f1, a0 * R], uc: V2 = [edge(a1) * f1, a1 * R], ud: V2 = [edge(a1) * f0, a1 * R];
        if (f0 > 0) c.solids.quad(A, B, C, D, ua, ub, uc, ud, part, [0, 1, 0]);
        else c.solids.tri(A, B, C, ua, ub, uc, part, [0, 1, 0]);
      }
    }
  }
  // the reef's rocks breaking the surface: low facets of dark wet rock
  for (const [x, z, w, h] of L.rocks) {
    const n = 7, ring: V2[] = [];
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + r() * 0.5, d = w * (0.75 + 0.4 * r());
      ring.push([Math.cos(a) * d, Math.sin(a) * d]);
    }
    const tops = ring.map(() => sea + h * (0.35 + 0.4 * r()));
    shard(c.solids, x, z, ring, under, tops, sea + h, { mat: MAT.reefrock, v: r(), size: 2 * w + h, base: under }, 0.75, [(r() - 0.5) * w * 0.4, (r() - 0.5) * w * 0.4]);
  }
}

// --- Chaos Breaker, the floating fortress -------------------------------------------------------------------------

function skyFortress(c: Ctx) {
  const { m, r } = c, top = c.t.sky ?? c.t.ground + 0.1;
  type V3 = [number, number, number];
  const P = (x: number, y: number, z: number): V3 => [x * m, top + y * m, z * m];
  const part = (mat: number, v: number, size = 200): Part => ({ mat, v, size: size * m, base: top });
  const rot2 = (x: number, z: number, a: number): V2 => [x * Math.cos(a) - z * Math.sin(a), x * Math.sin(a) + z * Math.cos(a)];
  const ring = (rad: number, n: number): V2[] => Array.from({ length: n }, (_, i) => { const a = (i / n) * Math.PI * 2; return [Math.cos(a) * rad * m, Math.sin(a) * rad * m]; });

  // --- the island ---------------------------------------------------------------------------------------------------
  // its rim, lobed and ragged; the body under it in rings down to a blunt point, each ring a little jagged (faceted)
  const ph = [r() * 6.283, r() * 6.283, r() * 6.283], R0 = 330;
  const rim = (a: number) => R0 * (1 + 0.1 * Math.sin(3 * a + ph[0]) + 0.06 * Math.sin(5 * a + ph[1]) + 0.04 * Math.sin(11 * a + ph[2]));
  const prof: [number, number][] = [[0, 1], [16, 0.985], [50, 0.9], [100, 0.76], [150, 0.63], [200, 0.53], [250, 0.45], [290, 0.3], [310, 0.12]];
  const ns = 64, jag = (i: number, j: number) => 1 + 0.08 * Math.sin(i * 12.9898 + j * 78.233) * Math.cos(i * 4.1 + j * 2.7);
  const ringPt = (i: number, j: number): V3 => {
    const a = (i / ns) * Math.PI * 2, [d, f] = prof[j], rr = rim(a) * f * (j === 0 ? 1 : jag(i % ns, j));
    return P(Math.cos(a) * rr, -d + (j > 0 && j < prof.length - 1 ? 9 * Math.sin(i * 3.7 + j) : 0), Math.sin(a) * rr);
  };
  for (let j = 0; j < prof.length - 1; j++) for (let i = 0; i < ns; i++) {
    const A = ringPt(i, j), B = ringPt(i + 1, j), C = ringPt(i + 1, j + 1), D = ringPt(i, j + 1);
    const a = ((i + 0.5) / ns) * Math.PI * 2, out: V3 = [Math.cos(a), -0.6, Math.sin(a)];
    const p = part(MAT.skyrock, 0.3 + 0.5 * ((i * 7 + j * 3) % 5) / 5);
    c.solids.tri(A, B, C, [0, 0], [20 * m, 0], [20 * m, 20 * m], p, out);
    c.solids.tri(A, C, D, [0, 0], [20 * m, 20 * m], [0, 20 * m], p, out);
  }
  { const tip = P(0, -330, 0), j = prof.length - 1;
    for (let i = 0; i < ns; i++) c.solids.tri(ringPt(i, j), ringPt(i + 1, j), tip, [0, 0], [10 * m, 0], [5 * m, 30 * m], part(MAT.skyrock, 0.2), [0, -1, 0]); }
  // its top: a lawn, rising a little to the middle
  for (let i = 0; i < ns; i++) {
    const a0 = (i / ns) * Math.PI * 2, a1 = ((i + 1) / ns) * Math.PI * 2;
    for (const [f0, f1] of [[0, 0.5], [0.5, 1]] as const) {
      const pt = (a: number, f: number): V3 => P(Math.cos(a) * rim(a) * f, 10 * (1 - f * f), Math.sin(a) * rim(a) * f);
      const A = pt(a0, f0), B = pt(a0, f1), C = pt(a1, f1), D = pt(a1, f0), uv = (q: V3): V2 => [q[0], q[2]];
      if (f0 > 0) c.solids.quad(A, B, C, D, uv(A), uv(B), uv(C), uv(D), part(MAT.skylawn, 0.6, 400), [0, 1, 0]);
      else c.solids.tri(A, B, C, uv(A), uv(B), uv(C), part(MAT.skylawn, 0.6, 400), [0, 1, 0]);
    }
  }
  const surf = (x: number, z: number) => { const f = Math.min(1, Math.hypot(x, z) / rim(Math.atan2(z, x))); return 10 * (1 - f * f); };
  const depthAt = (rr: number, a: number) => {   // the body's underside at a distance from the middle
    const f = rr / rim(a);
    for (let j = 0; j < prof.length - 1; j++) if (f <= prof[j][1] && f >= prof[j + 1][1]) {
      const t = (prof[j][1] - f) / (prof[j][1] - prof[j + 1][1]);
      return prof[j][0] + (prof[j + 1][0] - prof[j][0]) * t;
    }
    return 320;
  };

  // translucent teal-green crystal crusted over the upper sides, its lower edge ragged, in great patches with bare rock

  const radiusAt = (d: number, a: number) => {   // the body's radius at a depth
    for (let j = 0; j < prof.length - 1; j++) if (d <= prof[j + 1][0]) {
      const t = (d - prof[j][0]) / (prof[j + 1][0] - prof[j][0]);
      return rim(a) * (prof[j][1] + (prof[j + 1][1] - prof[j][1]) * t);
    }
    return rim(a) * prof[prof.length - 1][1];
  };
  { const nc = 160, ph2 = [r() * 6.283, r() * 6.283], cov = (a: number) => Math.sin(4 * a + ph2[0]) + 0.6 * Math.sin(7 * a + ph2[1]) + 0.35;
    const reach = (a: number, i: number) => 45 + 70 * Math.max(0, cov(a)) + 18 * Math.sin(i * 2.17) * Math.sin(i * 0.73 + 1);
    for (let i = 0; i < nc; i++) {
      const a0 = (i / nc) * Math.PI * 2, a1 = ((i + 1) / nc) * Math.PI * 2;
      if (cov(a0) < 0 && cov(a1) < 0) continue;
      const e0 = cov(a0) < 0 ? 4 : reach(a0, i), e1 = cov(a1) < 0 ? 4 : reach(a1, i + 1), rows = 5;
      for (let k = 0; k < rows; k++) {
        const d = (a: number, e: number, t: number) => -2 + (e + 2) * t;
        // a few metres off the rock, flaring out at its top into a ruffled lip past the rim (the anime's sheets)
        const pt = (a: number, e: number, t: number): V3 => { const dd = d(a, e, t), rr = radiusAt(Math.max(0, dd), a) + 6 + (5 + 8 * Math.max(0, cov(a))) * (1 - t) ** 2.5 - 2 * t; return P(Math.cos(a) * rr, -dd + 4 * (1 - t) ** 3, Math.sin(a) * rr); };
        const A = pt(a0, e0, k / rows), B = pt(a1, e1, k / rows), Cc = pt(a1, e1, (k + 1) / rows), D = pt(a0, e0, (k + 1) / rows);
        const am = (a0 + a1) / 2, uv = (q: V3, t: number): V2 => [Math.atan2(q[2], q[0]) * R0 * m, t * 100 * m];
        c.solids.quad(A, B, Cc, D, uv(A, k / rows), uv(B, k / rows), uv(Cc, (k + 1) / rows), uv(D, (k + 1) / rows), part(MAT.crystal, 0.2 + 0.2 * ((i * 7) % 5) / 5, 160), [Math.cos(am), -0.25, Math.sin(am)]);
      }
    }
  }
  // under it the stalk: long hanging spikes of pale lavender-white crystal, the middle ones the longest; glassy pods

  for (let k = 0; k < 130; k++) {
    const a = r() * Math.PI * 2, rr = 0.47 * R0 * Math.sqrt(r()), d = depthAt(rr, a) - 8, f = 1 - rr / (0.47 * R0);
    const L = 150 + 260 * f * (0.55 + 0.45 * r()), r0 = 6 + 9 * r(), tr = rr * (0.25 + 0.3 * r()), v = 0.62 + 0.3 * r();

    const p0 = P(Math.cos(a) * rr, -d + 6, Math.sin(a) * rr), tip = P(Math.cos(a) * tr, -d - L, Math.sin(a) * tr);
    if (r() < 0.4) {
      const kr = rr + 6 + 10 * r(), kn = P(Math.cos(a) * kr, -d - L * 0.4, Math.sin(a) * kr);
      tube(c.solids, p0, kn, r0 * m, r0 * 0.6 * m, part(MAT.crystal, v, 160), 6);
      tube(c.solids, kn, tip, r0 * 0.6 * m, 0.5 * m, part(MAT.crystal, v, 160), 6);
    } else tube(c.solids, p0, tip, r0 * m, 0.5 * m, part(MAT.crystal, v, 160), 6);
  }
  for (let k = 0; k < 110; k++) {
    // round the stalk's top, where the rock gives way to crystal, packed thickly, a few further down among the spikes
    const a = r() * Math.PI * 2, rr = R0 * (0.2 + 0.32 * Math.sqrt(r())), d = depthAt(rr, a), s = 10 + 10 * r();
    const q = P(Math.cos(a) * (rr + 6), -d - s * (0.5 + (r() < 0.8 ? 0.8 : 3.5) * r()), Math.sin(a) * (rr + 6));
    ball(c.solids, q[0], q[1], q[2], s * m, s * 1.4 * m, part(MAT.crystal, 0.97, 60), 1);
  }

  for (let k = 0; k < 9; k++) {
    const a = (k / 9) * Math.PI * 2 + r() * 0.5, rr = rim(a) * 0.74, d = 60 + 90 * r(), L = 180 + 120 * r();
    tube(c.solids, P(Math.cos(a) * rr, -d, Math.sin(a) * rr), P(Math.cos(a) * (rr + L * 0.5), -d - L * 0.85, Math.sin(a) * (rr + L * 0.5)), 11 * m, 0.8 * m, part(MAT.skyrock, 0.1, 200), 5);
  }

  // --- the castle -----------------------------------------------------------------------------------------------
  const cx = -40, cz = 0, white = (v = 0.6) => part(MAT.castlewhite, v, 200), marble = part(MAT.marble, 0.6, 300);
  const C = (x: number, z: number): V2 => [(cx + x) * m, (cz + z) * m];
  // roofs by variant (towns.ts shader): 0.1 slate blue-grey, 0.6 a deeper blue, 0.19 pale grey; white stone under 0.4
  // plain (no windows)
  const roofP = (v: number) => part(MAT.skyroof, v, 100), gold = part(MAT.gold, 0.5, 40), plain = (v = 0.2) => part(MAT.castlewhite, v, 200);

  const bellCone = (x: number, z: number, rad: number, y: number, hgt: number, v: number) => {
    prism(c.solids, x * m, z * m, ring(rad + 4, 18), top + (y - 1) * m, 4 * m, roofP(v), roofP(v), (rad + 1.5) / (rad + 4));
    cone(c.solids, x * m, z * m, (rad + 1.6) * m, top + (y + 3) * m, top + (y + 3 + hgt) * m, roofP(v), 18, 0);
    const yt = y + 3 + hgt;
    tube(c.solids, P(x, yt - 2, z), P(x, yt + hgt * 0.22, z), Math.max(0.5, rad * 0.08) * m, 0.15 * m, gold, 5);
    for (const f of [0.07, 0.14]) { const q = P(x, yt + hgt * f, z); ball(c.solids, q[0], q[1], q[2], Math.max(0.8, rad * 0.1) * m, Math.max(0.8, rad * 0.1) * m, gold, 0); }
  };
  // two terraces of white stone
  const t0 = surf(cx, cz) - 2;
  prism(c.solids, ...C(0, 0), ring(150, 40), top + t0 * m, 14 * m, plain(0.05), plain(0.1));
  prism(c.solids, ...C(0, 0), ring(114, 36), top + (t0 + 14) * m, 10 * m, plain(0.05), plain(0.1));
  const kb = t0 + 24;

  prism(c.solids, ...C(0, 0), ring(98, 48), top + kb * m, 34 * m, white(0.62), white(0.5));
  prism(c.solids, ...C(0, 0), ring(101, 48), top + (kb + 31) * m, 3 * m, plain(0.3), plain(0.3));
  prism(c.solids, ...C(0, 0), ring(103, 48), top + (kb + 34) * m, 26 * m, roofP(0.195), roofP(0.195), 64 / 103);
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2 + 0.1, rd = 88, [x, z] = rot2(rd, 0, a), y = kb + 34 + ((103 - rd) / (103 - 64)) * 26;
    box(c.solids, ...C(x, z), 6 * m, 5 * m, top + (y - 3) * m, 8 * m, a, plain(0.3), null);
    const q = place(0, 0, a, 3, 0), [gx, gz] = C(x + q[0], z + q[1]);
    gableRoof(c.solids, gx, gz, 7 * m, 5.6 * m, top + (y + 5) * m, top + (y + 8.6) * m, a, roofP(0.19), plain(0.3), 0.5 * m, top + y * m);
  }

  const tiers: [number, number][] = [[64, 48], [52, 44], [41, 40]];
  let y = kb + 34;
  for (const [rad, h] of tiers) {
    prism(c.solids, ...C(0, 0), ring(rad, 40), top + y * m, h * m, white(0.66), white(0.5));
    prism(c.solids, ...C(0, 0), ring(rad + 3.5, 40), top + (y + h - 3) * m, 3 * m, plain(0.3), plain(0.3));
    prism(c.solids, ...C(0, 0), ring(rad + 1.5, 40), top + (y + h * 0.42) * m, 1.4 * m, plain(0.3), plain(0.3));
    y += h;
  }
  { const q = P(cx, y - 2, cz); ball(c.solids, q[0], q[1], q[2], 42 * m, 34 * m, roofP(0.1), 2); }
  prism(c.solids, ...C(0, 0), ring(9, 16), top + (y + 28) * m, 16 * m, white(0.66), white(0.5));
  bellCone(cx, cz, 9, y + 44, 48, 0.1);
  // round towers about the drum under bell-flared cones, cornices at two heights, and slender spires further out
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2 + 0.2, rad = [13, 10, 14, 11, 13, 10, 14, 11][k], h = [150, 124, 172, 134, 158, 118, 178, 140][k];
    const [x, z] = rot2(106, 0, a), b = t0 + 14;
    prism(c.solids, ...C(x, z), ring(rad, 20), top + b * m, h * m, white(0.62), white(0.5));
    for (const f of [0.42, 0.72]) prism(c.solids, ...C(x, z), ring(rad + 2, 20), top + (b + h * f) * m, 3 * m, plain(0.3), plain(0.3));
    prism(c.solids, ...C(x, z), ring(rad + 2.5, 20), top + (b + h - 2) * m, 2.5 * m, plain(0.3), plain(0.3));
    bellCone(cx + x, cz + z, rad, b + h, rad * 2.8, 0.1);
  }
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + 0.55, [x, z] = rot2(130, 0, a), h = 110 + 50 * ((k * 0.61) % 1), b = t0 + 14;
    prism(c.solids, ...C(x, z), ring(5.5, 12), top + b * m, h * m, white(0.65), white(0.5));
    prism(c.solids, ...C(x, z), ring(7, 12), top + (b + h * 0.7) * m, 2 * m, plain(0.3), plain(0.3));
    bellCone(cx + x, cz + z, 5.5, b + h, 22, 0.1);
  }

  for (const s of [1, -1]) {
    const n = 22;
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n, a = Math.PI * (s > 0 ? 0.12 : 1.12) + s * t * Math.PI * 0.8, rad = 140 - 36 * t;
      const yy = t0 + 14 + (kb + 34 - (t0 + 14)) * t, [x, z] = rot2(rad, 0, a), seg = (Math.PI * 0.8 * rad) / n + 1;
      box(c.solids, ...C(x, z), seg * m, 11 * m, top + (yy - 4) * m, 4 * m, a + Math.PI / 2, plain(0.35), plain(0.3));
      box(c.solids, ...C(x, z), 3 * m, 9 * m, top + (t0 + 14) * m, (yy - 4 - t0 - 14) * m, a + Math.PI / 2, plain(0.25));
    }
  }

  // --- the town round it, the garden, the gate ----------------------------------------------------------------------
  c.leafy = true;
  const ga = 0;
  const offAxis = (a: number, w: number) => Math.abs(Math.atan2(Math.sin(a - ga), Math.cos(a - ga))) > w;
  c.occ.disc(cx * m, cz * m, 160 * m);

  for (let k = 0; k < 420; k++) {
    const a = r() * Math.PI * 2, rr = 165 + 140 * r();
    if (!offAxis(a, 0.42) || rr > rim(a) - 22) continue;
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr, kind = r(), rot = a + Math.PI / 2 + (r() - 0.5) * 0.15;
    const b = surf(x, z) - 1, X = x * m, Z = z * m;
    if (kind < 0.55) {
      const w = 10 + 13 * r(), d = 9 + 8 * r(), h = 9 + 16 * r();
      if (!c.occ.free(X, Z, w * m, d * m, rot, 2 * m)) continue;
      c.occ.mark(X, Z, w * m, d * m, rot);
      box(c.solids, X, Z, w * m, d * m, top + b * m, h * m, rot, white(0.5 + 0.4 * r()), white(0.15));
      box(c.solids, X, Z, (w + 1) * m, (d + 1) * m, top + (b + h - 1) * m, 1.2 * m, rot, plain(0.3), plain(0.12));
      if (r() < 0.2) {
        const q = place(X, Z, rot, (w / 2 - 2) * m * (r() < 0.5 ? -1 : 1), (d / 2 - 2) * m), tr = 2.6;
        prism(c.solids, q[0], q[1], ring(tr, 12), top + (b + h) * m, 7 * m, white(0.6), white(0.4));
        bellCone(q[0] / m, q[1] / m, tr, b + h + 7, 8, 0.1);
      }
    } else if (kind < 0.86) {
      const w = 12 + 8 * r(), d = 9 + 5 * r();
      if (!c.occ.free(X, Z, w * m, d * m, rot, 2 * m)) continue;
      c.occ.mark(X, Z, w * m, d * m, rot);
      house(c, X, Z, w * m, d * m, rot, { storeys: 2 + Math.floor(r() * 3), wall: MAT.castlewhite, roof: MAT.skyroof, pitch: 0.8 + r() * 0.4,
        gableFront: r() < 0.4, chimney: false, v: r() < 0.5 ? 0.6 : 0.45 + 0.08 * r(), base: top + b * m });
    } else {
      const tr = 4 + 2.5 * r(), h = 16 + 16 * r();
      if (!c.occ.free(X, Z, 2 * tr * m, 2 * tr * m, 0, 2 * m)) continue;
      c.occ.mark(X, Z, 2 * tr * m, 2 * tr * m, 0);
      prism(c.solids, X, Z, ring(tr, 16), top + b * m, h * m, white(0.6), white(0.4));
      prism(c.solids, X, Z, ring(tr + 1.2, 16), top + (b + h - 1.5) * m, 1.5 * m, plain(0.3), plain(0.3));
      bellCone(x, z, tr, b + h, tr * 2.6, r() < 0.5 ? 0.1 : 0.6);
    }
  }
  for (let k = 0; k < 160; k++) {   // trees in the gaps
    const a = r() * Math.PI * 2, rr = 160 + 150 * r(), x = Math.cos(a) * rr, z = Math.sin(a) * rr, s = 4 + 2.5 * r();
    if (!offAxis(a, 0.42) || rr > rim(a) - 15 || !c.occ.free(x * m, z * m, 2 * s * m, 2 * s * m, 0, 0.5 * m)) continue;
    c.occ.disc(x * m, z * m, s * m);
    tree(c, x * m, z * m, s * m, (2.2 * s) * m, top + (surf(x, z) - 1) * m);
  }

  { const r0 = 160, r1 = 290, mid = (r0 + r1) / 2, len = r1 - r0, [x, z] = rot2(mid, 0, ga), b = surf(x, z) - 1.5;
    box(c.solids, x * m, z * m, len * m, 16 * m, top + b * m, 2 * m, ga, marble, part(MAT.water, 0.6, 60));
    for (const sd of [-1, 1]) { const [ex, ez] = rot2(mid, sd * 9, ga); box(c.solids, ex * m, ez * m, len * m, 2 * m, top + b * m, 2.6 * m, ga, marble, marble); } }

  for (const sd of [-1, 1]) for (let k = 0; k < 8; k++) {
    const rr = 172 + k * 15, [x, z] = rot2(rr, sd * 24, ga), b = surf(x, z) - 0.5;
    const q = P(x, b + 1.2, z); ball(c.solids, q[0], q[1], q[2], 6 * m, 2.4 * m, part(MAT.roses, 0.4 + 0.5 * r(), 20), 1);
    const [tx, tz] = rot2(rr + 7, sd * 40, ga), tb = top + (surf(tx, tz) - 1) * m;
    if (k % 2) cypress(c, tx * m, tz * m, 2.4 * m, 15 * m, tb); else tree(c, tx * m, tz * m, (4.5 + 1.5 * r()) * m, (10 + 3 * r()) * m, tb);
  }
  { const [x, z] = rot2(238, 62, ga), b = surf(x, z) - 0.5;
    for (let k = 0; k < 8; k++) { const [px, pz] = rot2(11, 0, (k / 8) * Math.PI * 2); tube(c.solids, P(x + px, b, z + pz), P(x + px, b + 9, z + pz), 0.8 * m, 0.8 * m, plain(0.3), 8); }
    const q = P(x, b + 9, z); ball(c.solids, q[0], q[1], q[2], 13.5 * m, 7 * m, part(MAT.castlewhite, 0.8, 40), 1);
    const g = P(x, b + 16.5, z); ball(c.solids, g[0], g[1], g[2], 1.2 * m, 1.8 * m, gold, 0); }

  { const [x, z] = rot2(168, 0, ga), b = surf(x, z) - 0.5;
    for (const sd of [-1, 1]) { const [px, pz] = rot2(168, sd * 13, ga); box(c.solids, px * m, pz * m, 7 * m, 7 * m, top + b * m, 30 * m, ga, plain(0.3), plain(0.2)); }
    box(c.solids, x * m, z * m, 7 * m, 33 * m, top + (b + 26) * m, 9 * m, ga, plain(0.3), plain(0.2));
    for (const sd of [-1, 1]) {
      const [px, pz] = rot2(176, sd * 24, ga);
      box(c.solids, px * m, pz * m, 6 * m, 6 * m, top + b * m, 7 * m, ga, plain(0.3), plain(0.3));
      const dp = part(MAT.stone, 0.35, 20), q = P(px, b + 10, pz);
      ball(c.solids, q[0], q[1], q[2], 3.6 * m, 3 * m, dp, 1);
      tube(c.solids, P(px, b + 11, pz), P(px + 2.5, b + 16, pz), 1.3 * m, 0.9 * m, dp, 6);
      const hd = P(px + 3.4, b + 16.5, pz); ball(c.solids, hd[0], hd[1], hd[2], 1.8 * m, 1.3 * m, dp, 1);
      for (const ws of [-1, 1]) tube(c.solids, P(px - 0.5, b + 12, pz), P(px - 3, b + 18, pz + ws * 5), 0.9 * m, 0.2 * m, dp, 4);
    }
  }

  { const ar = rim(ga) - 42, [x, z] = rot2(ar, 0, ga), b = surf(x, z) - 3, pb = b + 24, rock = part(MAT.skyrock, 0.45, 100);
    // the knob: a shoulder and the crag on it, faceted
    for (const [rad, h0, h1, n] of [[58, 6, 12, 11], [36, 19, 23, 9]] as [number, number, number, number][]) {
      const rg: V2[] = [], tops: number[] = [];
      for (let k = 0; k < n; k++) { const a = (k / n) * Math.PI * 2 + r() * 0.3, d = rad * (0.8 + 0.3 * r()); rg.push([Math.cos(a) * d * m, Math.sin(a) * d * m]); tops.push(top + (b + h0 + (h1 - h0) * r()) * m); }
      shard(c.solids, x * m, z * m, rg, top + (b - 2) * m, tops, top + (b + h1 + 0.5) * m, rock, 0.82);
    }
    // the floor of dark blue flagstones with the magic circle in it (its pattern coordinates from the middle)
    prism(c.solids, x * m, z * m, ring(21, 32), top + (pb - 4) * m, 3.9 * m, plain(0.2), part(MAT.magiccircle, 0.5, 30));
    { const n = 48, R = 21, p = part(MAT.magiccircle, 0.5, 30), y0 = top + pb * m;
      for (let k = 0; k < n; k++) {
        const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
        const A: V3 = [x * m, y0, z * m], B: V3 = [(x + Math.cos(a0) * R) * m, y0, (z + Math.sin(a0) * R) * m], D: V3 = [(x + Math.cos(a1) * R) * m, y0, (z + Math.sin(a1) * R) * m];
        c.solids.tri(A, B, D, [0, 0], [Math.cos(a0) * R * m, Math.sin(a0) * R * m], [Math.cos(a1) * R * m, Math.sin(a1) * R * m], p, [0, 1, 0]);
      } }

    // pedestals (@03:05), open on the island's side
    for (let k = 0; k < 12; k++) { const [px, pz] = rot2(14, 0, (k / 12) * Math.PI * 2); box(c.solids, (x + px) * m, (z + pz) * m, 1.6 * m, 1.6 * m, top + pb * m, 1.4 * m, (k / 12) * Math.PI * 2, plain(0.3), plain(0.3)); }
    for (let k = 0; k < 30; k++) {
      const a0 = ga - Math.PI * 0.38 + (k / 29) * Math.PI * 0.76;   // the rim's side
      const [px, pz] = rot2(20.2, 0, a0);
      box(c.solids, (x + px) * m, (z + pz) * m, 1.2 * m, 4.6 * m, top + pb * m, 1.5 * m, a0, plain(0.3), plain(0.28));
    }
    for (const sd of [-1, 1]) {
      const [px, pz] = rot2(19.5, 0, ga + sd * Math.PI * 0.38);
      box(c.solids, (x + px) * m, (z + pz) * m, 2 * m, 2 * m, top + pb * m, 2 * m, 0, plain(0.3), plain(0.3));
      tube(c.solids, P(x + px, pb + 2, z + pz), P(x + px, pb + 9, z + pz), 0.22 * m, 0.16 * m, gold, 6);
      const q = P(x + px, pb + 4, z + pz); ball(c.solids, q[0], q[1], q[2], 0.55 * m, 1.3 * m, gold, 1);
      tube(c.solids, P(x + px, pb + 9, z + pz), P(x + px, pb + 11, z + pz), 0.3 * m, 0.02 * m, gold, 5);
    }

    // with gold finials, a smaller spire outside each, tall arched frames and a balustrade between them
    const gx = x - 19.5, tw = (dz: number, rad: number, h: number) => {
      prism(c.solids, gx * m, (z + dz) * m, ring(rad, 12), top + pb * m, h * m, plain(0.35), plain(0.3));
      prism(c.solids, gx * m, (z + dz) * m, ring(rad * 1.45, 12), top + (pb + h) * m, 1.2 * m, plain(0.3), plain(0.3), 0.8);
      cone(c.solids, gx * m, (z + dz) * m, rad * 1.1 * m, top + (pb + h + 1.2) * m, top + (pb + h + 1.2 + rad * 4.5) * m, plain(0.3), 12, 0);
      const yt = pb + h + 1.2 + rad * 4.5, q = P(gx, yt - rad * 1.2, z + dz);
      ball(c.solids, q[0], q[1], q[2], rad * 0.5 * m, rad * 0.5 * m, gold, 0);
      tube(c.solids, P(gx, yt - 0.3, z + dz), P(gx, yt + 1.5, z + dz), 0.18 * m, 0.03 * m, gold, 5);
    };
    for (const sd of [-1, 1]) {
      tw(sd * 9, 1.5, 15); tw(sd * 12.5, 0.9, 9);
      for (const o of [6.5, 7.5]) tube(c.solids, P(gx, pb + 13, z + sd * 9), P(gx, pb + 15.5, z + sd * o * 0.4), 0.45 * m, 0.45 * m, plain(0.3), 6);
      tube(c.solids, P(gx, pb, z + sd * 7), P(gx, pb + 13, z + sd * 8.6), 0.45 * m, 0.45 * m, plain(0.3), 6);
    }
    tube(c.solids, P(gx, pb + 7.5, z - 7), P(gx, pb + 7.5, z + 7), 0.4 * m, 0.4 * m, plain(0.3), 6);
    tube(c.solids, P(gx, pb + 4.5, z - 7), P(gx, pb + 4.5, z + 7), 0.3 * m, 0.3 * m, plain(0.3), 6);
    for (let k = 0; k <= 6; k++) tube(c.solids, P(gx, pb, z - 6 + 2 * k), P(gx, pb + 7.5, z - 6 + 2 * k), 0.3 * m, 0.3 * m, plain(0.3), 6);
  }
}

// --- The material -----------------------------------------------------------------------------------------------

const TOWN_VERT = /* glsl */ `${HEADER}
uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix;
uniform vec3 cameraPos;
uniform float pxPerRad, lodLo, lodHi;
uniform vec2 groundLift;
${LIFT}
in vec3 position;
in vec3 normal;
in vec2 uv;
in vec4 meta;
in float lift;
#ifdef DECAL
in vec4 tc0, tc1, tc2;
#endif
out vec3 vWorld;
out vec3 vNormal;
out vec2 vUv;
out vec4 vMeta;
void main() {
  vec3 p = position;
  float d = length((modelMatrix * vec4(p, 1.0)).xyz - cameraPos);
  float px = abs(meta.z) * pxPerRad / max(d, 1e-6);    // its size on screen, video pixels
  float f = 1.0;
  vec3 n = normal;
  if (meta.z > 0.0) {
    // a building settles into the ground as it nears a pixel: walls sink, the roof becomes a patch of its colour
    f = smoothstep(lodLo, lodHi, px);
    p.y = meta.w + (p.y - meta.w) * f + (groundLift.x * d * 1.5 + groundLift.y) * (1.0 - f);
    n = normalize(mix(vec3(0.0, 1.0, 0.0), normal, f));
  } else {
    // pieces of ground stand off the terrain by a hair that grows with distance, and never less than the terrain's
    // depth error close up (its vertices are in world cells, about 9 from the origin, in single precision)
    p.y += groundLift.x * d + groundLift.y;
  }
  // near a wood the terrain stands on the forest canopy's lift (terrain.ts VERT): ride on it the same way
#ifdef DECAL
  p.y += tc0.w * canopyLift(length((modelMatrix * vec4(tc0.xyz, 1.0)).xyz - cameraPos))
       + tc1.w * canopyLift(length((modelMatrix * vec4(tc1.xyz, 1.0)).xyz - cameraPos))
       + tc2.w * canopyLift(length((modelMatrix * vec4(tc2.xyz, 1.0)).xyz - cameraPos));
#else
  p.y += lift * canopyLift(d);
#endif
  vWorld = (modelMatrix * vec4(p, 1.0)).xyz;
  vNormal = n;
  vUv = uv;
  vMeta = vec4(meta.x, meta.y, px, f);
  // relative to the camera (the model-view matrix is made in double precision), so a drone view does not shake
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const LEAF_CUT = /* glsl */ `
bool leafKeep(vec2 q, float var) {
  vec2 cell = floor(q / 10.0), c = q / 10.0 - cell - 0.5;
  float seed = hash12(cell + floor(var * 37.0));
  float a = atan(c.y, c.x), r = length(c) * 2.0;
  float rim = 0.78 + 0.1 * sin(a * 5.0 + seed * 6.28) + 0.06 * sin(a * 8.0 + seed * 17.0);
  float px = length(fwidth(q / 10.0));
  rim += 0.07 * (1.0 - smoothstep(0.015, 0.05, px)) * (abs(sin(a * 21.0 + seed * 40.0)) - 0.5);
  return r < rim;
}
`;

const TOWN_FRAG = /* glsl */ `${HEADER}
uniform mat4 viewMatrix;
uniform vec3 sunDir, sunColor, cameraPos;
uniform float time, celT, celS, celMid, celMidMix, unit;
uniform vec3 townLit[${MAT_COUNT}];
uniform vec3 townShade, glassColor, clothColors[5], paintColors[7];

// the shared townLamps and lampColor, terrain.ts townUniforms)
uniform float townLamps;
uniform vec3 lampColor, stoneGlow, circleGlow;
uniform vec2 craterCentre;
in vec3 vWorld;
in vec3 vNormal;
in vec2 vUv;
in vec4 vMeta;
${NOISE}
${COLOR}
${HAZE}
${GRADE}
${LEAF_CUT}
${SUNLIGHT}
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outInfo;
// 1 on a band of half width w (pattern units) round the whole numbers of x, smoothed over the pixel (fx: fwidth of x)
float lineAt(float x, float w, float fx) { float d = abs(fract(x + 0.5) - 0.5); return 1.0 - smoothstep(w - fx, w + fx, d); }
// 1 where fract(x) lies in [a, b], smoothed over the pixel
float bandIn(float x, float a, float b, float fx) { float t = fract(x); return smoothstep(a - fx, a + fx, t) * (1.0 - smoothstep(b - fx, b + fx, t)); }
// 1 on a ring of half width w round radius R (r: the distance from its middle), smoothed over the pixel (fr)
float ringAt(float r, float R, float w, float fr) { return 1.0 - smoothstep(w - fr, w + fr, abs(r - R)); }
void main() {
  int m = int(vMeta.x + 0.5);
  float var = vMeta.y;
  vec3 n = normalize(vNormal);
  vec2 q = vUv / unit;                 // pattern coordinates in building metres
  vec2 fq = fwidth(q);
  if (m == 47 && !leafKeep(q, var)) discard;
  vec3 wf = fwidth(vWorld);
  float k1 = 1.0 - smoothstep(0.25, 0.5, max(fq.x, fq.y) / 1.0);   // patterns about a metre across fade as they near a pixel
  float k3 = 1.0 - smoothstep(0.25, 0.5, max(fq.x, fq.y) / 3.0);
  float kt = 1.0 - smoothstep(0.25, 0.5, max(fq.x, fq.y) / 0.38);
  vec3 base = townLit[m] * (0.93 + 0.14 * var);
  float wl = 0.0;   // how much of this spot is a window (lamps light some after dark)
  float shadeBoost = 1.0;
  float glow = 0.0;
  // how close, for the colour grade: a piece of ground as the terrain under it; a building from its distance and
  // the size of a pixel (about as the ground seen at a drone's slant)
#ifdef DECAL
  float gNear = nearOf(0.5 * (length(dFdx(vWorld.xz)) + length(dFdy(vWorld.xz))));
#else
  float gNear = nearOf(length(vWorld - cameraPos) * length(fwidth(normalize(vWorld - cameraPos))) * 1.2);
#endif
  if (m == 0) {

    // braces in some panels; windows in most panels
    vec2 pq = vec2(q.x / 1.7, q.y / 3.0), fp = fq / vec2(1.7, 3.0);
    vec2 cell = floor(pq), f = fract(pq);
    float timbered = step(var, 0.74);
    float post = lineAt(pq.x, 0.06, fp.x), beam = lineAt(pq.y, 0.04, fp.y);
    float hb = hash12(cell + floor(var * 97.0));
    float X = f.x * 1.7, Y = f.y * 3.0;
    float br = hb < 0.3 ? abs(3.0 * X - 1.7 * Y) / 3.45 : hb < 0.55 ? abs(3.0 * (1.7 - X) - 1.7 * Y) / 3.45 : 9.0;
    float brace = 1.0 - smoothstep(0.1 - fq.x, 0.1 + fq.x, br);
    float wins = step(0.32, hash12(cell + 7.7 + floor(var * 31.0)));
    float win = bandIn(pq.x, 0.27, 0.73, fp.x) * bandIn(pq.y, 0.36, 0.76, fp.y) * wins;
    float frame = max(max(post, beam), brace * step(win, 0.01)) * timbered;

    float pv = fract(var * 5.17);
    base *= pv < 0.5 ? vec3(1.0) : pv < 0.78 ? vec3(1.0, 0.94, 0.84) : vec3(0.92, 0.93, 0.95);
    base *= 0.94 + 0.1 * vnoise(q * vec2(0.5, 0.25) + var * 21.0);
    base = mix(base, townLit[1] * (0.9 + 0.2 * var), frame * k3);
    base = mix(base, glassColor, win * k3); wl = max(wl, win * k3);
    base *= mix(0.62, 1.0, smoothstep(0.0, 3.0, q.y));       // the foot of the wall darker, as in the narrow streets
  } else if (m == 2 || m == 58) {

    float row = floor(q.y / 0.6);
    float bx = q.x / 1.15 + 0.5 * mod(row, 2.0);
    float joint = max(lineAt(q.y / 0.6, 0.05, fq.y / 0.6), lineAt(bx, 0.03, fq.x / 1.15));
    base *= mix(1.0, 0.9 + 0.18 * hash12(vec2(floor(bx), row) + var * 13.0), k1);
    base = mix(base, base * 0.72, joint * k1);
    // windows, a row to each 4 m storey (on the city wall they read as arrow slits)
    vec2 wq = vec2(q.x / 3.4, (q.y - 1.0) / 4.0), fw = fq / vec2(3.4, 4.0);
    float sw = bandIn(wq.x, 0.4, 0.6, fw.x) * bandIn(wq.y, 0.45, 0.8, fw.y) * step(0.0, wq.y) * step(0.3, hash12(floor(wq) + floor(var * 23.0)));
    base = mix(base, glassColor, sw * k3); wl = max(wl, sw * k3);
    base *= mix(0.66, 1.0, smoothstep(0.0, 3.0, q.y));
  } else if (m == 3 || m == 4 || m == 5 || m == 42 || m == 51 || m == 54 || m == 56 || m == 57) {

    // slope, each row's lip in shade, each tile a little different, weathered patches; the ridge darker
    if (m == 42) { float tv = fract(var * 6.13); base *= tv < 0.45 ? vec3(1.0) : tv < 0.75 ? vec3(0.95, 0.88, 1.12) : vec3(1.12, 1.1, 1.02); }

    // on the drum round the keep (over; @16:55 187,204,218)
    if (m == 51) { float tv = fract(var * 4.73); base *= tv < 0.5 ? vec3(1.0) : tv < 0.8 ? vec3(0.23, 0.88, 1.34) : vec3(3.6, 2.4, 1.95); }
    float rh = m == 4 ? 0.3 : 0.38;
    float rq = q.y / rh, row = floor(rq), fy = fract(rq);
    float tx = q.x / (m == 5 || m == 56 ? 0.45 : 0.32) + hash12(vec2(row, 3.1));
    float tile = hash12(vec2(floor(tx), row) + floor(var * 53.0));
    float lip = smoothstep(0.62, 0.95, fy);
    base *= mix(1.0, (0.9 + 0.2 * tile) * (1.0 - 0.22 * lip), kt);
    base *= 0.88 + 0.24 * vnoise(q * 0.18 + var * 40.0);
    base *= 1.0 - 0.28 * (1.0 - smoothstep(0.25, 0.45, q.y));
    if (m == 3 || m == 54) {

      // streaks of weather down the slope
      float tv = fract(var * 7.31);
      base *= tv < 0.4 ? vec3(1.0) : tv < 0.62 ? vec3(0.7, 0.64, 0.64) : tv < 0.82 ? vec3(1.02, 0.86, 0.9) : vec3(0.86, 0.78, 0.68);
      base *= mix(1.0, 0.8 + 0.28 * vnoise(vec2(q.x * 0.8, q.y * 0.1) + var * 17.0), k1);
    }
  } else if (m == 43) {

    base *= 0.95 + 0.09 * vnoise(q * vec2(0.55, 0.3) + var * 21.0);
    base *= mix(0.8, 1.0, smoothstep(0.0, 0.9, q.y));
  } else if (m == 44) {

    // brighter sheen towards the top
    vec2 dq = vec2(q.x + q.y, q.x - q.y) / 0.24, fd = vec2(fq.x + fq.y) / 0.24;
    float lead = max(lineAt(dq.x, 0.09, fd.x), lineAt(dq.y, 0.09, fd.y));
    base *= 0.82 + 0.3 * smoothstep(0.0, 1.0, fract(q.y / 1.3));
    base = mix(base, vec3(0.05, 0.04, 0.04), lead * k3);
    wl = max(wl, 0.85);
  } else if (m == 45) {

    // yellow in clusters
    vec2 bq = q / 0.32, bc = floor(bq), bf = fract(bq) - 0.5;
    float hb = hash12(bc + var * 17.0), hc = hash12(bc + 3.7);
    float bloom = (1.0 - smoothstep(0.18, 0.3, length(bf + (vec2(hb, hc) - 0.5) * 0.3))) * step(0.42, hb) * k1;
    vec3 bc3 = hc < 0.4 ? vec3(0.78, 0.1, 0.16) : hc < 0.7 ? vec3(0.95, 0.55, 0.66) : hc < 0.88 ? vec3(0.96, 0.94, 0.9) : vec3(0.95, 0.82, 0.3);
    base *= 0.85 + 0.25 * vnoise(q * 2.3 + var * 9.0);
    base = mix(base, bc3, bloom);
  } else if (m == 46) {

    base *= 0.9 + 0.16 * vnoise(vec2(q.x * 3.0, q.y * 0.25) + var * 7.0);
  } else if (m == 47) {

    // clumps of a crown darker, the outer ones lighter and yellower (the variant)
    vec2 cu = q / 10.0;
    base *= 0.84 + 0.26 * hash12(floor(cu * 5.0) + floor(var * 13.0));
    base *= mix(vec3(0.55, 0.6, 0.66), vec3(1.06, 1.06, 0.96), var);
  } else if (m == 48) {

    // with paler grey-blue as a painter dabs it, darker in its cracks; patches of the rim's teal crystal grown over it
    base *= 0.78 + 0.44 * vnoise(vec2(q.x * 0.05, q.y * 0.16) + var * 11.0);
    base = mix(base, base * vec3(2.0, 2.1, 2.0), 0.55 * k1 * smoothstep(0.58, 0.72, vnoise(q * 0.11 + var * 23.0)));
    base *= 1.0 - 0.35 * k1 * smoothstep(0.62, 0.8, vnoise(vec2(q.x * 0.3, q.y * 0.08) + var * 5.0));
    base = mix(base, townLit[49] * 0.75, 0.4 * smoothstep(0.62, 0.86, vnoise(q * 0.06 + var * 5.0)));
    shadeBoost = 1.15;
  } else if (m == 49) {

    // paler (under 0.5), the spikes under it pale lavender-white (to 0.95), the pods a pale glassy teal (over);
    // lighter at the edges, as glass is, and lit through in its shade
    float sp = smoothstep(0.5, 0.7, var), pod = smoothstep(0.94, 0.96, var);
    base = mix(townLit[49], vec3(0.42, 0.47, 0.58), sp);
    base = mix(base, vec3(0.22, 0.46, 0.56), pod);
    base = mix(base, base * vec3(1.8, 1.95, 1.85) + 0.03, (1.0 - sp) * 0.65 * smoothstep(0.45, 0.75, vnoise(q * 0.07 + var * 3.0)));
    base *= 0.9 + 0.2 * vnoise(vec2(q.x * 0.3, q.y * 0.04) + var * 9.0);
    vec3 vd = normalize(cameraPos - vWorld);
    base = mix(base, vec3(0.8, 0.88, 0.95), (0.12 + 0.23 * sp) * pow(1.0 - abs(dot(n, vd)), 3.0));
    base += pod * 0.5 * smoothstep(0.75, 0.95, dot(reflect(-sunDir, n), vd));   // a pod's glint, as glass
    shadeBoost = 1.35;
  } else if (m == 50) {

    // narrow windows with round heads in rows a storey apart, most bays with one; a cool blue-grey towards the foot of
    // each wall
    if (abs(n.y) < 0.5) {
      vec2 wq = vec2(q.x / 4.2, (q.y - 1.5) / 7.0);
      float lx = (fract(wq.x) - 0.5) * 4.2, ly = fract(wq.y) * 7.0, hw = 0.42;
      float body = (1.0 - smoothstep(hw - fq.x, hw + fq.x, abs(lx))) * smoothstep(2.0 - fq.y, 2.0 + fq.y, ly) * (1.0 - smoothstep(4.6 - fq.y, 4.6 + fq.y, ly));
      float head = (1.0 - smoothstep(hw - fq.x, hw + fq.x, length(vec2(lx, ly - 4.6)))) * step(4.6, ly);
      // (plain stone under variant 0.4: terraces, cornices, ramps, the gate; windows fade before they are specks)
      float kw = 1.0 - smoothstep(0.3, 0.6, max(fq.x, fq.y) / 0.84);
      float win = max(body, head) * step(0.0, wq.y) * step(0.58, hash12(floor(wq) + floor(var * 19.0))) * step(0.4, var) * kw;
      base *= 1.0 - 0.07 * lineAt(q.y / 3.5, 0.03, fq.y / 3.5) * k1;
      base = mix(base, mix(glassColor, townLit[50], 0.3), win);
      base *= mix(vec3(0.84, 0.89, 0.97), vec3(1.0), smoothstep(0.0, 10.0, q.y));
    }
    base *= 0.96 + 0.06 * vnoise(q * 0.08 + var * 7.0);
  } else if (m == 52) {

    // round it and runes between the outer rings (q: metres from its middle)
    float row = floor(q.y / 1.3), bx = q.x / (1.1 + 0.5 * hash12(vec2(row, 1.7))) + hash12(vec2(row, 4.1));
    float joint = max(lineAt(q.y / 1.3, 0.05, fq.y / 1.3), lineAt(bx, 0.04, fq.x));
    base *= mix(1.0, 0.82 + 0.3 * hash12(vec2(floor(bx), row)), k1);
    base = mix(base, base * 0.55, joint * k1);
    float r = length(q), a = atan(q.y, q.x), fr = max(fq.x, fq.y), spikes = 0.0;
    for (int i = 0; i < 2; i++) {
      float ns = i == 0 ? 10.0 : 20.0, L = i == 0 ? (mod(floor(a * ns / 6.2832 + 0.5), 2.0) < 0.5 ? 12.8 : 10.6) : 7.6;
      float across = abs(fract(a * ns / 6.2832 + (i == 0 ? 0.0 : 0.25)) - 0.5) * 6.2832 / ns * r;
      float w = 0.55 * max(0.0, 1.0 - r / L) * (i == 0 ? 1.0 : 0.6);
      spikes = max(spikes, (1.0 - smoothstep(w - fr, w + fr, across)) * step(2.4, r) * step(r, L));
    }
    float rings = max(max(ringAt(r, 9.6, 0.13, fr), ringAt(r, 7.4, 0.08, fr)), max(ringAt(r, 2.2, 0.1, fr), ringAt(r, 1.2, 0.07, fr)));
    float ca = (floor(a * 8.0 / 6.2832) + 0.5) * 6.2832 / 8.0, cd = length(q - vec2(cos(ca), sin(ca)) * 5.6);
    float circ = max(ringAt(cd, 1.2, 0.09, fr), ringAt(cd, 0.55, 0.07, fr));
    float runes = step(0.5, hash12(vec2(floor(a * 60.0 / 6.2832), floor(r * 2.5)))) * step(7.9, r) * step(r, 9.1);
    glow = max(spikes, max(rings, max(circ, runes)) * step(r, 9.75));
    base = mix(base, base * 0.6 + circleGlow * 0.12, 1.0 - smoothstep(8.0, 12.0, r));   // the stones round it lit cyan
  } else if (m == 39) {

    // mossy patches, the ridge darker
    base *= mix(1.0, 0.84 + 0.22 * vnoise(vec2(q.x * 2.4, q.y * 0.3) + var * 13.0), k1);
    base *= mix(1.0, 1.0 - 0.1 * smoothstep(0.7, 1.0, fract(q.y / 0.8)), kt);
    base = mix(base, base * vec3(0.8, 0.86, 0.72), 0.5 * smoothstep(0.55, 0.8, vnoise(q * 0.2 + var * 31.0)));
    base *= 1.0 - 0.25 * (1.0 - smoothstep(0.25, 0.6, q.y));
  } else if (m == 40) {

    // a dark seam between, each log a little different
    float lq = q.y / 0.42, lf = fract(lq);
    base *= mix(1.0, (0.86 + 0.18 * hash12(vec2(floor(lq), floor(var * 29.0)))) * (0.74 + 0.36 * sin(3.1416 * lf)), k1);
    base = mix(base, base * 0.55, lineAt(lq, 0.07, fq.y / 0.42) * k1);
    base *= mix(0.7, 1.0, smoothstep(0.0, 2.4, q.y));
  } else if (m == 14 || m == 55) {

    // Shirone's warm planks (55) the same way
    float bq = q.x / 0.3;
    base *= mix(1.0, 0.88 + 0.2 * hash12(vec2(floor(bq), floor(var * 19.0))), k1);
    base = mix(base, base * 0.7, lineAt(bq, 0.06, fq.x / 0.3) * k1);
    if (var >= 0.9 && abs(n.y) < 0.5) {
      vec2 wq = vec2(q.x / 2.8, (q.y - 0.4) / 3.0), fw = fq / vec2(2.8, 3.0);
      float wn = bandIn(wq.x, 0.3, 0.7, fw.x) * bandIn(wq.y, 0.3, 0.72, fw.y) * step(0.0, wq.y) * step(0.25, hash12(floor(wq) + 3.3));
      float fr = bandIn(wq.x, 0.25, 0.75, fw.x) * bandIn(wq.y, 0.24, 0.78, fw.y) * step(0.0, wq.y) * step(0.25, hash12(floor(wq) + 3.3));
      base = mix(base, townLit[1] * 0.95, fr * k3);
      base = mix(base, glassColor, wn * k3); wl = max(wl, wn * k3);
    }
    base *= mix(0.66, 1.0, smoothstep(0.0, 2.6, q.y));
  } else if (m == 6) {
    // the castle's rock: streaks down its faces and blocks
    base *= 0.84 + 0.22 * vnoise(vec2(q.x * 0.25, q.y * 0.06) + var * 7.0) + 0.1 * vnoise(q * 0.7);
    float crack = lineAt(q.x / 4.5 + 0.35 * vnoise(q * vec2(0.05, 0.2)), 0.05, fq.x / 4.5) * step(0.4, vnoise(q * vec2(0.3, 0.08)));
    base = mix(base, base * 0.55, crack * k3);
    if (n.y > 0.9) base = mix(base, townLit[7] * 0.85, 0.6 * smoothstep(0.3, 0.7, vnoise(q * 0.12)));   // grass on its ledges
  } else if (m == 59) {

    // faces in patches some 5 to 15 m across, more on the gentler faces; on the integer noise, so the card draws the same
    base *= 0.86 + 0.2 * ivnoise(vec2(q.x * 0.2, q.y * 0.08) + var * 7.0) + 0.08 * ivnoise(q * 0.6);
    float bed = lineAt(q.y / 2.2 + 0.3 * ivnoise(q * vec2(0.04, 0.1)), 0.06, fq.y / 2.2);
    base = mix(base, base * 0.72, bed * k3);
    vec2 wq = vWorld.xz / unit;
    float g = 0.6 * ivnoise(wq * 0.09 + vec2(3.1, 7.7)) + 0.4 * ivnoise(wq * 0.31 + vec2(11.3, 1.9));
    float cover = smoothstep(0.44, 0.6, g + 0.22 * n.y);
    base = mix(base, townLit[8] * (0.8 + 0.25 * ivnoise(wq * 0.8)), cover);
    shadeBoost = 1.3;
  } else if (m == 8) {
    // leaves: clumps of lighter and darker green
    base *= 0.9 + 0.2 * vnoise(vWorld.xz / unit * 0.5 + vWorld.y / unit * 0.3);
  } else if (m == 10) {
    // cobbles: stones about half a metre across with dark joints
    vec4 wo = worley(q / 0.55, 0.9);
    base *= mix(1.0, (0.88 + 0.22 * wo.w) * (1.0 - 0.3 * smoothstep(0.32, 0.5, wo.x)), 1.0 - smoothstep(0.25, 0.5, max(fq.x, fq.y) / 0.55));
  } else if (m == 11 || m == 7 || m == 32 || m == 53) {
    base *= 0.92 + 0.12 * vnoise(q * 0.35 + var * 9.0) + 0.06 * vnoise(q * 1.7);
  } else if (m == 13) {
    // market cloth in a few colours, some striped
    int ci = int(floor(var * 5.0));
    base = clothColors[ci];
    float st = step(0.5, fract(var * 7.0)) * bandIn(q.x / 1.2, 0.0, 0.5, fq.x / 1.2);
    base = mix(base, townLit[13] * 1.3, st * k1);
  } else if (m == 16 || m == 31) {

    base *= 0.86 + 0.18 * vnoise(vec2(q.x * 0.05, q.y * 0.008) + var * 9.0) + 0.08 * vnoise(q * 0.3);
    if (n.y > 0.7) {
      base *= 1.05 + 0.06 * vnoise(q * 0.08 + var * 3.0);
    } else {
      // a few long cracks down a face, wandering, each column its own
      float cx = q.x / 13.0 + 0.6 * vnoise(vec2(q.x * 0.03, q.y * 0.015) + var * 5.0), col = floor(cx);
      float live = step(0.55, hash12(vec2(col, floor(var * 71.0)))) * smoothstep(0.3, 0.6, vnoise(vec2(col * 3.1, q.y * 0.02) + var));
      float crack = lineAt(cx, 0.02 + 0.02 * hash12(vec2(col, 2.0)), fq.x / 13.0) * live;
      base = mix(base, base * 0.62, crack * k3);
      base *= mix(0.8, 1.0, smoothstep(0.0, 12.0, q.y));

      if (m == 31) base *= mix(vec3(0.74, 0.62, 0.5), vec3(1.04, 1.0, 0.95), smoothstep(0.3, 0.7, vnoise(vec2(q.y * 0.24 + 0.8 * vnoise(q * 0.02), var * 3.0))));

      if (m == 31 && var > 0.925) base *= vec3(1.1, 0.84, 0.64);
    }
  } else if (m == 38) {

    vec2 sq = vec2(q.x / 1.1 + 0.5 * floor(q.y / 0.6), q.y / 0.6), fs = fq / vec2(1.1, 0.6);
    float stone = smoothstep(0.35, 0.55, hash12(floor(sq) + floor(var * 23.0)));
    float joint = max(lineAt(sq.y, 0.06, fs.y), lineAt(sq.x, 0.04, fs.x));
    base *= 0.9 + 0.12 * vnoise(q * 0.3 + var * 11.0);
    if (n.y < 0.9) {
      base = mix(base, base * vec3(0.86, 0.84, 0.82), stone * k3);
      base = mix(base, base * 0.78, joint * stone * k3);
      base *= mix(0.78, 1.0, smoothstep(0.0, 1.6, q.y));
    }
  } else if (m == 17 || m == 41) {

    // a row to each storey, a door or two on the ground; flat roofs a little paler. A low variant: unpainted mud.

    float tone = fract(var * 3.71);
    base *= var < 0.25 ? vec3(0.8, 0.76, 0.72) : tone < 0.4 ? vec3(1.0) : tone < 0.7 ? vec3(1.04, 0.95, 0.82) : vec3(1.06, 1.04, 1.0);
    if (m == 41) { float wt = fract(var * 5.13); base *= wt < 0.3 ? vec3(1.02, 0.84, 0.7) : wt < 0.5 ? vec3(0.9, 0.68, 0.58) : wt < 0.75 ? vec3(1.0, 0.8, 0.76) : vec3(1.0, 0.96, 0.9); }
    base *= 0.93 + 0.1 * vnoise(q * vec2(0.4, 0.3) + var * 17.0) + 0.05 * vnoise(q * 2.1);
    if (n.y > 0.9) {
      base *= 1.05 + 0.05 * vnoise(q * 0.7);
    } else {
      vec2 wq = vec2(q.x / 3.1, (q.y - 0.9) / 3.2), fw = fq / vec2(3.1, 3.2);
      vec2 wc = floor(wq), wf = fract(wq);
      float on = step(0.45, hash12(wc + floor(var * 41.0))) * step(0.0, wq.y);
      // an arch: a rectangle with a round top
      vec2 ap = vec2((wf.x - 0.5) * 3.1, (wf.y - 0.3) * 3.2);
      float arch = max(abs(ap.x) - 0.45, ap.y < 0.75 ? max(-ap.y, 0.0) : length(vec2(ap.x, ap.y - 0.75)) - 0.45);
      float win = (1.0 - smoothstep(-fq.x, fq.x, arch)) * on;
      float door = bandIn(q.x / 7.3 + var, 0.42, 0.56, fq.x / 7.3) * (1.0 - smoothstep(2.1 - fq.y, 2.1 + fq.y, q.y));
      base = mix(base, townLit[12] * 1.3, max(win, door * step(0.4, var)) * k3);
      base *= mix(0.7, 1.0, smoothstep(0.0, 2.5, q.y));
    }
  } else if (m == 18) {

    float row = floor(q.y / 1.2), bx = q.x / 2.2 + 0.5 * mod(row, 2.0);
    float joint = max(lineAt(q.y / 1.2, 0.05, fq.y / 1.2), lineAt(bx, 0.03, fq.x / 2.2));
    base *= mix(1.0, 0.9 + 0.2 * hash12(vec2(floor(bx), row) + var * 7.0), k1);
    base = mix(base, base * 1.35, joint * k1);
    // tall narrow windows, dark
    vec2 wq = vec2(q.x / 4.0, (q.y - 3.0) / 7.0), fw = fq / vec2(4.0, 7.0);
    float sw = bandIn(wq.x, 0.42, 0.58, fw.x) * bandIn(wq.y, 0.2, 0.75, fw.y) * step(0.0, wq.y) * step(0.5, hash12(floor(wq) + floor(var * 29.0)));
    base = mix(base, townLit[12] * 0.6, sw * k3);
  } else if (m == 19) {
    // gold: bright, a sheen towards the sun
    base *= 0.9 + 0.2 * vnoise(q * 0.4 + var * 5.0);
    shadeBoost = 1.25;
  } else if (m == 21) {
    // the giants' bark: deep furrows running up the trunk, each strip a little different
    float bx = q.x / 0.9 + 0.5 * vnoise(vec2(q.x * 0.2, q.y * 0.04) + var * 3.0);
    base *= mix(1.0, 0.8 + 0.32 * vnoise(vec2(floor(bx) * 1.7, q.y * 0.06)), k1);
    base = mix(base, base * 0.55, lineAt(bx, 0.09, fq.x / 0.9) * k1);
    base *= mix(0.75, 1.0, smoothstep(0.0, 6.0, q.y));
  } else if (m == 22) {

    base *= 0.9 + 0.14 * vnoise(vWorld.xz / unit * 0.06 + vec2(time * 0.03, 0.0));
    float rp = lineAt(q.y / 9.0 + 1.2 * vnoise(q * 0.025 + time * 0.05), 0.03, fq.y / 9.0) * smoothstep(0.62, 0.75, vnoise(q * vec2(0.012, 0.05) + 3.0));
    base = mix(base, base * 1.25, rp * k3);
  } else if (m == 23) {
    // white stone: large smooth blocks, faint joints; tall windows, arched, a row to each 5 m storey
    float row = floor(q.y / 1.1), bx = q.x / 2.0 + 0.5 * mod(row, 2.0);
    float joint = max(lineAt(q.y / 1.1, 0.03, fq.y / 1.1), lineAt(bx, 0.02, fq.x / 2.0));
    base *= mix(1.0, 0.96 + 0.06 * hash12(vec2(floor(bx), row) + var * 13.0), k1);
    base = mix(base, base * 0.86, joint * k1);
    if (abs(n.y) < 0.5) {
      vec2 wq = vec2(q.x / 3.6, (q.y - 1.6) / 5.0), fw = fq / vec2(3.6, 5.0);
      vec2 ap = vec2((fract(wq.x) - 0.5) * 3.6, (fract(wq.y) - 0.25) * 5.0);
      float arch = max(abs(ap.x) - 0.55, ap.y < 1.9 ? max(-ap.y, 0.0) : length(vec2(ap.x, ap.y - 1.9)) - 0.55);
      float win = (1.0 - smoothstep(-fq.x, fq.x, arch)) * step(0.0, wq.y) * step(0.2, hash12(floor(wq) + floor(var * 29.0)));
      base = mix(base, glassColor, win * k3); wl = max(wl, win * k3);
    }
    base *= mix(0.8, 1.0, smoothstep(0.0, 3.0, q.y));
  } else if (m == 24) {
    // silver roofs: bright, cool, a sheen towards the sun
    base *= 0.92 + 0.14 * vnoise(q * 0.3 + var * 5.0);
    shadeBoost = 1.2;
  } else if (m == 25 || m == 26) {

    // block a little different; tall pointed windows, a row to each 4.5 m storey
    float bh = m == 25 ? 0.3 : 0.55, bw = m == 25 ? 0.7 : 1.3;
    float row = floor(q.y / bh), bx = q.x / bw + 0.5 * mod(row, 2.0);
    float joint = max(lineAt(q.y / bh, 0.07, fq.y / bh), lineAt(bx, 0.04, fq.x / bw));
    base *= mix(1.0, 0.88 + 0.22 * hash12(vec2(floor(bx), row) + var * 17.0), k1);
    base = mix(base, base * (m == 25 ? 1.25 : 0.82), joint * kt);
    if (abs(n.y) < 0.5) {
      vec2 wq = vec2(q.x / 3.2, (q.y - 1.4) / 4.5), fw = fq / vec2(3.2, 4.5);
      vec2 ap = vec2((fract(wq.x) - 0.5) * 3.2, (fract(wq.y) - 0.15) * 4.5);
      float pointed = ap.y < 2.4 ? max(abs(ap.x) - 0.5, -ap.y) : abs(ap.x) - 0.5 * (1.0 - (ap.y - 2.4) / 0.9);
      float win = (1.0 - smoothstep(-fq.x, fq.x, pointed)) * step(0.0, wq.y) * step(0.25, hash12(floor(wq) + floor(var * 31.0)));
      base = mix(base, glassColor, win * k3); wl = max(wl, win * k3);
    }
    base *= mix(0.78, 1.0, smoothstep(0.0, 3.0, q.y));
  } else if (m == 28) {
    // snow lying on a roof: soft and bright, faint drifts, bluer in its hollows
    base *= 0.95 + 0.06 * vnoise(q * vec2(0.08, 0.3) + var * 5.0);
    shadeBoost = 1.15;
  } else if (m == 29) {

    // windows in the upper half between the posts; warm wood or (low variants) weathered grey
    base *= var < 0.3 ? vec3(0.62, 0.6, 0.6) : vec3(1.0);
    float px = q.x / 1.8, post = lineAt(px, 0.05, fq.x / 1.8), rail = lineAt(q.y / 2.6, 0.03, fq.y / 2.6);
    base *= mix(1.0, 0.9 + 0.12 * hash12(vec2(floor(q.x / 0.25), floor(var * 9.0))), k1);
    if (abs(n.y) < 0.5) {
      float up = step(1.4, q.y) * step(q.y, 3.4) * step(0.3, hash12(vec2(floor(px), floor(var * 23.0))));
      float lat = max(lineAt(q.x / 0.3, 0.12, fq.x / 0.3), lineAt(q.y / 0.3, 0.12, fq.y / 0.3));
      float pane = bandIn(px, 0.1, 0.9, fq.x / 1.8) * up;
      base = mix(base, mix(vec3(0.82, 0.8, 0.74), base * 0.7, lat), pane * k3);
      wl = max(wl, pane * k3 * (1.0 - lat));   // paper panes: lamplight shows through them after dark
    }
    base = mix(base, base * 0.6, max(post, rail) * k3);
  } else if (m == 30) {

    // streaks; a column (variant over 0.88) fluted round its shaft instead of coursed
    if (var > 0.88 && abs(n.y) < 0.5) {
      base *= mix(1.0, 0.8 + 0.2 * smoothstep(0.0, 0.5, abs(fract(q.x / 0.36) - 0.5)), kt);
      base *= 0.95 + 0.08 * vnoise(q * vec2(0.4, 0.08) + var * 13.0);
    } else {
      float row = floor(q.y / 0.62), bx = q.x / 1.25 + 0.5 * mod(row, 2.0);
      float joint = max(lineAt(q.y / 0.62, 0.05, fq.y / 0.62), lineAt(bx, 0.03, fq.x / 1.25));
      base *= mix(1.0, 0.86 + 0.24 * hash12(vec2(floor(bx), row) + var * 19.0), k1);
      base = mix(base, base * 0.74, joint * k1);
    }
    base *= 0.9 + 0.14 * vnoise(vec2(q.x * 0.12, q.y * 0.03) + var * 7.0);
    base *= mix(0.8, 1.0, smoothstep(0.0, 2.5, q.y));
  } else if (m == 33) {

    vec4 wo = worley(q / 2.4, 0.85);
    base *= mix(1.0, (0.9 + 0.16 * wo.w) * (1.12 - 0.3 * smoothstep(0.1, 0.42, wo.x)), k3);
    base = mix(base, base * 0.5, smoothstep(0.4, 0.5, wo.x) * k3);
  } else if (m == 27) {
    // bone: smooth, ivory, faint growth lines round it, darker in its hollows
    base *= 0.94 + 0.08 * vnoise(q * vec2(0.05, 0.2) + var * 7.0);
    base = mix(base, base * 0.86, lineAt(q.y / 6.0 + 0.3 * vnoise(q * 0.04), 0.03, fq.y / 6.0) * k3);
  } else if (m == 20) {

    // metre high; windows in white frames, a row to each storey; a door on the ground
    base = paintColors[int(floor(var * 7.0))] * (0.9 + 0.14 * fract(var * 13.7));
    base *= 0.94 + 0.1 * vnoise(q * vec2(0.3, 0.6) + var * 11.0);
    base *= mix(1.0, 1.0 - 0.14 * smoothstep(0.7, 1.0, fract(q.y / 0.33)), kt);
    if (abs(n.y) < 0.5) {
      vec2 wq = vec2(q.x / 2.6, (q.y - 0.8) / 3.0), fw = fq / vec2(2.6, 3.0);
      float on = step(0.3, hash12(floor(wq) + floor(var * 37.0))) * step(0.0, wq.y);
      float fr = bandIn(wq.x, 0.26, 0.74, fw.x) * bandIn(wq.y, 0.22, 0.76, fw.y) * on;
      float wn = bandIn(wq.x, 0.33, 0.67, fw.x) * bandIn(wq.y, 0.3, 0.7, fw.y) * on;
      base = mix(base, townLit[0] * 1.1, fr * k3);
      base = mix(base, glassColor, wn * k3); wl = max(wl, wn * k3);
      base *= mix(0.72, 1.0, smoothstep(0.0, 2.4, q.y));
    }
  }

  // out (q.x: metres from the middle); the reef's rock, wet and darker at its foot. (The shallows and the surf round
  // the reef are the sea's water, terrain.ts reefDepth.)
  if (m == 35) {
    float rr = clamp(q.x / 25.0, 0.0, 1.0);
    base *= mix(0.62, 1.0, smoothstep(0.18, 1.0, rr));
    float ring = lineAt(q.x / 6.5 - time * 0.22 + 0.8 * vnoise(vWorld.xz / unit * 0.05), 0.055, fq.x / 6.5)
      * smoothstep(0.12, 0.3, rr) * (1.0 - smoothstep(0.55, 0.95, rr)) * smoothstep(0.25, 0.55, vnoise(vWorld.xz / unit * 0.07 + 3.0));
    base = mix(base, townLit[34] * 0.8, 0.45 * ring * k3);
    float boil = 1.0 - smoothstep(0.1, 0.24, rr + 0.08 * (vnoise(vWorld.xz / unit * 0.3 + time * 0.4) - 0.5));
    base = mix(base, mix(townLit[34], townLit[36], 0.45), boil);
  } else if (m == 37) {
    base *= 0.85 + 0.25 * vnoise(q * 0.5 + var * 7.0);
    if (abs(n.y) < 0.7) base *= mix(0.6, 1.0, smoothstep(1.2, 2.2, q.y));
  }

  float ndl = dot(n, sunDir);
  if (m == 8 || m == 47) ndl += (vnoise(vWorld.xz / unit * 0.35 + vWorld.y / unit * 0.5) - 0.5) * 0.55;
  float shadow = min(sunShadow(vWorld, ndl), 1.0 - 0.75 * cloudShadow(vWorld, sunDir));
  float lit = cel(ndl, celT, celS) * shadow;
  float full = cel(ndl, celMid, celS * 0.8);
  vec3 litFull = base * mix(vec3(1.0), sunColor, 0.4);
  vec3 shade = base * townShade * shadeBoost;

  // shaded side 157,181,199 to its lit 220,225,232)
  if (m == 50 || m == 51 || m == 53) shade = base * vec3(0.42, 0.56, 0.7) * shadeBoost;
  if (m == 49) shade = base * mix(vec3(0.36, 0.56, 0.6), townShade, smoothstep(0.5, 0.7, var)) * shadeBoost;   // the crust teal-green in shade, the spikes lavender
  vec3 c = mix(shade, mix(mix(litFull, shade, celMidMix), litFull, full), lit);
  c = nearGrade(c, gNear);
  // after dark some windows are lit: their light is drawn as it is (alpha below 1: the night grade leaves it)
  float lampOn = 0.0;
  if (townLamps > 0.0 && wl > 0.0) {
    float pick = hash12(floor(vWorld.xz / (unit * 2.4)) + floor(vWorld.y / (unit * 3.2)) * vec2(7.31, 3.17) + var * 13.0);
    lampOn = wl * step(1.0 - 0.7 * townLamps, pick);
    c = mix(c, lampColor * (0.85 + 0.3 * pick), lampOn);
  }

  // the stones set in the rock
  if (townLamps > 0.0 && m == 16) {
    vec2 toMid = craterCentre - vWorld.xz;

    float inward = smoothstep(0.05, 0.45, dot(normalize(n.xz + 1e-5), toMid / max(length(toMid), 1e-6))) * (1.0 - smoothstep(0.025, 0.035, length(toMid)));
    float patchy = smoothstep(0.4, 0.65, vnoise(vWorld.xz / (unit * 7.0) + vWorld.y / (unit * 5.0)));
    float g = inward * (0.35 + 0.65 * patchy) * townLamps * 0.85;
    c = mix(c, stoneGlow, g);
    lampOn = max(lampOn, g);
  }

  if (glow > 0.0) { c = mix(c, circleGlow, glow); lampOn = max(lampOn, glow); }

  bool seaPart = (m >= 34 && m <= 37) || (m >= 48 && m <= 53);
  if (townLamps > 0.0 && abs(n.y) < 0.5 && m != 22 && !seaPart) {
    float far = (1.0 - k3) * 0.5 * townLamps * step(0.3, var);
    c = mix(c, lampColor, far);
    lampOn = max(lampOn, far);
  }

  // roofs and more low down, so a town at night glows from the airship as well as from a drone
  if (townLamps > 0.0 && m != 16 && m != 22 && m != 7 && m != 8 && m != 9 && !seaPart) {   // not on rock, water, grass or trees
    bool wall = abs(n.y) < 0.5;
    float up = townLamps * (wall ? 0.16 * (1.0 - 0.5 * smoothstep(0.0, 8.0, q.y)) : 0.08);
    c = mix(c, c * 0.4 + lampColor * 0.6, up);
    lampOn = max(lampOn, up * 0.7);
  }
  c = applyHaze(c, vWorld, cameraPos);
  vec3 vn = (viewMatrix * vec4(n, 0.0)).xyz;
#ifdef DECAL
  // a piece of ground: drawn over the terrain and faded out as it nears a pixel (blended, like the ground under it)
  float a = smoothstep(1.0, 3.0, vMeta.z);
  outColor = vec4(toSRGB(c), a);
  outInfo = vec4(normalize(vn).xy * 0.5 + 0.5, 1.0, a);
#else

  // 8 to 24 pixels (was 4 to 12): a town seen whole read dark with ink where the anime's towns from afar are drawn in

  float lw = vMeta.w * smoothstep(8.0, 24.0, vMeta.z) * (m == 16 || m == 31 || m == 37 || m == 48 ? 0.5 : m == 47 || (m == 49 && var < 0.94) ? 0.3 : m == 22 || m == 34 || m == 35 || m == 36 || m == 52 ? 0.0 : 1.0);   // rock: fewer ink lines; leaves and crystal few (the pods outlined); water and the magic circle none
  outColor = vec4(toSRGB(c), 1.0 - lampOn);
  outInfo = vec4(normalize(vn).xy * 0.5 + 0.5, lw, 1.0);
#endif
}`;

const TOWN_DEPTH_FRAG = /* glsl */ `${HEADER}
${NOISE}
${LEAF_CUT}
uniform float unit;
in vec3 vWorld;
in vec3 vNormal;
in vec2 vUv;
in vec4 vMeta;
out vec4 outColor;
void main() {
  // leaf cards cast the shadow of their leaves, not of their squares
  if (int(vMeta.x + 0.5) == 47 && !leafKeep(vUv / unit, vMeta.y)) discard;
  outColor = vec4(1.0);
}`;

/** How many towns the terrain shader paints at once (the nearest to the view; terrain.ts TOWN_MAX). */
const TOWN_MAX = 8;

export interface TownRec {
  info: TownInfo; shape: TownShape; code: number; paint: Paint; roads: Seg[];
  cx: number; cz: number; placed: Promise<void> | null;   // where it stands as drawn (portCentre); settled first
  built: Promise<void> | null; isPlaced?: boolean; isBuilt?: boolean; solid: THREE.Mesh | null; decal: THREE.Mesh | null; caster: THREE.Mesh | null;
  biggest: number;   // the largest piece, cells: the town is hidden once even that would lie flat
  lanes: number[];
  pit?: [number, number, number];
}

export interface HedgeTownView {
  rec: TownRec; id: string; readonly cx: number; readonly cz: number; radius: number; aw: number;
  shape: TownShape; paint: Paint; code: number; readonly lanes: number[];
}

export class TownLayer {
  group = new THREE.Group();
  shadowGroup = new THREE.Group();
  on = false;
  private recs: TownRec[] = [];
  private mat: THREE.RawShaderMaterial;
  private decalMat: THREE.RawShaderMaterial;
  private depthMat: THREE.RawShaderMaterial;
  private u = { pxPerRad: { value: 1000 } };

  constructor(private store: TileStore, private shared: Shared & TownUniforms, private opts: { stride: number }) {
    const s = STYLE.towns, st = STYLE;
    const v3 = (c: [number, number, number]) => new THREE.Vector3(c[0], c[1], c[2]);
    const lit = Array.from({ length: MAT_COUNT }, (_, i) => v3(s.colors[(Object.keys(MAT) as (keyof typeof MAT)[]).find(k => MAT[k] === i) ?? 'plaster'] ?? s.colors.plaster));
    const uniforms = {
      ...shared, ...this.u,
      lodLo: { value: s.lodPx[0] }, lodHi: { value: s.lodPx[1] }, groundLift: { value: new THREE.Vector2(...s.groundLift) },
      unit: { value: s.unitCells }, townLit: { value: lit }, townShade: { value: v3(s.shade) },
      glassColor: { value: v3(s.glass) }, clothColors: { value: s.cloth.map(v3) }, paintColors: { value: s.paint.map(v3) },
      celT: { value: st.cel.threshold }, celS: { value: st.cel.softness }, celMid: { value: st.cel.mid }, celMidMix: { value: st.cel.midMix },
      stoneGlow: { value: v3(s.stoneGlow) }, circleGlow: { value: v3(s.circleGlow) },
      craterCentre: { value: new THREE.Vector2(...(((c) => c ? [c.x, c.y] : [-99, -99])(store.towns.find(t => t.kit === 'crater-city')) as [number, number])) },
    };
    this.mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: TOWN_VERT, fragmentShader: TOWN_FRAG, uniforms });
    this.decalMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: TOWN_VERT, fragmentShader: TOWN_FRAG, uniforms, defines: { DECAL: 1 },
      transparent: true, depthWrite: false,
    });
    this.depthMat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: TOWN_VERT, fragmentShader: TOWN_DEPTH_FRAG, uniforms });
    for (const info of store.towns) {
      const kit = KITS[info.kit];
      if (!kit) continue;
      const roads = localRoads(store, info, info.fields + 0.01);
      const r = rng(seedOf(info.id + '/shape'));

      let fieldAngle = r() * Math.PI;
      const near = roads.slice().sort((a, b) => segDist([0, 0], a.a, a.b) - segDist([0, 0], b.a, b.b))[0];
      if (near) fieldAngle = Math.atan2(near.b[1] - near.a[1], near.b[0] - near.a[0]);
      const shape: TownShape = { phases: [r() * 6.283, r() * 6.283, r() * 6.283], fieldAngle, seed: Math.floor(r() * 997) };
      const paint = typeof kit.paint === 'function' ? kit.paint(info) : kit.paint;
      this.recs.push({ info, shape, code: kit.code, paint, roads, cx: info.x, cz: info.y, placed: null, built: null, solid: null, decal: null, caster: null, biggest: 80 * s.unitCells, lanes: [] });
    }
  }

  setOn(on: boolean) { this.on = on; this.shared.showTowns.value = on ? 1 : 0; }

  private year: number | null = null;
  setDate(year: number | null) { this.year = year; }

  nearestSolid(x: number, y: number, z: number, within: number): number {
    let best = within;
    if (!this.on) return Infinity;
    const p = new THREE.Vector3(), q = new THREE.Vector3(), tri = new THREE.Triangle();
    for (const rec of this.recs) {
      if (!rec.solid?.visible) continue;   // not drawn (out of the shot's year, or too small to show)
      const g = rec.solid.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      p.set(x - rec.cx, y, z - rec.cz);
      if (p.distanceTo(g.boundingSphere!.center) > g.boundingSphere!.radius + best) continue;
      const a = g.getAttribute('position').array;
      for (let i = 0; i + 8 < a.length; i += 9) {
        // a quick miss first: the triangle's box further off than the best so far
        if (Math.min(a[i], a[i + 3], a[i + 6]) - p.x > best || p.x - Math.max(a[i], a[i + 3], a[i + 6]) > best) continue;
        if (Math.min(a[i + 2], a[i + 5], a[i + 8]) - p.z > best || p.z - Math.max(a[i + 2], a[i + 5], a[i + 8]) > best) continue;
        if (Math.min(a[i + 1], a[i + 4], a[i + 7]) - p.y > best || p.y - Math.max(a[i + 1], a[i + 4], a[i + 7]) > best) continue;
        tri.a.set(a[i], a[i + 1], a[i + 2]); tri.b.set(a[i + 3], a[i + 4], a[i + 5]); tri.c.set(a[i + 6], a[i + 7], a[i + 8]);
        best = Math.min(best, tri.closestPointToPoint(p, q).distanceTo(p));
      }
    }
    return best < within ? best : Infinity;
  }
  private live(t: TownInfo): boolean {
    const [from, to] = t.era ?? [null, null];
    if (this.year === null) return from === null;
    return (from === null || from <= this.year) && (to === null || this.year < to);
  }

  async prefetch(cam: THREE.Vector3, target: [number, number], pxPerRad: number) {
    if (!this.on) return;
    const s = STYLE.towns;
    const list = this.recs.filter(r => this.live(r.info)).map(rec => ({ rec, d: Math.hypot(target[0] - rec.info.x, target[1] - rec.info.y) - rec.info.fields }));
    list.sort((a, b) => a.d - b.d);
    const n = Math.min(TOWN_MAX, list.length);
    for (const [i, { rec }] of list.entries()) {
      const t = rec.info, d = Math.hypot(cam.x - t.x, cam.y - (t.sky ?? t.ground), cam.z - t.y);
      const show = (rec.biggest * pxPerRad) / d > s.lodPx[0];
      if (!show && i >= n) continue;
      await this.placeOnce(rec);
      if (show) await this.buildOnce(rec);
      await new Promise(r => setTimeout(r, 0));   // the map draws between two towns
    }
  }

  /** Build the towns near the camera (once), show those big enough to see, and fill the terrain's town uniforms
   *  with the towns nearest the view's target. pxPerRad: video pixels per radian at the middle of the screen. */

  async update(cam: THREE.Vector3, target: [number, number], pxPerRad: number, wait = true) {
    this.u.pxPerRad.value = pxPerRad;
    const s = STYLE.towns, list: { rec: TownRec; d: number }[] = [];
    for (const rec of this.recs) {
      if (this.live(rec.info)) list.push({ rec, d: Math.hypot(target[0] - rec.info.x, target[1] - rec.info.y) - rec.info.fields });
      else for (const o of [rec.solid, rec.decal, rec.caster]) if (o) o.visible = false;   // out of the shot's year
    }
    list.sort((a, b) => a.d - b.d);
    let n = Math.min(TOWN_MAX, list.length);
    const asks: { key: string; pri: number; item: () => Promise<void> }[] = [];
    for (const [i, { rec }] of list.entries()) {
      const t = rec.info, d = Math.hypot(cam.x - t.x, cam.y - (t.sky ?? t.ground), cam.z - t.y);
      const show = this.on && (rec.biggest * pxPerRad) / d > s.lodPx[0];
      const paintPx = ((t.fields_paint ?? t.fields) * 2 * pxPerRad) / Math.max(d, 1e-6);
      // a town painted or built this frame knows first where it stands as drawn (a port: by its drawn shore)
      if (this.on && (show || (i < n && paintPx >= 1.5))) {
        if (wait) await this.placeOnce(rec); else if (!rec.placed) asks.push({ key: `p ${t.id}`, pri: d, item: () => this.placeOnce(rec) });
      }
      if (show && rec.isPlaced) { if (wait) await this.buildOnce(rec); else if (!rec.built) { this.stamp(t.id).wanted ??= performance.now(); asks.push({ key: `b ${t.id}`, pri: d, item: () => this.buildOnce(rec) }); } }
      for (const o of [rec.solid, rec.decal, rec.caster]) if (o) o.visible = show;
    }
    if (!wait) this.queue.want(asks);   // one at a time, the nearest first (loadq.ts)

    const painted = list.slice(0, n).filter(e => e.rec.isPlaced);
    n = painted.length;
    this.shared.townCount.value = this.on ? n : 0;
    for (let i = 0; i < n; i++) {
      const { rec } = painted[i], t = rec.info, d = Math.hypot(cam.x - rec.cx, cam.y - t.ground, cam.z - rec.cz);
      // far off a walled town is a patch of roofs: 0 while its houses stand, 1 once they would be under a pixel
      const housePx = (s.houseCells * pxPerRad) / d;

      const mass = !wait && !rec.isBuilt ? 1 : 1 - Math.min(1, Math.max(0, (housePx - s.lodPx[0]) / (s.lodPx[1] - s.lodPx[0])));
      this.shared.townA.value[i].set(rec.cx, rec.cz, t.radius, t.fields_paint ?? t.fields);   // the shader paints the fields to here
      this.shared.townB.value[i].set(rec.code, rec.shape.seed, rec.shape.phases[0], rec.shape.phases[1]);
      this.shared.townC.value[i].set(rec.shape.phases[2], rec.shape.fieldAngle, mass, 0);
      const p = rec.paint;
      this.shared.townD.value[i].set(p.ring, p.fields, p.ground, p.mass);
      // the pit only once its walls are built (no hole in the ground before)
      if (rec.pit && rec.solid?.visible) this.shared.townPit.value[i].set(rec.pit[0], rec.pit[1], rec.pit[2], 1); else this.shared.townPit.value[i].set(0, 0, 0, 0);
    }

    let nl = 0;
    for (let i = 0; i < n && nl < LANE_MAX; i++) {
      const L = painted[i].rec.lanes;
      for (let k = 0; k + 3 < L.length && nl < LANE_MAX; k += 4) this.shared.townLanes.value[nl++].set(L[k], L[k + 1], L[k + 2], L[k + 3]);
    }
    this.shared.laneCount.value = this.on ? nl : 0;
    this.shared.laneHalf.value = 1.6 * s.unitCells;

    const sea = this.on ? painted.find(e => e.rec.code === 2)?.rec : undefined;
    this.shared.reefSite.value.set(0, 0, 1, 0);
    this.shared.reefCount.value = 0;
    if (sea) {
      const L = reefLayout(sea.info), blobs = this.shared.reefBlob.value;
      let k = 0;
      for (const [x, z, rad] of L.patches) if (k < REEF_MAX) blobs[k++].set(sea.cx + x, sea.cz + z, rad, 0);
      for (const [x, z, w] of L.rocks) if (k < REEF_MAX) blobs[k++].set(sea.cx + x, sea.cz + z, w, 1);
      this.shared.reefCount.value = k;
      this.shared.reefSite.value.set(sea.cx, sea.cz, L.hole, 1);
    }
  }

  hedgeTowns(): { town: HedgeTownView; all: HedgeTownView[]; built: Promise<void> | null }[] {
    const views = this.recs.filter(r => this.live(r.info)).map(r => this.hedgeView(r));
    return views.map(v => ({ town: v, all: views, built: v.rec.built }));
  }
  private views = new Map<TownRec, HedgeTownView>();
  private hedgeView(r: TownRec): HedgeTownView {
    let v = this.views.get(r);
    if (!v) {
      v = { rec: r, id: r.info.id, get cx() { return r.cx; }, get cz() { return r.cz; }, radius: r.info.radius, aw: r.info.fields_paint ?? r.info.fields,
            shape: r.shape, paint: r.paint, code: r.code, get lanes() { return r.lanes; } };
      this.views.set(r, v);
    }
    return v;
  }

  groundNear(x: number, z: number, lift = 0): number | null {
    let best: TownInfo | null = null, bd = Infinity;
    for (const r of this.recs) {
      if (!this.live(r.info)) continue;
      const d = Math.hypot(r.cx - x, r.cz - z);
      if (d < bd) { bd = d; best = r.info; }
    }
    return best && bd < best.fields * 4 ? (lift > 0 && best.sky !== undefined ? best.sky : best.ground) : null;
  }

  /** Whether any town mesh is on screen this frame. */
  get anyShown(): boolean { return this.recs.some(r => r.solid?.visible); }

  warmMeshes(): { main: THREE.Mesh[]; near: THREE.Mesh[] } {
    const geo = (decal: boolean) => {
      const g = new THREE.BufferGeometry(), z = (k: number) => new THREE.Float32BufferAttribute(new Float32Array(3 * k), k);
      g.setAttribute('position', z(3)); g.setAttribute('normal', z(3)); g.setAttribute('uv', z(2)); g.setAttribute('meta', z(4)); g.setAttribute('lift', z(1));
      if (decal) for (let k = 0; k < 3; k++) g.setAttribute(`tc${k}`, z(4));
      return g;
    };
    const solid = new THREE.Mesh(geo(false), this.mat), decal = new THREE.Mesh(geo(true), this.decalMat);
    decal.renderOrder = 1;
    return { main: [solid, decal], near: [new THREE.Mesh(solid.geometry, this.depthMat)] };
  }

  private placeOnce(rec: TownRec): Promise<void> {
    if (!rec.placed) this.inFlight++;
    return rec.placed ??= this.place(rec).then(() => { rec.isPlaced = true; this.onLoaded?.(); }).finally(() => { this.inFlight--; });
  }
  private buildOnce(rec: TownRec): Promise<void> {
    if (!rec.built) { this.inFlight++; const tt = this.stamp(rec.info.id); tt.start = performance.now(); tt.wanted ??= tt.start; }
    return rec.built ??= this.build(rec).then(() => {
      for (const o of [rec.solid, rec.decal, rec.caster]) if (o) o.visible = false;
      rec.isBuilt = true;
      this.onLoaded?.();
    }).finally(() => { this.inFlight--; });
  }
  private inFlight = 0;

  get loading(): boolean { return this.inFlight > 0 || this.queue.busy; }

  onLoaded: (() => void) | null = null;
  private queue = new LoadQueue<() => Promise<void>>(job => job(), 1);

  private async place(rec: TownRec) {
    const r = (this.loader?.alive ? await this.loader.place(rec.info, this.opts.stride).catch(() => undefined) : undefined)
      ?? await placeTown(this.store, this.opts.stride, rec.info);
    if (r) [rec.cx, rec.cz, rec.roads] = [r.cx, r.cz, r.roads];
  }

  private async build(rec: TownRec) {
    const t = rec.info, args = [t, rec.shape, rec.roads, rec.cx, rec.cz] as const;
    const d = (this.loader?.alive ? await this.loader.build(this.opts.stride, ...args).catch(() => undefined) : undefined)
      ?? await buildTownData(this.store, this.opts.stride, ...args);
    rec.lanes = d.lanes;
    if (d.pit) rec.pit = d.pit;
    rec.biggest = d.biggest;
    const geo = (a: TownMeshArrays) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(a.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(a.nrm, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(a.uv, 2));
      g.setAttribute('meta', new THREE.Float32BufferAttribute(a.meta, 4));
      g.setAttribute('lift', new THREE.Float32BufferAttribute(a.lift, 1));
      a.tc?.forEach((v, k) => g.setAttribute(`tc${k}`, new THREE.Float32BufferAttribute(v, 4)));
      g.computeBoundingSphere();
      return g;
    };
    const tm = performance.now(), solid = new THREE.Mesh(geo(d.solids), this.mat), decal = new THREE.Mesh(geo(d.decals), this.decalMat);
    const caster = new THREE.Mesh(solid.geometry, this.depthMat);
    for (const o of [solid, decal, caster]) o.position.set(rec.cx, 0, rec.cz);
    decal.renderOrder = 1;
    this.group.add(solid, decal);
    this.shadowGroup.add(caster);
    rec.solid = solid; rec.decal = decal; rec.caster = caster;
    const tt = this.times.get(t.id);
    if (tt) Object.assign(tt, { built: performance.now(), ground: d.ms.ground, kit: d.ms.kit, meshes: performance.now() - tm, worker: !!this.loader?.alive });
    console.log(`town ${t.id}: ${d.solids.tris} + ${d.decals.tris} triangles`);
  }

  loader: Loader | null = null;

  private times = new Map<string, { wanted?: number; start?: number; built?: number; ground?: number; kit?: number; meshes?: number; worker?: boolean }>();
  private stamp(id: string) { let v = this.times.get(id); if (!v) this.times.set(id, v = {}); return v; }
  /** For the speed card: the towns built on this page, slowest first: from first wanted to drawn, and its parts. */
  timesLine(n = 5): string {
    const s = (ms = 0) => `${(ms / 1000).toFixed(1)} s`;
    const done = [...this.times].filter(([, v]) => v.built !== undefined && v.start !== undefined)
      .map(([id, v]) => ({ id, total: v.built! - (v.wanted ?? v.start!), wait: v.start! - (v.wanted ?? v.start!), ...v })).sort((a, b) => b.total - a.total);
    if (!done.length) return 'none built during the page';
    return done.slice(0, n).map(v => `${v.id} ${s(v.total)} (waiting its turn ${s(v.wait)}, land ${s(v.ground)}, building ${s(v.kit)}, meshes ${s(v.meshes)}${v.worker ? '' : ', on the page'})`).join('; ') + (done.length > n ? ` (+${done.length - n} more)` : '');
  }
}

export async function placeTown(store: TileStore, stride: number, t: TownInfo): Promise<{ cx: number; cz: number; roads: Seg[] } | null> {
  const fn = KITS[t.kit].centre;
  if (!fn) return null;
  const reach = 5.5 * t.radius, ground = new Ground(store, stride);
  await ground.load(t.x - reach, t.y - reach, t.x + reach, t.y + reach);
  const [cx, cz] = fn(ground, t);
  return { cx, cz, roads: localRoads(store, { ...t, x: cx, y: cz }, t.fields + 0.01) };
}

export interface TownMeshArrays { pos: Float32Array; nrm: Float32Array; uv: Float32Array; meta: Float32Array; lift: Float32Array; tc?: Float32Array[]; tris: number }
export interface TownMeshData { solids: TownMeshArrays; decals: TownMeshArrays; lanes: number[]; pit: [number, number, number] | null; biggest: number; ms: { ground: number; kit: number } }

export async function buildTownData(store: TileStore, stride: number, t: TownInfo, shape: TownShape, roads: Seg[], cx: number, cz: number): Promise<TownMeshData> {
  const m = STYLE.towns.unitCells, reach = Math.max(t.fields, t.radius * 1.6) + 0.004;
  const ground = new Ground(store, stride), gr = Math.max(reach, KITS[t.kit].groundReach ?? 0), t0 = performance.now();
  await ground.load(cx - gr, cz - gr, cx + gr, cz + gr);
  const t1 = performance.now();
  const c: Ctx = {
    t, shape, r: rng(seedOf(t.id)), ground, roads,
    streams: localStreams(store, { ...t, x: cx, y: cz }, reach),
    solids: new MeshBuilder(), decals: new MeshBuilder(), occ: new Occ(reach, 1.5 * m), m, cx, cz, lanes: [],
  };
  KITS[t.kit].build(c);

  if (ROOF_OF[t.id] !== undefined) for (let k = 0; k < c.solids.meta.length; k += 4) if (c.solids.meta[k] === MAT.roof) c.solids.meta[k] = ROOF_OF[t.id];
  const lanes = c.lanes.map((v, i) => v + (i % 2 ? cz : cx));
  const pit: [number, number, number] | null = c.pit ? [cx + c.pit[0], cz + c.pit[1], c.pit[2]] : null;

  const dp = c.decals.pos, dn = c.decals.nrm;
  for (let i = 0; i < dp.length / 3; i++) {
    if (dn[i * 3 + 1] <= 0 || !ground.rolling(cx + dp[i * 3], cz + dp[i * 3 + 2])) continue;
    const ln = ground.landNormal(cx + dp[i * 3], cz + dp[i * 3 + 2]);
    dn[i * 3] = ln[0]; dn[i * 3 + 1] = ln[1]; dn[i * 3 + 2] = ln[2];
  }
  const arrays = (b: MeshBuilder): TownMeshArrays => {
    const lift = new Float32Array(b.pos.length / 3);
    // (a town in the sky does not ride on the canopy under it)
    if (t.sky === undefined) for (let i = 0; i < lift.length; i++) lift[i] = ground.canopyAt(cx + b.pos[i * 3], cz + b.pos[i * 3 + 2]);
    const out: TownMeshArrays = { pos: new Float32Array(b.pos), nrm: new Float32Array(b.nrm), uv: new Float32Array(b.uv), meta: new Float32Array(b.meta), lift, tris: b.tris };
    if (b === c.decals) {

      // its three corners (from the town's middle) and their weight times their canopy lift, which TOWN_VERT

      const tc = [0, 1, 2].map(() => new Float32Array((b.pos.length / 3) * 4));
      for (let i = 0; i < lift.length; i++) {
        const tr = ground.tri(cx + b.pos[i * 3], cz + b.pos[i * 3 + 2]);
        if (!tr) continue;
        for (let k = 0; k < 3; k++) tc[k].set([tr.v[k][0] - cx, tr.v[k][1], tr.v[k][2] - cz, tr.w[k] * tr.canopy[k]], i * 4);
      }
      out.tc = tc;
    }
    return out;
  };
  let biggest = 0;
  for (let k = 2; k < c.solids.meta.length; k += 4) biggest = Math.max(biggest, c.solids.meta[k]);
  const solids = arrays(c.solids), decals = arrays(c.decals);
  return { solids, decals, lanes, pit, biggest, ms: { ground: t1 - t0, kit: performance.now() - t1 } };
}

export function townBuffers(d: TownMeshData): ArrayBuffer[] {
  return [d.solids, d.decals].flatMap(a => [a.pos, a.nrm, a.uv, a.meta, a.lift, ...(a.tc ?? [])].map(v => v.buffer as ArrayBuffer));
}
