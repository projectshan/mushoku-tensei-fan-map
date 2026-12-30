import { decodePng } from './png.ts';
import type { TownInfo } from './towns.ts';
import type { Loader } from './loader.ts';
import { rollSites, rollAt, type RollSite } from './roll.ts';
import { STYLE } from './style.ts';

export const TILE = 256;
export const N = TILE + 1;

export async function fetchOk(url: string, tries = 3, init?: RequestInit): Promise<Response> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { credentials: 'same-origin', ...init });
      if (r.ok) return r;
      last = new Error(`HTTP ${r.status} for ${url}`);
    } catch (e) { last = e; }
    if (i + 1 < tries) await new Promise(res => setTimeout(res, 150 * (i + 1)));
  }
  throw last;
}

const ver = (f: string, sha?: string) => (sha ? `${f}?v=${sha.slice(0, 10)}` : f);

export interface TileRef { x: number; y: number; h: string; i: string; sha256: [string, string] }
export interface LevelInfo { level: number; px_per_cell: number; tile_cells: number; tiles_x: number; tiles_y: number; tiles: TileRef[] }
export interface Manifest {
  tool: string;
  input_hash: string;
  frame: [number, number, number, number];
  height: { max_height_cells: number; sea_level: number };
  settings: { water_step: number };
  materials: Record<string, string>;
  zones: { file: string; px_per_cell: number; channels: string[]; lush_areas?: number[][]; sha256?: string };
  regions?: {
    file: string; ids: string; px_per_cell: number; field_cells: number; dash_cells: number;
    list: { id: string; kind: string; conf: string; rank: string; layer: string; parent: string | null; alias?: string }[];
    sha256?: [string, string];
  } | null;
  lakes: Record<string, number>;
  rivers: Record<string, number[]>;
  levels: LevelInfo[];
  roads?: {
    grid: string; segs: string; bucket_cells: number; grid_size: [number, number]; segments: number; most: number;
    kinds: string[]; list: { id: string; kind: string; canon: string; course: string }[];
    sha256?: [string, string];
  } | null;
  towns?: { file: string; count: number; sha256: string } | null;
  labels?: { file: string; sha256?: string } | null;
  streams?: {
    grid: string; segs: string; bucket_cells: number; origin: [number, number]; grid_size: [number, number]; segments: number; most: number;
    list: { id: string; width: number; taper: number; length: number; into: string | null; pts: [number, number][] }[];
    sha256?: [string, string];
  } | null;
}

/** Material ids of the info tiles (manifest `materials`). */
export const MAT = { deepSea: 0, shallowSea: 1, beach: 2, grass: 3, forest: 4, rock: 5, snow: 6, sand: 7, marsh: 8, lake: 9, river: 10, cliff: 11, rockyGround: 12 } as const;

export interface RawTile { level: number; x: number; y: number; h: Uint16Array; info: Uint8Array; ic: number }

/** The look zones (manifest `zones`): RGBA weights, sample k at x = k / pxPerCell cells. */
export interface Zones { data: Uint8Array; width: number; height: number; pxPerCell: number }

export interface Regions {
  lines: Uint8Array; ids: Uint8Array; width: number; height: number; pxPerCell: number; fieldCells: number; dashCells: number;
  list: NonNullable<Manifest['regions']>['list'];
}

export interface Roads {
  segs: Float32Array; grid: Float32Array; gridW: number; gridH: number; bucketCells: number; most: number;
  list: NonNullable<Manifest['roads']>['list'];
}

export interface Streams {
  segs: Float32Array; grid: Float32Array; gridW: number; gridH: number; bucketCells: number; origin: [number, number]; most: number;
  list: NonNullable<Manifest['streams']>['list'];
}

export interface TileData {
  level: number; x: number; y: number;
  x0: number; y0: number; size: number;   // cells
  heights: Float32Array;                   // N * N, cells
  mat: Uint8Array;
  surface: Uint8Array;                     // N * N * 4
  cover: Uint8Array;                       // N * N * 4
  extra: Uint8Array;                       // N * N * 4
  minH: number; maxH: number; hasSea: boolean;
}

export class TileStore {
  manifest!: Manifest;
  maxH = 0.6;        // cells at 65535
  seaLevel = 0.03;   // cells
  waterStepCells = 0;
  zones!: Zones;
  regions: Regions | null = null;
  roads: Roads | null = null;
  streams: Streams | null = null;
  towns: TownInfo[] = [];
  roll: RollSite[] = [];
  private raw = new Map<string, Promise<RawTile | null>>();
  private rawNow = new Map<string, RawTile | null>();

  remote: Loader | null = null;

  limit = 0;
  private prepared = new Map<string, Promise<TileData | null>>();
  private known = new Set<string>();

  constructor(private base: string, private lightSmoothCells = 0) {}

  async init(): Promise<this> {
    this.manifest = await (await fetchOk(this.base + 'manifest.json', 3, { cache: 'no-cache' })).json();
    this.maxH = this.manifest.height.max_height_cells;
    this.seaLevel = this.manifest.height.sea_level * this.maxH;
    this.waterStepCells = this.manifest.settings.water_step * this.maxH;
    const z = this.manifest.zones, png = await decodePng(await (await fetchOk(this.base + ver(z.file, z.sha256))).arrayBuffer());
    if (png.depth !== 8 || png.channels !== 4) throw new Error(`unexpected zones format ${z.file}`);
    this.zones = { data: png.data as Uint8Array, width: png.width, height: png.height, pxPerCell: z.px_per_cell };
    const r = this.manifest.regions;
    if (r) {
      const [lines, ids] = await Promise.all(
        ([[r.file, r.sha256?.[0]], [r.ids, r.sha256?.[1]]] as const).map(async ([f, s]) =>
          decodePng(await (await fetchOk(this.base + ver(f, s))).arrayBuffer())),
      );
      if (lines.depth !== 8 || lines.channels !== 4 || ids.depth !== 8 || ids.channels !== 2) throw new Error('unexpected regions format');
      this.regions = {
        lines: lines.data as Uint8Array, ids: ids.data as Uint8Array, width: lines.width, height: lines.height,
        pxPerCell: r.px_per_cell, fieldCells: r.field_cells, dashCells: r.dash_cells, list: r.list,
      };
    }
    const rd = this.manifest.roads;
    if (rd) {
      const loadRd = async (init?: RequestInit) => Promise.all(
        ([[rd.grid, rd.sha256?.[0]], [rd.segs, rd.sha256?.[1]]] as const).map(async ([f, s]) =>
          new Float32Array(await (await fetchOk(this.base + ver(f, s), 3, init)).arrayBuffer())),
      );
      let [grid, segs] = await loadRd();
      if (grid.length !== rd.grid_size[0] * rd.grid_size[1] * 2 || segs.length !== rd.segments * 8) {
        [grid, segs] = await loadRd({ cache: 'reload' });
      }
      if (grid.length !== rd.grid_size[0] * rd.grid_size[1] * 2 || segs.length !== rd.segments * 8) throw new Error('unexpected roads format');
      this.roads = { segs, grid, gridW: rd.grid_size[0], gridH: rd.grid_size[1], bucketCells: rd.bucket_cells, most: rd.most, list: rd.list };
    }
    const sm = this.manifest.streams;
    if (sm) {
      const loadSm = async (init?: RequestInit) => Promise.all(
        ([[sm.grid, sm.sha256?.[0]], [sm.segs, sm.sha256?.[1]]] as const).map(async ([f, s]) =>
          new Float32Array(await (await fetchOk(this.base + ver(f, s), 3, init)).arrayBuffer())),
      );
      let [grid, segs] = await loadSm();
      if (grid.length !== sm.grid_size[0] * sm.grid_size[1] * 2 || segs.length !== sm.segments * 8) {
        [grid, segs] = await loadSm({ cache: 'reload' });
      }
      if (grid.length !== sm.grid_size[0] * sm.grid_size[1] * 2 || segs.length !== sm.segments * 8) throw new Error('unexpected streams format');
      this.streams = { segs, grid, gridW: sm.grid_size[0], gridH: sm.grid_size[1], bucketCells: sm.bucket_cells, origin: sm.origin, most: sm.most, list: sm.list };
    }
    const tw = this.manifest.towns;
    if (tw) this.towns = (await (await fetchOk(this.base + ver(tw.file, tw.sha256))).json()).towns;
    this.roll = rollSites(this.towns, STYLE.towns.unitCells);
    for (const lv of this.manifest.levels) for (const t of lv.tiles) this.known.add(`${lv.level}/${t.x}/${t.y}`);
    return this;
  }

  get top(): number { return this.manifest.levels.length - 1; }
  level(n: number): LevelInfo { return this.manifest.levels[n]; }
  has(level: number, x: number, y: number): boolean { return this.known.has(`${level}/${x}/${y}`); }

  /** The decoded PNGs of one tile, or null where the bake has no tile. */
  raw_(level: number, x: number, y: number): Promise<RawTile | null> {
    const key = `${level}/${x}/${y}`;
    let p = this.raw.get(key);
    if (!p) {
      p = this.has(level, x, y) ? this.load(level, x, y) : Promise.resolve(null);
      this.raw.set(key, p);
      p.then(t => { if (this.raw.get(key) === p) this.rawNow.set(key, t); }, () => { if (this.raw.get(key) === p) this.raw.delete(key); });
      this.trim(this.raw, this.rawNow);
    } else if (this.limit) { this.raw.delete(key); this.raw.set(key, p); }   // lately used
    return p;
  }

  private trim<T>(map: Map<string, T>, also?: Map<string, unknown>) {
    if (!this.limit) return;
    for (const key of map.keys()) {
      if (map.size <= this.limit) break;
      map.delete(key);
      also?.delete(key);
    }
  }

  private async load(level: number, x: number, y: number): Promise<RawTile> {
    if (this.remote?.alive) {
      const r = await this.remote.raw(level, x, y).catch(() => undefined);
      if (r) return r;
    }
    const ref = this.level(level).tiles.find(t => t.x === x && t.y === y)!;
    const [hb, ib] = await Promise.all(
      ([[ref.h, ref.sha256?.[0]], [ref.i, ref.sha256?.[1]]] as const).map(async ([f, s]) => {
        const r = await fetchOk(this.base + ver(f, s));
        if (!r.ok) throw new Error(`missing tile ${f}`);
        return decodePng(await r.arrayBuffer());
      }),
    );
    if (hb.depth !== 16 || hb.channels !== 1 || ib.depth !== 8 || ib.channels !== 4) throw new Error(`unexpected tile format ${ref.h}`);
    return { level, x, y, h: hb.data as Uint16Array, info: ib.data as Uint8Array, ic: ib.channels };
  }

  /** A tile with its normals, curvature and cover, computed across tile edges from the neighbours. */
  tile(level: number, x: number, y: number): Promise<TileData | null> {
    const key = `${level}/${x}/${y}`;
    let p = this.prepared.get(key);
    if (!p) {
      p = this.prepare(level, x, y);
      this.prepared.set(key, p);
      p.catch(() => { if (this.prepared.get(key) === p) this.prepared.delete(key); });
      this.trim(this.prepared);
    } else if (this.limit) { this.prepared.delete(key); this.prepared.set(key, p); }   // lately used
    return p;
  }

  private async prepare(level: number, x: number, y: number): Promise<TileData | null> {

    // (heightAt); if the worker has failed, here as before
    if (this.remote?.alive) {
      const r = await this.remote.tile(level, x, y).catch(() => undefined);
      if (r) {
        const key = `${level}/${x}/${y}`;
        if (r.raw && !this.raw.has(key)) { this.raw.set(key, Promise.resolve(r.raw)); this.rawNow.set(key, r.raw); }
        return r.data;
      }
    }
    const me = await this.raw_(level, x, y);
    if (!me) return null;
    const nb: (RawTile | null)[] = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) nb.push(await this.raw_(level, x + dx, y + dy));
    const lv = this.level(level), size = lv.tile_cells, step = size / TILE, k = this.maxH / 65535;
    // padded grid (N + 2 pad)^2: our samples plus a ring from the neighbours (edge copied where there is none)
    const pad = 8, P = N + 2 * pad, hp = new Float32Array(P * P), mp = new Uint8Array(P * P);
    for (let j = -pad; j < N + pad; j++) {
      for (let i = -pad; i < N + pad; i++) {
        let tx = 1, ty = 1, si = i, sj = j;
        if (i < 0) { tx = 0; si = TILE + i; } else if (i > TILE) { tx = 2; si = i - TILE; }
        if (j < 0) { ty = 0; sj = TILE + j; } else if (j > TILE) { ty = 2; sj = j - TILE; }
        let t = nb[ty * 3 + tx];
        if (!t) { t = me; si = Math.min(Math.max(i, 0), TILE); sj = Math.min(Math.max(j, 0), TILE); }
        const o = (j + pad) * P + (i + pad), s = sj * N + si;
        hp[o] = t.h[s] * k;
        mp[o] = t.info[s * t.ic];
      }
    }
    const hs = this.smooth(hp, P, Math.min((pad - 1) / 2.5, this.lightSmoothCells * lv.px_per_cell));
    const heights = new Float32Array(N * N), surface = new Uint8Array(N * N * 4), cover = new Uint8Array(N * N * 4);
    const extra = new Uint8Array(N * N * 4), mat = new Uint8Array(N * N);
    let minH = Infinity, maxH = -Infinity;
    const enc = (v: number) => Math.max(0, Math.min(255, Math.round(v * 127.5 + 127.5)));
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const o = (j + pad) * P + (i + pad), s = j * N + i, h = hp[o];
        heights[s] = h;
        mat[s] = me.info[s * me.ic];
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
        const dx = (hp[o + 1] - hp[o - 1]) / (2 * step), dz = (hp[o + P] - hp[o - P]) / (2 * step);
        const inv = 1 / Math.hypot(dx, 1, dz);
        // curvature: minus the Laplacian, scaled so a sharp crest at 64 samples per cell nears 255
        const lap = (hp[o + 1] + hp[o - 1] + hp[o + P] + hp[o - P] - 4 * h) / (step * step);
        surface[s * 4] = enc(-dx * inv);
        surface[s * 4 + 1] = enc(-dz * inv);
        surface[s * 4 + 2] = enc(Math.max(-1, Math.min(1, -lap * 0.02)));
        surface[s * 4 + 3] = me.info[s * me.ic + 1];
        let f = 0, r = 0, sa = 0, w = 0, mr = 0;
        for (let b = -1; b <= 1; b++) {
          for (let a = -1; a <= 1; a++) {
            const m = mp[o + b * P + a];
            if (m === MAT.forest) f++;
            else if (m === MAT.rock || m === MAT.cliff || m === MAT.rockyGround) { r++; if (m === MAT.rock) mr++; }
            else if (m === MAT.sand || m === MAT.beach) sa++;
            else if (m === MAT.lake || m === MAT.river || m === MAT.marsh) w++;
          }
        }
        cover[s * 4] = Math.round((f / 9) * 255);
        cover[s * 4 + 1] = Math.round((r / 9) * 255);
        cover[s * 4 + 2] = Math.round((sa / 9) * 255);
        cover[s * 4 + 3] = Math.round((w / 9) * 255);
        const sx = (hs[o + 1] - hs[o - 1]) / (2 * step), sz = (hs[o + P] - hs[o - P]) / (2 * step);
        const sinv = 1 / Math.hypot(sx, 1, sz);

        // it the highland (taken as full where there is mountain rock), half the mountain rock; the shader and the trees
        // unpack it (terrain.ts highland, mtnRock)
        const mrf = mr / 9, hl = me.info[s * me.ic + 2] / 255;
        extra[s * 4] = Math.round((0.5 * Math.max(hl, mrf) + 0.5 * mrf) * 255);
        extra[s * 4 + 1] = enc(-sx * sinv);
        extra[s * 4 + 2] = enc(-sz * sinv);
        extra[s * 4 + 3] = me.info[s * me.ic + 3];
      }
    }
    return {
      level, x, y, x0: x * size, y0: y * size, size, heights, mat, surface, cover, extra,
      minH, maxH, hasSea: minH < this.seaLevel,
    };
  }

  /** A gaussian blur of a P x P grid with sigma in samples (a copy below 0.3 samples). Edges within the kernel
   *  radius stay unblurred; callers keep a padding ring wider than that. */
  private smooth(src: Float32Array, P: number, sigma: number): Float32Array {
    if (sigma < 0.3) return src;
    const R = Math.ceil(sigma * 2.5), w: number[] = [];
    for (let k = -R; k <= R; k++) w.push(Math.exp(-(k * k) / (2 * sigma * sigma)));
    const sum = w.reduce((a, b) => a + b, 0);
    for (let k = 0; k < w.length; k++) w[k] /= sum;
    const tmp = Float32Array.from(src), out = Float32Array.from(src);
    for (let j = 0; j < P; j++) for (let i = R; i < P - R; i++) {
      let v = 0;
      for (let k = -R; k <= R; k++) v += w[k + R] * src[j * P + i + k];
      tmp[j * P + i] = v;
    }
    for (let j = R; j < P - R; j++) for (let i = 0; i < P; i++) {
      let v = 0;
      for (let k = -R; k <= R; k++) v += w[k + R] * tmp[(j + k) * P + i];
      out[j * P + i] = v;
    }
    return out;
  }

  /** Height in cells at a point, from that level's tile (decoded first if it is not yet; 0 where the bake has none). */
  async heightAt(cx: number, cy: number, level = 0): Promise<number> {
    const lv = this.level(level), size = lv.tile_cells;
    const tx = Math.floor(cx / size), ty = Math.floor(cy / size);
    const t = await this.raw_(level, tx, ty);
    return t ? this.sampleH(t, size, tx, ty, cx, cy) : 0;
  }

  heightNow(cx: number, cy: number, level = 0): number | null {
    for (let l = level; l <= this.top; l++) {
      const size = this.level(l).tile_cells, tx = Math.floor(cx / size), ty = Math.floor(cy / size), key = `${l}/${tx}/${ty}`;
      if (l === level && !this.raw.has(key)) void this.raw_(l, tx, ty);
      if (!this.rawNow.has(key)) continue;
      const t = this.rawNow.get(key);
      return t ? this.sampleH(t, size, tx, ty, cx, cy) : 0;
    }
    return null;
  }

  meshHeightNow(cx: number, cy: number, stride: number): number | null {
    const size = this.level(0).tile_cells, key = `0/${Math.floor(cx / size)}/${Math.floor(cy / size)}`;
    return this.rawNow.get(key) ? this.meshH(this.rawNow.get(key)!, cx, cy, stride) : null;
  }

  private sampleH(t: RawTile, size: number, tx: number, ty: number, cx: number, cy: number): number {
    const fx = ((cx - tx * size) / size) * TILE, fy = ((cy - ty * size) / size) * TILE;
    const i = Math.min(TILE - 1, Math.floor(fx)), j = Math.min(TILE - 1, Math.floor(fy)), u = fx - i, v = fy - j;
    const at = (a: number, b: number) => t.h[b * N + a] * (this.maxH / 65535);
    return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v + rollAt(this.roll, cx, cy);
  }

  async meshHeightAt(cx: number, cy: number, stride: number): Promise<number> {
    const size = this.level(0).tile_cells;
    const t = await this.raw_(0, Math.floor(cx / size), Math.floor(cy / size));
    return t ? this.meshH(t, cx, cy, stride) : 0;
  }

  private meshH(t: RawTile, cx: number, cy: number, stride: number): number {
    const size = this.level(0).tile_cells, tx = Math.floor(cx / size), ty = Math.floor(cy / size);
    const n = TILE / stride, fx = ((cx - tx * size) / size) * n, fz = ((cy - ty * size) / size) * n;
    const i = Math.min(n - 1, Math.max(0, Math.floor(fx))), j = Math.min(n - 1, Math.max(0, Math.floor(fz))), u = fx - i, v = fz - j;
    const h = (a: number, b: number) => t.h[b * stride * N + a * stride] * (this.maxH / 65535);
    const ha = h(i, j), hb = h(i + 1, j), hc = h(i, j + 1), hd = h(i + 1, j + 1);
    return (u + v <= 1 ? ha + (hb - ha) * u + (hc - ha) * v : hd + (hc - hd) * (1 - u) + (hb - hd) * (1 - v)) + rollAt(this.roll, cx, cy);
  }
}
