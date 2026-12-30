import * as THREE from 'three';
import { HEADER, NOISE, COLOR, HAZE, GRADE } from './glsl.ts';
import { SUNLIGHT, type Shared, type TownUniforms } from './terrain.ts';
import { Ground, wallRing, type TownShape, type Paint } from './towns.ts';
import { STYLE } from './style.ts';
import type { TileStore } from './tiles.ts';
import { fbm, vnoise, ivnoise, ihash12 } from './noise.ts';

/** terrain.ts HEDGE_TREE_SP, HEDGE_TREE_R: trees along a hedge, their spacing and radius in field grid steps. */
const SP = 0.15, HR = 0.075;
const FARM_STRIP = 0.01;

const SHADE_PX = 2048;

/** What the hedge trees need of a town, as the terrain's town uniforms hold it (towns.ts update). */
export interface HedgeTown {
  id: string;
  cx: number; cz: number;   // townA xy: where it stands as drawn
  radius: number;           // townA z
  aw: number;               // townA w: its farmland's reach
  shape: TownShape;
  paint: Paint;             // townD
  code: number;             // townB x
  lanes: number[];          // its lanes once built (world cells: x0, z0, x1, z1)
}

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// --- The port of the land shader's fields (terrain.ts TOWNS), on the integer hashes --------------------------------

/** terrain.ts fh: a choice for a whole-number cell k of a town (seed a whole number), salt which choice. */
function fh(kx: number, ky: number, seed: number, salt: number): number {
  const si = Math.trunc(seed);
  return ihash12((Math.trunc(kx) + si * 7 + salt * 7919) | 0, (Math.trunc(ky) + salt * 104729 - si * 13) | 0);
}
function ifbm(x: number, y: number): number {
  let s = 0, a = 0.5;
  for (let i = 0; i < 4; i++) { s += a * ivnoise(x, y); x = x * 2.03 + 17.1; y = y * 2.03 + 3.7; a *= 0.5; }
  return s / 0.9375;
}

function farmReach(rx: number, ry: number, aw: number, seed: number): number {
  const rim = aw * (1 + 0.9 * (ifbm(rx / aw * 1.7 + seed * 3.1, ry / aw * 1.7 + seed * 3.1) - 0.5));
  return Math.hypot(rx * 0.86, ry * 1.08) / rim;
}
/** terrain.ts fieldBend (bendNoise is ivnoise). */
function bend(qx: number, qy: number, seed: number): [number, number] {
  return [(ivnoise(qx * 0.31 + seed, qy * 0.31 + seed) - 0.5) * 0.6, (ivnoise(qx * 0.31 + seed + 7.3, qy * 0.31 + seed + 7.3) - 0.5) * 0.6];
}

interface Parcel { kx: number; ky: number; sx: number; sy: number; u: number; v: number }

export class HedgeLayer {
  group = new THREE.Group();
  shadowGroup = new THREE.Group();
  on = false;
  shown = 0;
  private towns = new Map<string, Promise<THREE.Mesh[] | null>>();
  private ready = new Map<string, THREE.Mesh[]>();
  private roadsShown: [boolean, boolean] = [false, false];
  private gen = 0;
  private coreMat: THREE.RawShaderMaterial;
  private rimMat: THREE.RawShaderMaterial;
  private depthMat: THREE.RawShaderMaterial;
  private quad: THREE.BufferGeometry;
  private u = { pxPerRadH: { value: 2000 } };
  // (the crowns' soft shadows) painted top-down into one texture of two square slots, one town each, as the land

  // sun changes
  private shadeMat: THREE.RawShaderMaterial;
  private shadePx: number;
  private shadeTarget: THREE.WebGLRenderTarget;
  private shadeScene = new THREE.Scene();
  private shadeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1000);
  private slots: { id: string; key: string }[] = [{ id: '', key: '' }, { id: '', key: '' }];
  private foot = new Map<string, THREE.Mesh>();
  private boxes = new Map<string, [number, number, number]>();

  constructor(private store: TileStore, private shared: Shared & TownUniforms, terrainUniforms: Record<string, THREE.IUniform>,
              private list: () => { town: HedgeTown; all: HedgeTown[]; built: Promise<void> | null }[], private opts: { stride: number; shadePx?: number }) {
    this.shadePx = opts.shadePx ?? SHADE_PX;
    this.shadeTarget = new THREE.WebGLRenderTarget(2 * this.shadePx, this.shadePx, { format: THREE.RedFormat, type: THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
    const s = STYLE, pick = (k: string) => terrainUniforms[k];
    const uniforms = {
      ...shared, ...this.u,
      hedgeR: { value: HR * s.towns.fields.cells }, hedgePass: { value: 0 },
      celT: { value: s.cel.threshold }, celS: { value: s.cel.softness }, celMid: { value: s.cel.mid }, celMidMix: { value: s.cel.midMix },
      forestLit: pick('forestLit'), forestShade: pick('forestShade'),
    };
    this.coreMat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: HEDGE_VERT, fragmentShader: HEDGE_FRAG, uniforms: { ...uniforms, hedgePass: { value: 0 } }, side: THREE.DoubleSide });
    this.rimMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: HEDGE_VERT, fragmentShader: HEDGE_FRAG, uniforms: { ...uniforms, hedgePass: { value: 1 } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendEquationAlpha: THREE.AddEquation, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    this.depthMat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: HEDGE_VERT, fragmentShader: HEDGE_DEPTH_FRAG, uniforms: { ...uniforms, hedgePass: { value: 2 } }, side: THREE.DoubleSide });   // the quad's corners turn either way round as it faces the eye: both sides drawn

    this.shadeMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: SHADE_VERT, fragmentShader: SHADE_FRAG, uniforms: { sunDir: shared.sunDir, hedgeR: uniforms.hedgeR },
      side: THREE.DoubleSide, depthTest: false, depthWrite: false, blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcColorFactor,
    });
    this.shadeCam.up.set(0, 0, -1);   // looking down, north up: the texture's x east, its rows from south to north
    shared.tHedgeShade.value = this.shadeTarget.texture;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.quad = g;
  }

  setOn(on: boolean) { this.on = on; }

  /** Which road layers show: the hedge trees keep off the roads drawn (terrain.ts hedgeBall: roadNear). */
  setRoads(canon: boolean, filler: boolean) {
    if (canon === this.roadsShown[0] && filler === this.roadsShown[1]) return;
    this.roadsShown = [canon, filler];
    this.gen++;
    for (const ms of this.ready.values()) this.drop(ms);
    this.towns.clear();
    this.ready.clear();
  }

  get anyShown(): boolean { return this.on && this.shown > 0; }

  warmMeshes(): { main: THREE.Mesh[]; near: THREE.Mesh[] } {
    const g = new THREE.InstancedBufferGeometry();
    g.index = this.quad.index;
    g.setAttribute('position', this.quad.getAttribute('position'));
    for (const name of ['iA', 'iB', 'iC']) g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(4), 4));
    g.instanceCount = 1;
    const core = new THREE.Mesh(g, this.coreMat), rim = new THREE.Mesh(g, this.rimMat);
    rim.renderOrder = 2;
    this.warmFoot = new THREE.Mesh(g, this.shadeMat);
    this.warmFoot.frustumCulled = false;
    return { main: [core, rim], near: [] };
  }
  private warmFoot: THREE.Mesh | null = null;
  /** The warm-up's foot drawn into the shadow texture as renderShade draws one (nothing cleared: it has no area). */
  warmShade(renderer: THREE.WebGLRenderer) {
    if (!this.warmFoot) return;
    const prev = renderer.getRenderTarget(), T = this.shadeTarget, sp = this.shadePx;
    T.viewport.set(0, 0, sp, sp);
    T.scissor.set(0, 0, sp, sp);
    T.scissorTest = true;
    this.shadeScene.add(this.warmFoot);
    renderer.setRenderTarget(T);
    renderer.render(this.shadeScene, this.shadeCam);
    this.shadeScene.remove(this.warmFoot);
    renderer.setRenderTarget(prev);
    this.warmFoot = null;
  }

  /** Build (once) and show the hedge trees of the towns near the camera. pxPerRad: video pixels a radian, ss the
   *  supersampling (the land's pxPerRadT is pxPerRad * min(ss, 2): the crowns fade by the same measure). */

  async update(cam: THREE.Vector3, pxPerRad: number, ss: number, wait = true) {
    const pr = pxPerRad * Math.min(ss, 2);
    this.u.pxPerRadH.value = pr;
    const hr = HR * STYLE.towns.fields.cells;
    // a crown is gone under about 1.7 sample pixels of radius (terrain.ts tkc: camD / (pr hr) over 0.6)
    const far = 0.6 * hr * pr;
    const want = new Set<string>(), pending: Promise<unknown>[] = [];
    if (this.on) {
      for (const e of this.list()) {
        const t = e.town, d = Math.hypot(cam.x - t.cx, cam.z - t.cz) - t.aw * 1.6;
        if (d > far) continue;
        want.add(t.id);
        if (!this.towns.has(t.id) && e.built) {
          const gen = this.gen, p = e.built.then(() => this.build(t, e.all));
          this.towns.set(t.id, p);
          this.inFlight++;
          void p.finally(() => { this.inFlight--; this.onLoaded?.(); });
          p.then(ms => {
            if (!ms) return;
            if (gen !== this.gen) { this.drop(ms); return; }
            for (const m of ms) m.visible = false;   // shown by the next update
            this.ready.set(t.id, ms);
          });
        }
        // a frame that waits for the town waits for its hedge trees (towns.ts update): never drawn half done
        const p = this.towns.get(t.id);
        if (p && wait) pending.push(p);
      }
    }
    await Promise.all(pending);
    this.shown = 0;
    for (const [id, ms] of this.ready) {
      const v = want.has(id);
      for (const m of ms) m.visible = v;
      if (v) this.shown += (ms[0].geometry as THREE.InstancedBufferGeometry).instanceCount;
    }
  }

  onLoaded: (() => void) | null = null;
  private inFlight = 0;

  get loading(): boolean { return this.inFlight > 0; }

  private drop(ms: THREE.Mesh[]) {
    for (const m of ms) this.group.remove(m);
    ms[0]?.geometry.dispose();
    for (const [id, f] of this.foot) if (f.geometry === ms[0]?.geometry) { this.foot.delete(id); this.boxes.delete(id); }
    for (const sl of this.slots) sl.key = '';
  }

  /** Paint the crowns' shadows of the (at most two) nearest towns shown into their slots, where the town or the sun
   *  changed since, and hand the land shader their boxes (terrain.ts hedgeShade). Before the frame's draw. */
  renderShade(renderer: THREE.WebGLRenderer, cam: THREE.Vector3) {
    const box = this.shared.hedgeShadeBox.value as THREE.Vector4[];
    const near = [...this.ready.keys()].filter(id => this.ready.get(id)![0].visible && this.boxes.has(id))
      .map(id => { const b = this.boxes.get(id)!; return { id, d: Math.hypot(cam.x - b[0] - b[2] / 2, cam.z - b[1] - b[2] / 2) }; })
      .sort((a, b) => a.d - b.d).slice(0, 2).map(e => e.id);
    const sun = this.shared.sunDir.value as THREE.Vector3, sk = `${sun.x.toFixed(4)},${sun.y.toFixed(4)},${sun.z.toFixed(4)}`;
    // keep a town in the slot it has
    const order: (string | undefined)[] = [undefined, undefined];
    for (const id of near) { const k = this.slots.findIndex(sl => sl.id === id); if (k >= 0) order[k] = id; }
    for (const id of near) if (!order.includes(id)) { const k = order.findIndex(o => o === undefined); order[k] = id; }
    const prevTarget = renderer.getRenderTarget(), prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha();
    for (let k = 0; k < 2; k++) {
      const id = order[k];
      if (!id) { box[k].set(0, 0, 0, 0); this.slots[k] = { id: '', key: '' }; continue; }
      const b = this.boxes.get(id)!, key = `${id}|${sk}`;
      box[k].set(b[0], b[1], 1 / b[2], 1);
      if (this.slots[k].key === key) continue;
      this.slots[k] = { id, key };
      const c = this.shadeCam, h = b[2] / 2, f = this.foot.get(id)!;
      c.left = -h; c.right = h; c.top = h; c.bottom = -h;
      c.position.set(b[0] + h, 500, b[1] + h);
      c.lookAt(b[0] + h, 0, b[1] + h);
      c.updateProjectionMatrix();
      c.updateMatrixWorld();
      this.shadeScene.add(f);
      const T = this.shadeTarget;
      T.viewport.set(k * this.shadePx, 0, this.shadePx, this.shadePx);
      T.scissor.set(k * this.shadePx, 0, this.shadePx, this.shadePx);
      T.scissorTest = true;
      renderer.setRenderTarget(T);
      renderer.setClearColor(0x000000, 1);
      renderer.clear(true, false, false);
      renderer.render(this.shadeScene, c);
      this.shadeScene.remove(f);
    }
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClear, prevAlpha);
  }

  /** Every hedge tree of a town: the land shader's hedgeBall loop run over the whole farmland, each tree tested once. */
  private async build(t: HedgeTown, all: HedgeTown[]): Promise<THREE.Mesh[] | null> {
    const p = t.paint;
    if (!(p.fields > 0.5) || (p.fields > 4.5 && p.fields < 5.5) || t.code > 1.5) return null;
    const F = STYLE.towns.fields.cells, unit = STYLE.towns.unitCells, seed = t.shape.seed;
    const an = t.shape.fieldAngle, cs = Math.cos(an), sn = Math.sin(an), aw = t.aw;
    const walled = p.ring > 0.5, inner = p.ground > -0.5;
    const reach = aw * 1.6;
    const ground = new Ground(this.store, this.opts.stride);
    await ground.load(t.cx - reach - 0.01, t.cz - reach - 0.01, t.cx + reach + 0.01, t.cz + reach + 0.01);
    const roads = this.roadSegs(t.cx - reach, t.cz - reach, t.cx + reach, t.cz + reach);
    const streams = this.streamSegs(t.cx - reach, t.cz - reach, t.cx + reach, t.cz + reach);
    const lanes: number[] = [];
    for (const o of all) if (Math.hypot(o.cx - t.cx, o.cz - t.cz) < reach + o.aw * 1.6) lanes.push(...o.lanes);
    const laneHalf = 1.6 * unit, roadSurf = STYLE.towns.roadSurfaceCells;
    const others = all.filter(o => o.paint.fields > 0.5 && o !== t);
    // the parcels' rules (terrain.ts farmClaimed, parcelAt, sideHash); gap: the strip of grass round the wall at the
    // angle of the point asked (townPaint's gap)
    const gapAt = (wx: number, wz: number) => {
      const wr = inner ? t.radius * wallRing(t.shape, Math.atan2(wz - t.cz, wx - t.cx)) : 0;
      return walled ? wr + 10 * unit : inner ? wr : 0;
    };
    const claimed = (wx: number, wz: number, jitter: number) => {
      for (const o of others) {
        const dx = t.cx - o.cx, dz = t.cz - o.cz, L = Math.hypot(dx, dz);
        if (L < 1e-6) continue;
        const s = ((wx - o.cx) ** 2 + (wz - o.cz) ** 2 - o.aw * o.aw - (wx - t.cx) ** 2 - (wz - t.cz) ** 2 + aw * aw) / (2 * L);
        if (s < FARM_STRIP * (0.5 + jitter)) return false;
      }
      return true;
    };
    const parcelAt = (qx: number, qy: number, gap: number): Parcel | null => {
      const bx = Math.floor(qx * 0.5), by = Math.floor(qy * 0.5), lx = qx - bx * 2, ly = qy - by * 2;
      const hm = fh(bx, by, seed, 1);
      const sx = hm < 0.35 ? 1 : hm < 0.6 ? 2 : hm < 0.82 ? 1 : 2, sy = hm < 0.35 ? 1 : hm < 0.6 ? 1 : 2;
      const ox = Math.floor(lx / sx) * sx, oy = Math.floor(ly / sy) * sy;
      const kx = bx * 2 + ox, ky = by * 2 + oy;
      const ctx = (kx + sx * 0.5) * F, cty = (ky + sy * 0.5) * F;
      const h3 = fh(kx, ky, seed, 2);
      if (!(farmReach(ctx, cty, aw, seed) < 1 + 0.12 * (h3 - 0.5))) return null;
      if (!(Math.hypot(ctx, cty) > gap + 0.5 * F * Math.max(sx, sy))) return null;
      if (!(fh(kx, ky, seed, 3) > 0.07)) return null;
      if (!claimed(t.cx + cs * ctx - sn * cty, t.cz + sn * ctx + cs * cty, 0.9 * (fh(kx, ky, seed, 4) - 0.5))) return null;
      return { kx, ky, sx, sy, u: (lx - ox) / sx, v: (ly - oy) / sy };
    };
    const sideHash = (qx: number, qy: number, c: Parcel) => {
      const ex = Math.min(c.u, 1 - c.u) * c.sx, ey = Math.min(c.v, 1 - c.v) * c.sy;
      return ex < ey ? fh(c.kx + (c.u < 0.5 ? 0 : c.sx), Math.floor(qy), seed, 5) : fh(Math.floor(qx), c.ky + (c.v < 0.5 ? 0 : c.sy), seed, 6);
    };
    const rows: number[] = [];
    const Q = Math.ceil(reach / F) + 2, hr = HR * F;
    for (let j = 0; j < 2; j++) {
      for (let L = -Q; L <= Q; L++) {
        for (let ti = Math.floor(-Q / SP); ti <= Math.ceil(Q / SP); ti++) {
          const th = fh(ti, L, seed, 7 + j);
          if (th <= 0.25) continue;                                          // a gap in the row
          const rr = HR * (0.8 + 0.4 * fh(ti, L, seed, 9 + j));
          const ca = (ti + 0.5 + (th - 0.6) * 0.4) * SP;
          const cqx = j === 0 ? L : ca, cqy = j === 0 ? ca : L;
          // its middle in the world: the grid point taken back through the bend (two steps, as hedgeBall)
          let ux = cqx, uy = cqy;
          for (let it = 0; it < 2; it++) { const b = bend(ux, uy, seed); ux = cqx - b[0]; uy = cqy - b[1]; }
          const rox = ux * F, roy = uy * F;
          if (Math.hypot(rox, roy) > reach) continue;
          const wx = t.cx + cs * rox - sn * roy, wz = t.cz + sn * rox + cs * roy;
          const gap = gapAt(wx, wz);
          if (Math.hypot(wx - t.cx, wz - t.cz) <= gap) continue;              // townPaint: d > gap
          // the tree stands where its own spot on the line has a hedge, on a parcel either side of it
          let on = false;
          for (let s2 = 0; s2 < 2; s2++) {
            const o = s2 === 0 ? 0.03 : -0.03, sqx = j === 0 ? L + o : ca, sqy = j === 0 ? ca : L + o;
            const c = parcelAt(sqx, sqy, gap);
            if (!c) continue;
            on = sideHash(sqx, sqy, c) >= 0.68;
            break;
          }
          if (!on) continue;
          const r = rr * F;
          // none on a road shown, on a lane, or in a stream
          let off = false;
          for (const s of roads) if (segDist(wx, wz, s[0], s[1], s[2], s[3]) < roadSurf + r) { off = true; break; }
          for (const s of streams) { if (off) break; if (segDist(wx, wz, s[0], s[1], s[2], s[3]) < s[4] + r) off = true; }
          for (let k = 0; !off && k + 3 < lanes.length; k += 4) if (segDist(wx, wz, lanes[k], lanes[k + 1], lanes[k + 2], lanes[k + 3]) < laneHalf + r) off = true;
          if (off) continue;
          // the land shows a crown only on open ground (terrain.ts: fo, no crown over rock, sand, water or forest)
          if (!this.open(ground, wx, wz, r)) continue;
          const gy = ground.at(wx, wz);
          const ex = ground.sample(wx, wz, 'extra');
          // the drawn ground's slope at its foot, a few metres either way (the rolling hills too): its shadow lies
          // on that plane, longer down a slope away from the sun (the land shader's ray met the ground as drawn)
          const e = 3 * unit, gxs = (ground.at(wx + e, wz) - ground.at(wx - e, wz)) / (2 * e), gzs = (ground.at(wx, wz + e) - ground.at(wx, wz - e)) / (2 * e);
          rows.push(wx - t.cx, gy + 1.25 * hr, wz - t.cz, r, fh(ti, L, seed, 21 + j), ex[1] * 2 - 1, ex[2] * 2 - 1, 0, gxs, gzs, 0, 0);
        }
      }
      await new Promise(res => setTimeout(res, 0));   // the map draws between the two directions
    }
    const n = rows.length / 12;
    if (!n) return null;
    const A = new Float32Array(n * 4), B = new Float32Array(n * 4), Cs = new Float32Array(n * 4);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < n; i++) {
      A.set(rows.slice(i * 12, i * 12 + 4), i * 4);
      B.set(rows.slice(i * 12 + 4, i * 12 + 8), i * 4);
      Cs.set(rows.slice(i * 12 + 8, i * 12 + 12), i * 4);
      lo = Math.min(lo, rows[i * 12 + 1]); hi = Math.max(hi, rows[i * 12 + 1]);
    }
    const g = new THREE.InstancedBufferGeometry();
    g.index = this.quad.index;
    g.setAttribute('position', this.quad.getAttribute('position'));
    g.setAttribute('iA', new THREE.InstancedBufferAttribute(A, 4));
    g.setAttribute('iB', new THREE.InstancedBufferAttribute(B, 4));
    g.setAttribute('iC', new THREE.InstancedBufferAttribute(Cs, 4));
    g.instanceCount = n;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, (lo + hi) / 2, 0), Math.hypot(reach, (hi - lo) / 2) + 0.002);
    const core = new THREE.Mesh(g, this.coreMat), rim = new THREE.Mesh(g, this.rimMat), foot = new THREE.Mesh(g, this.shadeMat);
    for (const m of [core, rim, foot]) m.position.set(t.cx, 0, t.cz);
    foot.frustumCulled = false;
    rim.renderOrder = 2;   // after the solid scene: the rims blend over it
    this.group.add(core, rim);
    this.foot.set(t.id, foot);
    this.boxes.set(t.id, [t.cx - reach - 0.004, t.cz - reach - 0.004, 2 * reach + 0.008]);
    return [core, rim];
  }

  /** terrain.ts: a crown shows only where the ground is open (the land's fo: (1 - rock)(1 - sand)(1 - water)(1 -
   *  forest)), as forest.ts treeAt reckons them, its sharp close-up edges; half or more of it open, and clear of sea
   *  and inland water around its crown footprint. */
  private open(g: Ground, x: number, z: number, r: number): boolean {
    const sea = this.store.seaLevel, wStep = this.store.waterStepCells, pad = r + 0.0003;
    const pts: [number, number][] = [[x, z], [x - pad, z], [x + pad, z], [x, z - pad], [x, z + pad]];
    for (const [px, pz] of pts) {
      if (g.at(px, pz) < sea + 0.00005) return false;
      if (g.sample(px, pz, 'surface')[3] * 255 < 128.5) return false;
      if ((g.sample(px, pz, 'extra')[3] * 255 - 128) * wStep > -0.00015) return false;
    }
    const co = g.sample(x, z, 'cover'), su = g.sample(x, z, 'surface');
    const ny = Math.sqrt(Math.max(0, 1 - (su[0] * 2 - 1) ** 2 - (su[1] * 2 - 1) ** 2));
    const n2 = fbm(x * 5.3 + 11, z * 5.3 + 11), n3 = vnoise(x * 23, z * 23);
    const rock = Math.min(1, Math.max(smooth(0.35, 0.65, co[1] + (n2 - 0.5) * 0.3), smooth(0.62, 0.42, ny)));
    const sand = smooth(0.3, 0.6, co[2] + (n3 - 0.5) * 0.2), water = smooth(0.4, 0.6, co[3]);
    let fw = co[0] + (n2 - 0.5) * 0.25;
    fw += (ivnoise(x * 300, z * 300) - 0.5) * 0.14 + (ivnoise(x * 900, z * 900) - 0.5) * 0.12 + (ivnoise(x * 2600, z * 2600) - 0.5) * 0.06;
    const forest = smooth(0.485, 0.515, fw);
    return (1 - rock) * (1 - sand) * (1 - water) * (1 - forest) >= 0.5;
  }

  /** The shown land roads near a box: [x0, z0, x1, z1] (terrain.ts roadNear: any land road shown). */
  private roadSegs(x0: number, z0: number, x1: number, z1: number): number[][] {
    const r = this.store.roads, out: number[][] = [];
    if (!r) return out;
    const b = r.bucketCells, seen = new Set<number>();
    for (let by = Math.floor(z0 / b); by <= Math.floor(z1 / b); by++) for (let bx = Math.floor(x0 / b); bx <= Math.floor(x1 / b); bx++) {
      if (bx < 0 || by < 0 || bx >= r.gridW || by >= r.gridH) continue;
      const start = r.grid[(by * r.gridW + bx) * 2], count = r.grid[(by * r.gridW + bx) * 2 + 1];
      for (let k = start; k < start + count; k++) {
        if (seen.has(k)) continue;
        seen.add(k);
        const it = r.list[r.segs[k * 8 + 5]];
        if (!it || it.kind === 'sea-route' || it.kind === 'teleport') continue;   // terrain.ts ROAD_KIND over 2.5: not a land road
        if (!(it.canon === 'CANON' ? this.roadsShown[0] : this.roadsShown[1])) continue;
        out.push([r.segs[k * 8], r.segs[k * 8 + 1], r.segs[k * 8 + 2], r.segs[k * 8 + 3]]);
      }
    }
    return out;
  }

  /** The stream segments near a box: [x0, z0, x1, z1, half clear width (cells)]. */
  private streamSegs(x0: number, z0: number, x1: number, z1: number): number[][] {
    const sm = this.store.streams, out: number[][] = [];
    if (!sm) return out;
    const b = sm.bucketCells, [ox, oz] = sm.origin, seen = new Set<number>();
    for (let by = Math.floor((z0 - oz) / b); by <= Math.floor((z1 - oz) / b); by++) for (let bx = Math.floor((x0 - ox) / b); bx <= Math.floor((x1 - ox) / b); bx++) {
      if (bx < 0 || by < 0 || bx >= sm.gridW || by >= sm.gridH) continue;
      const start = sm.grid[(by * sm.gridW + bx) * 2], count = sm.grid[(by * sm.gridW + bx) * 2 + 1];
      for (let k = start; k < start + count; k++) {
        if (seen.has(k)) continue;
        seen.add(k);
        const it = sm.list[sm.segs[k * 8 + 5]];
        if (!it) continue;
        out.push([sm.segs[k * 8], sm.segs[k * 8 + 1], sm.segs[k * 8 + 2], sm.segs[k * 8 + 3], Math.max(0.0006, it.width * 0.65)]);
      }
    }
    return out;
  }
}

function segDist(x: number, z: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  const h = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
  return Math.hypot(x - ax - dx * h, z - az - dz * h);
}

// --- The crowns' shaders -------------------------------------------------------------------------------------------

// per crown: iA (its middle: x, height, z from the town's middle, cells; its radius), iB (its own hash 0..1, the
// smoothed ground's normal x and z under it). hedgePass 0 the solid middle, 1 the soft rim, 2 its shadow (the quad
// faces the sun)
const HEDGE_VERT = /* glsl */ `${HEADER}
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
uniform vec3 cameraPos, sunDir;
uniform float pxPerRadH, hedgeR, hedgePass;
in vec3 position;
in vec4 iA, iB;
out vec3 vWorld;
out vec4 vCrown;   // its middle (world cells), its radius
out vec3 vInfo;    // its hash, the ground normal's x and z
out vec2 vQuad;
void main() {
  vec3 C = vec3(modelMatrix[3].x, 0.0, modelMatrix[3].z) + iA.xyz;
  float r = iA.w;
  vCrown = vec4(C, r);
  vInfo = iB.xyz;
  vQuad = position.xy;
  vec3 dir;
  float half1;
  if (hedgePass > 1.5) {
    dir = sunDir;
    half1 = r * 1.02;
  } else {
    vec3 toCam = cameraPos - C;
    float camD = length(toCam);
    dir = toCam / camD;
    // as terrain.ts hedgeBall: the rim at least 2 sample pixels wide, at most half the radius; the leafy outline
    // reaches 1.16 radii; a ray at a slant to the quad passes the middle nearer than the quad's point
    float sMax = min(0.5, max(0.04, 2.0 * camD / pxPerRadH / (0.8 * hedgeR)));
    float R = r * (1.0 + sMax) * 1.16;
    half1 = R / sqrt(max(1.0 - (R / camD) * (R / camD), 0.04));
    // a crown under about 1.7 sample pixels of radius is gone (terrain.ts tkc), and so is its quad
    if (1.0 - smoothstep(0.3, 0.6, camD / pxPerRadH / hedgeR) <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vWorld = C; return; }
  }
  vec3 rt = normalize(cross(dir, vec3(0.0, 1.0, 0.0)) + vec3(1e-5, 0.0, 0.0)), up = cross(rt, dir);
  vec3 w = C + (rt * position.x + up * position.y) * half1;
  vWorld = w;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;

const HEDGE_FRAG = /* glsl */ `${HEADER}
uniform mat4 viewMatrix;
uniform vec3 sunDir, sunColor, cameraPos;
uniform float sunTint, time, celT, celS, celMid, celMidMix, pxPerRadH, hedgeR, hedgePass;
uniform vec3 forestLit, forestShade;
in vec3 vWorld;
in vec4 vCrown;
in vec3 vInfo;
in vec2 vQuad;
${NOISE}
${COLOR}
${HAZE}
${GRADE}
${SUNLIGHT}
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outInfo;
void main() {
  vec3 C = vCrown.xyz;
  float r = vCrown.w;

  // crown's middle
  vec3 dir = normalize(cameraPos - vWorld);
  vec3 v = vWorld - C;
  vec3 pv = v - dot(v, dir) * dir;
  float dd = length(pv) / r;
  float dist = length(cameraPos - vWorld) + dot(v, dir);        // the camera to that nearest pass
  // (painted look) a leafy outline: the rim pushed in and out in clumps round the crown, fixed to the tree
  vec3 rt = normalize(cross(dir, vec3(0.0, 1.0, 0.0)) + vec3(1e-5)), up2 = cross(rt, dir);
  float an2 = atan(dot(pv, up2), dot(pv, rt)), tph = vInfo.x * 6.2831853;
  float bump = 0.06 * sin(4.0 * an2 + tph) + 0.045 * sin(7.0 * an2 + 2.1 * tph) + 0.03 * sin(11.0 * an2 + 3.7 * tph) + 0.02 * sin(17.0 * an2 + 5.3 * tph);
  float rpx = r * pxPerRadH / max(dist, 1e-6);
  bump *= smoothstep(3.0, 10.0, rpx);
  dd /= 1.0 + bump;
  float se = min(0.5, max(0.04, 2.0 * max(dist, 0.0) / pxPerRadH / r));
  float cov = rstep(1.0 + se, 1.0 - se, dd);
  float tkc = 1.0 - smoothstep(0.3, 0.6, max(dist, 0.0) / pxPerRadH / hedgeR);
  float a = cov * tkc;
  if (hedgePass < 0.5 ? a < 0.999 : (a >= 0.999 || a <= 0.002)) discard;
  vec3 nb = normalize(pv / r + dir * sqrt(max(1.0 - dd * dd, 0.0)));
  vec3 P = C + nb * r;                                         // the crown's surface there
  // its light: the shadow maps' at its surface, moved out towards the sun past its own crown (its own shadow in the
  // near map), and the clouds'
  vec3 ns = vec3(vInfo.y, sqrt(max(1.0 - dot(vInfo.yz, vInfo.yz), 0.0)), vInfo.z);
  float ndl = dot(ns, sunDir);
  float shadow = min(sunShadow(P + sunDir * r * 1.3, ndl), 1.0 - 0.75 * cloudShadow(P, sunDir));
  // terrain.ts: a hedge tree's crown in two cel tones, darker towards its rim
  float clump = (ivnoise(nb.xy * 3.2 + vInfo.x * 37.0) - 0.5) * 1.2 + (ivnoise(nb.zy * 7.0 + vInfo.x * 11.0) - 0.5) * 0.5;
  float tl = dot(nb, sunDir) * 1.3 + clump * 0.6 + nb.y * 0.25 - 0.1;
  float sh2 = mix(0.35, 1.0, shadow);
  float tw = 6.0 / (rpx * sqrt(max(1.0 - dd * dd, 0.05)));
  float cl2 = smoothstep(0.35 - max(0.05, tw), 0.35 + max(0.05, tw), tl) * sh2, hi = smoothstep(0.66 - max(0.04, tw), 0.66 + max(0.04, tw), tl) * shadow;
  vec3 tLit = forestLit * vec3(1.12, 1.10, 0.78), tMid = mix(forestShade, forestLit, 0.45), tSh = forestShade * vec3(0.62, 0.80, 1.05);
  vec3 tc = mix(tSh, tMid, smoothstep(0.1 - max(0.05, tw), 0.1 + max(0.05, tw), tl) * sh2);
  tc = mix(tc, tLit, cl2);
  tc = mix(tc, forestLit * vec3(1.42, 1.35, 0.80), hi * 0.75);
  tc *= mix(1.0, 0.62, rstep(0.0, -0.6, nb.y)) * mix(1.0, 0.85, smoothstep(0.85, 1.0, dd));
  // composed as the land composes its colour over the crown (terrain.ts: the ground's cel steps under it)
  float ndlN = ndl * 0.5 / clamp(sunDir.y, 0.2, 0.5);
  float lit = cel(ndlN, celT, celS) * shadow, full = cel(ndlN, celMid, celS * 0.8);
  vec3 tf = tc * mix(vec3(1.0), sunColor, sunTint);
  vec3 c = mix(tc, mix(mix(tf, tc, celMidMix), tf, full), lit);
  c = nearGrade(c, nearOf(dist / pxPerRadH));
  c = applyHaze(c, P, cameraPos);
  // no ink line round a crown (it was part of the land: line weight 0)
  outColor = vec4(toSRGB(c), hedgePass < 0.5 ? 1.0 : a);
  outInfo = vec4(normalize((viewMatrix * vec4(ns, 0.0)).xyz).xy * 0.5 + 0.5, 0.0, hedgePass < 0.5 ? 1.0 : a);
}`;

const HEDGE_DEPTH_FRAG = /* glsl */ `${HEADER}
in vec3 vWorld;
in vec4 vCrown;
in vec3 vInfo;
in vec2 vQuad;
out vec4 outColor;
void main() {
  if (dot(vQuad, vQuad) > 1.0) discard;
  outColor = vec4(1.0);
}`;

const SHADE_VERT = /* glsl */ `${HEADER}
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
uniform vec3 sunDir;
uniform float hedgeR;
in vec3 position;
in vec4 iA, iB, iC;
out vec3 vWorld;
out vec4 vCrown;
out float vHash;
out vec4 vPlane;
out float vFootZ;
void main() {
  vec3 C = vec3(modelMatrix[3].x, 0.0, modelMatrix[3].z) + iA.xyz;
  float r = iA.w, gy = C.y - 1.25 * hedgeR;

  float up = max(sunDir.y - dot(iC.xy, sunDir.xz), 0.08);
  vec2 run = sunDir.xz / up;                                   // plane cells along the sun's ray per cell it drops
  vec2 F = C.xz - run * (C.y - gy);
  vPlane = vec4(gy, iC.xy, C.x);
  vFootZ = C.z;
  float R = r * 1.3 * 1.16 * 1.05;                              // the soft rim (0.3) and the leafy outline (16%)
  vec2 ax = length(run) > 1e-4 ? normalize(run) : vec2(1.0, 0.0), ay = vec2(-ax.y, ax.x);
  vec2 q = F + ax * position.x * (R / up) + ay * position.y * R;
  vCrown = vec4(C, r);
  vHash = iB.x;
  vWorld = vec3(q.x, gy + dot(iC.xy, q - C.xz), q.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(q.x, gy, q.y, 1.0);
}`;

// terrain.ts hedgeBall on the sun's ray (soft 0.3, the leafy outline at its full size): the share of the ground point
// the crown shades
const SHADE_FRAG = /* glsl */ `${HEADER}
uniform vec3 sunDir;
in vec3 vWorld;
in vec4 vCrown;
in float vHash;
in vec4 vPlane;
in float vFootZ;
out vec4 outColor;
void main() {
  // the ground point here on the plane at the foot
  vec3 g = vec3(vWorld.x, vPlane.x + dot(vPlane.yz, vec2(vWorld.x - vPlane.w, vWorld.z - vFootZ)), vWorld.z);
  vec3 dir = sunDir, v = g - vCrown.xyz;
  if (dot(-v, dir) <= 0.0) discard;                             // the crown lies behind the ground point
  vec3 pv = v - dot(v, dir) * dir;
  float dd = length(pv) / vCrown.w;
  vec3 rt = normalize(cross(dir, vec3(0.0, 1.0, 0.0)) + vec3(1e-5)), up2 = cross(rt, dir);
  float an2 = atan(dot(pv, up2), dot(pv, rt)), tph = vHash * 6.2831853;
  float bump = 0.06 * sin(4.0 * an2 + tph) + 0.045 * sin(7.0 * an2 + 2.1 * tph) + 0.03 * sin(11.0 * an2 + 3.7 * tph) + 0.02 * sin(17.0 * an2 + 5.3 * tph);
  dd /= 1.0 + bump;
  outColor = vec4(rstep(1.3, 0.7, dd));
}`;
