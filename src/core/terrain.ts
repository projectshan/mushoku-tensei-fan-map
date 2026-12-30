/**
 * Terrain and sea from the baked tiles (ARCHITECTURE D9): a quadtree picks a level per tile from the camera
 * distance, each tile is a grid mesh with skirts (no cracks between levels), lit per pixel from its normal texture.
 * The look (cel light, snow by height, tree crowns, lakes and rivers, look zones, sea bands and foam) is in the
 * shaders below; colours in style.ts.
 */
import { LoadQueue, nextTask } from './loadq.ts';
import * as THREE from 'three';
import { TILE, N, type TileData, type TileStore } from './tiles.ts';
import { HEADER, NOISE, COLOR, HAZE, GRADE, OUT } from './glsl.ts';
import { ROLL_GLSL, ROLL_MAX, ROLL_HILLS, ROLL_BAND, rollAt, rollGrid } from './roll.ts';
import { STYLE, sunDirection, type RGB } from './style.ts';

export interface Node { level: number; x: number; y: number; size: number }

const v3 = (c: RGB) => new THREE.Vector3(c[0], c[1], c[2]);
const gf = (n: number) => (Number.isInteger(n) ? `${n}.0` : String(n));
const gv2 = (v: readonly [number, number]) => `vec2(${gf(v[0])}, ${gf(v[1])})`;
const gv3 = (c: RGB) => `vec3(${gf(c[0])}, ${gf(c[1])}, ${gf(c[2])})`;

function copyMat(m: THREE.RawShaderMaterial): THREE.RawShaderMaterial {
  const u = m.uniforms;
  m.uniforms = {};
  const c = m.clone();
  m.uniforms = u;
  return c;
}

/** Uniforms every terrain, water and cloud material shares (the same objects, so one update reaches all). */
export function sharedUniforms(seaLevel: number) {
  const s = STYLE, sun = sunDirection(s);
  return {
    sunDir: { value: new THREE.Vector3(...sun) },
    sunColor: { value: v3(s.sun.color) },
    sunTint: { value: 0.4 },
    cameraPos: { value: new THREE.Vector3() },
    time: { value: 0 },
    seaLevel: { value: seaLevel },
    hazeColor: { value: v3(s.haze.color) },
    hazePerCell: { value: s.haze.perCell },
    hazeFalloff: { value: s.haze.heightFalloff },
    hazeLift: { value: s.haze.liftCells },
    skyHorizon: { value: v3(s.sky.horizon) },

    viewDist: { value: 1 }, viewHazeColor: { value: v3(s.haze.view.color) }, viewHazeMax: { value: s.haze.view.max },
    viewHazeReach: { value: s.haze.view.reach }, viewHazeFade: { value: new THREE.Vector2(...s.haze.view.fade) }, viewHazeKeep: { value: new THREE.Vector2(...s.haze.view.keep) }, viewHazeNear: { value: new THREE.Vector2(...s.haze.view.near) },
    sunWardDir: { value: new THREE.Vector3(...sun) }, sunWardColor: { value: v3(s.sky.sunGlow) }, sunWardAmt: { value: 0 },
    celT: { value: s.cel.threshold },
    celS: { value: s.cel.softness },
    celMid: { value: s.cel.mid },
    celMidMix: { value: s.cel.midMix },
    tShadow: { value: null as THREE.Texture | null },
    shadowMatrix: { value: new THREE.Matrix4() },
    shadowTexel: { value: 1 / 2048 },
    shadowBias: { value: 1 },
    tCloudShadow: { value: null as THREE.Texture | null },
    cloudShadowRect: { value: new THREE.Vector4(0, 0, 1, 1) },
    cloudShift: { value: new THREE.Vector2() },

    tShadowNear: { value: null as THREE.Texture | null },
    shadowNearMatrix: { value: new THREE.Matrix4() },
    shadowNearTexel: { value: 1 / 2048 },
    shadowNearOn: { value: 0 },
    shadowNearDepth: { value: 0.2 },
    canopyNear: { value: s.towns.canopyNearCells / s.forest.canopyCells },

    // sinkCells.x of the camera and is back on the canopy at sinkCells.y (engine.ts sets both each frame); the trees
    // rise while the painted crowns' grid grows from treePx.x to treePx.y renderer pixels
    treesOn: { value: 0 },
    sinkCells: { value: new THREE.Vector2(0, 1e-6) },
    treePx: { value: new THREE.Vector2(...s.trees.px) },

    ballLift: { value: s.trees.ball },
    coneShape: { value: new THREE.Vector2(...s.trees.cone) },
    crownRim: { value: s.trees.rim }, crownShade: { value: s.trees.shadow },
    gradeTint: { value: new THREE.Vector3(...s.towns.grade.tint) },
    gradeSat: { value: s.towns.grade.sat },
    gradeVal: { value: s.towns.grade.val },
    ...townUniforms(),
  };
}
export type Shared = ReturnType<typeof sharedUniforms>;

/** How many towns the terrain paints at once (towns.ts fills them: the towns nearest the view). */
export const TOWN_MAX = 8;
const STREAM_MAX = 16;

export const REEF_MAX = 32;

export const LANE_MAX = 48;

export function townUniforms() {
  return {
    townCount: { value: 0 },
    showTowns: { value: 0 },
    townA: { value: Array.from({ length: TOWN_MAX }, () => new THREE.Vector4()) },
    townB: { value: Array.from({ length: TOWN_MAX }, () => new THREE.Vector4()) },
    townC: { value: Array.from({ length: TOWN_MAX }, () => new THREE.Vector4()) },
    townD: { value: Array.from({ length: TOWN_MAX }, () => new THREE.Vector4()) },

    townPit: { value: Array.from({ length: TOWN_MAX }, () => new THREE.Vector4()) },

    // far off where the houses lie flat, warm dots of light over the patch of roofs; lampColor style.towns.lamp
    townLamps: { value: 0 },
    lampColor: { value: new THREE.Vector3(...STYLE.towns.lamp) },

    // its middle (cells), the hole's radius, 1 when shown; each reef patch or rock: x, y, radius (cells), 0 a patch
    // of shallow reef, 1 a rock breaking the surface
    reefSite: { value: new THREE.Vector4() },
    reefBlob: { value: Array.from({ length: REEF_MAX }, () => new THREE.Vector4()) },
    reefCount: { value: 0 },

    townLanes: { value: Array.from({ length: LANE_MAX }, () => new THREE.Vector4()) },
    laneCount: { value: 0 },
    laneHalf: { value: 0 },

    // third of their cost); 0 while the viewer moves, the Sharp frame on stopping draws them (engine.ts speed)
    hedgeShadowOn: { value: 1 },

    // shader no longer looks for them per pixel
    hedge3D: { value: 0 },

    // texture, one town each: each slot's box (x0, z0 world cells, 1 / its size, 1 when in use)
    tHedgeShade: { value: null as THREE.Texture | null },
    hedgeShadeBox: { value: [new THREE.Vector4(), new THREE.Vector4()] },
  };
}
export type TownUniforms = ReturnType<typeof townUniforms>;

export const LIFT = /* glsl */ `
uniform float canopyNear, treesOn;
uniform vec2 sinkCells;
float canopyLift(float d) {
  float near = canopyNear * (1.0 - treesOn * (1.0 - smoothstep(sinkCells.x, sinkCells.y, d)));
  return mix(near, 1.0, smoothstep(0.15, 0.8, d));
}
`;

const VERT = /* glsl */ `${HEADER}
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
uniform vec3 cameraPos;
${LIFT}
in vec3 position;
in vec2 uv;
in float canopy;
out vec3 vWorld;
out vec2 vUv;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);

  w.y += canopy * canopyLift(length(w.xyz - cameraPos));
  vWorld = w.xyz;
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

export const SUNLIGHT = /* glsl */ `
uniform sampler2D tShadow, tShadowNear;
uniform mat4 shadowMatrix, shadowNearMatrix;
uniform float shadowTexel, shadowBias, shadowNearTexel, shadowNearOn, shadowNearDepth;
uniform sampler2D tCloudShadow;
uniform vec4 cloudShadowRect;
uniform vec2 cloudShift;
// bilinear PCF over 4 x 4 texels of a shadow map; the share of them lit (s: the point in the map, z its depth)
float pcf(sampler2D map, vec3 s, float texel, float bias) {
  vec2 t = s.xy / texel - 0.5, f = fract(t), base = (floor(t) + 0.5) * texel;
  float lit = 0.0;
  for (int y = -1; y <= 2; y++) for (int x = -1; x <= 2; x++) {
    float d = texture(map, base + vec2(x, y) * texel).r;
    float wx = x == -1 ? 1.0 - f.x : x == 2 ? f.x : 1.0;
    float wy = y == -1 ? 1.0 - f.y : y == 2 ? f.y : 1.0;
    lit += (s.z - bias > d ? 0.0 : 1.0) * wx * wy;
  }
  return lit / 9.0;
}
float farShadow(vec3 w, float ndl) {
  float m = 1.0;
  vec4 s = shadowMatrix * vec4(w, 1.0);
  s.xyz /= s.w;
  if (!(s.x < 0.0 || s.x > 1.0 || s.y < 0.0 || s.y > 1.0 || s.z > 1.0)) {
    float bias = shadowBias * (0.0005 + 0.0015 * (1.0 - clamp(ndl, 0.0, 1.0)));
    // then a cel step so the edge is crisp but not stair-stepped
    m = smoothstep(0.3, 0.7, pcf(tShadow, s.xyz, shadowTexel, bias));
  }
  return m;
}
float nearShadow(vec3 w, float ndl) {
  float m = 1.0;
  if (shadowNearOn > 0.5) {
    // the near box: the towns' buildings, fading out towards its edges
    vec4 q = shadowNearMatrix * vec4(w, 1.0);
    q.xyz /= q.w;
    float e = min(min(q.x, 1.0 - q.x), min(q.y, 1.0 - q.y));
    if (e > 0.0 && q.z < 1.0) {
      float nb = (0.000015 + 0.00004 * (1.0 - clamp(ndl, 0.0, 1.0))) / shadowNearDepth;
      m = min(m, mix(1.0, smoothstep(0.3, 0.7, pcf(tShadowNear, q.xyz, shadowNearTexel, nb)), smoothstep(0.0, 0.1, e)));
    }
  }
  return m;
}
float sunShadow(vec3 w, float ndl) { return min(farShadow(w, ndl), nearShadow(w, ndl)); }
// the clouds' footprints, cast along the sun onto the plane y = 0 (clouds.ts); a point at height y looks them up
// shifted back along the sun by its own height
float cloudShadow(vec3 w, vec3 sun) {
  vec2 q = w.xz - sun.xz * w.y / max(sun.y, 0.1) - cloudShift;
  vec2 uv = (q - cloudShadowRect.xy) * cloudShadowRect.zw;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
  return texture(tCloudShadow, uv).r;
}`;

export const CROWNS = /* glsl */ `
uniform float ballLift, crownRim, crownShade;
uniform vec2 coneShape;
#define CROWN_REACH 3.5
// the painted crown of cell cf (grid units): its foot in the cell (from its corner), its radius (grid units), its
// id and whether it is a conifer (cone: the share of conifers there); k3: the towns' scale on the integer hashes,
// where forest.ts stands a 3D tree on each (treeAt: conifers the same way)
void crownOf(vec2 cf, bool k3, float cone, out vec2 foot, out float r, out float id, out bool conif) {
  float kind;
  if (k3) { ivec2 ci = ivec2(cf); foot = 0.5 + (ihash22(ci) - 0.5) * 0.9; id = ihash12(ci); kind = ihash12(ci + ivec2(37, 91)); }
  else { foot = 0.5 + (hash22(cf) - 0.5) * 0.85; id = hash12(cf + 0.37); kind = hash12(cf + 0.91); }
  r = k3 ? 0.6 + 0.14 * id : 0.48 + 0.12 * id;
  conif = kind < cone * 1.15 - 0.05;
}
// how much the crowns round cell cA keep the sun off the point X (grid units, from P on the canopy; sl the canopy's
// rise east and south, sb and sc the squash of balls and cones as crownBalls), soft at their outlines: the shadows
// the crowns cast on each other (a cone taken as the ellipsoid of its lower body)
float crownShadow(vec3 X, vec2 P, vec2 cA, vec2 sl, bool k3, float cone, float sb, float sc) {
  vec2 sg = vec2(sunDir.x < 0.0 ? -1.0 : 1.0, sunDir.z < 0.0 ? -1.0 : 1.0);
  float occ = 0.0;
  for (int j = -1; j <= 2; j++) for (int i = -1; i <= 2; i++) {
    if (i == 0 && j == 0) continue;
    vec2 cf = cA + vec2(float(i), float(j)) * sg, foot;
    float r, id;
    bool conif;
    crownOf(cf, k3, cone, foot, r, id, conif);
    vec2 o = cf + foot - P;
    float rh = conif ? coneShape.x * r * 0.75 : r, rv = conif ? coneShape.y * r * sc * 0.45 : r * sb;
    vec3 e = vec3(o.x, dot(sl, o) + (conif ? coneShape.y * r * sc * 0.35 : ballLift * r * sb), o.y) - X;
    e.y *= rh / rv;
    vec3 ds = vec3(sunDir.x, sunDir.y * rh / rv, sunDir.z);
    float a = dot(ds, ds), b = dot(e, ds);
    if (b <= 0.0) continue;
    occ = max(occ, rstep(rh, rh * 0.85, sqrt(max(dot(e, e) - b * b / a, 0.0))));
  }
  return occ;
}

// canopy (a cone for a conifer), found along the camera's ray: round from any side, the nearer crowns in front of
// the ones behind (they were discs painted on the canopy, squashed to ovals in a low view). At the towns' scale these
// are the very shapes the 3D trees rise from (forest.ts), so the hand-over shows nothing. W: this point on the canopy,

// integer hashes), cone: the share of conifers (forest.ts), eg: a soft edge (grid units). A: the nearest crown on the
// ray, B: the one behind it; x cover, y its light (n.sun, leant up as crown()), z its own shade (crownDark), w its id
// a painted crown's own shade: darker low on it, where it sinks into the canopy, and round its outline as seen, so
// each crown stands out from the ones behind it (the 3D trees take the same while they rise, forest.ts). n: its
// normal, v: towards the camera, z: how high on it (0 at the canopy, 1 its top)
float crownDark(vec3 n, vec3 v, float z) {
  float side = sqrt(max(1.0 - dot(n, v) * dot(n, v), 0.0));
  return mix(0.76, 1.0, smoothstep(0.0, 0.55, z)) * mix(1.0, crownRim, smoothstep(0.55, 1.0, side));
}
void crownBalls(vec3 W, vec3 d, vec3 nc, float sk, bool k3, float cone, float eg, out vec4 A, out vec4 B, out float occA) {
  A = vec4(0.0); B = vec4(0.0);
  float tA = 1e9, tB = 1e9;
  vec2 cA = vec2(0.0);
  vec2 P = W.xz / sk, sl = -nc.xz / nc.y;     // grid units; the canopy's rise east and south
  float L = length(d.xz);
  vec2 back = L > 1e-5 ? -d.xz / L : vec2(0.0);  // along the ground towards the camera
  // the crowns the ray can meet stand between this point and where it is over the tallest of them; in a low view
  // they are squashed (sb, sc: balls, cones) so that is never more than CROWN_REACH crowns back (seen so low, a
  // crown shows little more than its top)
  float rmax = k3 ? 0.74 : 0.6, g = L > 1e-5 ? max((-d.y + dot(sl, d.xz)) / L, 1e-3) : 1e3;
  float sb = min(1.0, CROWN_REACH * g / ((ballLift + 1.0) * rmax)), sc = min(1.0, CROWN_REACH * g / (coneShape.y * rmax));
  float reach = L > 1e-5 ? min(max((ballLift + 1.0) * sb, cone > 0.0 ? coneShape.y * sc : 0.0) * rmax / g, CROWN_REACH) : 0.0;
  vec2 E = P + back * reach;
  vec2 lo = floor(min(P, E) - 1.2), hi = floor(max(P, E) + 1.2);
  for (int j = 0; j < 8; j++) {
    float cy = lo.y + float(j);
    if (cy > hi.y) break;
    for (int i = 0; i < 8; i++) {
      float cx = lo.x + float(i);
      if (cx > hi.x) break;
      vec2 cf = vec2(cx, cy), m = cf + 0.5 - P;
      if (length(m - back * clamp(dot(m, back), 0.0, reach)) > 1.3) continue;
      vec2 foot;
      float r, id;
      bool conif;
      crownOf(cf, k3, cone, foot, r, id, conif);
      vec2 o = cf + foot - P;
      vec3 F = vec3(o.x, dot(sl, o), o.y);      // its foot on the canopy, from this point
      float t, cov, z;
      vec3 nn;
      if (conif) {
        // a conifer: a cone coneShape.y radii high on a foot coneShape.x across (u from its tip: |u.xz| = -k u.y)
        float a = coneShape.x * r, hc = coneShape.y * r * sc, k2 = (a / hc) * (a / hc);
        vec3 T = F + vec3(0.0, hc, 0.0);
        float qa = d.x * d.x + d.z * d.z - k2 * d.y * d.y;
        float qb = d.x * T.x + d.z * T.z - k2 * d.y * T.y;
        float qc = T.x * T.x + T.z * T.z - k2 * T.y * T.y;
        float disc = qb * qb - qa * qc;
        if (disc < 0.0 || abs(qa) < 1e-6) continue;
        float sq = sqrt(disc);
        t = 1e9;
        for (int s = 0; s < 2; s++) {
          float tt = (qb + (s == 0 ? -sq : sq)) / qa, uy = d.y * tt - T.y;
          if (uy <= 0.0 && uy >= -hc && tt < t) t = tt;
        }
        if (t > 0.0) continue;
        vec3 u = d * t - T;
        nn = normalize(vec3(u.x, -k2 * u.y, u.z));
        cov = 1.0;
        z = 1.0 + u.y / hc;
      } else {
        // a ball (squashed to sb of its height: worked in a space stretched back to round)
        vec3 C = F + vec3(0.0, ballLift * r * sb, 0.0), Cs = vec3(C.x, C.y / sb, C.z), ds = vec3(d.x, d.y / sb, d.z);
        float qa = dot(ds, ds), b = dot(Cs, ds), q = max(dot(Cs, Cs) - b * b / qa, 0.0), dist = sqrt(q);
        if (dist > r + eg) continue;
        t = (b - sqrt(max(r * r - q, 0.0) * qa)) / qa;
        if (t > 0.0) continue;
        vec3 X = ds * t - Cs;
        nn = normalize(vec3(X.x, X.y / sb, X.z));
        cov = rstep(r + eg, r - eg, dist);
        z = clamp((X.y + ballLift * r) / ((ballLift + 1.0) * r), 0.0, 1.0);
      }
      vec4 hit = vec4(cov, dot(normalize(nn + nc * 0.3), sunDir), crownDark(nn, -d, z), id);
      if (t < tA) { B = A; tB = tA; A = hit; tA = t; cA = cf; }
      else if (t < tB) { B = hit; tB = t; }
    }
  }
  occA = tA < 1e8 ? crownShadow(d * tA, P, cA, sl, k3, cone, sb, sc) : 0.0;
}
// a painted crown's colour in the sun (returned) and in the shade from crownBalls
vec3 crownTone(vec4 c, vec3 fl, vec3 fs, float shadow, out vec3 shade) {
  // (painted look) each crown its own green, from a cool blue-green to a warm yellow-green, by its hash
  vec3 tint = mix(vec3(0.86, 0.98, 0.98), vec3(1.14, 1.08, 0.82), c.w);
  shade = fs * tint * c.z;
  return mix(fs, fl * tint, cel(c.y, 0.12, 0.08) * shadow) * c.z;
}
`;

/** Sun glints on water: small sparkles while they are bigger than a pixel, further off a soft sheen along the
 *  sun's path (no scattered specks). v: towards the camera; sparkle 0 gives the sheen only. */
const GLINTS = /* glsl */ `

// (detailScale = ss / min(ss, 2)): a finer-sampled preset (render4) then draws the same picture, only smoother
uniform float detailScale;
float glints(vec2 p, vec3 v, float sparkle) {
  vec2 g = vec2(vnoise(p * 110.0 + time * 0.6), vnoise(p * 110.0 - time * 0.5 + 7.0)) - 0.5;
  float spec = pow(max(dot(reflect(-sunDir, normalize(vec3(g.x * 0.5, 1.0, g.y * 0.5))), v), 1e-6), 120.0);
  float sheen = pow(max(dot(reflect(-sunDir, vec3(0.0, 1.0, 0.0)), v), 1e-6), 60.0) * 0.18;
  float near = sparkle * keep(p * detailScale, 1.0 / 220.0);
  return step(0.7, spec) * 0.6 * near + sheen * (1.0 - near);
}`;

const ROADS = /* glsl */ `
#define ROAD_MAX 64
uniform highp sampler2D tRoadSeg, tRoadGrid;
vec4 roadInfoAt(int i) { return texelFetch(tRoadSeg, ivec2(clamp(i, 0, ROAD_MAX - 1), 0), 0); }
uniform vec2 showRoads;            // the roads-canon and roads-filler layers: 0 hidden, 1 shown
uniform float roadBucket;
uniform int roadMost;
const vec3 roadCore = ${gv3(STYLE.roads.core)}, roadInk = ${gv3(STYLE.roads.ink)}, roadTrack = ${gv3(STYLE.roads.track)}, roadSea = ${gv3(STYLE.roads.sea)};
const vec3 roadMinPx = ${gv3(STYLE.roads.minPx)};
const vec2 roadSeaPx = ${gv2(STYLE.roads.seaPx)};
const float roadMaxPx = ${gf(STYLE.roads.maxPx)}, roadCells = ${gf(STYLE.roads.cells)}, roadEdgePx = ${gf(STYLE.roads.edgePx)}, roadDash = ${gf(STYLE.roads.dashCells)}, roadFillerAlpha = ${gf(STYLE.roads.fillerAlpha)}, roadFillerWidth = ${gf(STYLE.roads.fillerWidth)}, roadSeaDash = ${gf(STYLE.roads.seaDashCells)}, roadSeaAlpha = ${gf(STYLE.roads.seaAlpha)};
uniform float roadScale;
vec3 roadNear(vec2 p, bool sea, out vec2 dir) {
  dir = vec2(1.0, 0.0);
  ivec2 gs = textureSize(tRoadGrid, 0);
  ivec2 bk = ivec2(floor(p / roadBucket));
  if (bk.x < 0 || bk.y < 0 || bk.x >= gs.x || bk.y >= gs.y) return vec3(1e9, 0.0, -1.0);
  vec2 sc = texelFetch(tRoadGrid, bk, 0).rg;
  int start = int(sc.x + 0.5), count = int(sc.y + 0.5);
  float best = 1e9, al = 0.0, ri = -1.0;
  for (int i = 0; i < 64; i++) {
    if (i >= count || i >= roadMost) break;
    int k = start + i;
    ivec2 t = ivec2((k % 1024) * 2, 2 + k / 1024);
    vec4 A = texelFetch(tRoadSeg, t, 0), B = texelFetch(tRoadSeg, t + ivec2(1, 0), 0);
    vec4 info = roadInfoAt(int(B.y + 0.5));
    if ((info.x > 2.5) != sea) continue;
    if ((info.y > 0.5 ? showRoads.y : showRoads.x) < 0.5) continue;
    vec2 ab = A.zw - A.xy;
    float h = clamp(dot(p - A.xy, ab) / max(dot(ab, ab), 1e-12), 0.0, 1.0);
    float d = length(p - A.xy - ab * h);
    if (d < best) { best = d; al = B.x + h * length(ab); ri = B.y; dir = ab / max(length(ab), 1e-12); }
  }
  return vec3(best, al, ri);
}
// cells per renderer pixel along a ground direction u (dpx, dpy: the screen derivatives of the ground position)
float cellsPerPx(vec2 u, vec2 dpx, vec2 dpy) { return max(length(vec2(dot(u, dpx), dot(u, dpy))), 1e-7); }
// dashes along a line: on for the first "on" of each period (fw: the screen change of along / period, taken
// where every pixel runs it); dashes too short to see on screen become a lighter solid line, no flicker
float dashes(float along, float period, float on, float pxAlong, float fw) {
  float ph = fract(along / period);
  fw = min(fw, 0.2);
  float d = rstep(on + fw, on - fw, ph) * smoothstep(0.0, fw + 1e-4, ph);
  return mix(0.6, d, smoothstep(5.0, 9.0, period / (pxAlong * roadScale)));
}`;

const STREAMS = /* glsl */ `
#define STREAM_MAX ${STREAM_MAX}
uniform highp sampler2D tStreamSeg, tStreamGrid;
vec4 streamInfoAt(int i) { return texelFetch(tStreamSeg, ivec2(clamp(i, 0, STREAM_MAX - 1), 0), 0); }
uniform vec4 streamGrid;               // the grid's origin x, y (cells), its bucket (cells), w 1 when any stream is baked
uniform int streamMost;
const vec3 streamWater = ${gv3(STYLE.streams.water)}, streamShade = ${gv3(STYLE.towns.shade)}, streamBank = ${gv3(STYLE.streams.bank)}, streamGreenLit = ${gv3(STYLE.streams.greenLit)}, streamGreenShade = ${gv3(STYLE.streams.greenShade)}, streamReedLit = ${gv3(STYLE.streams.reedLit)}, streamReedShade = ${gv3(STYLE.streams.reedShade)};
const float streamMinPx = ${gf(STYLE.streams.minPx)}, streamGreen = ${gf(STYLE.streams.green)};
vec3 streamNear(vec2 p, out vec2 dir, out float side) {
  dir = vec2(1.0, 0.0);
  side = 1.0;
  if (streamGrid.w < 0.5) return vec3(1e9, 0.0, -1.0);
  ivec2 gs = textureSize(tStreamGrid, 0);
  ivec2 bk = ivec2(floor((p - streamGrid.xy) / streamGrid.z));
  if (bk.x < 0 || bk.y < 0 || bk.x >= gs.x || bk.y >= gs.y) return vec3(1e9, 0.0, -1.0);
  vec2 sc = texelFetch(tStreamGrid, bk, 0).rg;
  int start = int(sc.x + 0.5), count = int(sc.y + 0.5);
  float best = 1e9, al = 0.0, si = -1.0;
  for (int i = 0; i < 64; i++) {
    if (i >= count || i >= streamMost) break;
    int k = start + i;
    ivec2 t = ivec2((k % 1024) * 2, 1 + k / 1024);
    vec4 A = texelFetch(tStreamSeg, t, 0), B = texelFetch(tStreamSeg, t + ivec2(1, 0), 0);
    vec2 ab = A.zw - A.xy, ap = p - A.xy;
    float h = clamp(dot(ap, ab) / max(dot(ab, ab), 1e-14), 0.0, 1.0);
    float d = length(ap - ab * h);
    if (d < best) { best = d; al = B.x + h * length(ab); si = B.y; dir = ab / max(length(ab), 1e-12); side = ab.x * ap.y - ab.y * ap.x < 0.0 ? -1.0 : 1.0; }
  }
  return vec3(best, al, si);
}`;

const TOWNS = /* glsl */ `
#define TOWN_MAX ${TOWN_MAX}
#define LANE_MAX ${LANE_MAX}
uniform int townCount, laneCount;
uniform vec4 townLanes[LANE_MAX];
uniform float laneHalf, hedgeShadowOn, hedge3D;
uniform sampler2D tHedgeShade;
uniform vec4 hedgeShadeBox[2];

float hedgeShade(vec2 p) {
  float s = 0.0;
  for (int k = 0; k < 2; k++) {
    vec4 b = hedgeShadeBox[k];
    vec2 u = vec2(p.x - b.x, p.y - b.y) * b.z;
    if (b.w > 0.5 && u.x > 0.0 && u.x < 1.0 && u.y > 0.0 && u.y < 1.0) s = max(s, texture(tHedgeShade, vec2((float(k) + u.x) * 0.5, 1.0 - u.y)).r);
  }
  return s;
}
uniform float showTowns, townLamps;
uniform vec3 lampColor;
float townGlow = 0.0;
uniform vec4 townA[TOWN_MAX], townB[TOWN_MAX], townC[TOWN_MAX], townD[TOWN_MAX], townPit[TOWN_MAX];
const vec3 fieldWheat = ${gv3(STYLE.towns.fields.wheat)}, fieldRipe = ${gv3(STYLE.towns.fields.ripe)}, fieldVatirus = ${gv3(STYLE.towns.fields.vatirus)}, fieldVeg = ${gv3(STYLE.towns.fields.veg)}, fieldSoil = ${gv3(STYLE.towns.fields.soil)}, fieldFallow = ${gv3(STYLE.towns.fields.fallow)}, fieldPasture = ${gv3(STYLE.towns.fields.pasture)}, fieldHedge = ${gv3(STYLE.towns.fields.hedge)}, fieldShadeTint = ${gv3(STYLE.towns.fields.shade)};
const float fieldCells = ${gf(STYLE.towns.fields.cells)}, townUnit = ${gf(STYLE.towns.unitCells)};
const vec3 tgKinds[5] = vec3[5](${STYLE.towns.ground.kinds.map(gv3).join(', ')});
const vec3 tgMasses[4] = vec3[4](${STYLE.towns.ground.masses.map(gv3).join(', ')});
const vec3 tgRims[2] = vec3[2](${STYLE.towns.ground.rims.map(gv3).join(', ')});
float townWall(float th, vec4 b, vec4 c) {
  return 1.0 + 0.045 * sin(3.0 * th + b.z) + 0.03 * sin(5.0 * th + b.w) + 0.02 * sin(7.0 * th + c.x);
}

// the card and in the CPU renderer alike: the float hash12 of a large argument came out differently on the card, so

// number, 0 to 996), salt: which choice
float fh(vec2 k, float seed, int salt) {
  int si = int(seed);
  return ihash12(ivec2(k) + ivec2(si * 7 + salt * 7919, salt * 104729 - si * 13));
}
float ifbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * ivnoise(p); p = p * 2.03 + vec2(17.1, 3.7); a *= 0.5; }
  return s / 0.9375;
}
// how far out a town's farmland reaches, 1 at its rim: a blob longer along the road than across it, its rim
// wandering. ro: from the town's middle, turned to the road (x along it), cells
float farmReach(vec2 ro, float aw, float seed) {
  float rim = aw * (1.0 + 0.9 * (ifbm(ro / aw * 1.7 + seed * 3.1) - 0.5));
  return length(ro * vec2(0.86, 1.08)) / rim;
}
// the field grid at ro (cells from the town's middle, turned to the road): grid steps, the lines bent a little
vec2 fieldQ(vec2 ro, float seed) {
  vec2 q = ro / fieldCells;
  return q + (vec2(ivnoise(q * 0.31 + seed), ivnoise(q * 0.31 + seed + 7.3)) - 0.5) * 0.6;
}

// fields of wheat were completely gone, leaving us to travel through empty grassland'; Roa and Buena had run into
// one carpet): a parcel belongs to the town whose farmland reaches it most (a split weighted by each farmland's
// reach, townA w) and none lies within FARM_STRIP of the split. wc: the parcel's middle (world cells)
const float FARM_STRIP = 0.01;
bool farmClaimed(vec2 wc, vec2 town, float aw, float jitter) {
  for (int j = 0; j < TOWN_MAX; j++) {
    if (j >= townCount) break;
    vec4 o = townA[j];
    vec2 dv = town - o.xy;
    float L = length(dv);
    if (L < 1e-6 || townD[j].y < 0.5) continue;      // itself, or a town without fields
    float s = (dot(wc - o.xy, wc - o.xy) - o.w * o.w - dot(wc - town, wc - town) + aw * aw) / (2.0 * L);
    if (s < FARM_STRIP * (0.5 + jitter)) return false;   // the strip's edge ragged by whole parcels
  }
  return true;
}
// the parcel under q: the grid in blocks of two by two, a block four parcels, two long ones either way, or one big
// one. key: its id, sz: its size in grid steps, uv: where q lies in it; false where there is none (town, cs, sn:

bool parcelAt(vec2 q, float aw, float seed, float gap, vec2 town, float cs, float sn, out vec2 key, out vec2 sz, out vec2 uv) {
  vec2 bk = floor(q * 0.5), lc = q - bk * 2.0;
  float hm = fh(bk, seed, 1);
  sz = hm < 0.35 ? vec2(1.0) : hm < 0.6 ? vec2(2.0, 1.0) : hm < 0.82 ? vec2(1.0, 2.0) : vec2(2.0);
  vec2 org = floor(lc / sz) * sz;
  uv = (lc - org) / sz;
  key = bk * 2.0 + org;
  vec2 ctr = (key + sz * 0.5) * fieldCells;            // its middle, turned to the road, before the bend
  float h3 = fh(key, seed, 2);
  return farmReach(ctr, aw, seed) < 1.0 + 0.12 * (h3 - 0.5) && length(ctr) > gap + 0.5 * fieldCells * max(sz.x, sz.y)
      && fh(key, seed, 3) > 0.07
      && farmClaimed(town + vec2(cs * ctr.x - sn * ctr.y, sn * ctr.x + cs * ctr.y), town, aw, 0.9 * (fh(key, seed, 4) - 0.5));
}
// the parcel's side nearest q: a hedge on it where this is over 0.68, keyed by the side so the parcels either side agree
float sideHash(vec2 q, vec2 key, vec2 sz, vec2 uv, float seed) {
  vec2 eu = min(uv, 1.0 - uv) * sz;
  return eu.x < eu.y ? fh(vec2(key.x + (uv.x < 0.5 ? 0.0 : sz.x), floor(q.y)), seed, 5)
                     : fh(vec2(floor(q.x), key.y + (uv.y < 0.5 ? 0.0 : sz.y)), seed, 6);
}

// sizes in model metres (townUnit cells each); a field grid step is fieldCells / townUnit = 68 m
float plMppMax = 1.0;                 // (round 2) metres a pixel along the ground's most squashed screen axis (set in main)
float plBallPx = 1e3;
vec3 plBallN = vec3(0.0, 1.0, 0.0);   // the hedge crown's surface normal where the view ray meets it (set by hedgeBall)
float plBallId = 0.0;                 // that tree's own hash
// one layer of brush strokes in a strip's own frame s (metres; x along the strokes, y across): strokes L long, W wide,
// in rows a little wider than a stroke, each row slid along by its own hash, each stroke jittered, turned a little,
// tapering from where the brush lands. Returns x: the stroke's tone (-1 dark .. 1 light) times its cover, y: cover
vec2 plStrokes(vec2 s, float L, float W, int salt, float seed, float mpp, float tw) {
  float aaE = clamp(6.0 * mpp / W, 0.4, 0.7);   // the dab's edge about one and a half pixels soft, never a hard step
  float rowH = W * 0.95;   // (round 2) rows overlap, so the dabs cover the ground instead of sitting on it like coins
  float r = floor(s.y / rowH);
  vec2 acc = vec2(0.0);
  for (int dr = -1; dr <= 1; dr++) {
    float rr = r + float(dr);
    float sh = fh(vec2(rr, 5.0), seed, salt) * L;
    float c0 = floor((s.x + sh) / L);
    for (int dc = -1; dc <= 1; dc++) {
      float cc = c0 + float(dc);
      float h1 = fh(vec2(cc, rr), seed, salt + 1), h2 = fh(vec2(cc, rr), seed, salt + 2), h3 = fh(vec2(cc, rr), seed, salt + 3);
      vec2 ctr = vec2((cc + 0.5) * L - sh + (h1 - 0.5) * 0.45 * L, (rr + 0.5) * rowH + (h2 - 0.5) * 0.5 * rowH);
      float len = L * (0.6 + 0.5 * h3), wid = W * (0.75 + 0.5 * h2), ang = (h1 - 0.5) * tw;
      vec2 d = s - ctr;
      d = vec2(cos(ang) * d.x + sin(ang) * d.y, -sin(ang) * d.x + cos(ang) * d.y);
      float u = d.x / (0.5 * len);
      vec2 eq = vec2(u, d.y / (0.5 * wid * clamp(1.0 - 0.3 * u, 0.4, 1.3)));
      float ea = atan(eq.y, eq.x);
      // (round 2) a broken edge: the dab's outline pushed in and out by its own hash, never a clean ellipse
      float e = length(eq) * (1.0 + 0.11 * sin(3.0 * ea + h1 * 6.2831853) + 0.06 * sin(5.0 * ea + h2 * 6.2831853));
      float cov = 1.0 - smoothstep(1.0 - aaE, 1.0, e);
      // (round 2) the tone runs continuously from dark to light (two fixed tones read as coins)
      if (cov > acc.y) acc = vec2((h3 - 0.5) * 2.3 * cov, cov);
    }
  }
  return acc;
}
// a brush layer that shows only while its strokes are wider than about two pixels (mpp: metres a pixel), so far off it
// fades to its average (no tone: the field's own colour) before it can shimmer
float plLayerT(vec2 s, float L, float W, int salt, float seed, float mpp, float tw) {
  // judged on the most squashed screen axis (a low view foreshortens the ground): a dab fades before its thin side
  // is under two pixels however it lies, so nothing turns into hairlines that shimmer
  mpp = max(mpp, plMppMax);
  float vis = smoothstep(2.0, 4.5, W / max(mpp, 1e-6));
  if (vis <= 0.0) return 0.0;
  return plStrokes(s, L, W, salt, seed, mpp, tw).x * vis;
}
float plLayer(vec2 s, float L, float W, int salt, float seed, float mpp) { return plLayerT(s, L, W, salt, seed, mpp, 0.22); }
// a light tone warms towards sunlit yellow, a dark one cools towards blue-green (the background painters' rule)
vec3 plTone(vec3 c, float t, float amt) {
  vec3 warm = vec3(1.10, 1.06, 0.84), cool = vec3(0.84, 0.94, 1.04);
  return c * mix(vec3(1.0), t > 0.0 ? warm : cool, clamp(abs(t) * amt, 0.0, 1.0));
}
const float PL_M = 68.0;
const float HEDGE_TREE_SP = 0.15, HEDGE_TREE_R = 0.075;   // trees along a hedge: spacing and radius, grid steps

// cell: the bend is coarse (a cell 3.2 grid steps), so a ray's points and the crowns near it mostly share the same
// four corner hashes (the values are ivnoise's, the hashes taken once)
ivec2 bendCell0 = ivec2(-2147483647), bendCell1 = ivec2(-2147483647);
vec4 bendH0 = vec4(0.0), bendH1 = vec4(0.0);
float bendNoise(vec2 p, bool second) {
  ivec2 i = ivec2(floor(p));
  if (!second && i != bendCell0) {
    bendCell0 = i;
    bendH0 = vec4(ihash12(i), ihash12(i + ivec2(1, 0)), ihash12(i + ivec2(0, 1)), ihash12(i + ivec2(1, 1)));
  }
  if (second && i != bendCell1) {
    bendCell1 = i;
    bendH1 = vec4(ihash12(i), ihash12(i + ivec2(1, 0)), ihash12(i + ivec2(0, 1)), ihash12(i + ivec2(1, 1)));
  }
  vec4 h = second ? bendH1 : bendH0;
  vec2 f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h.x, h.y, u.x), mix(h.z, h.w, u.x), u.y);
}
vec2 fieldBend(vec2 q, float seed) {
  return (vec2(bendNoise(q * 0.31 + seed, false), bendNoise(q * 0.31 + seed + 7.3, true)) - 0.5) * 0.6;
}
// the crowns of the trees along the hedges, balls standing a little over the field: where the ray along dir passes
// the point x (world cells), dy cells over the crowns' middle and sk along the ray from the ground. Each crown it meets:
// x the light on it there (n.sun), y how far out on it (0 middle, 1 rim), z cover, w its middle's place along the
// ray (larger: further up it, towards the camera). F keeps the crown furthest up the ray, B the one that covers most
// behind it (it shows past F's rim): the nearer crown hides the one behind; Fid, Bid: which trees they are (line and
// place along it), so two crowns side by side are never taken for one. no and yes: the last two tree spots this
// ray found bare and standing (line and place along it), so a spot is tested once a ray. Looks at the crowns near x only (both
// parcels beside the nearest grid lines, 0.25 grid steps across them, the three nearest along them: a crown is found

// crown reaches (1 + soft) 1.16 radii (with the far crowns' softer rim, up to 1.74; the nearest two along the row
// found a crown from 1.7 radii only, short of that with the points two radii apart)
void hedgeBall(vec2 x, float dy, float sk, vec3 dir, vec2 p, float gh, float gx, vec2 gxs, vec2 town, float cs, float sn, float aw, float seed, float gap, float soft, float camD, inout vec4 F, inout vec4 B, inout vec2 Fid, inout vec2 Bid, inout vec4 no, inout vec4 yes) {
  vec2 o = x - town;

  // wide each side, at most half its radius (a small far crown's rim, 0.04 of a radius, was under a pixel: as the
  // crowns crept across the far rows its pixels flipped, the drift's repeat flicker)
  float sMax = camD > 0.0 ? min(0.5, max(soft, 2.0 * camD / pxPerRadT / (0.8 * HEDGE_TREE_R * fieldCells))) : soft;
  float hl = length(dir.xz), reach = (1.0 + sMax) * 1.16;
  vec2 q = vec2(cs * o.x + sn * o.y, -sn * o.x + cs * o.y) / fieldCells;
  q += fieldBend(q, seed);                                   // fieldQ
  for (int j = 0; j < 2; j++) {
    float L = floor((j == 0 ? q.x : q.y) + 0.5), off = (j == 0 ? q.x : q.y) - L;
    if (abs(off) > 0.25) continue;
    float al = j == 0 ? q.y : q.x, ti0 = floor(al / HEDGE_TREE_SP);
    for (int t = 0; t < 3; t++) {
      float ti = ti0 + float(t) - 1.0;
      float th = fh(vec2(ti, L), seed, 7 + j);
      if (th <= 0.25) continue;                                        // a gap in the row
      float rr = HEDGE_TREE_R * (0.8 + 0.4 * fh(vec2(ti, L), seed, 9 + j));
      float ca = (ti + 0.5 + (th - 0.6) * 0.4) * HEDGE_TREE_SP;
      float r = rr * fieldCells;

      // slope over one less it (the slope is under 0.56 anywhere, 0.6 * 0.31 times the noise's 1.5 on each axis), and
      // seen from above a ray passing further off than the radius misses the ball
      vec2 oq = j == 0 ? vec2(q.x - L, al - ca) : vec2(al - ca, q.y - L);
      vec2 oa = vec2(cs * oq.x - sn * oq.y, sn * oq.x + cs * oq.y) * fieldCells;
      if (hl > 1e-4 && abs(oa.x * dir.z - oa.y * dir.x) > (reach * r + 1.3 * length(oa)) * hl) continue;

      // u = c - bend(u); the bend's slope is under 0.3), so the crown stands in one place whichever point of the ray
      // looks for it (the grid's offset taken as a world offset moved it with the looking point)
      vec2 cq = j == 0 ? vec2(L, ca) : vec2(ca, L), u = cq;
      for (int it = 0; it < 2; it++) u = cq - fieldBend(u, seed);
      vec2 ro = u * fieldCells, cwp = town + vec2(cs * ro.x - sn * ro.y, sn * ro.x + cs * ro.y);
      vec2 ow = x - cwp;
      // seen from above the ray passes the middle further off than the ball's radius: it misses it
      if (hl > 1e-4 && abs(ow.x * dir.z - ow.y * dir.x) > reach * r * hl) continue;

      // on the ground at p (gh), so on a slope a crown is not drawn higher behind it than in front: first on the plane
      // of the mesh's triangle at x (gx, gxs), then, for a near pass, on its own triangle
      vec3 v = vec3(ow.x, dy - (gx - gh) + dot(gxs, ow), ow.y);
      vec3 pv = v - dot(v, dir) * dir;
      float dd = length(pv) / r;
      if (dd > reach + 0.6) continue;
      vec2 cgs;
      v.y = dy - (drawnGround(cwp, p, cgs) - gh);
      pv = v - dot(v, dir) * dir;
      dd = length(pv) / r;
      // (painted look) a leafy outline: the rim pushed in and out in clumps round the crown, fixed to the tree
      vec3 rt = normalize(cross(dir, vec3(0.0, 1.0, 0.0)) + vec3(1e-5)), up2 = cross(rt, dir);
      float an2 = atan(dot(pv, up2), dot(pv, rt)), tph = fh(vec2(ti, L), seed, 21 + j) * 6.2831853;
      float bump = 0.06 * sin(4.0 * an2 + tph) + 0.045 * sin(7.0 * an2 + 2.1 * tph) + 0.03 * sin(11.0 * an2 + 3.7 * tph) + 0.02 * sin(17.0 * an2 + 5.3 * tph);
      float sc = sk - dot(v, dir);
      float rpx = camD > 0.0 ? r * pxPerRadT / max(camD - sc, 1e-6) : 1e3;   // its radius in sample pixels
      bump *= smoothstep(3.0, 10.0, rpx);                     // the outline's 4 to 17 lobes, gone on a crown too small for them
      dd /= 1.0 + bump;
      float se = camD > 0.0 ? min(0.5, max(soft, 2.0 * max(camD - sc, 0.0) / pxPerRadT / r)) : soft;
      float cov = rstep(1.0 + se, 1.0 - se, dd);
      vec2 tid = vec2(L * 2.0 + float(j), ti);
      bool isF = F.z > 0.0 && tid == Fid, front = !isF && (F.z <= 0.0 || sc > F.w);
      if (cov <= 0.0 || (isF && cov <= F.z) || (!isF && !front && (F.z >= 1.0 || cov <= B.z))) continue;
      if (tid == no.xy || tid == no.zw) continue;
      if (tid != yes.xy && tid != yes.zw) {
        // the tree stands where its own spot on the line has a hedge, on a parcel either side of it, so a crown is
        // whole wherever it is seen from
        bool on = false;
        for (int s2 = 0; s2 < 2; s2++) {
          vec2 sq = j == 0 ? vec2(L + (s2 == 0 ? 0.03 : -0.03), ca) : vec2(ca, L + (s2 == 0 ? 0.03 : -0.03));
          vec2 key, sz, uv;
          if (!parcelAt(sq, aw, seed, gap, town, cs, sn, key, sz, uv)) continue;
          on = sideHash(sq, key, sz, uv, seed) >= 0.68;
          break;
        }

        vec2 cw = x - ow, rdir, sdir;
        float sside;
        vec2 uvCw = clamp(vUv + (cw - p) * tileUv, 0.001, 0.999);
        bool wetCw = textureLod(tExtra, uvCw, 0.0).a > 127.8 / 255.0 || textureLod(tSurface, uvCw, 0.0).a < 128.5 / 255.0
                   || (streamGrid.w > 0.5 && streamNear(cw, sdir, sside).x < 0.002 + r);
        bool lane = !on || wetCw || roadNear(cw, false, rdir).x < roadSurfCells + r;
        for (int k = 0; k < LANE_MAX; k++) {
          if (lane || k >= laneCount) break;
          vec4 ln = townLanes[k];
          vec2 ab = ln.zw - ln.xy;
          float hh = clamp(dot(cw - ln.xy, ab) / max(dot(ab, ab), 1e-14), 0.0, 1.0);
          if (length(cw - ln.xy - ab * hh) < laneHalf + r) { lane = true; break; }
        }
        if (lane) { no = vec4(tid, no.xy); continue; }
        yes = vec4(tid, yes.xy);
      }
      vec3 nb = normalize(pv / r + dir * sqrt(max(1.0 - dd * dd, 0.0)));
      vec4 c = vec4(dot(nb, sunDir), dd, cov, sc);

      if (isF || front) { plBallN = nb; plBallId = tph / 6.2831853; plBallPx = rpx; }
      if (isF) F = c;
      else if (front) { if (F.z > B.z) { B = F; Bid = Fid; } F = c; Fid = tid; }
      else { B = c; Bid = tid; }
    }
  }
}

// it crosses the crowns' band (their middle hc over the ground, give or take the largest radius) over a stretch
// that grows as the ray flattens, and hedgeBall finds a crown only near the point it looks at, so the ray is looked at
// about a radius apart along that stretch, each point at its own height. Looked at only where the ray crosses the
// middle, a crown lost the part a flat ray passes over or under (LESSONS B4: the near crowns cut into leaf shapes).
// The ground rises along the ray too, so the ray clears it by only cl of each cell it climbs and on a slope facing it
// meets the band further out: a crown's shadow up a hill towards the sun is longer (the band taken over flat ground
// cut those shadows off square). cl from the slope of the mesh's triangle at p, then from the ground as drawn at the
// band's middle, since the slope changes from one triangle to the next
vec4 hedgeRay(vec2 p, float gh, float hc, vec3 dir, float dens, vec2 town, float cs, float sn, float aw, float seed, float gap, float soft, float camD) {
  float sMax = camD > 0.0 ? min(0.5, max(soft, 2.0 * camD / pxPerRadT / (0.8 * HEDGE_TREE_R * fieldCells))) : soft;   // as hedgeBall
  float rmax = HEDGE_TREE_R * 1.2 * (1.0 + sMax) * 1.16 * fieldCells, up = max(dir.y, 0.02);   // the largest crown's reach
  vec2 run = dir.xz / up;                                    // ground cells along the ray per cell up
  vec2 xs;
  drawnGround(p, p, xs);
  float cl = max(1.0 - dot(xs, run), 0.25), tm = hc / cl;
  cl = max(1.0 - (drawnGround(p + run * tm, p, xs) - gh) / tm, 0.25);
  float lr = length(run) / cl;
  // the points at most two radii apart (hedgeBall finds a crown from 2.7 radii along its row, 3.3 across), so dens
  // 1.2 a cell of lr; a steep ray: the middle is enough. Crowns are drawn on rays down to about 4 degrees (lr 14 to
  // 20, the pixel then as wide as 0.6 of a radius), so up to 25 points
  float dl = dens * lr * (1.0 + sMax) * 1.16;               // the band widened by the reach, the points as far apart
  int n = dl < 0.5 ? 1 : int(clamp(ceil(dl) + 1.0, 2.0, 25.0));
  float hl = length(dir.xz), hr = HEDGE_TREE_R * fieldCells;
  vec4 F = vec4(0.0), B = vec4(0.0), no = vec4(1e9), yes = vec4(1e9);
  vec2 Fid = vec2(1e9), Bid = vec2(1e9);
  for (int k = 0; k < 25; k++) {
    if (k >= n) break;
    // from the top of the band down, so the nearest crowns come first; once one covers the ray, nothing found well
    // behind it shows
    float t = (hc + (n == 1 ? 0.0 : rmax * (1.0 - 2.0 * float(k) / float(n - 1)))) / cl;   // the ray's height over p
    if (F.z >= 1.0 && (F.w - t / up) * hl > 4.0 * hr) break;
    vec2 x = p + run * t;
    float gx = drawnGround(x, p, xs);
    hedgeBall(x, t - hc, t / up, dir, p, gh, gx, xs, town, cs, sn, aw, seed, gap, soft, camD, F, B, Fid, Bid, no, yes);
  }
  float cov = F.z + (1.0 - F.z) * B.z;                       // the near crown, and past its rim the one behind
  if (cov <= 0.0) return vec4(0.0);
  float wf = F.z / cov;
  return vec4(mix(B.xy, F.xy, wf), cov, F.w);                // w: the front crown's middle along the ray from p
}
// hedgeTree: close up, the trees on the hedges at this point: x the light on a crown (n.sun), y how far out on it,

// gives way to the town's own ground (a village under giant trees: its forest floor)
vec4 townPaint(vec2 p, float gh, float cpp, out vec3 fieldLit, out vec3 groundLit, out vec4 hedgeTree, out vec3 ringLit, out float clearing, out float snowy, out float shoreFarm) {
  vec4 r = vec4(0.0);
  shoreFarm = 0.0;
  fieldLit = vec3(0.0);
  groundLit = vec3(0.0);
  hedgeTree = vec4(0.0);
  ringLit = tgRims[0];
  clearing = 0.0;
  snowy = 0.0;   // a town whose own ground is snow keeps the lying snow round it
  for (int i = 0; i < TOWN_MAX; i++) {
    if (i >= townCount) break;
    vec4 a = townA[i];
    vec2 o = p - a.xy;
    float d = length(o);
    if (d > a.w * 1.6) continue;
    vec4 b = townB[i], tc = townC[i], kd = townD[i];
    if (b.x > 1.5) continue;

    if (townLamps > 0.0) townGlow = max(townGlow, (kd.z > 2.5 ? 0.05 : 0.18) * (1.0 - smoothstep(a.z * 0.5, a.z * 1.7, d)));
    float an = tc.y, cs = cos(an), sn = sin(an);
    vec2 ro = vec2(cs * o.x + sn * o.y, -sn * o.x + cs * o.y);
    bool walled = kd.x > 0.5, fields = kd.y > 0.5, inner = kd.z > -0.5;
    // no copses in the farmland or the town; the woods thin out towards the farmland's rim
    float fr = fields ? 1.0 - smoothstep(0.85, 1.08, farmReach(ro, a.w, b.y)) : 0.0;
    r.w = max(r.w, max(fr, 1.0 - smoothstep(a.z * 1.1, a.z * 1.5, d)));
    if (kd.y > 5.5) shoreFarm = max(shoreFarm, fr);
    float wr = inner ? a.z * townWall(atan(o.y, o.x), b, tc) : 0.0;

    float edge = walled ? cpp : max(cpp, 0.12 * a.z);
    if (inner && d < wr + edge) {
      // the ground between the buildings: cobbles about half a building metre across with worn patches, or packed
      // earth, sand or snow; far off the roofs of the flattened houses
      float ins = 1.0 - smoothstep(wr - edge, wr + edge, d);

      clearing = max(clearing, ins);
      int gk = int(kd.z + 0.5);
      vec3 g = tgKinds[gk];
      if (gk == 0) {
        float cob = 0.55 * townUnit;
        vec4 wo = worley(p / cob, 0.9);
        g *= mix(1.0, (0.88 + 0.22 * wo.w) * (1.0 - 0.3 * smoothstep(0.32, 0.5, wo.x)), 1.0 - smoothstep(0.25, 0.5, cpp / cob));
      } else if (gk == 4) {
        // the forest floor under giant trees: moss and fern in patches, leaf litter
        g *= 0.8 + 0.3 * vnoise(p / (6.0 * townUnit) + b.y) + 0.12 * vnoise(p / (1.5 * townUnit)) * (1.0 - smoothstep(0.25, 0.5, cpp / (1.5 * townUnit)));
      } else {
        if (gk == 3) snowy = max(snowy, ins);
        g *= 0.94 + 0.1 * vnoise(p / (2.5 * townUnit)) * (1.0 - smoothstep(0.25, 0.5, cpp / (2.5 * townUnit)));
      }
      g *= 0.92 + 0.1 * vnoise(p / (8.0 * townUnit));
      g = mix(g, tgMasses[int(kd.w + 0.5)] * (0.85 + 0.3 * vnoise(p / (6.0 * townUnit) + b.y)), tc.z * 0.85);
      if (ins > r.y) { groundLit = g; r.y = ins; }

      // is bigger than a pixel, their average glow beyond
      if (townLamps > 0.0) {
        float hu = 8.0 * townUnit;
        vec4 wd = worley(p / hu + b.y, 0.9);
        float dots = rstep(0.3, 0.14, wd.x) * step(0.45, wd.w);
        // and between standing houses the lamplight on the streets (cobbles and earth; open snow, sand or a forest
        // floor between few buildings far less: the Sword Sanctum's snowy ground would turn into a beige pool)
        float street = gk == 0 || gk == 1 ? 0.42 : gk == 2 ? 0.25 : 0.06;
        townGlow = max(townGlow, ins * mix(street, mix(0.34, dots, 1.0 - smoothstep(0.25, 0.6, cpp / hu)), tc.z));
      }
      if (walled) {
        float rw = max(2.6 * townUnit, 0.9 * cpp);
        float ring = tc.z * (1.0 - smoothstep(rw - cpp, rw + cpp, abs(d - wr)));
        if (ring > r.z) { r.z = ring; ringLit = tgRims[int(kd.x + 0.5) - 1]; }
      }
    }
    float gap = walled ? wr + 10.0 * townUnit : inner ? wr : 0.0;     // a strip of grass outside the wall
    if (fields && d > gap && r.x < 1.0) {
      vec2 q = fieldQ(ro, b.y);
      vec2 key, sz, uv;
      if (parcelAt(q, a.w, b.y, gap, a.xy, cs, sn, key, sz, uv)) {
        float h1 = fh(key, b.y, 11), h2 = fh(key, b.y, 12);
        // strips run along x (cut across y) or along y; on a long parcel mostly along its length
        bool ax = sz.x > sz.y ? h1 > 0.25 : sz.y > sz.x ? h1 > 0.75 : h1 > 0.5;
        float ns = 1.0 + floor(h2 * 3.0);
        float s1 = (ax ? uv.y : uv.x) * ns, k = floor(s1), fs = fract(s1);
        float id = fh(key + vec2(k * 37.0, 0.0), b.y, 13);
        vec2 eu = min(uv, 1.0 - uv) * sz;                  // to the parcel's sides, in grid steps
        float border = min(min(eu.x, eu.y), min(fs, 1.0 - fs) * (ax ? sz.y : sz.x) / ns);
        float pq = cpp / fieldCells;
        float kr = 1.0 - smoothstep(0.25, 0.5, pq * 34.0);  // rows, 34 to a grid step, fade as they near a pixel
        float row = 0.5 + 0.18 * sin((ax ? q.y : q.x) * 34.0 * 6.2831853 + 2.5 * ivnoise(q * 3.0));

        // and vegetables in smaller plots, some pasture and fallow

        // with dark woodlots between): a third wheat, the rest greens, about one parcel in nine a wood

        // with no hedges and no trees along them; kind 6 is kind 1 (its farmland also covers a low shore: shoreFarm)
        float fk = kd.y > 5.5 ? 1.0 : kd.y;
        bool bare = fk > 4.5, heart = fk > 3.5 && !bare, meadow = fk > 2.5 && fk < 3.5;
        float vat = fk > 1.5 && !meadow && !heart && !bare ? 0.08 : 0.0, w0 = meadow ? 0.22 : heart ? 0.3 : 0.66;
        float jit = 0.95 + 0.1 * fh(key + vec2(k, 0.0), b.y, 14);
        vec3 cl;
        float wood = heart ? step(fh(key, b.y, 15), 0.11) : 0.0;
        if (wood > 0.5) cl = fieldHedge * (0.78 + 0.3 * ivnoise(q * 9.0)) * mix(1.0, 0.86 + 0.28 * ivnoise(q * 60.0), kr);
        else if (heart && id >= w0 && id < 0.8) cl = mix(mix(fieldVeg, fieldPasture, smoothstep(0.3, 0.55, id)), mix(fieldPasture, fieldWheat, 0.4), smoothstep(0.6, 0.75, id)) * (0.92 + 0.14 * fh(key + vec2(k, 0.0), b.y, 16)) * mix(1.0, 0.94 + 0.1 * row, kr);
        else if (id < w0) cl = mix(fieldWheat, fieldRipe, smoothstep(0.15, 0.85, fh(key + vec2(k, 0.0), b.y, 17))) * mix(1.0, 0.92 + 0.12 * row, kr);
        else if (id < w0 + vat) cl = mix(fieldVatirus, fieldVeg, (1.0 - row) * 0.4 * kr);
        else if (id < (meadow ? 0.84 : 0.78 + vat)) cl = fieldPasture * (meadow ? 0.94 + 0.12 * fh(key + vec2(k, 0.0), b.y, 16) : 1.0);
        else if (id < (meadow ? 0.9 : 0.86 + vat)) cl = mix(fieldVeg, fieldSoil, (1.0 - row) * 0.55 * kr);
        else cl = fieldFallow * mix(1.0, 0.86 + 0.18 * row, kr);
        cl *= jit;
        // ---- (painted look) ----
        float mpp = cpp / townUnit;                          // metres a pixel
        vec2 qm = q * PL_M;                                  // metres in the field grid (bent with it)
        vec2 sf = ax ? qm : qm.yx;                           // the strip's frame: x along its rows
        // 1. a soft wash across each strip: lighter and warmer at one end, darker and cooler at the other, its way

        float wa = fh(key + vec2(k * 37.0, 3.0), b.y, 22) * 6.2831853, ws = 0.18 + 0.2 * fh(key + vec2(k, 9.0), b.y, 23);
        vec2 lu = (uv - 0.5) * sz;
        float wt = clamp(dot(lu, vec2(cos(wa), sin(wa))) / max(0.5 * length(sz), 0.5), -1.0, 1.0);
        cl = plTone(cl, wt, ws * 1.6) * (1.0 + ws * wt * (wt < 0.0 ? 1.1 : 0.6));
        // 2. a broad wash over the farmland, 250 m and 90 m across, pinned to the ground (moisture, the soil, a
        //    painter's second pass), crossing the field borders as the ground under them does
        vec2 rm = ro / townUnit;
        float bw = (ivnoise(rm / 250.0 + b.y) - 0.5) * 2.0 * 0.7 + (ivnoise(rm / 90.0 + b.y + 3.1) - 0.5) * 2.0 * 0.3;
        cl = plTone(cl, bw, 0.3) * (1.0 + 0.08 * bw);
        // 3. brush dabs along the rows in three sizes, 9 x 3 m, 3 x 1 m and 0.9 x 0.3 m, each shown only while two
        //    pixels wide or more (so far off a field keeps its own colour, near it gains finer dabs, never mush)
        // rows crops lay their dabs along the rows; pasture and fallow turn them every way a little (twist 0.9 rad)
        bool rowCrop = id < (meadow ? 0.84 : 0.78 + vat) ? id < w0 + vat : id < (meadow ? 0.9 : 0.86 + vat);
        float tw = rowCrop ? 0.22 : 0.45;
        float st3 = plLayerT(sf, 8.0, 2.4, 30, b.y, mpp, tw) * 0.6 + plLayerT(sf + 7.3, 2.6, 0.8, 40, b.y, mpp, tw) * 0.5
                  + plLayerT(sf + 2.9, 0.8, 0.25, 50, b.y, mpp, tw) * 0.55 + plLayerT(sf + 1.3, 0.28, 0.09, 55, b.y, mpp, tw) * 0.5;
        bool warmCrop = id < w0 || id >= (meadow ? 0.9 : 0.86 + vat);
        // the dabs come and go in patches about 40 m across (a painter works some passages, leaves others as a wash)
        float dm = 0.5 + 0.9 * smoothstep(0.3, 0.75, ivnoise(qm / 40.0 + 17.0 + key * 0.37));
        st3 *= dm;
        st3 = clamp(st3, -1.2, 1.2);

        // dabs go deeper than light ones lift, and swing harder to blue-green
        bool soilCrop = id >= (meadow ? 0.84 : 0.78 + vat);   // vegetables on soil and fallow: browns stay clean
        // wheat and fallow are flecked with light (the anime's sunlit wheat), the greens broken by dark
        float dk = st3 < 0.0 ? (warmCrop ? 0.3 : soilCrop ? 0.34 : 0.55) : (warmCrop ? 0.62 : 0.34);
        cl = plTone(cl, st3 + (warmCrop ? 0.3 : -0.05) * abs(st3), 2.0) * (1.0 + dk * st3);

        cl = max(mix(vec3(dot(cl, vec3(0.3, 0.59, 0.11))), cl, 1.22), 0.0);
        // 4. the edges ragged by hand: each side wanders in and out by up to 0.6 m over 5 m and 1.5 m, along that side
        bool xs = eu.x < eu.y;                               // nearest side runs along y
        float al2 = (xs ? qm.y : qm.x) + (xs ? key.x : key.y) * 13.0;
        float ragN = ((ivnoise(vec2(al2 / 5.0, 1.0)) - 0.5) * 0.9 + (ivnoise(vec2(al2 / 1.5, 4.0)) - 0.5) * 0.45) * (1.0 - smoothstep(0.02, 0.06, pq));
        // a darker, cooler margin along the edge, about 4 m in (the anime's fields read by their darker edges)
        float rim = (1.0 - smoothstep(0.0, 0.07, border)) * (1.0 - smoothstep(0.02, 0.08, pq));
        rim *= rim;
        cl = plTone(cl, -1.0, 0.7 * rim) * (1.0 - 0.4 * rim);
        // between the parcels a strip of grass, and on some of the parcels' sides a dark hedge, keyed by the side
        // so the parcels either side agree
        float side = sideHash(q, key, sz, uv, b.y);
        // (painted look) not every side has the same grass band: a third none (the two crops meet in a soft seam,
        // both sides easing to the same middle colour over 2 m), the rest a band 0.6 to 1.4 m wide, by the side's hash
        float sideW = side < 0.33 ? 0.0 : 0.6 + 0.8 * fract(side * 7.31);
        float sw2 = 0.014 * sideW * (1.0 + ragN), fade = 1.0 - smoothstep(0.04, 0.1, pq);
        float strip = sideW > 0.0 ? (1.0 - smoothstep(sw2 - pq, sw2 + pq, border)) * fade : 0.0;
        float seam = (1.0 - smoothstep(0.008 * (1.0 + ragN) - pq, 0.008 * (1.0 + ragN) + pq, min(eu.x, eu.y))) * fade * (sideW > 0.0 ? 0.0 : 1.0);
        cl = mix(cl, mix(fieldWheat, fieldPasture, 0.55) * 0.82, seam * 0.6);
        float hedge = step(0.68, side) * (1.0 - smoothstep(0.02 * (1.0 + 0.6 * ragN) - pq, 0.02 * (1.0 + 0.6 * ragN) + pq, min(eu.x, eu.y))) * fade * (bare ? 0.0 : 1.0);
        vec3 gstrip = plTone(fieldPasture * 0.98, plLayer(sf.yx + 1.7, 3.0, 1.0, 60, b.y, mpp) + plLayer(sf.yx + 4.1, 0.9, 0.3, 70, b.y, mpp) * 0.6, 0.8);
        cl = mix(cl, gstrip, strip * 0.9);
        cl = mix(cl, fieldHedge * vec3(0.62, 0.74, 0.86) * (0.8 + 0.3 * ivnoise(q * 40.0)), hedge);
        // parcels smaller than a few pixels: their mean colour, so the patchwork does not shimmer
        cl = mix(cl, heart ? mix(mix(fieldWheat, fieldPasture, 0.62), fieldHedge, 0.12) : mix(fieldWheat, fieldPasture, meadow ? 0.8 : 0.35), smoothstep(0.2, 0.5, pq));
        fieldLit = cl;
        r.x = 1.0;
        // (painted look) the farmland's outer edge melts into the open grass: where the parcel across the nearest side
        // is missing, the field fades out over about 10 m, the edge wandering by up to 5 m (7 m and 2.3 m waves)
        if (pq < 0.08) {
          vec2 nq = q + (xs ? vec2(uv.x < 0.5 ? -0.3 : 0.3, 0.0) : vec2(0.0, uv.y < 0.5 ? -0.3 : 0.3));
          vec2 nk, nsz, nuv;
          if (!parcelAt(nq, a.w, b.y, gap, a.xy, cs, sn, nk, nsz, nuv)) {
            float ragO = (ivnoise(vec2(al2 / 9.0, 21.0)) - 0.5) * 0.14 + (ivnoise(vec2(al2 / 3.0, 25.0)) - 0.5) * 0.025;
            float fw2 = clamp(pq * 2.0, 0.04, 0.15);   // the edge's softness: about 2 pixels, never more than 10 m, never under 0.8 m
            float fe = smoothstep(0.075 - fw2, 0.075 + fw2, max(min(eu.x, eu.y) - 0.02, 0.0) + ragO);
            r.x = max(mix(1.0, fe, 1.0 - smoothstep(0.03, 0.08, pq)), hedge);
          }
        }
      }
    }
    // close up, trees along the hedges, so the farmland is not flat: balls a little over the field, seen along the
    // view's ray (so they stand up off the ground), each with its shadow on the field away from the sun
    float hr = HEDGE_TREE_R * fieldCells, hc = 1.25 * hr;
    float tk = (1.0 - smoothstep(0.3, 0.6, cpp / hr)) * (1.0 - smoothstep(0.04, 0.1, cpp / fieldCells));

    // (whose pixel steps jump from one 2x2 quad to the next at a grazing angle) a crown faded in stripes and they
    // moved with the camera. The crowns are looked for wherever the nearest one the ray could meet (the band reaches
    // about 3 radii up, on ground rising towards the camera up to twice as far) is big enough
    vec3 vdir = normalize(cameraPos - vec3(p.x, gh, p.y));
    float camD = length(cameraPos - vec3(p.x, gh, p.y)), sNear = min(camD, 6.0 * hr / max(vdir.y, 0.02));
    float tkN = 1.0 - smoothstep(0.3, 0.6, (camD - sNear) / pxPerRadT / hr);

    if (hedge3D > 0.5 && fields && (kd.y < 4.5 || kd.y > 5.5) && tk > 0.0 && d > gap && hedgeTree.w == 0.0) hedgeTree.w = hedgeShade(p) * tk;
    if (hedge3D < 0.5 && fields && (kd.y < 4.5 || kd.y > 5.5) && max(tk, tkN) > 0.0 && d > gap && hedgeTree.z + hedgeTree.w == 0.0) {
      vec4 cb = hedgeRay(p, gh, hc, vdir, 1.2, a.xy, cs, sn, a.w, b.y, gap, 0.04, camD);
      float tkc = 1.0 - smoothstep(0.3, 0.6, max(camD - cb.w, 0.0) / pxPerRadT / hr);
      vec3 keepN = plBallN;                                  // the painted look's crown normal and tree, from the view
      float keepId = plBallId, keepPx = plBallPx;
      // under a crown that covers the pixel whole its shadow does not show
      vec4 sb = hedgeShadowOn < 0.5 || cb.z * tkc >= 1.0 || tk <= 0.0 ? vec4(0.0) : hedgeRay(p, gh, hc, sunDir, 1.0, a.xy, cs, sn, a.w, b.y, gap, 0.3, 0.0);
      plBallN = keepN; plBallId = keepId; plBallPx = keepPx;
      hedgeTree = vec4(cb.x, cb.y, cb.z * tkc, sb.z * tk);
    }
  }
  return r;
}`;

const TERRAIN_FRAG = /* glsl */ `${HEADER}
uniform mat4 viewMatrix;
#define REGION_MAX 64
uniform sampler2D tSurface, tCover, tExtra, tZones, tRegions, tRegionIds;
uniform sampler2D tHeight;
uniform float meshStride, tileUv;
const float canopyCells = ${gf(STYLE.forest.canopyCells)};
uniform float pxPerRadT;
uniform float regionPx;
uniform vec2 showRegions;               // countries, race lands: 0 hidden, 1 shown
const vec3 regionInk = ${gv3(STYLE.regions.ink)};
uniform float regionField, regionDash;
const float regionTint = ${gf(STYLE.regions.tint)}, regionTintFar = ${gf(STYLE.regions.tintFar)}, regionGlow = ${gf(STYLE.regions.glow)}, regionGlowCells = ${gf(STYLE.regions.glowCells)}, borderPx = ${gf(STYLE.regions.borderPx)}, borderCells = ${gf(STYLE.regions.borderCells)};
const vec3 regionPaper = ${gv3(STYLE.regions.paper)};
const float regionGlowFar = ${gf(STYLE.regions.glowFar)};
uniform vec4 zoneScale;
uniform vec3 sunDir, sunColor, cameraPos;
uniform float sunTint;
uniform float time, seaLevel, celT, celS, celMid, celMidMix, waterStepCells;
const vec3 grassLit = ${gv3(STYLE.grass.lit)}, grassWarm = ${gv3(STYLE.grass.litWarm)}, grassCool = ${gv3(STYLE.grass.litCool)}, grassShade = ${gv3(STYLE.grass.shade)};
const vec3 forestLit = ${gv3(STYLE.forest.lit)}, forestShade = ${gv3(STYLE.forest.shade)}, forestGap = ${gv3(STYLE.forest.gap)};
const float crownCells = ${gf(STYLE.forest.crownCells)}, treeCells = ${gf(STYLE.forest.treeCells)};
const vec3 rockLit = ${gv3(STYLE.rock.lit)}, rockShade = ${gv3(STYLE.rock.shade)}, rockCrevice = ${gv3(STYLE.rock.crevice)};
const vec3 snowLit = ${gv3(STYLE.snow.lit)}, snowShade = ${gv3(STYLE.snow.shade)};
const float snowFrom = ${gf(STYLE.snow.fromCells)}, snowFull = ${gf(STYLE.snow.fullCells)};
const vec3 sandLit = ${gv3(STYLE.sand.lit)}, sandShade = ${gv3(STYLE.sand.shade)}, lineColor = ${gv3(STYLE.line.color)};
const vec3 inlandShallow = ${gv3(STYLE.inland.shallow)}, inlandDeep = ${gv3(STYLE.inland.deep)}, inlandShore = ${gv3(STYLE.inland.shore)};
const vec3 aridGrassLit = ${gv3(STYLE.zones.arid.grassLit)}, aridGrassShade = ${gv3(STYLE.zones.arid.grassShade)}, aridRockLit = ${gv3(STYLE.zones.arid.rockLit)}, aridRockShade = ${gv3(STYLE.zones.arid.rockShade)}, aridSandLit = ${gv3(STYLE.zones.arid.sandLit)}, aridSandShade = ${gv3(STYLE.zones.arid.sandShade)};
const vec3 barrenEarthLit = ${gv3(STYLE.zones.barren.earthLit)}, barrenEarthWarm = ${gv3(STYLE.zones.barren.earthWarm)}, barrenEarthShade = ${gv3(STYLE.zones.barren.earthShade)}, barrenRockLit = ${gv3(STYLE.zones.barren.rockLit)}, barrenRockShade = ${gv3(STYLE.zones.barren.rockShade)}, barrenCrevice = ${gv3(STYLE.zones.barren.crevice)};
const vec3 barrenForestLit = ${gv3(STYLE.zones.barren.forestLit)}, barrenForestShade = ${gv3(STYLE.zones.barren.forestShade)}, lushSlopeLit = ${gv3(STYLE.zones.lush.slopeLit)}, lushSlopeShade = ${gv3(STYLE.zones.lush.slopeShade)};
const float lushTreeLine = ${gf(STYLE.zones.lush.treeLineCells)}, lushSnowDrop = ${gf(STYLE.zones.lush.snowDropCells)};

// tree line and how far its shaded slopes lift towards the lit green
uniform vec4 lushAreaA[4], lushAreaB[4];
uniform int lushAreaN;
const vec3 coldGrassLit = ${gv3(STYLE.zones.cold.grassLit)}, coldGrassShade = ${gv3(STYLE.zones.cold.grassShade)}, coldForestLit = ${gv3(STYLE.zones.cold.forestLit)}, coldForestShade = ${gv3(STYLE.zones.cold.forestShade)}, coldRockLit = ${gv3(STYLE.zones.cold.rockLit)}, coldRockShade = ${gv3(STYLE.zones.cold.rockShade)};
const vec3 highLit = ${gv3(STYLE.highland.lit)}, highShade = ${gv3(STYLE.highland.shade)}, highScrubLit = ${gv3(STYLE.highland.scrubLit)}, highScrubShade = ${gv3(STYLE.highland.scrubShade)}, highAridLit = ${gv3(STYLE.highland.aridLit)}, highAridShade = ${gv3(STYLE.highland.aridShade)}, highBarrenLit = ${gv3(STYLE.highland.barrenLit)}, highBarrenShade = ${gv3(STYLE.highland.barrenShade)};
const vec3 highColdLit = ${gv3(STYLE.highland.coldLit)}, highColdShade = ${gv3(STYLE.highland.coldShade)}, highLushLit = ${gv3(STYLE.highland.lushLit)}, highLushShade = ${gv3(STYLE.highland.lushShade)};
const float coldSnowDrop = ${gf(STYLE.zones.cold.snowDropCells)}, coldPatches = ${gf(STYLE.zones.cold.patches)};
const float crownNear = ${gf(STYLE.towns.crownNearCells)}, roadSurfCells = ${gf(STYLE.towns.roadSurfaceCells)};
const vec3 roadDirt = ${gv3(STYLE.towns.roadDirt)};
const float treeCrownH = ${gf(STYLE.trees.crownHeight)};
${LIFT}
uniform vec2 treePx;
const vec3 treeFloor = ${gv3(STYLE.trees.floor)}, treeFloorLit = ${gv3(STYLE.trees.floorLit)};
in vec3 vWorld;
in vec2 vUv;
${NOISE}
${ROLL_GLSL}
uniform vec4 rollHole[2];
uniform int rollHoleN;

// the same two triangles per quad (landGeometry), each vertex lifted by its forest canopy as VERT lifts it. q is

// edge the edge triangle's plane goes on
float meshVertex(ivec2 k, vec2 p) {
  vec2 d = ((vec2(k) + 0.5) / float(textureSize(tHeight, 0).x) - vUv) / tileUv;
  float hv = texelFetch(tHeight, k, 0).r;
  float lift = canopyCells * clamp((texelFetch(tCover, k, 0).r - 0.3) / 0.4, 0.0, 1.0);
  return lift > 0.0 ? hv + lift * canopyLift(length(vec3(p.x + d.x, hv, p.y + d.y) - cameraPos)) : hv;
}
float drawnGround(vec2 q, vec2 p, out vec2 slope) {
  int s = int(meshStride + 0.5);
  float n = 256.0 / meshStride;
  vec2 st = ((vUv + (q - p) * tileUv) * float(textureSize(tHeight, 0).x) - 0.5) / meshStride;
  vec2 ij = clamp(floor(st), vec2(0.0), vec2(n - 1.0)), f = st - ij;
  ivec2 k = ivec2(ij) * s, kx = k + ivec2(s, 0), ky = k + ivec2(0, s);
  bool lo = f.x + f.y <= 1.0;
  float h0 = meshVertex(lo ? k : k + ivec2(s, s), p), hx = meshVertex(kx, p), hy = meshVertex(ky, p);

  vec3 rl = rollN > 0 ? rollD(q) : vec3(0.0);
  slope = (lo ? vec2(hx - h0, hy - h0) : vec2(h0 - hy, h0 - hx)) * tileUv * float(textureSize(tHeight, 0).x) / meshStride + rl.yz;
  return (lo ? h0 + (hx - h0) * f.x + (hy - h0) * f.y : h0 + (hy - h0) * (1.0 - f.x) + (hx - h0) * (1.0 - f.y)) + rl.x;
}
${COLOR}
${HAZE}
${GRADE}
${SUNLIGHT}
${ROADS}
${STREAMS}
${GLINTS}
${TOWNS}
${OUT}
vec3 unpackNormal(vec2 e) {
  vec2 xz = e * 2.0 - 1.0;
  return normalize(vec3(xz.x, sqrt(max(1.0 - dot(xz, xz), 0.0)), xz.y));
}
// gentle rolls the bake does not hold (D9), shown as a soft change of light, not a cel step
float relief(vec2 p) { return fbm(p * 1.3) * 0.05 + fbm(p * 3.7 + 4.0) * 0.018; }
// a pattern stretched along the height: projected from the side, it makes streaks that run straight down a face
float streaks(vec2 q) { return vnoise(q * vec2(46.0, 9.0)) * 0.65 + vnoise(q * vec2(106.0, 20.0) + 3.1) * 0.35; }

// (the edge between two plates) in plate units, y: the plate's id
vec2 cracks(vec2 q) {
  q += (vec2(vnoise(q * 0.35), vnoise(q * 0.35 + 7.3)) - 0.5) * 0.9 + (vec2(vnoise(q * 2.7 + 3.1), vnoise(q * 2.7 + 9.4)) - 0.5) * 0.22;
  vec2 i = floor(q), f = fract(q), mg = vec2(0.0), mr = vec2(0.0);
  float md = 8.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(x, y), r = g + 0.1 + hash22(i + g) * 0.8 - f;
    float d = dot(r, r);
    if (d < md) { md = d; mr = r; mg = g; }
  }
  md = 8.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    vec2 g = mg + vec2(x, y), r = g + 0.1 + hash22(i + g) * 0.8 - f;
    if (dot(mr - r, mr - r) > 1e-5) md = min(md, dot(0.5 * (mr + r), normalize(r - mr)));
  }
  return vec2(md, hash12(i + mg + 0.53));
}
// how much a pattern of this period (cells) shows: fully once it is 40 pixels across, not at all under 16, so it
// never shimmers from afar
float showAt(float cpp, float period) { return 1.0 - smoothstep(1.0 / 40.0, 1.0 / 16.0, cpp / period); }
// a round crown lit from the sun's side; o is from its centre to this point, both in crown-grid units.
// x: how much the crown covers this point, y: its light
vec2 crown(vec2 o, float r, vec3 n, float shadow) {
  float inside = rstep(r + 0.04, r - 0.04, length(o));
  vec2 u = o / r;
  vec3 cn = normalize(vec3(u.x, sqrt(max(1.0 - dot(u, u), 0.05)), u.y));
  cn = normalize(cn + n * 0.3);
  return vec2(inside, cel(dot(cn, sunDir), 0.12, 0.08) * shadow);
}
// lone trees and copses on open grass: crowns on a jittered grid, each kept where the density allows, each with
// its shadow on the side away from the sun. x: crown cover, y: crown light, z: shadow on the grass, w: tint
vec4 trees(vec2 p, float density, vec3 n, float shadow) {
  vec2 q = p / treeCells, i = floor(q), f = fract(q), away = -normalize(sunDir.xz + 1e-4);
  vec4 t = vec4(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(x, y), id = i + g;
    if (hash12(id + 0.71) > density) continue;
    vec2 o = f - (g + 0.5 + (hash22(id) - 0.5) * 0.7);
    float r = 0.24 + 0.14 * hash12(id + 0.13);
    t.z = max(t.z, rstep(r + 0.03, r - 0.03, length(o - away * r * 0.9)));
    vec2 c = crown(o, r, n, shadow);
    if (c.x > t.x) t = vec4(c, t.z, hash12(id + 0.37));
  }
  return t;
}
${CROWNS}
float keepSafe(float fwP, float period) { return 1.0 - smoothstep(0.25, 0.5, fwP / period); }
float keepCam(float cppC, float period) { return 1.0 - smoothstep(0.22, 0.46, cppC / period); }
float plLayerCam(vec2 s, float L, float W, int salt, float seed, float mppC, float tw) {
  float vis = smoothstep(1.8, 4.0, W / max(mppC, 1e-6));
  if (vis <= 0.0) return 0.0;
  return plStrokes(s, L, W, salt, seed, mppC, tw).x * vis;
}
void crownBallsLeafy(vec3 W, vec3 d, vec3 nc, float sk, bool k3, float cone, float eg, float leafAmt, out vec4 A, out vec4 B, out float occA) {
  A = vec4(0.0); B = vec4(0.0);
  float tA = 1e9, tB = 1e9;
  vec2 cA = vec2(0.0);
  vec2 P = W.xz / sk, sl = -nc.xz / nc.y;
  float L = length(d.xz);
  vec2 back = L > 1e-5 ? -d.xz / L : vec2(0.0);
  float rmax = k3 ? 0.74 : 0.6, g = L > 1e-5 ? max((-d.y + dot(sl, d.xz)) / L, 1e-3) : 1e3;
  float sb = min(1.0, CROWN_REACH * g / ((ballLift + 1.0) * rmax)), sc = min(1.0, CROWN_REACH * g / (coneShape.y * rmax));
  float reach = L > 1e-5 ? min(max((ballLift + 1.0) * sb, cone > 0.0 ? coneShape.y * sc : 0.0) * rmax / g, CROWN_REACH) : 0.0;
  vec2 E = P + back * reach;
  vec2 lo = floor(min(P, E) - 1.3), hi = floor(max(P, E) + 1.3);
  for (int j = 0; j < 8; j++) {
    float cy = lo.y + float(j);
    if (cy > hi.y) break;
    for (int i = 0; i < 8; i++) {
      float cx = lo.x + float(i);
      if (cx > hi.x) break;
      vec2 cf = vec2(cx, cy), m = cf + 0.5 - P;
      if (length(m - back * clamp(dot(m, back), 0.0, reach)) > 1.45) continue;
      vec2 foot; float r, id; bool conif;
      crownOf(cf, k3, cone, foot, r, id, conif);
      vec2 o = cf + foot - P;
      vec3 F = vec3(o.x, dot(sl, o), o.y);
      float t, cov, z;
      vec3 nn;
      if (conif) {
        float a = coneShape.x * r * (k3 ? 1.0 : 1.15), hc = coneShape.y * r * sc, k2 = (a / hc) * (a / hc);
        vec3 T = F + vec3(0.0, hc, 0.0);
        float qa = d.x * d.x + d.z * d.z - k2 * d.y * d.y;
        float qb = d.x * T.x + d.z * T.z - k2 * d.y * T.y;
        float qc = T.x * T.x + T.z * T.z - k2 * T.y * T.y;
        float disc = qb * qb - qa * qc;
        if (disc < 0.0 || abs(qa) < 1e-6) continue;
        float sq = sqrt(disc);
        t = 1e9;
        for (int s = 0; s < 2; s++) {
          float tt = (qb + (s == 0 ? -sq : sq)) / qa, uy = d.y * tt - T.y;
          if (uy <= 0.0 && uy >= -hc && tt < t) t = tt;
        }
        if (t > 0.0) continue;
        vec3 u = d * t - T;
        nn = normalize(vec3(u.x, -k2 * u.y, u.z));
        cov = 1.0;
        z = 1.0 + u.y / hc;
      } else {
        vec3 C = F + vec3(0.0, ballLift * r * sb, 0.0), Cs = vec3(C.x, C.y / sb, C.z), ds = vec3(d.x, d.y / sb, d.z);
        float qa = dot(ds, ds), b = dot(Cs, ds), q = max(dot(Cs, Cs) - b * b / qa, 0.0), dist = sqrt(q);
        if (dist > r * 1.25 + eg) continue;
        float rL = r;
        if (leafAmt > 0.0) {
          vec3 rt = normalize(cross(ds, vec3(0.0, 1.0, 0.0)) + vec3(1e-5)), up2 = normalize(cross(rt, ds));
          vec3 pv = ds * (b / qa) - Cs;
          float an = atan(dot(pv, up2), dot(pv, rt)), ph = id * 6.2831853;
          float bump = leafAmt * (0.08 * sin(5.0 * an + ph) + 0.055 * sin(8.0 * an + 2.3 * ph) + 0.035 * sin(13.0 * an + 4.1 * ph));
          rL = r * (1.0 + bump);
        }
        if (dist > rL + eg) continue;
        t = (b - sqrt(max(rL * rL - q, 0.0) * qa)) / qa;
        if (t > 0.0) continue;
        vec3 X = ds * t - Cs;
        nn = normalize(vec3(X.x, X.y / sb, X.z));
        cov = rstep(rL + eg, rL - eg, dist);
        z = clamp((X.y + ballLift * rL) / ((ballLift + 1.0) * rL), 0.0, 1.0);
      }
      float gapC = conif ? 0.0 : smoothstep(0.42, 0.58, worley(nn.xz * 2.4 + id * 29.0, 0.85).x) * leafAmt * 0.24;
      float clp = (ivnoise(nn.xz * 2.8 + id * 37.0) - 0.5) * 0.9 + (ivnoise(nn.xy * 5.5 + id * 13.0) - 0.5) * 0.45;
      float bough = conif ? sin(9.0 * atan(nn.z, nn.x) + id * 6.2831853) * 0.14 : 0.0;
      float dSun = dot(normalize(nn + nc * 0.3), sunDir) + leafAmt * (clp * (conif ? 0.22 : 0.44) + bough);
      vec4 hit = vec4(cov, dSun, crownDark(nn, -d, z) * (1.0 - gapC), id);
      if (t < tA) { B = A; tB = tA; A = hit; tA = t; cA = cf; }
      else if (t < tB) { B = hit; tB = t; }
    }
  }
  occA = tA < 1e8 ? crownShadow(d * tA, P, cA, sl, k3, cone, sb, sc) : 0.0;
}
vec3 crownToneLeafy(vec4 c, vec3 fl, vec3 fs, float shadow, float warmHi, out vec3 shade) {
  vec3 tint = mix(vec3(0.86, 0.98, 0.98), vec3(1.14, 1.08, 0.82), c.w);
  shade = fs * tint * c.z;
  float hi = cel(c.y, 0.46, 0.08) * shadow * warmHi;
  vec3 lit = mix(fs, fl * tint, cel(c.y, 0.12, 0.08) * shadow);
  lit = mix(lit, fl * tint * vec3(1.25, 1.20, 0.82), hi * 0.65);
  return lit * c.z;
}
void main() {
  vec4 su = texture(tSurface, vUv), co = texture(tCover, vUv), ex = texture(tExtra, vUv);

  float highland = clamp(ex.r * 2.0, 0.0, 1.0), mtnRock = clamp(ex.r * 2.0 - 1.0, 0.0, 1.0);
  vec3 n = unpackNormal(su.xy);        // the ground as baked
  vec3 ns = unpackNormal(ex.yz);       // smoothed: the cel light and the outlines follow the big shapes
  float curv = su.z * 2.0 - 1.0;       // > 0 on crests, < 0 in hollows
  vec3 w = vWorld;
  float h = w.y;
  vec2 p = w.xz;

  // under a lake or river (some lake beds lie below it): the sea's surface covers it everywhere else, and at the edge
  // of the baked world the open sea (drawn without depth) would show the tiles' skirts and the sea floor
  if (h < seaLevel - 1e-4 && ex.a * 255.0 - 128.0 <= 0.0) discard;
  for (int i = 0; i < TOWN_MAX; i++) {
    if (i >= townCount) break;
    if (townPit[i].z > 0.0 && length(p - townPit[i].xy) < townPit[i].z) discard;
  }
  for (int i = 0; i < 2; i++) {
    if (i >= rollHoleN) break;
    if (p.x > rollHole[i].x && p.x < rollHole[i].z && p.y > rollHole[i].y && p.y < rollHole[i].w) discard;
  }
  float n1 = fbm(p * 1.7), n2 = fbm(p * 5.3 + 11.0), n3 = vnoise(p * 23.0);
  vec4 zn = texture(tZones, p * zoneScale.xy + zoneScale.zw);   // look zones: cold, arid, barren, lush
  float cold = zn.r, arid = zn.g, barren = zn.b;

  // Sanctum, V9.EXTRA): the two never meet, so the cold channel tells them apart
  float isCold = smoothstep(0.15, 0.4, cold);
  float sfield = smoothstep(0.1, 0.45, zn.a) * isCold, lush = zn.a * (1.0 - isCold), lushBaked = lush;

  // weight (they are not in zones.png), with their own tree line and shade
  float treeLine = lushTreeLine, shadeLift = 0.0;
  for (int i = 0; i < 4; i++) {
    if (i >= lushAreaN) break;
    float e = length((p - lushAreaA[i].xy) / lushAreaA[i].zw), wA = 1.0 - smoothstep(0.45, 1.0, e);   // a wide soft edge
    lush = max(lush, wA * (1.0 - isCold));
    treeLine = mix(treeLine, lushAreaB[i].x, wA); shadeLift = mix(shadeLift, lushAreaB[i].y, wA);
  }
  float cpp = 0.5 * (length(dFdx(p)) + length(dFdy(p))) * detailScale;     // cells per pixel (of the 2x sample, detailScale)
  float fwP = length(fwidth(p)) * detailScale;
  float dCamF = length(w - cameraPos);
  float grazeF = max(abs(dot((cameraPos - w) / max(dCamF, 1e-6), ns)), 0.20);
  float cppCam = dCamF / max(pxPerRadT, 1.0) * 0.5 * (1.0 + 1.0 / grazeF);
  float near1 = nearOf(cpp);   // close up (a drone over a town): finer detail

  // the ground as it is (steepness); the light takes it softly below, not in the cel step (a step across a gentle
  // hill drew hard dark blotches on the plain, like cloud shadows)
  vec3 nBaked = n;
  float rf = rollFade(cpp);
  vec2 rg = vec2(0.0);
  if (rf > 0.0) {
    rg = rollD(p).yz * rf;
    n = normalize(vec3(n.x / n.y - rg.x, 1.0, n.z / n.y - rg.y));
  }
  plMppMax = max(length(dFdx(p)), length(dFdy(p))) * detailScale / townUnit;
  vec3 tfLit = vec3(0.0), tgLit = vec3(0.0), trLit = vec3(0.0);
  vec4 tp = vec4(0.0), ht = vec4(0.0);
  float tclear = 0.0, tsnow = 0.0, tshore = 0.0;
  if (showTowns > 0.5 && townCount > 0) tp = townPaint(p, h, cpp, tfLit, tgLit, ht, trLit, tclear, tsnow, tshore);

  // what covers the ground
  float steep = rstep(0.62, 0.42, n.y);
  float rock = clamp(max(smoothstep(0.35, 0.65, co.g + (n2 - 0.5) * 0.3), steep), 0.0, 1.0);
  float sand = smoothstep(0.3, 0.6, co.b + (n3 - 0.5) * 0.2) * (1.0 - tp.y) * (1.0 - tshore);

  // (the drawn ground's height over the sea: a strip a few metres wide along the waterline as the mesh draws it,
  // scalloped at town scale so it never traces a straight coarse-mesh triangle contour)
  if (near1 > 0.0) {
    float beachWob = (n3 - 0.5) * 0.8 + (fbm(p / (45.0 * townUnit) + 5.7) - 0.5) * 1.4;
    sand *= 1.0 - near1 * (1.0 - arid) * smoothstep(0.5, 2.2, (h - seaLevel) / townUnit / mix(16.0, 1.0, near1) + beachWob);
  }
  float water = smoothstep(0.4, 0.6, co.a);
  // forests as baked, and small copses on open grass the bake does not hold (D9), drawn the same way

  // few on the open plains, more on the lower skirts of the ranges (the highland round them); the woods along the

  float hlb = smoothstep(0.1, 0.3, highland) * (1.0 - smoothstep(0.6, 0.9, highland));
  float copse = fbm(p * 14.0 + 31.0) + (fbm(p * 1.6 + 7.0) - 0.5) * 0.45 - 0.47 + 0.2 * hlb;
  copse -= max(arid, barren * 0.8) * 0.6;                                          // few in deserts and barren lands
  copse -= tp.w * 1.5;                                                             // none in a town's fields
  float fw = max(co.r + (n2 - 0.5) * 0.25, copse * (1.0 - rock) * (1.0 - sand) * (1.0 - water));

  float midK1 = keepSafe(fwP, 1.0 / 32.0), midK2 = keepSafe(fwP, 1.0 / 96.0);
  fw += (1.0 - near1) * (midK1 * (ivnoise(p * 32.0 + 4.1) - 0.5) * 0.14 + midK2 * (ivnoise(p * 96.0 + 8.3) - 0.5) * 0.11);
  if (near1 > 0.0) fw += near1 * ((ivnoise(p * 300.0) - 0.5) * 0.14 + (ivnoise(p * 900.0) - 0.5) * 0.12 + (ivnoise(p * 2600.0) - 0.5) * 0.06);
  // close up the baked cover's soft edge (a few hundred building metres wide) would wash the trees over the fields:
  // a sharp edge instead
  float fsh = mix(0.085, 0.015, max(near1, 0.65 * midK2));
  float forest = smoothstep(0.5 - fsh, 0.5 + fsh, fw) * (1.0 - tclear);

  float snTree = max(abs(dot((cameraPos - w) / max(dCamF, 1e-6), nBaked)), 0.05);
  float cppTree = dCamF / max(pxPerRadT, 1.0) * 0.5 * (1.0 + 1.0 / snTree);
  float fT = treesOn * smoothstep(treePx.x, treePx.y, crownNear / max(cppTree, 1e-9));
  // gullies: streaks that run straight down a face, the way background painters cut a mountain
  vec3 an = abs(ns);
  float gully = mix(streaks(vec2(w.z, h)), streaks(vec2(w.x, h)), an.z / (an.x + an.z + 1e-4));
  gully = mix(0.2, smoothstep(0.58, 0.72, gully), keep(p * detailScale, 1.0 / 46.0)) * rstep(0.97, 0.8, ns.y);

  // down, each layer fading in only once it is several pixels across (no shimmer from afar): two finer octaves of
  // gullies down the faces, and thin strata along the contours of steep rock
  float gw = an.z / (an.x + an.z + 1e-4), k2 = keep(p * detailScale, 1.0 / 170.0), k3 = keep(p * detailScale, 1.0 / 600.0);
  float g2 = mix(streaks(vec2(w.z, h) * 3.7 + 1.7), streaks(vec2(w.x, h) * 3.7 + 1.7), gw);
  float g3 = mix(streaks(vec2(w.z, h) * 13.0 + 4.3), streaks(vec2(w.x, h) * 13.0 + 4.3), gw);
  float faceK = rstep(0.97, 0.72, ns.y);
  gully = max(gully, (smoothstep(0.56, 0.76, g2) * 0.75 * k2 + smoothstep(0.6, 0.82, g3) * 0.55 * k3) * faceK);
  float sh = h * 110.0 + fbm(p * 12.0 + 3.3) * 2.2 + vnoise(p * 70.0) * 0.5;
  float strata = smoothstep(0.86, 0.96, abs(fract(sh) - 0.5) * 2.0) * (1.0 - smoothstep(0.1, 0.25, fwidth(sh) * detailScale))
               * smoothstep(0.42, 0.62, vnoise(p * 36.0 + vec2(sh * 0.7, 5.1))) * rstep(0.9, 0.6, ns.y);   // broken seams on the steepest faces
  // snow on mountains only (not on high plateaus): by height (lower in cold lands), thinner on steep faces, further
  // down the gullies

  float sDrop = cold * coldSnowDrop + lushBaked * lushSnowDrop;
  float sn = smoothstep(snowFrom - sDrop, snowFull - sDrop, h + (n1 - 0.5) * 0.05 + (n3 - 0.5) * 0.012 + gully * 0.025)
           * smoothstep(0.45, 0.7, ns.y + 0.1 * n2) * smoothstep(0.25, 0.6, mtnRock) * (1.0 - arid);

  float snCrisp = smoothstep(0.3, 0.7, sn + (fbm(p * 60.0 + 9.1) - 0.5) * 0.8 + (vnoise(p * 240.0) - 0.5) * 0.25 - gully * 0.15);
  sn = mix(sn, snCrisp, 0.75 * k2 * smoothstep(0.0, 0.08, sn));

  // light: cel steps from the smoothed ground; on open grass the rolls add a soft shading on top

  // Continent's rocky ground the light follows the crags as baked, so they stand up with lit and shaded faces under
  // the shadows they cast; from afar the smoothed ground as before
  float cragK = barren * clamp(co.g * 1.6 - 0.3, 0.0, 1.0) * (1.0 - smoothstep(0.25, 0.6, mtnRock)) * (1.0 - sand) * (1.0 - water)
              * (1.0 - forest) * (1.0 - tp.y) * showAt(cpp, 1.0 / 30.0);
  float ndl = dot(cragK > 0.0 ? normalize(mix(ns, n, 0.7 * cragK)) : ns, sunDir);
  float shadow = min(sunShadow(w, ndl), 1.0 - 0.75 * cloudShadow(w, sunDir));

  // ndl fell under the middle tone's step (0.43), so every field and plain went half way to the shade colour and the

  // only turned gold). The steps now read the angle relative to flat ground under that sun: by day (30°, ndl 0.5 on
  // flat ground) nothing changes; lower, flat ground stays fully lit and only faces turned away take the middle tone
  float ndlK = 0.5 / clamp(sunDir.y, 0.2, 0.5), ndlN = ndl * ndlK;
  float lit = cel(ndlN, celT, celS) * shadow;
  float full = cel(ndlN, celMid, celS * 0.8);    // lit faces turned a little away from the sun take a middle tone

  // step: big blocky patches of the middle tone with nothing to cast them. Close up there the tone comes on softly
  // and only on faces turned well away
  full = mix(full, smoothstep(celMid - 0.14, celMid + 0.06, ndlN), cragK);
  vec2 e = vec2(0.02, 0.0);
  float r0 = relief(p), rx = relief(p + e.xy), rz = relief(p + e.yx);
  vec3 nr = normalize(ns + vec3(-(rx - r0) / e.x, 0.0, -(rz - r0) / e.x));
  float open = (1.0 - rock) * (1.0 - sn) * (1.0 - forest) * (1.0 - sand) * smoothstep(0.75, 0.95, ns.y);
  float roll = 1.0 + open * clamp((dot(nr, sunDir) - ndl) * 1.4, -0.2, 0.12);

  if (rf > 0.0) roll *= 1.0 + (1.0 - rock) * (1.0 - sn) * (1.0 - sand) * clamp((dot(normalize(ns + vec3(-rg.x, 0.0, -rg.y)), sunDir) - ndl) * 1.6, -0.28, 0.14);

  // grass: painted patches of warmer and cooler green, so the plains are not one flat colour; dry grass in arid
  // zones, bare reddish-brown earth with ochre patches in barren ones
  vec3 gl = mix(grassCool, grassLit, smoothstep(0.3, 0.7, n1));
  gl = mix(gl, grassWarm, smoothstep(0.55, 0.75, n2) * 0.5);
  gl = mix(gl, aridGrassLit * (0.95 + 0.1 * n1), arid);
  gl = mix(gl, mix(barrenEarthLit, barrenEarthWarm, smoothstep(0.4, 0.7, n1)) * (0.95 + 0.1 * n2), barren);
  gl = mix(gl, coldGrassLit * (0.95 + 0.1 * n1), cold * 0.85);

  // fade out from afar (was one way everywhere)
  float ba = fbm(p * 0.5 + 6.6) * 7.0;
  vec2 sp = mat2(cos(ba), sin(ba), -sin(ba), cos(ba)) * p;
  float bsk = keep(p * detailScale, 1.0 / 90.0) * (1.0 - smoothstep(0.0015, 0.005, cpp));
  gl *= 0.95 + 0.07 * mix(0.5, vnoise(sp * vec2(90.0, 22.0)), bsk) + 0.04 * n3;
  if (near1 > 0.0) gl *= 1.0 + near1 * (0.08 * (vnoise(p * 700.0) - 0.5) + 0.06 * (vnoise(p * 2300.0) - 0.5) * (1.0 - smoothstep(0.25, 0.5, cpp * 2300.0)));
  vec3 gs = mix(mix(mix(grassShade, aridGrassShade, arid), barrenEarthShade, barren), coldGrassShade, cold * 0.85)
          * (0.92 + 0.16 * n2);
  // (painted look) the open grass painted too, pinned to the ground: broad washes 300 m and 110 m across between
  // warm yellow-green and cool blue-green, and dabs 8 x 2.5 m and 2.5 x 0.8 m along the land's stroke direction (ba),
  // each shown only while two pixels wide
  {
    vec2 pm = p / townUnit;
    float mw = (ivnoise(pm / 600.0 + 1.0) - 0.5) * 1.2 + (ivnoise(pm / 250.0 + 5.0) - 0.5) * 0.9 + (ivnoise(pm / 90.0 + 9.0) - 0.5) * 0.5;
    float mpp0 = cpp / townUnit;
    // (round 2) a fixed frame (east-west strokes, each turned up to ±17° by its hash): turning world-sized coordinates
    // by the land's slowly varying angle ba swirled the frame about 30 m for every metre of ground (hairline streaks)
    vec2 gsf = pm;
    float gd = (plLayerT(gsf, 8.0, 2.5, 80, 0.0, mpp0, 0.6) * 0.6 + plLayerT(gsf + 3.3, 2.5, 0.8, 90, 0.0, mpp0, 0.6) * 0.4)
             * (0.35 + 1.1 * smoothstep(0.3, 0.75, ivnoise(pm / 45.0 + 2.0)));
    gl = plTone(gl, mw, 0.6) * (1.0 + 0.14 * mw);
    gl = plTone(gl, gd, 1.5) * (1.0 + (gd < 0.0 ? 0.42 : 0.26) * gd);
    gs = plTone(gs, mw, 0.4) * (1.0 + 0.08 * mw);
    gs = plTone(gs, gd, 1.2) * (1.0 + (gd < 0.0 ? 0.35 : 0.2) * gd);
  }
  vec3 litC = gl, shadeC = gs;

  // into the plains with a ragged edge, darker and rockier towards the range, dark scrub in patches; each zone its own
  float hlt = highland + (fbm(p * 2.4 + 5.7) - 0.5) * 0.7 + (n3 - 0.5) * 0.14;
  float hlw = smoothstep(0.05, 0.4, hlt);
  if (hlw > 0.0) {
    vec3 hL = mix(mix(mix(mix(highLit, highColdLit, cold * 0.85), highAridLit, arid), highBarrenLit, barren), highLushLit, lush);
    vec3 hS = mix(mix(mix(mix(highShade, highColdShade, cold * 0.85), highAridShade, arid), highBarrenShade, barren), highLushShade, lush);
    hL *= (0.9 + 0.2 * n2) * mix(1.0, 0.84, smoothstep(0.75, 1.0, highland));
    float scrub = smoothstep(0.56, 0.7, fbm(p * 11.0 + 3.3) + (n3 - 0.5) * 0.25) * (1.0 - 0.7 * arid) * (1.0 - 0.6 * barren);
    hL = mix(hL, highScrubLit, scrub * 0.8);
    hS = mix(hS, highScrubShade, scrub * 0.8);
    // the outer foothills dry grass, half way to the earth; the earth itself nearer the range
    float earth = smoothstep(0.45, 0.85, hlt);
    litC = mix(litC, mix(mix(litC, hL, 0.42), hL, earth), hlw);
    shadeC = mix(shadeC, mix(mix(shadeC, hS, 0.42), hS, earth), hlw);
  }
  // a town's fields on its open ground, the cobbles inside its wall, far off its wall as a light ring
  if (tp.x + tp.y > 0.0) {
    float fo = tp.x * (1.0 - rock) * (1.0 - sand) * (1.0 - water) * (1.0 - forest);
    litC = mix(litC, tfLit, fo);
    shadeC = mix(shadeC, tfLit * fieldShadeTint, fo);
    litC = mix(litC, tgLit, tp.y * (1.0 - water));
    shadeC = mix(shadeC, tgLit * fieldShadeTint, tp.y * (1.0 - water));
  }
  litC = mix(litC, trLit, tp.z);
  shadeC = mix(shadeC, trLit * fieldShadeTint * 1.3, tp.z);
  if (ht.z + ht.w > 0.0) {
    // a hedge tree's crown in two cel tones, darker towards its rim; its shadow on the field
    float fo = (1.0 - rock) * (1.0 - sand) * (1.0 - water) * (1.0 - forest);
    // (painted look) the crown painted in clumps fixed to the tree (its own surface normal): a warm lit side broken
    // into leaf masses, a cool blue-green shade side, a darker soft underside; its shadow on the field soft and blue
    vec3 bn = plBallN;
    float clump = (ivnoise(bn.xy * 3.2 + plBallId * 37.0) - 0.5) * 1.2 + (ivnoise(bn.zy * 7.0 + plBallId * 11.0) - 0.5) * 0.5;
    float tl = ht.x * 1.3 + clump * 0.6 + bn.y * 0.25 - 0.1;
    float sh2 = mix(0.35, 1.0, shadow);

    // crown (the clumps most of it), faster towards the rim, so on a crown under about 60 pixels in radius the steps

    // ground's pixel behind it is another size: 02608b8 widened them by that and nothing changed)
    float tw = 6.0 / (plBallPx * sqrt(max(1.0 - ht.y * ht.y, 0.05)));
    float cl2 = smoothstep(0.35 - max(0.05, tw), 0.35 + max(0.05, tw), tl) * sh2, hi = smoothstep(0.66 - max(0.04, tw), 0.66 + max(0.04, tw), tl) * shadow;
    vec3 tLit = forestLit * vec3(1.12, 1.10, 0.78), tMid = mix(forestShade, forestLit, 0.45), tSh = forestShade * vec3(0.62, 0.80, 1.05);
    vec3 tc = mix(tSh, tMid, smoothstep(0.1 - max(0.05, tw), 0.1 + max(0.05, tw), tl) * sh2);
    tc = mix(tc, tLit, cl2);
    tc = mix(tc, forestLit * vec3(1.42, 1.35, 0.80), hi * 0.75);
    tc *= mix(1.0, 0.62, rstep(0.0, -0.6, bn.y)) * mix(1.0, 0.85, smoothstep(0.85, 1.0, ht.y));
    vec3 shTint = shadeC * vec3(0.6, 0.74, 0.98);
    litC = mix(litC, shTint, ht.w * fo);
    litC = mix(litC, tc, ht.z * fo);
    // the crown carries its own light and shade (the ground's cel step under it must not wash it to a middle green)
    shadeC = mix(shadeC, tc, ht.z * fo);
  }

  // a few lone trees around the woods (painted flat for now); further off than a few pixels, their average colour
  float dens = smoothstep(0.3, 0.45, fw) * 0.08 * (1.0 - rock) * (1.0 - sand) * (1.0 - water) * (1.0 - forest) * (1.0 - tp.w);
  if (dens > 0.01) {
    float near = 1.0 - smoothstep(0.18, 0.4, length(fwidth(p)) * detailScale / treeCells);

    near *= 1.0 - smoothstep(80.0, 160.0, treeCells / max(cpp, 1e-9));
    vec3 tl = mix(mix(forestLit, barrenForestLit, barren), coldForestLit, cold) * 0.92;
    vec3 ts = mix(mix(forestShade, barrenForestShade, barren), coldForestShade, cold) * 0.9;
    if (near > 0.0) {
      vec4 t = trees(p, dens, ns, shadow);
      vec3 tint = mix(vec3(0.92, 1.0, 0.9), vec3(1.1, 1.05, 0.88), t.w);
      litC = mix(litC, mix(litC, shadeC, 0.6), t.z * near);
      litC = mix(litC, mix(ts, tl, t.y) * tint, t.x * near);
      shadeC = mix(shadeC, ts * tint * 0.92, t.x * near);
    }
    float avg = dens * 0.3 * (1.0 - near);
    litC = mix(litC, mix(ts, tl, 0.55), avg);
    shadeC = mix(shadeC, ts, avg);
  }

  // rock, with the gullies dark in the shade and greyer in the light; crests catch the light. Zones: warm
  // sandstone in arid lands; in barren ones white and grey mountains over reddish-brown rocky ground; in lush ones
  // green mountain sides up to the tree line
  float mrock = smoothstep(0.25, 0.6, mtnRock);
  vec3 rkl = mix(mix(mix(rockLit, coldRockLit, cold * 0.85), aridRockLit, arid), mix(gl, barrenRockLit, mrock), barren);
  vec3 rks = mix(mix(mix(rockShade, coldRockShade, cold * 0.85), aridRockShade, arid), mix(gs, barrenRockShade, mrock), barren);
  vec3 rkc = mix(rockCrevice, barrenCrevice, barren);
  float belowTree = 1.0 - smoothstep(-0.03, 0.03, h + (n1 - 0.5) * 0.08 - treeLine);
  float slope = lush * mrock * belowTree;

  // (mrock under 0.6) before the plain takes over, and there the rock's own violet-grey shade (rockShade) showed as a
  // mauve seam along the whole foot (Roa's view, every light). In a lush area the rock below the tree line takes the
  // green slope's colours whatever its share, so the foot blends green into green
  float slopeFoot = lush * belowTree;
  rkl = mix(rkl, lushSlopeLit * (0.9 + 0.16 * n2), max(slope, slopeFoot));
  rks = mix(rks, mix(lushSlopeShade, lushSlopeLit * 0.82, shadeLift) * (0.92 + 0.12 * n2), max(slope, slopeFoot));
  vec3 rl = rkl * (0.92 + 0.12 * n3), rs = rks * (0.92 + 0.1 * n2);
  rl = mix(rl, mix(rkl, rks, 0.55), gully * 0.8);
  rs = mix(rs, rkc, gully * 0.85);

  rl = mix(rl, mix(rkl, rks, 0.65), strata * 0.4) * (0.95 + 0.1 * vnoise(p * 150.0 + 2.2) * k2);
  rs = mix(rs, rkc, strata * 0.3);
  rl = mix(rl, rl * 1.1, smoothstep(0.3, 0.7, curv));
  litC = mix(litC, rl, rock);
  shadeC = mix(shadeC, rs, rock);

  // plates, each only once its plates are tens of pixels wide (showAt), so from afar the look is as approved
  if (cragK > 0.0) {
    float crack = 0.0, lip = 0.0;
    for (int k = 0; k < 3; k++) {
      float per = k == 0 ? 1.0 / 30.0 : k == 1 ? 1.0 / 90.0 : 1.0 / 300.0;
      float sk = showAt(cpp, per);
      if (sk <= 0.0) continue;
      vec2 q = p / per + float(k) * 17.3, c = cracks(q);
      float px = cpp / per, hw = max(k == 0 ? 0.012 : k == 1 ? 0.018 : 0.026, 0.6 * px);
      // the cracks broken here and there, the finest ones the faintest
      float run = smoothstep(0.28, 0.5, vnoise(q * 0.9 + 5.1)) * (k == 0 ? 0.9 : k == 1 ? 0.75 : 0.45);
      crack = max(crack, sk * run * (1.0 - smoothstep(hw - 0.75 * px, hw + 0.75 * px, c.x)));
      lip = max(lip, sk * run * (1.0 - smoothstep(hw, hw * 3.0 + px, c.x)) * 0.3);
      // each plate its own shade of the earth, a few paler ones
      litC *= 1.0 + (c.y - 0.5) * 0.12 * sk;
      litC = mix(litC, barrenEarthWarm, smoothstep(0.82, 0.95, c.y) * 0.35 * sk);
    }
    crack *= cragK; lip *= cragK;
    litC = mix(litC, barrenEarthLit * 0.78, lip);
    shadeC = mix(shadeC, barrenEarthShade * 0.88, lip);
    litC = mix(litC, mix(barrenCrevice, barrenEarthShade, 0.6), crack);
    shadeC = mix(shadeC, barrenCrevice, crack);
  }

  // sand and beaches
  litC = mix(litC, mix(sandLit, aridSandLit, arid) * (0.95 + 0.1 * n2), sand);
  shadeC = mix(shadeC, mix(sandShade, aridSandShade, arid), sand);

  // cold lands: small patches of lying snow on the open ground, more of them the higher the land; from the whole-map
  // view the fine patch noise blends into broader painted snowdrifts with a softer rim so it never speckles; close up
  // both lying snow and snowfield edges tighten into crisp, ragged opaque snowdrifts instead of a soft milky wash
  float farSnow = smoothstep(0.010, 0.026, cpp), k4 = keep(p * detailScale, 1.0 / 2200.0);
  float snowSharp = 0.65 * k2 + 0.35 * k3;
  float snowEdge = (fbm(p * 48.0 + 4.3) - 0.5) * 0.26 * k2 + (fbm(p * 180.0 + 8.7) - 0.5) * 0.16 * k3
                 + (vnoise(p * 680.0 + 2.1) - 0.5) * 0.09 * k3 + (ivnoise(p * 2200.0 + 5.4) - 0.5) * 0.06 * k4;
  float driftField = mix(fbm(p * 4.2 + 17.0) + (n2 - 0.5) * 0.2, fbm(p * 1.1 + 17.0) * 0.92 + 0.04, farSnow) + h * 0.8 + snowEdge;
  float driftMid = mix(0.63, 0.646, k2), driftW = mix(0.03, 0.008, snowSharp);
  float drift = cold * mix(coldPatches, 0.96, k2) * smoothstep(driftMid - driftW - 0.09 * farSnow, driftMid + driftW + 0.13 * farSnow, driftField)
              * (1.0 - rock) * (1.0 - sand) * (1.0 - water) * (1.0 - 0.85 * tp.y * step(tsnow, 0.001))   // a town's streets mostly cleared
              * (1.0 - tshore);
  // a snowfield: the ground under snow all year, bare rock on the steep faces, a town's streets cleared
  float sfieldCrown = sfield;
  float sfMid = mix(0.275, 0.215, k2), sfW = mix(0.175, 0.010, snowSharp);
  float sfBreak = (fbm(p * 20.0 + 6.1) - 0.5) * 0.14 * k2 + snowEdge * 0.55;
  sfield = smoothstep(sfMid - sfW, sfMid + sfW, zn.a + sfBreak) * isCold;
  drift = max(drift, sfield * (1.0 - water) * (1.0 - 0.8 * rock * steep) * (1.0 - 0.85 * tp.y * step(tsnow, 0.001)) * mix(0.9 + 0.1 * n3, 1.0, k2));
  float snowTex = 1.0 + (vnoise(p / (35.0 * townUnit)) - 0.5) * 0.06 * k3 + (vnoise(p / (9.0 * townUnit)) - 0.5) * 0.04 * k4;
  litC = mix(litC, snowLit * (0.96 + 0.04 * n3) * snowTex, drift);
  shadeC = mix(shadeC, snowShade * (0.95 + 0.08 * n2) * snowTex, drift);

  // that reads at this distance: the map's crowns far off, then smaller ones in steps of four as the camera comes
  // in, down to trees of the towns' scale (crownNear); each size hands over to the next while its crowns grow from
  // 40 to 80 renderer pixels, so no crown is a giant flat disc and none shrinks to specks (it was 60 to 200 pixels

  // camera's ray (CROWNS), the hand-over now 32 to 64 pixels (the balls overlap, so smaller ones still read)
  if (forest > 0.0) {
    vec3 fl = mix(mix(forestLit, barrenForestLit, barren), coldForestLit, cold);
    vec3 fs = mix(mix(forestShade, barrenForestShade, barren), coldForestShade, cold);
    fl = mix(fl, snowLit * 0.82, sfieldCrown * 0.5);    // snow on the woods of a snowfield
    fs = mix(fs, snowShade * 0.88, sfieldCrown * 0.5);
    // (painted look) woods: the lit side warm, the shade cool and deeper (as forest.ts TREE_FRAG, so no pop)
    fl *= vec3(1.10, 1.08, 0.80); fs *= vec3(0.70, 0.84, 1.04);
    vec3 fg = forestGap * mix(1.0, 0.85, barren);

    fg = mix(fg, snowShade * 0.78, sfield * 0.8);
    vec3 fgl = mix(fg, snowLit * 0.86, sfield * 0.55 * shadow);
    // far below a pixel, the crowns' mean
    vec3 mLit = mix(fgl, mix(fs, fl * vec3(1.0, 1.02, 0.9), 0.6 * shadow), 0.75), mShade = mix(fg, fs * vec3(1.0, 1.02, 0.9), 0.75);
    vec2 pmF = p / townUnit;
    float mppC = cppCam / townUnit, noSnow = 1.0 - sfieldCrown * 0.85;

    // cross-fading smoothly via camera-ray cppCam into 2x scalloped leafy micro-crowns (k=2..5) at mid-zoom
    float cWash = (ivnoise(pmF / 520.0 + 3.7) - 0.5) * 1.05 + (ivnoise(pmF / 180.0 + 11.3) - 0.5) * 0.8 + (ivnoise(pmF / 65.0 + 23.1) - 0.5) * 0.55;
    float r1 = keepCam(cppCam, 1.0 / 36.0), r2 = keepCam(cppCam, 1.0 / 125.0);
    vec2 cg = vec2(0.0);
    if (r1 > 0.0) { float e1 = 0.0035; cg += r1 * 0.0028 * vec2(ivnoise((p + vec2(e1, 0.0)) * 36.0) - ivnoise((p - vec2(e1, 0.0)) * 36.0), ivnoise((p + vec2(0.0, e1)) * 36.0) - ivnoise((p - vec2(0.0, e1)) * 36.0)) / (2.0 * e1); }
    if (r2 > 0.0) { float e2 = 0.0010; cg += r2 * 0.0014 * vec2(ivnoise((p + vec2(e2, 0.0)) * 125.0 + 5.0) - ivnoise((p - vec2(e2, 0.0)) * 125.0 + 5.0), ivnoise((p + vec2(0.0, e2)) * 125.0 + 5.0) - ivnoise((p - vec2(0.0, e2)) * 125.0 + 5.0)) / (2.0 * e2); }
    vec3 ncF = normalize(ns + vec3(-cg.x, 0.0, -cg.y));
    float swell = clamp((dot(ncF, sunDir) - ndl) * 2.4, -0.5, 0.5);
    float fDab = plLayerCam(pmF, 150.0, 95.0, 105, 0.0, mppC, 1.4) * 0.65
               + plLayerCam(pmF + 31.3, 58.0, 38.0, 115, 0.0, mppC, 1.4) * 0.65;
    float toneF = clamp(cWash * 0.45 + swell * 0.85 + fDab * 0.85, -1.25, 1.25);
    float gapMix = rstep(-0.12, -0.78, toneF) * 0.48;
    float sunCap = smoothstep(0.14, 0.65, toneF) * shadow;
    vec3 pLit = mix(mix(fs, fl, 0.56 * shadow + 0.38 * sunCap), fgl, gapMix);
    pLit = plTone(pLit, toneF, 1.15 * noSnow) * (1.0 + (toneF > 0.0 ? 0.18 : 0.24) * toneF);
    vec3 pShade = mix(fs, fg, 0.24 + gapMix * 0.65);
    pShade = plTone(pShade, toneF, 0.75 * noSnow) * (1.0 + 0.14 * toneF);
    float edgeRim = (1.0 - smoothstep(0.5, 0.5 + fsh * 2.2, fw)) * 0.28;
    pLit = mix(pLit, mix(fg, fs, 0.5), edgeRim);
    pShade = mix(pShade, fg, edgeRim * 0.8);
    vec3 cLit = pLit, cShade = pShade;

    float wMid = smoothstep(5.5, 13.0, (crownNear * 8.0) / max(cppCam, 1e-9));
    if (wMid > 0.001) {
      vec3 dv = normalize(w - cameraPos);
      vec3 coldLift = mix(vec3(1.0), vec3(1.28, 1.24, 1.18), cold * noSnow);
      vec3 flM = fl * coldLift, fsM = fs * coldLift;
      vec3 flW = plTone(flM, cWash * 0.28, 0.55 * noSnow), fsW = plTone(fsM, cWash * 0.28, 0.35 * noSnow);
      vec3 mLit3 = vec3(0.0), mShade3 = vec3(0.0);
      float carry = 1.0;
      for (int k = 2; k < 6; k++) {
        float sk = crownNear * exp2(float(5 - k));   // 0.004, 0.002, 0.001, 0.0005
        float pxK = sk / max(cppCam, 1e-9);
        float hand = k < 5 ? smoothstep(9.5, 19.0, pxK) : 0.0;
        float wk = carry * (1.0 - hand);
        carry *= hand;
        if (wk > 0.001) {
          vec3 kl = mLit, ks = mShade;
          float kp = keepCam(cppCam, sk * 0.85);
          if (kp > 0.01) {
            float leafAmt = smoothstep(5.0, 10.0, pxK), warmHi = leafAmt * noSnow;
            vec4 A, B; float occ;
            crownBallsLeafy(w, dv, ns, sk, k == 5, isCold, max(0.75 * cppCam / sk, 0.015), leafAmt, A, B, occ);
            vec3 flK = k == 5 ? mix(flW, flM, smoothstep(14.0, 20.0, pxK)) : flW;
            vec3 fsK = k == 5 ? mix(fsW, fsM, smoothstep(14.0, 20.0, pxK)) : fsW;
            vec3 sA, sB;
            vec3 lA = crownToneLeafy(A, flK, fsK, shadow * (1.0 - crownShade * occ), warmHi, sA);
            vec3 lB = crownToneLeafy(B, flK, fsK, shadow, warmHi, sB);
            kl = mix(kl, mix(mix(fgl, lB, B.x), lA, A.x), kp);
            ks = mix(ks, mix(mix(fg, sB, B.x), sA, A.x), kp);
          }
          mLit3 += wk * kl;
          mShade3 += wk * ks;
        }
        if (carry <= 0.001) break;
      }
      cLit = mix(cLit, mLit3, wMid);
      cShade = mix(cShade, mShade3, wMid);
    }
    if (fT > 0.0) {

      // bushes about a third of a crown across in the canopy's shade, lit where the ray to the sun misses the crowns
      // overhead (their middles crownHeight radii up as the trees have risen; the crowns as the terrain paints them)
      vec4 ub = iworley(p / (crownNear * 0.34), 0.9);
      vec2 uc = crown(-ub.yz, 0.6 + 0.12 * ub.w, ns, 1.0);
      float hc = treeCrownH * 0.67 * crownNear * fT;
      vec4 o3 = iworley((p + sunDir.xz / max(sunDir.y, 0.15) * hc) / crownNear, 0.9);
      float sunny = smoothstep(-0.06, 0.06, o3.x - (0.6 + 0.14 * o3.w));
      vec3 flo = mix(mix(treeFloor, barrenForestShade * 0.8, barren), snowShade * 0.8, sfield);
      vec3 fll = mix(mix(treeFloorLit, barrenForestLit * 0.9, barren), snowLit * 0.92, sfield);
      vec3 fsh2 = flo * mix(0.72, 1.0, uc.x);
      vec3 fsl = mix(fsh2, mix(flo, fll, uc.y) * mix(0.85, 1.0, uc.x), sunny);
      float fq = smoothstep(0.0, 0.35, fT);
      cLit = mix(cLit, fsl, fq);
      cShade = mix(cShade, fsh2, fq);
    }
    litC = mix(litC, cLit, forest);
    shadeC = mix(shadeC, cShade, forest);
  }

  // snow: the gullies show as faint lines in the sun and as rock streaks on the shade side
  litC = mix(litC, snowLit * (1.0 - 0.05 * gully), sn);
  shadeC = mix(shadeC, mix(snowShade * (0.95 + 0.08 * n2), rockShade, 0.4 * gully), sn);

  vec3 litFull = litC * mix(vec3(1.0), sunColor, sunTint);
  vec3 c = mix(shadeC, mix(mix(litFull, shadeC, celMidMix), litFull, full), lit) * roll;

  // faces turned from the sun deepen, faces towards it brighten a little, so the ranges stand out in relief
  float farK = smoothstep(3.0, 14.0, length(w - cameraPos)), slopeK = 1.0 - smoothstep(0.5, 0.97, ns.y);
  // (shaded faces cool blue, as the anime paints a mountain's shade, not grey)
  c *= mix(vec3(1.0), mix(vec3(0.5, 0.54, 0.68), vec3(1.1), clamp(dot(ns, sunDir) + 0.25, 0.0, 1.0)), farK * slopeK);
  c *= 1.0 - 0.1 * rstep(-0.15, -0.6, curv) * (1.0 - sn);    // hollows hold a little shade

  // lakes and rivers: a flat surface at the baked water level (it lies a hair above this ground, too little to
  // see), shallower and lighter at the shore, with the sea's glints
  float wd = (ex.a * 255.0 - 128.0) * waterStepCells;               // water above the ground, cells
  float inland = clamp(wd / max(fwidth(wd), 1e-6) + 0.5, 0.0, 1.0);
  if (inland > 0.0) {
    float wob = (fbm(p * 7.0 + time * 0.04) - 0.5) * 0.002;
    vec3 wc = mix(inlandShallow, inlandDeep, smoothstep(0.0008, 0.003, wd + wob));

    wc = mix(wc, vec3(0.03, 0.09, 0.19), isCold * 0.8);   // about srgb(52, 86, 120)
    wc = mix(wc, inlandShore, (1.0 - smoothstep(0.0003, 0.0009, wd + wob * 0.3)) * 0.8);
    wc *= mix(0.84, 1.0, min(sunShadow(w, sunDir.y), 1.0 - 0.75 * cloudShadow(w, sunDir)));
    wc += sunColor * glints(p, normalize(cameraPos - w), 1.0);
    c = mix(c, wc, inland);
  }

  // and bushes along the water) fading into the land round it, all narrower towards the source; never thinner than
  // streamMinPx video pixels: further off a thin blue line that fades out, like a map's river
  if (streamGrid.w > 0.5) {
    vec2 sdir;
    float sside;
    vec3 sn = streamNear(p, sdir, sside);
    vec2 sdx = dFdx(p), sdy = dFdy(p);   // taken before any branch that differs between pixels
    if (sn.z >= 0.0) {
      vec4 si = streamInfoAt(int(sn.z + 0.5));
      float wid = si.x * mix(0.25, 1.0, smoothstep(0.0, max(si.y, 1e-4), sn.y / si.z));
      float across = cellsPerPx(vec2(-sdir.y, sdir.x), sdx, sdy);
      float bend = vnoise(vec2(sn.y / (wid * 5.0), sside * 3.7)) - 0.5;   // the banks wander a little
      float half1 = wid * 0.5 * (1.0 + 0.22 * bend);
      float hp = half1 / across, dp = sn.x / across, aa = 0.6 * roadScale;
      float least = 0.5 * streamMinPx * roadScale;
      float hv = max(hp, least), wa = min(1.0, hp / least);
      float wat = (1.0 - smoothstep(hv - aa, hv + aa, dp)) * mix(0.55, 1.0, wa) * smoothstep(0.08, 0.3, wa);
      // the green banks: out to streamGreen widths each side, ragged, thinning out to the land; clumps of reeds and
      // bushes near the water while they are a few pixels across
      float gw = wid * streamGreen * (0.75 + 0.5 * (vnoise(vec2(sn.y / (wid * 7.0), sside * 9.1)) - 0.5) * 2.0);
      float gd = (sn.x - half1) / max(gw, 1e-9);
      float clumps = vnoise(p / (wid * 0.9)) * 0.6 + vnoise(p / (wid * 0.3)) * 0.4;
      float gpx = gw / across;
      float green = (1.0 - smoothstep(0.35, 1.0, gd + (clumps - 0.5) * 0.7 * smoothstep(2.0, 6.0, gpx))) * step(-0.2, gd);
      green *= smoothstep(0.2, 1.2, gpx) * 0.9 * (1.0 - inland);
      float reed = smoothstep(0.5, 0.62, clumps + (1.0 - smoothstep(0.0, 0.4, gd)) * 0.3) * smoothstep(3.0, 8.0, gpx) * step(0.0, gd);
      vec3 gl = mix(streamGreenLit, streamReedLit, reed), gs = mix(streamGreenShade, streamReedShade, reed);
      vec3 glf = gl * mix(vec3(1.0), sunColor, sunTint);
      vec3 gc = mix(gs, mix(mix(glf, gs, celMidMix), glf, full), lit) * roll;
      c = mix(c, gc, green);
      // the wet edge: a dark band along the water (about a twelfth of its width, never under a pixel) while the
      // stream is a few pixels wide
      float ew = max(0.9 * roadScale, wid * (0.08 + 0.06 * bend) / across);
      float edge = (1.0 - smoothstep(hv + ew - aa, hv + ew + aa, dp)) * smoothstep(2.0, 5.0, hp);
      c = mix(c, streamBank * (0.75 + 0.35 * lit), edge * 0.85 * (1.0 - inland));
      // the water: lighter in the shallows at its edges, streaks running with the current, the sun's glints
      float x = clamp(sn.x / max(half1, 1e-9), 0.0, 1.0);
      float streak = vnoise(vec2(sn.y / (wid * 3.0) - time * 0.4, x * 3.0 * sside));
      vec3 wc = streamWater * (0.92 + 0.14 * streak) * mix(1.0, 1.22, smoothstep(0.55, 1.0, x) * smoothstep(3.0, 8.0, hp));
      // ripples drawn out along the current, as the town lakes' (towns.ts water): thin light lines once it is wide
      float rq = sn.y / (wid * 2.2) - time * 0.35 + 0.8 * vnoise(vec2(sn.y / (wid * 6.0), x * 2.0 * sside));
      float rl = smoothstep(0.86, 0.97, vnoise(vec2(rq, x * 5.0 * sside + 3.0))) * smoothstep(12.0, 30.0, hp) * (1.0 - smoothstep(0.7, 0.95, x));
      wc = mix(wc, wc * 1.28, rl);
      // lit as the towns light their water (towns.ts: a flat surface's three cel tones), so the stream matches the
      // town lake it runs into by day and after dark
      float wsh = min(sunShadow(w, sunDir.y), 1.0 - 0.75 * cloudShadow(w, sunDir));
      float wlit = cel(sunDir.y, celT, celS) * wsh, wfull = cel(sunDir.y, celMid, celS * 0.8);
      vec3 wlf = wc * mix(vec3(1.0), sunColor, 0.4), wsc = wc * streamShade;
      wc = mix(wsc, mix(mix(wlf, wsc, celMidMix), wlf, wfull), wlit);
      wc += sunColor * glints(p, normalize(cameraPos - w), smoothstep(4.0, 12.0, hp));
      c = mix(c, wc, wat * (1.0 - inland));
    }
  }

  // lakes and rivers, and the forest edge
  float coastD = abs(su.a * 255.0 - 128.0) / 127.0;
  float coast = 1.0 - smoothstep(0.03, 0.08, coastD * coastD);

  // render preset's 2x), not renderer pixels, so a preset that samples finer (render4) keeps the same lines
  float wl = (1.0 - smoothstep(0.0, fwidth(h) * 0.75 * roadScale + 1e-5, h - seaLevel)) * coast;
  float il = 1.0 - smoothstep(0.0, fwidth(wd) * 0.75 * roadScale + 1e-6, abs(wd));
  float fe = 1.0 - smoothstep(0.0, fwidth(fw) * 0.6 * roadScale + 1e-5, abs(fw - 0.5));
  float edge = max(max(wl, il) * 0.8, fe * 0.28 * (1.0 - sn) * (1.0 - inland) * (1.0 - fT));
  c = mix(c, lineColor * (0.6 + 0.4 * c), edge * exp(-length(w - cameraPos) / 12.0));

  // regions (the countries and race-lands layers): a ribbon of each region's colour along the inside of its

  if (showRegions.x + showRegions.y > 0.0) {
    // the four samples around p, blended by hand: where a border passes between them (their regions differ and
    // it is near), the far side's distances turn negative, and a signed distance blends exactly, so the border
    // and the change of colour sit on the line at any zoom (an unsigned one would round off under it)
    vec2 dpx = dFdx(p), dpy = dFdy(p);
    vec2 st = p * regionPx;
    ivec2 k = clamp(ivec2(floor(st)), ivec2(0), textureSize(tRegions, 0) - 2);
    vec2 f = clamp(st - vec2(k), 0.0, 1.0);
    vec4 wq = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
    vec4 L0 = texelFetch(tRegions, k, 0), L1 = texelFetch(tRegions, k + ivec2(1, 0), 0);
    vec4 L2 = texelFetch(tRegions, k + ivec2(0, 1), 0), L3 = texelFetch(tRegions, k + ivec2(1, 1), 0);
    vec2 I0 = texelFetch(tRegionIds, k, 0).rg, I1 = texelFetch(tRegionIds, k + ivec2(1, 0), 0).rg;
    vec2 I2 = texelFetch(tRegionIds, k + ivec2(0, 1), 0).rg, I3 = texelFetch(tRegionIds, k + ivec2(1, 1), 0).rg;
    vec4 ids = floor(vec4(I0.r, I1.r, I2.r, I3.r) * 255.0 + 0.5);
    vec4 d = vec4(L0.r, L1.r, L2.r, L3.r) * regionField;   // cells to the nearest border
    float a = ids[(f.x < 0.5 ? 0 : 1) + (f.y < 0.5 ? 0 : 2)];
    vec4 same = vec4(equal(ids, vec4(a)));
    bool split = same != vec4(1.0) && max(max(d.x, d.y), max(d.z, d.w)) < 1.5 / regionPx;
    vec4 sd = split ? d * (2.0 * same - 1.0) : d;
    float s = dot(wq, sd);
    vec2 g = regionPx * vec2(mix(sd.y - sd.x, sd.w - sd.z, f.y), mix(sd.z - sd.x, sd.w - sd.y, f.x));
    float px = max(length(vec2(dot(g, dpx), dot(g, dpy))), 0.3 * min(length(dpx), length(dpy)));   // cells per pixel across the border
    float rd = abs(s);
    float b = a, bw = -1.0;                              // the far side's region: its corner with the most weight
    for (int i = 0; i < 4; i++) if (same[i] < 0.5 && wq[i] > bw) { bw = wq[i]; b = ids[i]; }
    float here = s < 0.0 ? b : a;
    vec4 mine = vec4(equal(ids, vec4(here)));
    float wm = dot(wq, mine);
    float od = wm > 0.0 ? dot(wq * mine, vec4(L0.a, L1.a, L2.a, L3.a)) / wm * regionField : regionField;   // to its own border
    float pxo = max(fwidth(od), 1e-6);
    float band = min(max(regionGlowCells, 16.0 * pxo), 0.85 * regionField);
    vec2 ph = vec2(dot(wq, vec4(L0.g, L1.g, L2.g, L3.g)), dot(wq, vec4(L0.b, L1.b, L2.b, L3.b))) * 2.0 - 1.0;
    float t = atan(ph.y, ph.x) / 6.2831853 + 0.5;        // dash phase: one turn per regionDash cells
    float ft = min(fwidth(t), 0.2);
    int ri = int(here) - 1;
    if (ri >= 0) {

      // watercolour glaze of the country's colour along the inside of its border, strongest at the line and fading

      // which have only their dotted line
      vec4 rc = texelFetch(tRoadSeg, ivec2(clamp(ri, 0, REGION_MAX - 1), 1), 0);
      float layerA = mod(rc.a, 2.0), sub = step(1.5, rc.a);
      float on = mix(showRegions.x, showRegions.y, layerA) * (1.0 - inland) * (1.0 - sub);
      float far = smoothstep(0.006, 0.03, 0.5 * (length(dpx) + length(dpy)));
      float tint = mix(regionTint, regionTintFar, far);
      float rib = 1.0 - smoothstep(0.0, band, od);
      float wash = tint + mix(regionGlow, regionGlowFar, far) * rib * rib * (1.0 - smoothstep(band - pxo, band + pxo, od));
      vec3 muted = mix(rc.rgb, vec3(dot(rc.rgb, vec3(0.30, 0.59, 0.11))), 0.2);
      c = mix(c, muted * (0.62 + 0.55 * dot(c, vec3(0.30, 0.59, 0.11))), wash * on);
    }
    int ni = d.y < d.x ? 1 : 0;                          // which border: the nearest sample's
    ni = d.z < d[ni] ? 2 : ni;
    ni = d.w < d[ni] ? 3 : ni;
    float code = vec4(I0.g, I1.g, I2.g, I3.g)[ni];
    if (code > 0.15) {

      // country's in the Conflict Zone) fine dots; a thin edge of paper either side lifts it off the land

      float lon = code < 0.5 ? showRegions.y : code > 0.83 ? showRegions.x : 0.0;
      bool top = code > 0.83, inner = code > 0.5 && !top;
      float hw = clamp(borderCells / px, borderPx * 0.5, borderPx * 1.4) * (top ? 1.0 : inner ? 0.78 : 0.9);
      float pat;
      if (top) pat = rstep(0.52 + ft, 0.52 - ft, t) * smoothstep(0.0, ft + 1e-4, t)
                   + smoothstep(0.64 - ft, 0.64 + ft + 1e-5, t) * rstep(0.73 + ft, 0.73 - ft, t);
      else if (inner) { float tt = fract(t * 4.0), f4 = min(ft * 4.0, 0.3); pat = rstep(0.3 + f4, 0.3 - f4, tt) * smoothstep(0.0, f4 + 1e-4, tt); }
      else pat = rstep(0.7 + ft, 0.7 - ft, t) * smoothstep(0.0, ft + 1e-4, t);
      pat = mix(0.6, pat, smoothstep(6.0, 10.0, regionDash / px));   // a pattern too fine to see: a lighter solid line
      float near = rd / px;
      float edge = (1.0 - smoothstep(hw + 0.4, hw + 2.2, near)) * smoothstep(hw - 0.6, hw + 0.6, near) * lon;
      c = mix(c, regionPaper, edge * (top ? 0.3 : 0.18));
      float line = (1.0 - smoothstep(hw - 0.6, hw + 0.6, near)) * pat * lon;
      c = mix(c, regionInk, line * (inner ? 0.85 : 0.95));
    }
  }

  // roads (the roads-canon and roads-filler layers): a pale band edged in ink, like the official map's roads;
  // a track is a thin brown line; a filler road (not in the novels) thinner, lighter and dotted
  if (showRoads.x + showRoads.y > 0.0) {
    vec2 rdir;
    vec3 rn = roadNear(p, false, rdir);
    vec2 dpx = dFdx(p), dpy = dFdy(p);   // taken before any branch that differs between pixels
    float fwd = fwidth(rn.y / roadDash);
    if (rn.z >= 0.0) {
      vec4 info = roadInfoAt(int(rn.z + 0.5));
      float across = cellsPerPx(vec2(-rdir.y, rdir.x), dpx, dpy);   // cells per renderer pixel across the road
      float kw = info.x < 0.5 ? 1.0 : info.x < 1.5 ? 0.78 : 0.55;
      float least = (info.x < 0.5 ? roadMinPx.x : info.x < 1.5 ? roadMinPx.y : roadMinPx.z) * (info.y > 0.5 ? roadFillerWidth : 1.0);
      // half width in renderer pixels: the road's own width in cells when close, never under its least video
      // pixels (so it stays a readable line on a phone however far the camera flies), never over roadMaxPx
      float hwMax = max(least, roadMaxPx * kw) * roadScale;
      float hw = clamp(roadCells * kw / across, least * roadScale, hwMax);
      // close up (a drone over a town) the line becomes the road itself, packed earth at its own width
      float sw = roadSurfCells * kw / across, st = smoothstep(hwMax, hwMax * 1.8, sw);
      hw = mix(hw, sw, st);
      float e = roadEdgePx * roadScale, aa = 0.6 * roadScale;
      float dp = rn.x / across;
      // (painted look) close up the road's edge wanders by hand, grass eating into it (4 m and 1.2 m waves along it)
      float alm = rn.y / townUnit;
      float rwob = (ivnoise(vec2(alm / 4.0, rn.z * 7.0)) - 0.5) * 0.22
                 + (ivnoise(vec2(alm / 1.2, 3.0)) - 0.5) * 0.08;
      float soft = mix(aa, max(aa, 0.025 * hw), st);
      float hwR = hw * (1.0 + rwob * st);
      float core = 1.0 - smoothstep(hwR - soft, hwR + soft, dp);
      float edge = info.x < 1.5 ? 1.0 - smoothstep(hw + e - aa, hw + e + aa, dp) : 0.0;
      float along = cellsPerPx(rdir, dpx, dpy);
      float nearFiller = max(st, smoothstep(28.0, 64.0, roadDash / max(along * roadScale, 1e-6)));
      float a = info.y > 0.5 ? mix(roadFillerAlpha * dashes(rn.y, roadDash, 0.55, along, fwd), mix(0.88, 1.0, st), nearFiller) : 1.0;
      a *= 1.0 - tp.y;
      float glit = clamp(dot(c, vec3(0.30, 0.59, 0.11)) / 0.5, 0.6, 1.08);   // the ground's light and shade
      c = mix(c, roadInk, edge * a * 0.9 * (1.0 - st));
      // the packed earth lit like the ground (the cel tones, not the colour of the fields under it), worn ruts
      // along it and darker edges
      vec3 surf = roadDirt * vec3(1.08, 1.06, 1.0) * (0.93 + 0.12 * vnoise(p / (5.0 * townUnit)));
      float ru = dp / max(hw, 1e-4);
      // (painted look) a sun-bleached crown down the middle, wheel ruts broken into strokes, a darker grassy margin
      float rut = (1.0 - smoothstep(0.04, 0.14, abs(ru - 0.45 - 0.06 * (ivnoise(vec2(alm / 5.0, 9.0)) - 0.5)))) * (0.5 + 0.5 * ivnoise(vec2(alm / 9.0, 1.0)));
      surf *= 1.0 + 0.10 * (1.0 - smoothstep(0.0, 0.35, ru)) - 0.16 * smoothstep(0.65, 1.05, ru / (1.0 + rwob)) - 0.10 * rut;
      surf = mix(surf, surf * vec3(0.86, 1.02, 0.80), smoothstep(0.75, 1.1, ru / (1.0 + rwob)) * 0.6);
      vec3 sl = surf * mix(vec3(1.0), sunColor, sunTint), ss = surf * fieldShadeTint;
      vec3 sc = mix(ss, mix(mix(sl, ss, celMidMix), sl, full), lit) * roll;
      c = mix(c, mix((info.x < 1.5 ? roadCore : roadTrack) * glit, sc, st), core * a);
    }
  }

  if (near1 > 0.0) c = nearGrade(c, near1);

  float lamp = townGlow * townLamps;
  c = mix(c, lampColor, lamp);
  c = applyHaze(c, w, cameraPos);
  writeOut(c, (viewMatrix * vec4(normalize(mix(ns, vec3(0.0, 1.0, 0.0), inland)), 0.0)).xyz, 1.0);
  outColor.a = 1.0 - lamp;
}`;

const WATER_FRAG = /* glsl */ `${HEADER}
uniform mat4 viewMatrix;
uniform sampler2D tSurface;
uniform vec3 sunDir, sunColor, cameraPos;
uniform float sunTint;
uniform float time, seaLevel;
uniform vec3 seaDeep, seaMid, seaShallow, seaFoam;
uniform float far;
in vec3 vWorld;
in vec2 vUv;
${NOISE}
${COLOR}
${HAZE}
${GRADE}
${SUNLIGHT}
${GLINTS}
${ROADS}
${OUT}

// samples, the same two triangles per quad (terrain landGeometry, towns.ts Ground), so close up the shore lies where
// the drawn land meets the water
uniform sampler2D tHeight;
uniform float meshStride, townUnit;

// dropping off at their uneven edges, the water shallowing to nothing at each rock's foot (its surf); churn: the white
// water round the hole's rim, where the water welling up from it spills into the sea
uniform vec4 reefSite, reefBlob[${REEF_MAX}];
uniform int reefCount;
float reefDepth(vec2 p, out float churn) {
  churn = 0.0;
  if (reefSite.w < 0.5) return 1e3;
  vec2 o = p - reefSite.xy;
  if (length(o) > 220.0 * townUnit) return 1e3;
  float dm = 1e3;
  for (int i = 0; i < ${REEF_MAX}; i++) {
    if (i >= reefCount) break;
    vec4 b = reefBlob[i];
    vec2 q = p - b.xy;
    float n = vnoise(q / (7.0 * townUnit) + float(i) * 7.13) - 0.5;
    if (b.w < 0.5) {
      float e = length(q) / (b.z * (1.0 + 0.55 * n));
      dm = min(dm, mix(0.7, 2.4, smoothstep(0.15, 0.85, e)) + 120.0 * smoothstep(0.85, 1.4, e));
    } else {
      float e = max(length(q) - b.z * (1.0 + 0.35 * n), 0.0) / townUnit;
      dm = min(dm, 0.08 + e * (0.12 + 0.08 * e) + 120.0 * smoothstep(6.0, 12.0, e));
    }
  }
  float hr = length(o) / reefSite.z, wob = vnoise(o / (9.0 * townUnit) + vec2(time * 0.1, 0.0)) - 0.5 + 0.3 * (vnoise(o / (3.0 * townUnit)) - 0.5);
  churn = smoothstep(0.92, 0.99, hr) * (1.0 - smoothstep(1.04, 1.2 + 0.18 * wob, hr));
  return dm;
}

// filtered by the GPU an 8-bit texture can come back rounded to 1/255, and the shore bands and the surf's wave
// front (thin bands of that distance) turned into stair steps across the open water
float surfaceA(vec2 uv) {
  ivec2 sz = textureSize(tSurface, 0);
  vec2 st = uv * vec2(sz) - 0.5;
  ivec2 hi = max(sz - 2, ivec2(0)), hi1 = max(sz - 1, ivec2(0));
  ivec2 k = clamp(ivec2(floor(st)), ivec2(0), hi);
  vec2 f = clamp(st - vec2(k), 0.0, 1.0);
  float a00 = texelFetch(tSurface, k, 0).a, a10 = texelFetch(tSurface, min(k + ivec2(1, 0), hi1), 0).a;
  float a01 = texelFetch(tSurface, min(k + ivec2(0, 1), hi1), 0).a, a11 = texelFetch(tSurface, min(k + ivec2(1, 1), hi1), 0).a;
  return mix(mix(a00, a10, f.x), mix(a01, a11, f.x), f.y);
}
float meshGround(vec2 uv) {
  int s = int(meshStride + 0.5);
  float n = 256.0 / meshStride;
  vec2 st = (uv * float(textureSize(tHeight, 0).x) - 0.5) / meshStride;
  vec2 ij = clamp(floor(st), vec2(0.0), vec2(n - 1.0)), f = clamp(st - ij, 0.0, 1.0);
  ivec2 k = ivec2(ij) * s;
  float ha = texelFetch(tHeight, k, 0).r, hb = texelFetch(tHeight, k + ivec2(s, 0), 0).r;
  float hc = texelFetch(tHeight, k + ivec2(0, s), 0).r, hd = texelFetch(tHeight, k + ivec2(s, s), 0).r;
  return f.x + f.y <= 1.0 ? ha + (hb - ha) * f.x + (hc - ha) * f.y : hd + (hc - hd) * (1.0 - f.x) + (hb - hd) * (1.0 - f.y);
}
// C1-smooth cubic B-spline height over every texel of tHeight, so deeper water contours never show coarse mesh-stride facets
float smoothGround(vec2 uv) {
  ivec2 sz = textureSize(tHeight, 0);
  vec2 st = uv * vec2(sz) - 0.5;
  ivec2 ij = ivec2(floor(st));
  vec2 f = st - vec2(ij), f2 = f * f, f3 = f2 * f;
  vec4 wx = vec4(1.0 - 3.0 * f.x + 3.0 * f2.x - f3.x, 4.0 - 6.0 * f2.x + 3.0 * f3.x, 1.0 + 3.0 * f.x + 3.0 * f2.x - 3.0 * f3.x, f3.x) / 6.0;
  vec4 wy = vec4(1.0 - 3.0 * f.y + 3.0 * f2.y - f3.y, 4.0 - 6.0 * f2.y + 3.0 * f3.y, 1.0 + 3.0 * f.y + 3.0 * f2.y - 3.0 * f3.y, f3.y) / 6.0;
  float acc = 0.0;
  for (int dy = -1; dy <= 2; dy++) {
    float row = 0.0;
    int ky = clamp(ij.y + dy, 0, sz.y - 1);
    for (int dx = -1; dx <= 2; dx++) {
      row += texelFetch(tHeight, ivec2(clamp(ij.x + dx, 0, sz.x - 1), ky), 0).r * wx[dx + 1];
    }
    acc += row * wy[dy + 1];
  }
  return acc;
}
void main() {
  float shoreGh = far > 0.5 ? seaLevel : meshGround(vUv), shoreAA = fwidth(shoreGh) * roadScale + 1e-6;   // before any branch (derivatives)
  vec3 w = vWorld;
  vec2 p = w.xz;
  float a = far > 0.5 ? 0.0 : surfaceA(vUv) * 255.0;
  if (far < 0.5 && a > 129.0) discard;
  float cdRoot = max(0.0, (128.0 - a) / 127.0);
  float cd = far > 0.5 ? 9.0 : cdRoot * cdRoot;   // cells from the coast (stored as its root)
  float wob = (fbm(p * 3.0 + time * 0.05) - 0.5) * 0.05;
  float d = cd + wob;

  // was one flat cornflower blue) a turquoise band hugging the coasts, the shelf's blue easing into deep navy, the
  // open ocean darker still towards indigo, with slow currents drawn through it: long soft streaks of lighter and
  // darker water and fine wave strokes, so the deep sea has depth and movement
  vec3 c = mix(seaShallow, seaMid, smoothstep(0.045, 0.085, d));
  c = mix(c, seaDeep, smoothstep(0.2, 0.55, d + wob * 2.0));
  c = mix(c, seaDeep * vec3(0.62, 0.66, 0.84), smoothstep(0.55, 1.0, d) * 0.75);

  // a slow noise warping where the next one is read, and the fine strokes follow the swirl's turning
  vec2 cq = p * 0.55 + vec2(fbm(p * 0.33 + 3.1), fbm(p * 0.33 + 8.7)) * 2.6;
  float cur = fbm(cq + vec2(time * 0.004, 0.0)) - 0.5, cur2 = fbm(cq * 2.7 + 7.3 - vec2(0.0, time * 0.006)) - 0.5;
  float open = smoothstep(0.08, 0.3, d);
  c *= 1.0 + open * (0.42 * cur + 0.16 * cur2);
  c = mix(c, c * vec3(0.86, 1.08, 1.06), open * smoothstep(0.05, 0.25, cur) * 0.6);   // current lanes greener
  float sa = fbm(p * 0.45 + 2.2) * 9.0;
  vec2 sq = mat2(cos(sa), sin(sa), -sin(sa), cos(sa)) * p;
  float strokes = smoothstep(0.62, 0.8, vnoise(vec2(sq.x * 30.0, sq.y * 8.0) + cur * 6.0));
  c = mix(c, c * 1.22 + vec3(0.01, 0.02, 0.03), strokes * open * 0.35 * (1.0 - smoothstep(0.004, 0.02, 0.5 * (length(dFdx(p)) + length(dFdy(p))) * detailScale)));
  c *= 0.97 + 0.06 * vnoise(p * 9.0 + vec2(time * 0.2, 0.0));
  float cpp = 0.5 * (length(dFdx(p)) + length(dFdy(p))) * detailScale;   // cells per pixel (of the 2x sample)
  // foam: a line on the shore and a second one that runs in and out

  // and the wave's crest (0.0056 cells) are thinner than a pixel, so their hard edges popped as they crossed pixel
  // rows and the wave's step() gaps re-formed every frame along every coast. Each is now never drawn narrower than
  // about a pixel: its width widens to the pixel and its strength scales down by the same share (the same ink from

  // (the widths well over a pixel) nothing changes.
  float vpx = cpp * roadScale;   // one pixel of the finished video, in cells
  float shoreW = max(0.012, 0.75 * vpx), shoreE = max(0.004, 0.5 * vpx);
  float foam = (1.0 - smoothstep(shoreW - shoreE, shoreW + shoreE, cd + wob * 0.15)) * (0.012 / shoreW);
  float phase = fract(time * 0.12 - cd * 9.0);
  float crestW = max(0.05, 0.75 * vpx * 9.0);   // the crest's half width in phase (0.05 = 0.0056 cells)
  float wave = (1.0 - smoothstep(0.0, crestW, abs(phase - 0.5))) * (0.05 / crestW) * (1.0 - smoothstep(0.03, 0.08, cd));
  float gapE = clamp(9.0 * vpx, 0.04, 0.5);
  wave *= smoothstep(0.45 - gapE, 0.45 + gapE, vnoise(p * 18.0 + time * 0.1));

  // ground as drawn: a few metres of surf, light water over the shallows, waves running in; far off nothing changes
  float nr = far < 0.5 ? nearOf(cpp) : 0.0;
  if (nr > 0.0) {
    // depth in town metres: meshGround right at the waterline (so surf hugs the drawn mesh), easing into C1-smooth
    // B-spline height offshore so the shelf drop never traces 625 m mesh triangles, and handing back to the world-space
    // sea colour well off the coast (except over a reef) so adjacent L0/L1 tiles meet without a seam
    float churn, reef = reefDepth(p, churn), scale = mix(16.0, 1.0, nr);
    float dmMesh = (seaLevel - meshGround(vUv)) / townUnit;
    float dmSmooth = (seaLevel - smoothGround(vUv)) / townUnit;
    float dmRaw = mix(dmMesh, dmSmooth, smoothstep(1.8, 5.0, max(dmMesh, dmSmooth)));
    float dm = min(dmRaw, reef) / scale;
    float wm = (fbm(p / (30.0 * townUnit) + time * 0.05) - 0.5) * 0.5;
    float shelfWob = (fbm(p * 18.0 + 4.1) - 0.5) * 6.0;
    vec3 cn = mix(seaShallow, seaMid, smoothstep(1.5, 5.0, dm + wm));
    cn = mix(cn, seaDeep, smoothstep(13.0, 25.0, dm + wm * 4.0 + shelfWob));
    cn *= 0.97 + 0.06 * vnoise(p / (4.0 * townUnit) + vec2(time * 0.2, 0.0));
    float dmSurf = min(dmMesh, reef) / scale;
    float fn = 1.0 - smoothstep(0.12, 0.4, dmSurf + wm * 0.3);
    float ph = fract(time * 0.12 - dmSurf * 0.3);
    float wv = (1.0 - smoothstep(0.0, 0.06, abs(ph - 0.5))) * (1.0 - smoothstep(1.0, 3.0, dmSurf)) * step(0.45, vnoise(p / (3.0 * townUnit) + time * 0.1));
    float nrSea = reef < 500.0 ? nr : nr * (1.0 - smoothstep(0.06, 0.16, cd));
    c = mix(c, cn, nrSea);
    foam = mix(foam, max(max(fn, wv * 0.7), churn), nrSea);
  }
  foam = max(foam, wave * 0.85 * (1.0 - nr));
  c += sunColor * glints(p, normalize(cameraPos - w), 1.0 - far);
  c = mix(c, seaFoam, foam);
  c *= mix(0.86, 1.0, 1.0 - 0.75 * cloudShadow(w, sunDir));
  // sea routes (the road layers): white dashes on the water
  if (showRoads.x + showRoads.y > 0.0) {
    vec2 rdir;
    vec3 rn = roadNear(p, true, rdir);
    vec2 dpx = dFdx(p), dpy = dFdy(p);
    float fwd = fwidth(rn.y / roadSeaDash);
    if (rn.z >= 0.0) {
      vec4 info = roadInfoAt(int(rn.z + 0.5));
      float across = cellsPerPx(vec2(-rdir.y, rdir.x), dpx, dpy);
      float hw = clamp(roadCells * 0.6 / across, roadSeaPx.x * roadScale, roadSeaPx.y * roadScale);
      float aa = 0.6 * roadScale;
      float line = (1.0 - smoothstep(hw - aa, hw + aa, rn.x / across)) * dashes(rn.y, roadSeaDash, 0.5, cellsPerPx(rdir, dpx, dpy), fwd);
      c = mix(c, roadSea, line * roadSeaAlpha * (info.y > 0.5 ? roadFillerAlpha : 1.0));
    }
  }
  if (nr > 0.0) c = nearGrade(c, nr);

  c = mix(c, applyHaze(c, w, cameraPos), mix(0.6, 1.0, smoothstep(30.0, 90.0, length(w - cameraPos))));   // full out at the horizon
  writeOut(c, (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz, 0.0);

  // quad: a hard edge decided per sample, which stepped and flickered along every coast at a continent view (the

  // the crossing (the same triangles as the mesh, meshGround), an anti-aliased shoreline at any zoom
  outColor.a = far > 0.5 ? 1.0 : smoothstep(-0.5 * shoreAA, 0.5 * shoreAA, seaLevel - shoreGh);
}`;

const DEPTH_FRAG = /* glsl */ `${HEADER}
#define TOWN_MAX ${TOWN_MAX}
uniform int townCount;
uniform vec4 townPit[TOWN_MAX];
in vec3 vWorld;
in vec2 vUv;
out vec4 outColor;
void main() {
  for (int i = 0; i < TOWN_MAX; i++) {
    if (i >= townCount) break;
    if (townPit[i].z > 0.0 && length(vWorld.xz - townPit[i].xy) < townPit[i].z) discard;
  }
  outColor = vec4(1.0);
}`;

interface TileMesh { node: Node; data: TileData; land: THREE.Mesh; water: THREE.Mesh | null; patch: THREE.Mesh | null; lastUsed: number }

const REGION_MAX = 64;

/** The region layers' textures and uniforms (TileStore `regions`; none baked: empty and hidden). */
function regionTextures(store: TileStore) {
  const r = store.regions, st = STYLE.regions;
  const tex = (data: Uint8Array, w: number, h: number, format: THREE.PixelFormat) => {   // read with texelFetch
    const t = new THREE.DataTexture(data, w, h, format, THREE.UnsignedByteType);
    t.magFilter = THREE.NearestFilter;
    t.minFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.colorSpace = THREE.NoColorSpace;
    t.unpackAlignment = 1;
    t.needsUpdate = true;
    return t;
  };
  if (r && r.list.length > REGION_MAX) throw new Error(`more than ${REGION_MAX} regions`);
  const colors = Array.from({ length: REGION_MAX }, (_, i) => {
    const it = r?.list[i];

    const c = it ? (st.colors[it.alias ?? it.id] ?? st.fallback[i % st.fallback.length]) : [0, 0, 0];

    // the Conflict Zone) gets no wash either, as a country's regions already had none
    return new THREE.Vector4(c[0], c[1], c[2], (it?.layer === 'race-lands' ? 1 : 0) + (it?.rank === 'sub' || it?.kind === 'region' ? 2 : 0));
  });
  return {
    colors,
    tRegions: { value: r ? tex(r.lines, r.width, r.height, THREE.RGBAFormat) : tex(new Uint8Array(16).fill(255), 2, 2, THREE.RGBAFormat) },
    tRegionIds: { value: r ? tex(r.ids, r.width, r.height, THREE.RGFormat) : tex(new Uint8Array(8), 2, 2, THREE.RGFormat) },
    regionPx: { value: r?.pxPerCell ?? 1 },
    showRegions: { value: new THREE.Vector2(0, 0) },
    regionField: { value: r?.fieldCells ?? 1 }, regionDash: { value: r?.dashCells ?? 1 },
  };
}

const ROAD_MAX = 64;
const ROAD_KIND: Record<string, number> = { highway: 0, road: 1, track: 2, 'sea-route': 3, teleport: 4 };

/** The road layers' textures and uniforms (TileStore `roads`; none baked: empty and hidden). The same uniform
 *  objects go to the land and the water materials, so one switch reaches both. */
function roadTextures(store: TileStore, scale: number, ss: number, regionColors: THREE.Vector4[]) {
  const r = store.roads, st = STYLE.roads;
  const ftex = (data: Float32Array, w: number, h: number, format: THREE.PixelFormat) => {   // read with texelFetch
    const t = new THREE.DataTexture(data, w, h, format, THREE.FloatType);
    t.magFilter = THREE.NearestFilter;
    t.minFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.colorSpace = THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  if (r && r.list.length > ROAD_MAX) throw new Error(`more than ${ROAD_MAX} roads`);
  const W = r ? 2048 : ROAD_MAX;
  const rows = r ? Math.max(1, Math.ceil(r.segs.length / 8 / 1024)) : 0;
  const data = new Float32Array(W * (2 + rows) * 4);
  for (let i = 0; i < ROAD_MAX; i++) {
    const it = r?.list[i], o = i * 4;
    data[o] = it ? ROAD_KIND[it.kind] ?? 1 : 0;
    data[o + 1] = it && it.canon !== 'CANON' ? 1 : 0;
    data[o + 2] = it && it.course !== 'CANON' ? 1 : 0;
  }
  for (let i = 0; i < REGION_MAX; i++) {
    const c = regionColors[i], o = (W + i) * 4;
    if (!c) continue;
    data[o] = c.x; data[o + 1] = c.y; data[o + 2] = c.z; data[o + 3] = c.w;
  }
  if (r) data.set(r.segs, W * 2 * 4);
  const seg = ftex(data, W, 2 + rows, THREE.RGBAFormat);
  const grid = r ? ftex(r.grid, r.gridW, r.gridH, THREE.RGFormat) : ftex(new Float32Array(2), 1, 1, THREE.RGFormat);
  return {
    tRoadSeg: { value: seg }, tRoadGrid: { value: grid },
    showRoads: { value: new THREE.Vector2(0, 0) }, roadBucket: { value: r?.bucketCells ?? 1 }, roadMost: { value: r?.most ?? 0 },
    roadScale: { value: scale }, detailScale: { value: (ss / Math.min(ss, 2)) * (scale / ss) },
  };
}

function streamTextures(store: TileStore) {
  const sm = store.streams;
  const ftex = (data: Float32Array, w: number, h: number, format: THREE.PixelFormat) => {   // read with texelFetch
    const t = new THREE.DataTexture(data, w, h, format, THREE.FloatType);
    t.magFilter = THREE.NearestFilter;
    t.minFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.colorSpace = THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  if (sm && sm.list.length > STREAM_MAX) throw new Error(`more than ${STREAM_MAX} streams`);
  const W = sm ? 2048 : STREAM_MAX;
  const rows = sm ? Math.max(1, Math.ceil(sm.segs.length / 8 / 1024)) : 0;
  const data = new Float32Array(W * (1 + rows) * 4);
  for (let i = 0; i < STREAM_MAX; i++) {
    const it = sm?.list[i], o = i * 4;
    data[o] = it?.width ?? 0;
    data[o + 1] = it?.taper ?? 0;
    data[o + 2] = it?.length ?? 1;
  }
  if (sm) data.set(sm.segs, W * 4);
  const seg = ftex(data, W, 1 + rows, THREE.RGBAFormat);
  const grid = sm ? ftex(sm.grid, sm.gridW, sm.gridH, THREE.RGFormat) : ftex(new Float32Array(2), 1, 1, THREE.RGFormat);
  return {
    tStreamSeg: { value: seg }, tStreamGrid: { value: grid },
    streamGrid: { value: new THREE.Vector4(sm?.origin[0] ?? 0, sm?.origin[1] ?? 0, sm?.bucketCells ?? 1, sm ? 1 : 0) },
    streamMost: { value: sm?.most ?? 0 },
  };
}

export interface Layers { countries?: boolean; 'race-lands'?: boolean; 'roads-canon'?: boolean; 'roads-filler'?: boolean; towns?: boolean; labels?: boolean; trees?: boolean }

export class TerrainLayer {
  group = new THREE.Group();
  shadowGroup = new THREE.Group();
  farOcean: THREE.Mesh;
  private meshes = new Map<string, TileMesh>();
  private landMat: THREE.RawShaderMaterial;
  private waterMat: THREE.RawShaderMaterial;
  depthMat: THREE.RawShaderMaterial;
  private indexCache = new Map<number, THREE.BufferAttribute>();
  private frame = 0;

  constructor(private store: TileStore, private shared: Shared, private opts: { lodFactor: number; lodPx?: number; stride: number; ss: number; lineK?: number }) {
    const s = STYLE, z = s.zones, zd = store.zones;
    const zones = new THREE.DataTexture(zd.data, zd.width, zd.height, THREE.RGBAFormat, THREE.UnsignedByteType);
    zones.magFilter = THREE.LinearFilter;
    zones.minFilter = THREE.LinearFilter;
    zones.generateMipmaps = false;
    zones.colorSpace = THREE.NoColorSpace;
    zones.needsUpdate = true;
    // texel k sits at x = k / pxPerCell cells: uv = (x pxPerCell + 0.5) / width
    const zoneScale = new THREE.Vector4(zd.pxPerCell / zd.width, zd.pxPerCell / zd.height, 0.5 / zd.width, 0.5 / zd.height);
    const lushAreas = Array.from({ length: 4 }, (_, i) => store.manifest.zones.lush_areas?.[i] ?? [0, 0, 1, 1, 0, 0]);
    const { colors: regionColors, ...rg } = regionTextures(store);
    const rd = roadTextures(store, opts.ss * (opts.lineK ?? 1), opts.ss, regionColors);   // widths in video pixels: the renderer draws at ss times the size (and lineK: Preset.px)
    const sm = streamTextures(store);
    this.landMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: TERRAIN_FRAG,
      uniforms: {
        ...shared, tSurface: { value: null }, tCover: { value: null }, tExtra: { value: null },
        grassLit: { value: v3(s.grass.lit) }, grassWarm: { value: v3(s.grass.litWarm) },
        grassCool: { value: v3(s.grass.litCool) }, grassShade: { value: v3(s.grass.shade) },
        forestLit: { value: v3(s.forest.lit) }, forestShade: { value: v3(s.forest.shade) }, forestGap: { value: v3(s.forest.gap) },
        crownCells: { value: s.forest.crownCells }, treeCells: { value: s.forest.treeCells },
        rockLit: { value: v3(s.rock.lit) }, rockShade: { value: v3(s.rock.shade) }, rockCrevice: { value: v3(s.rock.crevice) },
        coldRockLit: { value: v3(s.zones.cold.rockLit) }, coldRockShade: { value: v3(s.zones.cold.rockShade) },
        highLit: { value: v3(s.highland.lit) }, highShade: { value: v3(s.highland.shade) },
        highScrubLit: { value: v3(s.highland.scrubLit) }, highScrubShade: { value: v3(s.highland.scrubShade) },
        highAridLit: { value: v3(s.highland.aridLit) }, highAridShade: { value: v3(s.highland.aridShade) },
        highBarrenLit: { value: v3(s.highland.barrenLit) }, highBarrenShade: { value: v3(s.highland.barrenShade) },
        highColdLit: { value: v3(s.highland.coldLit) }, highColdShade: { value: v3(s.highland.coldShade) },
        highLushLit: { value: v3(s.highland.lushLit) }, highLushShade: { value: v3(s.highland.lushShade) },
        snowLit: { value: v3(s.snow.lit) }, snowShade: { value: v3(s.snow.shade) },
        snowFrom: { value: s.snow.fromCells }, snowFull: { value: s.snow.fullCells },
        sandLit: { value: v3(s.sand.lit) }, sandShade: { value: v3(s.sand.shade) }, lineColor: { value: v3(s.line.color) },
        waterStepCells: { value: store.waterStepCells },
        inlandShallow: { value: v3(s.inland.shallow) }, inlandDeep: { value: v3(s.inland.deep) }, inlandShore: { value: v3(s.inland.shore) },
        tZones: { value: zones }, zoneScale: { value: zoneScale },
        aridGrassLit: { value: v3(z.arid.grassLit) }, aridGrassShade: { value: v3(z.arid.grassShade) },
        aridRockLit: { value: v3(z.arid.rockLit) }, aridRockShade: { value: v3(z.arid.rockShade) },
        aridSandLit: { value: v3(z.arid.sandLit) }, aridSandShade: { value: v3(z.arid.sandShade) },
        barrenEarthLit: { value: v3(z.barren.earthLit) }, barrenEarthWarm: { value: v3(z.barren.earthWarm) },
        barrenEarthShade: { value: v3(z.barren.earthShade) }, barrenRockLit: { value: v3(z.barren.rockLit) },
        barrenRockShade: { value: v3(z.barren.rockShade) }, barrenCrevice: { value: v3(z.barren.crevice) },
        barrenForestLit: { value: v3(z.barren.forestLit) }, barrenForestShade: { value: v3(z.barren.forestShade) },
        lushSlopeLit: { value: v3(z.lush.slopeLit) }, lushSlopeShade: { value: v3(z.lush.slopeShade) },
        lushTreeLine: { value: z.lush.treeLineCells }, lushSnowDrop: { value: z.lush.snowDropCells },
        lushAreaA: { value: lushAreas.map(a => new THREE.Vector4(a[0], a[1], a[2], a[3])) },
        lushAreaB: { value: lushAreas.map(a => new THREE.Vector4(a[4], a[5], 0, 0)) }, lushAreaN: { value: (store.manifest.zones.lush_areas ?? []).length },
        coldGrassLit: { value: v3(z.cold.grassLit) }, coldGrassShade: { value: v3(z.cold.grassShade) },
        coldForestLit: { value: v3(z.cold.forestLit) }, coldForestShade: { value: v3(z.cold.forestShade) },
        coldSnowDrop: { value: z.cold.snowDropCells }, coldPatches: { value: z.cold.patches },
        crownNear: { value: s.towns.crownNearCells }, roadSurfCells: { value: s.towns.roadSurfaceCells }, roadDirt: { value: v3(s.towns.roadDirt) },
        treeCrownH: { value: s.trees.crownHeight }, treeFloor: { value: v3(s.trees.floor) }, treeFloorLit: { value: v3(s.trees.floorLit) },
        fieldWheat: { value: v3(s.towns.fields.wheat) }, fieldRipe: { value: v3(s.towns.fields.ripe) },
        fieldVatirus: { value: v3(s.towns.fields.vatirus) }, fieldVeg: { value: v3(s.towns.fields.veg) },
        fieldSoil: { value: v3(s.towns.fields.soil) }, fieldFallow: { value: v3(s.towns.fields.fallow) },
        fieldPasture: { value: v3(s.towns.fields.pasture) }, fieldHedge: { value: v3(s.towns.fields.hedge) },
        fieldShadeTint: { value: v3(s.towns.fields.shade) }, fieldCells: { value: s.towns.fields.cells }, townUnit: { value: s.towns.unitCells },
        tHeight: { value: null }, tileUv: { value: 0 }, meshStride: { value: this.opts.stride }, canopyCells: { value: s.forest.canopyCells },
        pxPerRadT: { value: 2000 },
        ...this.rollUniforms(),
        tgKinds: { value: s.towns.ground.kinds.map(v3) }, tgMasses: { value: s.towns.ground.masses.map(v3) }, tgRims: { value: s.towns.ground.rims.map(v3) },
        ...rg, ...rd, ...sm,
      },
    });
    this.waterMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: WATER_FRAG,
      uniforms: {
        ...shared, tSurface: { value: null }, far: { value: 0 },
        tHeight: { value: null }, meshStride: { value: this.opts.stride }, townUnit: { value: STYLE.towns.unitCells },
        seaDeep: { value: v3(s.sea.deep) }, seaMid: { value: v3(s.sea.mid) },
        seaShallow: { value: v3(s.sea.shallow) }, seaFoam: { value: v3(s.sea.foam) }, ...rd,
      },

      // depth so the land wins the tie along the whole shore instead of the two fighting pixel by pixel
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    });
    this.depthMat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: DEPTH_FRAG, uniforms: { ...shared } });
    // the open sea beyond the baked tiles: drawn first, without depth, so tiles always cover it
    const far = copyMat(this.waterMat);
    far.uniforms = { ...this.waterMat.uniforms, far: { value: 1 } };
    far.depthWrite = false;
    far.depthTest = false;
    const g = new THREE.PlaneGeometry(6000, 6000).rotateX(-Math.PI / 2);
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(8), 2));
    g.setAttribute('canopy', new THREE.Float32BufferAttribute(new Float32Array(4), 1));
    this.farOcean = new THREE.Mesh(g, far);
    this.farOcean.position.set(22, store.seaLevel, 16);
    this.farOcean.renderOrder = -1;
    this.farOcean.frustumCulled = false;
    this.group.add(this.farOcean);
  }

  get uniforms(): Record<string, THREE.IUniform> { return this.landMat.uniforms; }

  /** The tiles to draw for a camera position: split a tile while the camera is closer than lodFactor x its size, or
   *  (lodPx, given the picture's pixels per radian) while one of its samples would cover more than lodPx pixels. */

  async prefetch(cam: THREE.Vector3, pxPerRad = 0): Promise<void> {
    for (const nd of this.select(cam, pxPerRad)) {

      await this.ensure(nd, true);
      await nextTask();
    }
  }

  select(cam: THREE.Vector3, pxPerRad = 0): Node[] {
    const out: Node[] = [], top = this.store.top, maxH = this.store.maxH;
    const k = this.opts.lodPx && pxPerRad > 0 ? pxPerRad / (TILE * this.opts.lodPx) : this.opts.lodFactor;
    const visit = (level: number, x: number, y: number) => {
      if (!this.store.has(level, x, y)) return;
      const size = this.store.level(level).tile_cells, x0 = x * size, y0 = y * size;
      const dx = Math.max(x0 - cam.x, 0, cam.x - (x0 + size));
      const dz = Math.max(y0 - cam.z, 0, cam.z - (y0 + size));
      const dy = Math.max(0, cam.y - maxH);
      const d = Math.hypot(dx, dy, dz);
      if (level > 0 && d < k * size) {
        for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) visit(level - 1, 2 * x + i, 2 * y + j);
      } else out.push({ level, x, y, size });
    };
    const lt = this.store.level(top);
    for (let y = 0; y < lt.tiles_y; y++) for (let x = 0; x < lt.tiles_x; x++) visit(top, x, y);
    return out;
  }

  /** Make sure the tiles for this camera are loaded and built, and show only them. */
  /** Show or hide the ground layers (the region and road layers; others come with later steps). */
  setLayers(l: Layers) {
    const v = this.landMat.uniforms.showRegions.value as THREE.Vector2;
    if (l.countries !== undefined) v.x = l.countries ? 1 : 0;
    if (l['race-lands'] !== undefined) v.y = l['race-lands'] ? 1 : 0;
    const r = this.landMat.uniforms.showRoads.value as THREE.Vector2;   // the same object in the water materials
    if (l['roads-canon'] !== undefined) r.x = l['roads-canon'] ? 1 : 0;
    if (l['roads-filler'] !== undefined) r.y = l['roads-filler'] ? 1 : 0;
  }

  async update(cam: THREE.Vector3, pxPerRad = 0, wait = true): Promise<number> {
    if (pxPerRad > 0) this.landMat.uniforms.pxPerRadT.value = (pxPerRad * Math.min(this.opts.ss, 2)) / (this.opts.lineK ?? 1);   // the tiles share it
    const nodes = this.select(cam, pxPerRad);
    this.frame++;
    const want = new Set<string>(), keyOf = (l: number, x: number, y: number) => `${l}/${x}/${y}`;
    const cover = new Set<string>(), held: Node[] = [];
    if (!wait) {
      const asks: { key: string; pri: number; item: Node }[] = [];
      for (const nd of nodes) {
        const key = keyOf(nd.level, nd.x, nd.y);
        if (this.meshes.has(key)) continue;
        // loaded a few at a time, the coarser and the nearer first (loadq.ts); dropped if no frame wants it by then
        if (!this.pending.has(key)) {
          const c = nd.size / 2;
          asks.push({ key, pri: (this.store.top - nd.level) * 1e4 + Math.hypot(nd.x * nd.size + c - cam.x, nd.y * nd.size + c - cam.z), item: nd });
        }
        let fb: string | null = null;
        for (let l = nd.level + 1, x = nd.x >> 1, y = nd.y >> 1; l <= this.store.top && !fb; l++, x >>= 1, y >>= 1) if (this.meshes.has(keyOf(l, x, y))) fb = keyOf(l, x, y);
        if (fb) cover.add(fb); else held.push(nd);
      }
      this.queue.want(asks.filter(a => !held.includes(a.item)));
    }
    await Promise.all((wait ? nodes : held).map(nd => this.ensure(nd)));
    // a piece under a coarser one drawn in its place is hidden (two pieces of land never overlap)
    const under = (key: string) => {
      const [l, x, y] = key.split('/').map(Number);
      for (let L = l + 1, X = x >> 1, Y = y >> 1; L <= this.store.top; L++, X >>= 1, Y >>= 1) if (cover.has(keyOf(L, X, Y))) return true;
      return false;
    };
    for (const nd of nodes) { const key = keyOf(nd.level, nd.x, nd.y); if (this.meshes.has(key) && !under(key)) want.add(key); }
    for (const key of cover) if (!under(key)) want.add(key);
    for (const key of want) this.meshes.get(key)!.lastUsed = this.frame;
    for (const [key, m] of this.meshes) {
      const on = want.has(key);
      m.land.visible = on;
      if (m.water) m.water.visible = on;
      if (m.patch) m.patch.visible = on;
    }
    return nodes.length;
  }

  private ensure(nd: Node, pause = false): Promise<TileMesh | null> {
    const key = `${nd.level}/${nd.x}/${nd.y}`;
    let p = this.pending.get(key);
    if (!p) {
      this.inFlight++;
      p = this.store.tile(nd.level, nd.x, nd.y).then(async data => {
        if (!data) return null;
        if (pause) await nextTask();
        const m = this.build(nd, data);
        for (const o of [m.land, m.water, m.patch]) if (o) o.visible = false;
        this.meshes.set(key, m);
        return m;
      }).finally(() => { this.inFlight--; });
      this.pending.set(key, p);
    }
    return p;
  }
  private pending = new Map<string, Promise<TileMesh | null>>();
  private inFlight = 0;

  get loading(): boolean { return this.inFlight > 0 || this.queue.busy; }
  private queue = new LoadQueue<Node>(nd => this.ensure(nd, true).finally(() => this.onLoaded?.()), 2);   // a frame then (it also turns the busy dot off)

  onLoaded: (() => void) | null = null;

  private build(node: Node, t: TileData): TileMesh {
    const tex = (data: Uint8Array) => {
      const tx = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
      tx.magFilter = THREE.LinearFilter;
      tx.minFilter = THREE.LinearFilter;
      tx.generateMipmaps = false;
      tx.colorSpace = THREE.NoColorSpace;
      tx.needsUpdate = true;
      return tx;
    };
    const surface = tex(t.surface), cover = tex(t.cover), extra = tex(t.extra);
    // the heights as they are (no filtering): the hedges' crowns stand on the ground as the mesh draws it, the water
    // finds the shore (meshGround, drawnGround)
    const ht = new THREE.DataTexture(t.heights, N, N, THREE.RedFormat, THREE.FloatType);
    ht.magFilter = ht.minFilter = THREE.NearestFilter;
    ht.generateMipmaps = false;
    ht.needsUpdate = true;
    const land = new THREE.Mesh(this.landGeometry(t), copyMat(this.landMat));
    (land.material as THREE.RawShaderMaterial).uniforms = {
      ...this.landMat.uniforms, tSurface: { value: surface }, tCover: { value: cover }, tExtra: { value: extra },
      tHeight: { value: ht }, tileUv: { value: TILE / (t.size * N) },
      rollHole: { value: [new THREE.Vector4(), new THREE.Vector4()] }, rollHoleN: { value: 0 },
    };
    this.group.add(land);
    const patch = t.level === 0 ? this.rollPatch(t, land) : null;
    const shadowCaster = new THREE.Mesh(land.geometry, this.depthMat);
    shadowCaster.frustumCulled = false;
    this.shadowGroup.add(shadowCaster);
    land.userData.caster = shadowCaster;
    let water: THREE.Mesh | null = null;
    if (t.hasSea) {
      const g = new THREE.BufferGeometry();
      const a = 0.5 / N, b = (TILE + 0.5) / N, y = this.store.seaLevel;
      g.setAttribute('position', new THREE.Float32BufferAttribute([t.x0, y, t.y0, t.x0 + t.size, y, t.y0, t.x0, y, t.y0 + t.size, t.x0 + t.size, y, t.y0 + t.size], 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute([a, a, b, a, a, b, b, b], 2));
      g.setAttribute('canopy', new THREE.Float32BufferAttribute(new Float32Array(4), 1));
      g.setIndex([0, 2, 1, 1, 2, 3]);
      g.computeBoundingSphere();
      water = new THREE.Mesh(g, copyMat(this.waterMat));
      (water.material as THREE.RawShaderMaterial).uniforms = { ...this.waterMat.uniforms, tSurface: { value: surface }, tHeight: { value: ht } };
      this.group.add(water);
    }
    return { node, data: t, land, water, patch, lastUsed: this.frame };
  }

  private rollUniforms() {
    const rs = this.store.roll.slice(0, ROLL_MAX), hills: THREE.Vector4[] = [], first: number[] = [];
    for (const r of rs) { first.push(hills.length); for (const h of r.hills) if (hills.length < ROLL_HILLS) hills.push(new THREE.Vector4(h.x, h.y, h.r, h.amp)); }
    const pad = (a: THREE.Vector4[], n: number) => Array.from({ length: n }, (_, i) => a[i] ?? new THREE.Vector4());
    return {
      rollA: { value: pad(rs.map(r => new THREE.Vector4(r.x, r.y, r.r, r.amp)), ROLL_MAX) },
      rollB: { value: pad(rs.map(r => new THREE.Vector4(r.across, r.floor, r.valley, r.seed)), ROLL_MAX) },
      rollC: { value: pad(rs.map((r, i) => new THREE.Vector4(first[i], Math.min(r.hills.length, ROLL_HILLS - first[i]), 0, 0)), ROLL_MAX) },
      rollHill: { value: pad(hills, ROLL_HILLS) },
      rollF: { value: pad(rs.map(r => r.far ? new THREE.Vector4(r.far.amp, r.far.across, r.far.from, r.far.full) : new THREE.Vector4()), ROLL_MAX) },
      rollN: { value: rs.length }, rollAcross: { value: rs.length ? Math.min(...rs.map(r => r.across)) : 1 },
    };
  }

  private rollPatch(t: TileData, land: THREE.Mesh): THREE.Mesh | null {
    const sites = this.store.roll.slice(0, ROLL_MAX).filter(r => r.x + r.r > t.x0 && r.x - r.r < t.x0 + t.size && r.y + r.r > t.y0 && r.y - r.r < t.y0 + t.size);
    if (!sites.length) return null;
    const stride = this.opts.stride, n = TILE / stride, cc = STYLE.forest.canopyCells;

    const coarse = (x: number, z: number): [number, number] => {
      const fx = ((x - t.x0) / t.size) * n, fz = ((z - t.y0) / t.size) * n;
      const i = Math.min(n - 1, Math.max(0, Math.floor(fx))), j = Math.min(n - 1, Math.max(0, Math.floor(fz))), u = fx - i, v = fz - j;
      const at = (a: number, b: number): [number, number] => {
        const k = b * stride * N + a * stride;
        return [t.heights[k], cc * Math.min(1, Math.max(0, (t.cover[k * 4] / 255 - 0.3) / 0.4))];
      };
      const [a, b, c, d] = [at(i, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)];
      const w = u + v <= 1 ? [1 - u - v, u, v, 0] : [0, 1 - v, 1 - u, u + v - 1];
      return [0, 1].map(e => a[e] * w[0] + b[e] * w[1] + c[e] * w[2] + d[e] * w[3]) as [number, number];
    };
    const pos: number[] = [], uv: number[] = [], lift: number[] = [], idx: number[] = [];
    const holes = [new THREE.Vector4(), new THREE.Vector4()];
    sites.forEach((r, k) => {
      const H = r.r + ROLL_BAND;
      holes[k].set(r.x - H, r.y - H, r.x + H, r.y + H);
      const { x0, x1, z0, z1, nx, nz } = rollGrid(r, t.x0, t.y0, t.size), base = pos.length / 3;   // (Ground.at reads the same grid)
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
        const x = x0 + ((x1 - x0) * i) / (nx - 1), z = z0 + ((z1 - z0) * j) / (nz - 1), [h, lf] = coarse(x, z);
        pos.push(x, h + rollAt(this.store.roll, x, z), z);
        lift.push(lf);
        uv.push((((x - t.x0) / t.size) * TILE + 0.5) / N, (((z - t.y0) / t.size) * TILE + 0.5) / N);
      }
      for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
        const a = base + j * nx + i, b = a + 1, c = a + nx, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    });
    const lu = (land.material as THREE.RawShaderMaterial).uniforms;
    lu.rollHole.value = holes;
    lu.rollHoleN.value = sites.length;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('canopy', new THREE.Float32BufferAttribute(lift, 1));
    g.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
    g.computeBoundingBox();
    g.boundingBox!.max.y += cc;
    g.boundingSphere = g.boundingBox!.getBoundingSphere(new THREE.Sphere());
    const mat = copyMat(land.material as THREE.RawShaderMaterial);
    mat.uniforms = { ...lu, rollHoleN: { value: 0 } };
    mat.polygonOffset = true; mat.polygonOffsetFactor = -1; mat.polygonOffsetUnits = -2;
    const mesh = new THREE.Mesh(g, mat);
    this.group.add(mesh);
    return mesh;
  }

  /** Grid of (256 / stride + 1)^2 vertices in world cells, with skirts hanging down from the four edges. */
  private landGeometry(t: TileData): THREE.BufferGeometry {
    const stride = this.opts.stride, n = TILE / stride + 1, canopy = STYLE.forest.canopyCells;
    const skirt = 0.02 * t.size;
    const count = n * n + 4 * n;
    const pos = new Float32Array(count * 3), uv = new Float32Array(count * 2), lift = new Float32Array(count);
    const put = (k: number, si: number, sj: number, drop: number) => {
      const s = sj * N + si, f = t.cover[s * 4] / 255;
      pos[k * 3] = t.x0 + (si / TILE) * t.size;
      pos[k * 3 + 1] = t.heights[s] - drop;
      lift[k] = canopy * Math.min(1, Math.max(0, (f - 0.3) / 0.4));   // the forest canopy (VERT scales it)
      pos[k * 3 + 2] = t.y0 + (sj / TILE) * t.size;
      uv[k * 2] = (si + 0.5) / N;
      uv[k * 2 + 1] = (sj + 0.5) / N;
    };
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) put(j * n + i, i * stride, j * stride, 0);
    const edges: [number, number][][] = [[], [], [], []];
    for (let k = 0; k < n; k++) {
      edges[0].push([k * stride, 0]); edges[1].push([TILE, k * stride]);
      edges[2].push([TILE - k * stride, TILE]); edges[3].push([0, TILE - k * stride]);
    }
    let k = n * n;
    edges.forEach(e => e.forEach(([si, sj]) => put(k++, si, sj, skirt)));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('canopy', new THREE.BufferAttribute(lift, 1));
    g.setIndex(this.indices(n));
    g.boundingBox = new THREE.Box3(new THREE.Vector3(t.x0, t.minH - skirt, t.y0), new THREE.Vector3(t.x0 + t.size, t.maxH + canopy, t.y0 + t.size));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    return g;
  }

  private indices(n: number): THREE.BufferAttribute {
    let ix = this.indexCache.get(n);
    if (ix) return ix;
    const idx: number[] = [];
    for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    // skirts: edge vertex k (on the grid) to its copy below, walking each edge in order
    const gridIndex = (e: number, k: number) => {
      if (e === 0) return k;                         // top row, left to right
      if (e === 1) return k * n + (n - 1);           // right column, top to bottom
      if (e === 2) return (n - 1) * n + (n - 1 - k); // bottom row, right to left
      return (n - 1 - k) * n;                        // left column, bottom to top
    };
    for (let e = 0; e < 4; e++) for (let k = 0; k < n - 1; k++) {
      const a = gridIndex(e, k), b = gridIndex(e, k + 1), c = n * n + e * n + k, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
    ix = new THREE.BufferAttribute(n * n + 4 * n > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1);
    this.indexCache.set(n, ix);
    return ix;
  }

  /** Shadow casters follow what is drawn. */
  syncShadowCasters() {
    for (const m of this.meshes.values()) (m.land.userData.caster as THREE.Mesh).visible = m.land.visible;
  }
}
