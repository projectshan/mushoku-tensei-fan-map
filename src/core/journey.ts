import * as THREE from 'three';
import type { TileStore } from './tiles.ts';

export type Conf = 'CANON' | 'CALCULATED' | 'ESTIMATED';
export interface RouteLeg { id: string; conf: Conf; points: [number, number][]; road?: string; why?: string }
export interface RouteStop { id: string; at: [number, number]; r: number; leg: string; end?: boolean }
export interface RouteFile { id: string; about?: string; corridor: number; legs: RouteLeg[]; stops: RouteStop[] }

/** A point the per-frame track follows (main.ts track): a spot, a place (labels.json), a town's landmark
 *  (`buena-village/field-tree`, towns.json) or the head of the route line (`route: "head"`). */
export interface TrackPoint { id: string; at?: [number, number]; place?: string; landmark?: string; route?: 'head' }

const GRID = 64, PER_CELL = 8, REVEAL = 256;

export class Journey {
  route: RouteFile | null = null;
  /** The sea's level (cells; engine.ts sets it). */
  seaY = 0;

  ss = 1;
  /** The route's length (cells) and where each leg starts and ends along it, as fractions of the whole (0 to 1),
   *  for the editing side to key `drawn` on (loadShot's answer, main.ts). */
  total = 0;
  legs: { id: string; from: number; to: number; conf: Conf }[] = [];
  private segs: { a: [number, number]; b: [number, number]; s0: number; len: number; dotted: boolean }[] = [];
  private stops: { at: [number, number]; r: number; s: number }[] = [];
  private box = new THREE.Vector4();
  private segTex: THREE.DataTexture | null = null;
  private gridTex: THREE.DataTexture | null = null;
  private revealTex: THREE.DataTexture;
  private revealData = new Uint8Array(REVEAL * REVEAL).fill(255);
  private revealAt = -1;
  /** The post pass's uniforms (post.ts JOURNEY). */
  uniforms = {
    jOn: { value: 0 }, jFog: { value: 0 }, jLine: { value: 0 }, jDrawn: { value: 0 }, jTime: { value: 0 },
    jBox: { value: new THREE.Vector4() }, jSegs: { value: null as THREE.Texture | null }, jGrid: { value: null as THREE.Texture | null },
    jReveal: { value: null as THREE.Texture | null }, jRevealScale: { value: 1 }, jCount: { value: 0 }, jFogScale: { value: 1 },
    jSmall: { value: new THREE.Vector2() }, jHead: { value: new THREE.Vector3() }, jSea: { value: 0 }, jPx: { value: 4 }, jResY: { value: 1080 },
    jInk: { value: new THREE.Vector3() }, jParch: { value: new THREE.Vector3() }, jParchDark: { value: new THREE.Vector3() },
    jCamPos: { value: new THREE.Vector3() }, jCamRot: { value: new THREE.Matrix3() }, jTan: { value: new THREE.Vector2(1, 1) },
  };

  private static makeFloatTex(data: Float32Array, w: number, h: number): THREE.DataTexture {
    const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  }

  constructor() {
    this.revealTex = new THREE.DataTexture(this.revealData, REVEAL, REVEAL, THREE.RedFormat, THREE.UnsignedByteType);
    this.revealTex.minFilter = this.revealTex.magFilter = THREE.LinearFilter;
    this.revealTex.wrapS = this.revealTex.wrapT = THREE.ClampToEdgeWrapping;
    this.revealTex.generateMipmaps = false;
    this.revealTex.unpackAlignment = 1;
    this.revealTex.needsUpdate = true;
    this.segTex = Journey.makeFloatTex(new Float32Array(8), 1, 2);
    this.gridTex = Journey.makeFloatTex(new Float32Array(8).fill(-1), 1, 2);
    this.uniforms.jReveal.value = this.revealTex;
    this.uniforms.jSegs.value = this.segTex;
    this.uniforms.jGrid.value = this.gridTex;
  }

  /** Takes a route (route.json): its segments in order along it, a grid of which segments lie in each square of the
   *  route's box (so a pixel looks at a few segments, not all), the stops. */
  setRoute(route: RouteFile | null) {
    this.route = route;
    this.segs = []; this.stops = []; this.legs = []; this.total = 0; this.revealAt = -1;
    this.uniforms.jCount.value = 0;
    if (!route) return;
    let s = 0;
    const legAt = new Map<string, [number, number]>();
    for (const leg of route.legs) {
      const s0 = s;
      for (let i = 0; i + 1 < leg.points.length; i++) {
        const a = leg.points[i], b = leg.points[i + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len <= 0) continue;
        this.segs.push({ a, b, s0: s, len, dotted: leg.conf === 'ESTIMATED' });
        s += len;
      }
      legAt.set(leg.id, [s0, s]);
    }
    this.total = s;
    for (const leg of route.legs) {
      const [a, b] = legAt.get(leg.id)!;
      this.legs.push({ id: leg.id, from: s ? a / s : 0, to: s ? b / s : 0, conf: leg.conf });
    }
    for (const st of route.stops) {
      const at = legAt.get(st.leg);
      if (!at) throw new Error(`route stop ${st.id}: no leg ${st.leg}`);
      this.stops.push({ at: st.at, r: st.r, s: st.end === false ? at[0] : at[1] });
    }
    // the box round everything the route can clear, a margin past it
    const pad = Math.max(route.corridor, ...this.stops.map(q => q.r)) * 1.6;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const g of this.segs) for (const p of [g.a, g.b]) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    for (const q of this.stops) { x0 = Math.min(x0, q.at[0]); y0 = Math.min(y0, q.at[1]); x1 = Math.max(x1, q.at[0]); y1 = Math.max(y1, q.at[1]); }
    const side = Math.max(x1 - x0, y1 - y0) + 2 * pad, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    this.box.set(cx - side / 2, cy - side / 2, cx + side / 2, cy + side / 2);
    this.uniforms.jBox.value.copy(this.box);
    // the segments: two texels each (a, b; where it starts along the route, its length, dotted)
    const n = this.segs.length, sd = new Float32Array(n * 2 * 4);
    this.segs.forEach((g, i) => { sd.set([g.a[0], g.a[1], g.b[0], g.b[1]], i * 4); sd.set([g.s0, g.len, g.dotted ? 1 : 0, 0], (n + i) * 4); });
    this.segTex?.dispose();
    this.segTex = Journey.makeFloatTex(sd, n, 2);
    // the grid: in each square the segments passing within one square of it, up to PER_CELL (the first ones along)
    const gd = new Float32Array(GRID * GRID * 2 * 4).fill(-1), cnt = new Uint8Array(GRID * GRID), cs = side / GRID;
    this.segs.forEach((g, i) => {
      const ix0 = Math.floor((Math.min(g.a[0], g.b[0]) - this.box.x) / cs) - 1, ix1 = Math.floor((Math.max(g.a[0], g.b[0]) - this.box.x) / cs) + 1;
      const iy0 = Math.floor((Math.min(g.a[1], g.b[1]) - this.box.y) / cs) - 1, iy1 = Math.floor((Math.max(g.a[1], g.b[1]) - this.box.y) / cs) + 1;
      for (let iy = Math.max(0, iy0); iy <= Math.min(GRID - 1, iy1); iy++) for (let ix = Math.max(0, ix0); ix <= Math.min(GRID - 1, ix1); ix++) {
        const c = iy * GRID + ix;
        const mid: [number, number] = [this.box.x + (ix + 0.5) * cs, this.box.y + (iy + 0.5) * cs];
        if (segDist(mid, g.a, g.b) > cs * 1.5) continue;
        if (cnt[c] >= PER_CELL) { console.warn(`journey: more than ${PER_CELL} route segments in one grid square`); continue; }
        const k = cnt[c]++, row = k < 4 ? iy : iy + GRID;
        gd[(row * GRID + ix) * 4 + (k % 4)] = i;
      }
    });
    this.gridTex?.dispose();
    this.gridTex = Journey.makeFloatTex(gd, GRID, GRID * 2);
    this.uniforms.jSegs.value = this.segTex;
    this.uniforms.jGrid.value = this.gridTex;
    this.uniforms.jCount.value = n;
    this.uniforms.jRevealScale.value = route.corridor * 2;
  }

  /** Where the line's head is at `drawn` (cells), or null before it starts. */
  head(drawn: number): [number, number] | null {
    const s = drawn * this.total;
    if (!this.segs.length || s <= 0) return null;
    for (const g of this.segs) if (s <= g.s0 + g.len) {
      const f = Math.max(0, (s - g.s0) / g.len);
      return [g.a[0] + (g.b[0] - g.a[0]) * f, g.a[1] + (g.b[1] - g.a[1]) * f];
    }
    return this.segs[this.segs.length - 1].b;
  }

  /** Sets the frame's uniforms: what is drawn, how much fog, the camera (to turn depth back into map spots). */
  update(camera: THREE.PerspectiveCamera, o: { drawn: number; fog: number; line: boolean; t: number; dist: number }) {
    const u = this.uniforms, on = !!this.route && (o.fog > 0 || o.line);
    u.jOn.value = on ? 1 : 0;
    if (!on) return;
    const drawn = Math.min(1, Math.max(0, o.drawn));
    u.jFog.value = Math.min(1, Math.max(0, o.fog));
    u.jLine.value = o.line ? 1 : 0;
    u.jDrawn.value = drawn * this.total;
    u.jTime.value = o.t;
    u.jFogScale.value = Math.max(this.route!.corridor, o.dist * 0.25);
    const h = this.head(drawn);
    u.jHead.value.set(h ? h[0] : 0, h ? h[1] : 0, h && drawn < 1 ? 1 : 0);
    u.jCamPos.value.copy(camera.position);
    u.jCamRot.value.setFromMatrix4(camera.matrixWorld);
    const ty = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    u.jTan.value.set(ty * camera.aspect, ty);

    // the known world is kept a clear patch 9 pixels round (jSmall: how much, its radius in cells)
    const bx = (this.box.x + this.box.z) / 2, by = (this.box.y + this.box.w) / 2;
    const cpp = (2 * Math.hypot(camera.position.x - bx, camera.position.y - this.seaY, camera.position.z - by) * ty) / u.jResY.value;
    const k = Math.min(1, Math.max(0, (48 - (this.box.z - this.box.x) / cpp) / 28));
    u.jSmall.value.set(k * k * (3 - 2 * k), 9 * cpp * this.ss);
    // the clear area for this much drawn (recomputed only when it changes)
    const key = Math.round(drawn * 1e6);
    if (key !== this.revealAt) { this.revealAt = key; this.bakeReveal(drawn * this.total); }
  }

  private bakeReveal(s: number) {
    const R = this.route!, side = this.box.z - this.box.x, sc = R.corridor * 2, d = this.revealData;
    const drawnSegs = this.segs.filter(g => g.s0 < s).map(g => {
      const f = Math.min(1, (s - g.s0) / g.len);
      return { a: g.a, b: [g.a[0] + (g.b[0] - g.a[0]) * f, g.a[1] + (g.b[1] - g.a[1]) * f] as [number, number] };
    });
    const stops = this.stops.filter(q => q.s <= s + 1e-9);
    for (let j = 0; j < REVEAL; j++) for (let i = 0; i < REVEAL; i++) {
      const p: [number, number] = [this.box.x + ((i + 0.5) / REVEAL) * side, this.box.y + ((j + 0.5) / REVEAL) * side];
      let best = Infinity;
      for (const g of drawnSegs) best = Math.min(best, segDist(p, g.a, g.b) - R.corridor);
      for (const q of stops) best = Math.min(best, Math.hypot(p[0] - q.at[0], p[1] - q.at[1]) - q.r);
      d[j * REVEAL + i] = Math.round(Math.max(0, Math.min(1, (best / sc) * 0.5 + 0.5)) * 255);
    }
    this.revealTex.needsUpdate = true;
  }

  /** (D11) Where tracked points are on screen in the frame just drawn: pixels from the top left of a w x h picture,
   *  `visible` false when behind the camera, off the picture or hidden behind the terrain. */
  async trackPoints(points: TrackPoint[], camera: THREE.PerspectiveCamera, store: TileStore, w: number, h: number,
    drawn: number, sight: (x: number, y: number, z: number) => Promise<number>, places: Map<string, [number, number]>) {
    const out: { id: string; x: number; y: number; front: boolean; visible: boolean; at: [number, number] }[] = [];
    const v = new THREE.Vector3();
    for (const p of points) {
      let at: [number, number] | null = p.at ?? null;
      if (p.place) at = places.get(p.place) ?? null;
      if (p.landmark) {
        const [town, kind] = p.landmark.split('/'), t = store.towns.find(q => q.id === town);
        const lm = t?.landmarks.find(l => l.kind === kind);
        if (t && lm?.at) at = [t.x + lm.at[0], t.y + lm.at[1]];
      }
      if (p.route === 'head') at = this.head(drawn);
      if (!at) continue;
      const g = Math.max(store.seaLevel, await store.heightAt(at[0], at[1], 0));
      v.set(at[0], g, at[1]).applyMatrix4(camera.matrixWorldInverse);
      const front = v.z < -camera.near;
      v.applyMatrix4(camera.projectionMatrix);
      const x = (v.x * 0.5 + 0.5) * w, y = (0.5 - v.y * 0.5) * h;
      const inside = front && x >= 0 && y >= 0 && x <= w && y <= h;
      const visible = inside && (await sight(at[0], g, at[1])) > 0;
      // front: in front of the camera (x, y then point the way even off the picture, for an arrow at its edge)
      out.push({ id: p.id, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, front, visible, at: [Math.round(at[0] * 1e5) / 1e5, Math.round(at[1] * 1e5) / 1e5] });
    }
    return out;
  }
}

function segDist(p: [number, number], a: [number, number], b: [number, number]): number {
  const abx = b[0] - a[0], aby = b[1] - a[1], L = abx * abx + aby * aby;
  const t = L > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / L)) : 0;
  return Math.hypot(p[0] - a[0] - abx * t, p[1] - a[1] - aby * t);
}

export const JOURNEY_GLSL = /* glsl */ `
uniform float jOn, jFog, jLine, jDrawn, jTime, jRevealScale, jCount, jFogScale, jPx, jSea, jResY;
uniform vec4 jBox;
uniform vec3 jHead, jCamPos;
uniform mat3 jCamRot;
uniform vec2 jTan, jSmall;
uniform sampler2D jSegs, jGrid, jReveal;
uniform vec3 jInk, jParch, jParchDark;
// the map spot (x east, y up, z south; cells) of a pixel at uv whose view distance along the axis is z
vec3 jWorld(vec2 uv, float z) {
  vec3 d = vec3((uv.x * 2.0 - 1.0) * jTan.x, (uv.y * 2.0 - 1.0) * jTan.y, -1.0);
  return jCamPos + jCamRot * (d * z);
}
// the nearest drawn bit of the line to p: x its distance, y how far along the route there, z dotted (1) or not
vec3 jNearest(vec2 p) {
  vec3 best = vec3(1e9, 0.0, 0.0);
  vec2 g = (p - jBox.xy) / (jBox.zw - jBox.xy) * ${GRID}.0;
  if (any(lessThan(g, vec2(0.0))) || any(greaterThanEqual(g, vec2(${GRID}.0)))) return best;
  ivec2 c = ivec2(g);
  vec4 l0 = texelFetch(jGrid, c, 0), l1 = texelFetch(jGrid, ivec2(c.x, c.y + ${GRID}), 0);
  float ids[8] = float[](l0.x, l0.y, l0.z, l0.w, l1.x, l1.y, l1.z, l1.w);
  int n = int(jCount + 0.5);
  for (int k = 0; k < 8; k++) {
    if (ids[k] < 0.0) break;
    int i = int(ids[k] + 0.5);
    vec4 ab = texelFetch(jSegs, ivec2(i, 0), 0), info = texelFetch(jSegs, ivec2(i, 1), 0);
    if (info.x >= jDrawn) continue;
    float f = min(1.0, (jDrawn - info.x) / info.y);
    vec2 a = ab.xy, b = ab.xy + (ab.zw - ab.xy) * f, e = b - a;
    float t = clamp(dot(p - a, e) / max(dot(e, e), 1e-20), 0.0, 1.0);
    float d = length(p - a - e * t);
    if (d < best.x) best = vec3(d, info.x + t * f * info.y, info.z);
  }
  return best;
}

// taken outside any branch); sky: nothing drawn there
// cells per pixel at a spot z along the view axis: the measured footprint, kept between the face-on one and eight
// times it (a silhouette's neighbour lies far behind, which would fatten the line there)
float jFootprint(vec3 w, float z) {
  float f0 = z * 2.0 * jTan.y / jResY, f = max(length(dFdx(w)), length(dFdy(w)));
  return clamp(f, f0, f0 * 8.0);
}
vec3 journey(vec3 col, vec2 uv, vec3 w, float fp, bool sky) {
  if (jOn < 0.5) return col;
  vec2 p = w.xz;
  if (sky) {   // past the far plane: where the ray would meet the sea's level, or nowhere
    vec3 d = jCamRot * vec3((uv.x * 2.0 - 1.0) * jTan.x, (uv.y * 2.0 - 1.0) * jTan.y, -1.0);
    if (d.y >= -1e-4) return col;
    p = (jCamPos + d * ((jSea - jCamPos.y) / d.y)).xz;
    fp = 1e9;
  }
  // the fog: parchment over what is not yet seen, its edge soft and wandering, drifting slowly (D2)
  if (jFog > 0.0) {
    vec2 q = (p - jBox.xy) / (jBox.zw - jBox.xy);
    float cd = (any(lessThan(q, vec2(0.0))) || any(greaterThan(q, vec2(1.0)))) ? 1.0 : (texture(jReveal, q).r * 2.0 - 1.0);
    // far off, where the whole known world shrinks under a few dozen pixels, it stays a clear patch some pixels

    if (jSmall.x > 0.0) cd = min(cd, mix(1.0, (length(p - (jBox.xy + jBox.zw) * 0.5) - jSmall.y) / jRevealScale, jSmall.x));
    vec2 drift = vec2(jTime * 0.012, -jTime * 0.007);
    float n = fbm(p / jFogScale * 1.3 + drift) - 0.5, n2 = fbm(p / jFogScale * 0.35 - drift * 0.6);
    float m = smoothstep(-0.18, 0.22, cd + n * 0.55) * jFog;
    // the parchment in soft drifting wisps (long streaks of lighter and darker), not a flat sand
    vec2 sp = p / jFogScale;
    float wisp = fbm(vec2(sp.x * 0.6 + sp.y * 0.25, sp.y * 1.6 - sp.x * 0.2) + drift * 1.4);
    vec3 parch = mix(jParch, jParchDark, smoothstep(0.35, 0.75, n2) * 0.5);
    parch = mix(parch, vec3(1.0, 0.985, 0.95), smoothstep(0.55, 0.8, wisp) * 0.45);
    // a ghost of the map under it (its lights and darks, in sepia), a warm brown rim where the fog meets the clear land
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    vec3 under = parch * (0.82 + 0.3 * lum);
    float rim = smoothstep(0.0, 0.5, m) * (1.0 - smoothstep(0.5, 1.0, m)) * jFog;
    col = mix(col, under, m);
    col = mix(col, jParchDark * 0.8, rim * 0.35);
  }
  // the line: ink a few pixels wide along the drawn route, solid or dotted, a pale halo so it reads on fields (D1)
  if (jLine > 0.5 && !sky) {
    vec3 nb = jNearest(p);
    float hw = jPx * 0.5 * fp, d = nb.x;
    float ink = 1.0 - smoothstep(hw - fp, hw + 0.5 * fp, d);
    float halo = (1.0 - smoothstep(hw + 0.5 * fp, hw + 2.0 * fp, d)) * 0.45;
    if (nb.z > 0.5) {
      // dots: round, about two and a half line widths apart, the spacing a whole power of two of the map so they hold
      // still on the ground; the dots at every other spot fade out as the camera pulls back (the coarser set is part
      // of the finer one, so nothing jumps)
      float want = jPx * 2.6 * fp, lv = log2(want), P = exp2(floor(lv)), fr = smoothstep(0.0, 1.0, fract(lv));
      float a0 = abs(fract(nb.y / P + 0.5) - 0.5) * P, a1 = abs(fract(nb.y / (2.0 * P) + 0.5) - 0.5) * 2.0 * P;
      float r = length(vec2(a0, d)), rad = hw * 1.1;
      float inner = a1 < 0.5 * P ? 1.0 : 1.0 - fr;   // a dot of the finer set only fades
      ink = (1.0 - smoothstep(rad - fp, rad + 0.5 * fp, r)) * inner;
      halo = (1.0 - smoothstep(rad + 0.5 * fp, rad + 2.0 * fp, r)) * 0.45 * inner;
    }
    col = mix(col, mix(col, jParch, 0.85), halo * (1.0 - ink));
    col = mix(col, jInk, ink);
    // the head: a round ink dot a little wider than the line while it draws
    if (jHead.z > 0.5) {
      float hd = length(p - jHead.xy);
      col = mix(col, jInk, 1.0 - smoothstep(hw * 1.9 - fp, hw * 1.9 + 0.5 * fp, hd));
    }
  }
  return col;
}`;
