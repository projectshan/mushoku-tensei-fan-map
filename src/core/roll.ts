import { ivnoise } from './noise.ts';

/** A town's rolling ground (towns.json `roll`, its sizes in building metres turned into cells). */
export interface RollSite {
  x: number; y: number;
  r: number;              // out to where it fades to nothing
  amp: number;            // how far the ground rises and falls either way
  across: number;
  floor: number;          // the village's floor, held flat
  valley: number;         // how far that floor lies below the hills' mean
  seed: number;
  far: { amp: number; across: number; from: number; full: number } | null;   // bigger hills further out
  hills: { x: number; y: number; r: number; amp: number }[];   // a landmark's hill (the hill with the big tree)
}

/** The towns' rolling ground; unit: cells to a building metre (style towns.unitCells). */
export function rollSites(towns: { x: number; y: number; roll?: RollData }[], unit: number): RollSite[] {
  return towns.filter(t => t.roll).map(t => {
    const r = t.roll!;
    return {
      x: t.x + (r.at?.[0] ?? 0), y: t.y + (r.at?.[1] ?? 0), r: r.r, amp: r.height * unit, across: r.across, floor: r.floor, valley: r.valley * unit, seed: r.seed,
      far: r.far ? { amp: r.far.height * unit, across: r.far.across, from: r.far.from, full: r.far.full } : null,
      hills: (r.hills ?? []).map(h => ({ x: t.x + h.at[0], y: t.y + h.at[1], r: h.r, amp: h.height * unit })),
    };
  });
}
export interface RollData {
  at?: [number, number];   // its middle off the town's (cells)
  r: number; height: number; across: number; floor: number; valley: number; seed: number;
  far?: { height: number; across: number; from: number; full: number };
  hills?: { at: [number, number]; height: number; r: number }[];
}

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function rollAt(sites: RollSite[], x: number, y: number): number {
  let h = 0;
  for (const s of sites) {
    const dx = x - s.x, dy = y - s.y, d = Math.hypot(dx, dy);
    if (d >= s.r) continue;
    // the hills: two sizes of noise in the site's own frame (its middle at 0, so single precision keeps them smooth),
    // shifted by the seed in whole noise cells
    const u = dx / s.across + s.seed * 7, v = dy / s.across - s.seed * 5;
    const n = 0.65 * ivnoise(u, v) + 0.35 * ivnoise(u * 2.2 + 17, v * 2.2 + 5);
    // the village's floor flat, the ground round it rising out of a shallow bowl; all of it fading out at r
    const fl = smooth(0.5 * s.floor, s.floor, d), bowl = s.valley * (smooth(0.5 * s.floor, 2.5 * s.floor, d) - 1);
    // beyond the village bigger hills come in (the rolling layers towards the horizon)
    const far = s.far ? s.far.amp * (ivnoise(dx / s.far.across - s.seed * 3, dy / s.far.across + s.seed * 11) - 0.5) * 2 * smooth(s.far.from, s.far.full, d) : 0;
    h += (s.amp * (n - 0.5) * 2 * fl + bowl + far) * (1 - smooth(0.7 * s.r, s.r, d));
    for (const k of s.hills) {
      const e = Math.hypot(x - k.x, y - k.y) / k.r;
      if (e < 3) h += k.amp * Math.exp(-e * e);
    }
  }
  return h;
}

export const ROLL_MAX = 2, ROLL_HILLS = 4;

/** The fine patch (terrain.ts TerrainLayer.rollPatch): a vertex every ROLL_STEP cells (8 building metres); the tile
 *  steps aside ROLL_BAND past a site's radius, the patch reaches a band further. */
export const ROLL_STEP = 0.0004, ROLL_BAND = 0.002;

export function rollGrid(s: RollSite, tx0: number, ty0: number, size: number) {
  const P = s.r + 2 * ROLL_BAND;
  const x0 = Math.max(tx0, s.x - P), x1 = Math.min(tx0 + size, s.x + P), z0 = Math.max(ty0, s.y - P), z1 = Math.min(ty0 + size, s.y + P);
  return { x0, x1, z0, z1, nx: Math.ceil((x1 - x0) / ROLL_STEP) + 1, nz: Math.ceil((z1 - z0) / ROLL_STEP) + 1 };
}

export function rollDrawn(sites: RollSite[], tx0: number, ty0: number, size: number, land: (x: number, y: number) => number, x: number, y: number): number | null {
  for (const s of sites) {
    if (Math.abs(x - s.x) > s.r + 2 * ROLL_BAND || Math.abs(y - s.y) > s.r + 2 * ROLL_BAND) continue;
    const g = rollGrid(s, tx0, ty0, size);
    if (x < g.x0 || x > g.x1 || y < g.z0 || y > g.z1) continue;
    const fx = ((x - g.x0) / (g.x1 - g.x0)) * (g.nx - 1), fz = ((y - g.z0) / (g.z1 - g.z0)) * (g.nz - 1);
    const i = Math.min(g.nx - 2, Math.max(0, Math.floor(fx))), j = Math.min(g.nz - 2, Math.max(0, Math.floor(fz))), u = fx - i, v = fz - j;
    const H = (a: number, b: number) => {
      const px = g.x0 + ((g.x1 - g.x0) * a) / (g.nx - 1), pz = g.z0 + ((g.z1 - g.z0) * b) / (g.nz - 1);
      return land(px, pz) + rollAt(sites, px, pz);
    };

    if (u + v <= 1) { const a = H(i, j); return a + (H(i + 1, j) - a) * u + (H(i, j + 1) - a) * v; }
    const d = H(i + 1, j + 1);
    return d + (H(i, j + 1) - d) * (1 - u) + (H(i + 1, j) - d) * (1 - v);
  }
  return null;
}

/** rollAt in GLSL with its slope (needs glsl.ts NOISE): rollD(q).x the height, .yz its slope along x and z (cells per
 *  cell), worked out exactly (the light on the hills); rollFade(cpp): 1 while a hill spans many pixels, 0 once it is
 *  under a few (the light's slope fades with it, so a far view is unchanged). Uniforms as TerrainLayer sets them. */
export const ROLL_GLSL = /* glsl */ `
#define ROLL_MAX ${ROLL_MAX}
#define ROLL_HILLS ${ROLL_HILLS}
uniform vec4 rollA[ROLL_MAX];      // a site: x, y, r, amp (cells)
uniform vec4 rollB[ROLL_MAX];      // across, floor, valley (cells), seed
uniform vec4 rollC[ROLL_MAX];      // its hills: the first's index, how many
uniform vec4 rollF[ROLL_MAX];      // its bigger hills further out: amp, across, from, full (amp 0: none)
uniform vec4 rollHill[ROLL_HILLS]; // a hill: x, y, r, amp (cells)
uniform int rollN;
uniform float rollAcross;          // the narrowest site's across
// ivnoise (glsl.ts) and its gradient
vec3 ivnoiseD(vec2 p) {
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p), u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
  float a = ihash12(i), b = ihash12(i + ivec2(1, 0)), c = ihash12(i + ivec2(0, 1)), d = ihash12(i + ivec2(1, 1));
  float ab = mix(a, b, u.x), cd = mix(c, d, u.x);
  return vec3(mix(ab, cd, u.y), ((b - a) * (1.0 - u.y) + (d - c) * u.y) * du.x, (cd - ab) * du.y);
}
// smoothstep and its derivative
vec2 smoothD(float a, float b, float x) {
  float t = clamp((x - a) / (b - a), 0.0, 1.0);
  return vec2(t * t * (3.0 - 2.0 * t), x > a && x < b ? 6.0 * t * (1.0 - t) / (b - a) : 0.0);
}
vec3 rollD(vec2 q) {
  vec3 h = vec3(0.0);
  for (int i = 0; i < ROLL_MAX; i++) {
    if (i >= rollN) break;
    vec4 A = rollA[i], B = rollB[i];
    vec2 o = q - A.xy;
    float d = length(o);
    if (d >= A.z) continue;
    vec2 dd = d > 1e-9 ? o / d : vec2(0.0);   // the slope of the distance
    vec2 uv = o / B.x + vec2(B.w * 7.0, -B.w * 5.0);
    vec3 n1 = ivnoiseD(uv), n2 = ivnoiseD(uv * 2.2 + vec2(17.0, 5.0));
    vec3 n = vec3(0.65 * n1.x + 0.35 * n2.x, (0.65 * n1.yz + 0.35 * 2.2 * n2.yz) / B.x);
    vec2 fl = smoothD(0.5 * B.y, B.y, d), bw = smoothD(0.5 * B.y, 2.5 * B.y, d), mk = smoothD(0.7 * A.z, A.z, d);
    float roll = A.w * (n.x - 0.5) * 2.0;
    vec2 rollG = A.w * 2.0 * n.yz;
    float base = roll * fl.x + B.z * (bw.x - 1.0);
    vec2 baseG = rollG * fl.x + (roll * fl.y + B.z * bw.y) * dd;
    vec4 F = rollF[i];
    if (F.x > 0.0) {
      vec3 nf = ivnoiseD(o / F.y + vec2(-B.w * 3.0, B.w * 11.0));
      vec2 wf = smoothD(F.z, F.w, d);
      float far = F.x * (nf.x - 0.5) * 2.0;
      base += far * wf.x;
      baseG += F.x * 2.0 * nf.yz / F.y * wf.x + far * wf.y * dd;
    }
    float m = 1.0 - mk.x;
    h += vec3(base * m, baseG * m - base * mk.y * dd);
    for (int j = 0; j < ROLL_HILLS; j++) {
      if (float(j) < rollC[i].x || float(j) >= rollC[i].x + rollC[i].y) continue;
      vec4 K = rollHill[j];
      vec2 e2 = (q - K.xy) / K.z;
      float e = length(e2);
      if (e < 3.0) { float g = K.w * exp(-e * e); h += vec3(g, -2.0 * g * e2 / K.z); }
    }
  }
  return h;
}
float rollFade(float cpp) { return rollN > 0 ? 1.0 - smoothstep(rollAcross / 16.0, rollAcross / 6.0, cpp) : 0.0; }
`;
