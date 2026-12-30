import * as THREE from 'three';
import { HEADER, NOISE, COLOR, HAZE, GRADE } from './glsl.ts';
import { SUNLIGHT, LIFT, CROWNS, type Shared, type TownUniforms } from './terrain.ts';
import { Ground, paintOf, townPhases, wallRing } from './towns.ts';
import { STYLE, type RGB } from './style.ts';
import type { TileStore } from './tiles.ts';
import { fbm, vnoise, ivnoise, ihash12, ihash22, iworleyPoint } from './noise.ts';
import { rng } from './rng.ts';

/** Crowns along a block's side. */
const CHUNK = 32;

const JITTER = 0.9;
const crownR = (id: number) => 0.6 + 0.14 * id;

const v3 = (c: RGB) => new THREE.Vector3(c[0], c[1], c[2]);
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// --- The trees' shapes ---------------------------------------------------------------------------------------------

interface Shape { pos: number[]; nrm: number[]; part: number[]; clump: number[]; p0: number[]; p1: number[]; ball: number[]; lods: number[][] }

function icosphere(sub: number): { v: number[][]; f: number[][][]; at: number[][][] } {
  const t = (1 + Math.sqrt(5)) / 2;
  let v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]]
    .map(p => { const l = Math.hypot(p[0], p[1], p[2]); return p.map(c => c / l); });
  let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const fs = [f], level = v.map(() => 0), par: number[][] = v.map(() => []);
  for (let s = 0; s < sub; s++) {
    const mid = new Map<string, number>(), nf: number[][] = [];
    const m = (a: number, b: number) => {
      const k = a < b ? `${a}/${b}` : `${b}/${a}`;
      let i = mid.get(k);
      if (i === undefined) {
        const p = [0, 1, 2].map(c => (v[a][c] + v[b][c]) / 2), l = Math.hypot(p[0], p[1], p[2]);
        i = v.length; v = [...v, p.map(c => c / l)]; mid.set(k, i);
        level.push(s + 1); par.push([a, b]);
      }
      return i;
    };
    for (const [a, b, c] of f) { const ab = m(a, b), bc = m(b, c), ca = m(c, a); nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
    f = nf;
    fs.push(f);
  }
  const at: number[][][] = [];
  for (let s = 0; s <= sub; s++) {
    const q: number[][] = [];
    v.forEach((p, i) => { q.push(level[i] <= s ? p : [0, 1, 2].map(c => (q[par[i][0]][c] + q[par[i][1]][c]) / 2)); });
    at.push(q);
  }
  return { v, f: fs, at };
}

function broadleaf(seed: number): Shape {
  const T = STYLE.trees, r = rng(seed), out: Shape = { pos: [], nrm: [], part: [], clump: [], p0: [], p1: [], ball: [], lods: [[], [], []] };
  const yc = T.crownHeight;
  const clumps: { c: number[]; r: number }[] = [{ c: [0, -0.05, 0], r: 0.72 }];
  const n = 6 + Math.floor(r() * 2);
  for (let k = 0; k < n; k++) {
    const az = (k / n) * Math.PI * 2 + (r() - 0.5) * 0.7, el = -0.15 + r() * 0.95 * (k % 2 ? 1 : 0.6);
    const d = 0.42 + r() * 0.12, cr = 0.4 + r() * 0.16;
    clumps.push({ c: [Math.cos(az) * Math.cos(el) * d, Math.sin(el) * d, Math.sin(az) * Math.cos(el) * d], r: cr });
  }
  clumps.push({ c: [(r() - 0.5) * 0.2, 0.42, (r() - 0.5) * 0.2], r: 0.48 });   // its top
  // scale so the crown is the painted crown's size across (radius 1) and crownDepth high
  let ext = 0, top = 0, bot = 0;
  for (const k of clumps) { ext = Math.max(ext, Math.hypot(k.c[0], k.c[2]) + k.r); top = Math.max(top, k.c[1] + k.r); bot = Math.min(bot, k.c[1] - k.r); }
  const sy = (2 * T.crownDepth) / (top - bot), oy = -(top + bot) / 2;
  const ico = icosphere(2);
  const place = (k: { c: number[]; r: number }, p: number[]) => [(k.c[0] + p[0] * k.r) / ext, yc + (k.c[1] + p[1] * k.r + oy) * sy, (k.c[2] + p[2] * k.r) / ext];
  for (const k of clumps) {
    const base = out.pos.length / 3;
    ico.v.forEach((p, i) => {
      const x = (k.c[0] + p[0] * k.r) / ext, y = (k.c[1] + p[1] * k.r + oy) * sy, z = (k.c[2] + p[2] * k.r) / ext;
      out.pos.push(x, yc + y, z);
      out.p0.push(...place(k, ico.at[0][i]));
      out.p1.push(...place(k, ico.at[1][i]));

      const g = [x, y / (T.crownDepth * T.crownDepth), z], gl = Math.hypot(g[0], g[1], g[2]) || 1;
      const nx = 0.55 * p[0] + 0.45 * g[0] / gl, ny = 0.55 * p[1] + 0.45 * g[1] / gl, nz = 0.55 * p[2] + 0.45 * g[2] / gl, nl = Math.hypot(nx, ny, nz);
      out.nrm.push(nx / nl, ny / nl, nz / nl);
      out.part.push(2, yc);
      out.clump.push(k.c[0] / ext, yc + (k.c[1] + oy) * sy, k.c[2] / ext);
      // on the canopy: the painted ball, each clump drawn out from the crown's middle onto it
      const bl = Math.hypot(x, y, z) || 1;
      out.ball.push(x / bl, T.ball + y / bl, z / bl);
    });
    ico.f.forEach((faces, l) => { for (const f of faces) out.lods[l].push(base + f[0], base + f[1], base + f[2]); });
  }
  trunk(out, 0.05, 0.032, yc, 6);
  return out;
}

function conifer(seed: number): Shape {
  const T = STYLE.trees, r = rng(seed), out: Shape = { pos: [], nrm: [], part: [], clump: [], p0: [], p1: [], ball: [], lods: [[], [], []] };
  const H = T.conifer.height, y0 = 0.3, tiers = 4, sides = 9;
  const yc = (y0 + H) / 2;

  const [cw, ch] = T.cone, onCone = (an: number, e: number) => [Math.cos(an) * cw * (1 - e), ch * e, Math.sin(an) * cw * (1 - e)];
  for (let k = 0; k < tiers; k++) {
    const a = k / tiers, b0 = y0 + (H - y0) * a * 0.92, top = y0 + (H - y0) * Math.min(1, (k + 1.6) / tiers);
    const rad = 1.0 - 0.72 * a, base = out.pos.length / 3, ph = r() * 6.283;
    // the rim: points out and in, drooping a little
    for (let s = 0; s < sides * 2; s++) {
      const an = ph + (s / (sides * 2)) * Math.PI * 2, rr = rad * (s % 2 ? 0.74 : 1.0), dy = s % 2 ? 0.06 : -0.04;
      const x = Math.cos(an) * rr, z = Math.sin(an) * rr, y = b0 + dy * rad;
      out.pos.push(x, y, z);
      const sl = rad / (top - b0), nl = Math.hypot(1, sl);
      out.nrm.push((Math.cos(an) * 1) / nl * 0.8, (sl / nl) * 0.8 + 0.2, (Math.sin(an) * 1) / nl * 0.8);
      out.part.push(1, yc);
      out.clump.push(0, yc, 0);
      out.ball.push(...onCone(an, a * 0.92));
    }
    out.pos.push(0, top, 0); out.nrm.push(0, 1, 0); out.part.push(1, yc); out.clump.push(0, yc, 0);              // apex
    out.pos.push(0, b0 + 0.12 * rad, 0); out.nrm.push(0, -1, 0); out.part.push(1, yc); out.clump.push(0, yc, 0); // under the tier
    out.ball.push(0, ch, 0, 0, ch * a * 0.92, 0);
    const apex = base + sides * 2, under = apex + 1;
    for (let s = 0; s < sides * 2; s++) {
      const p = base + s, q = base + ((s + 1) % (sides * 2));
      for (const l of out.lods) l.push(p, apex, q, p, q, under);
    }
  }
  trunk(out, 0.06, 0.03, yc, 5);
  out.p0 = [...out.pos]; out.p1 = [...out.pos];
  return out;
}

/** A tapered trunk of `sides` sides from just under the ground to y1 (radii in crown radii). */
function trunk(out: Shape, r0: number, r1: number, y1: number, sides: number) {
  const base = out.pos.length / 3;
  for (let s = 0; s < sides; s++) {
    const an = (s / sides) * Math.PI * 2, c = Math.cos(an), sn = Math.sin(an);
    out.pos.push(c * r0, -0.08, sn * r0, c * r1, y1, sn * r1);
    out.p0.push(c * r0, -0.08, sn * r0, c * r1, y1, sn * r1);
    out.p1.push(c * r0, -0.08, sn * r0, c * r1, y1, sn * r1);
    out.nrm.push(c, 0, sn, c, 0, sn);
    out.ball.push(0, -0.2, 0, 0, -0.2, 0);     // under the canopy (TREE_VERT keeps a trunk there)
    out.part.push(0, y1, 0, y1);
    out.clump.push(0, y1, 0, 0, y1, 0);
  }
  for (let s = 0; s < sides; s++) {
    const a = base + s * 2, b = base + ((s + 1) % sides) * 2;
    for (const l of out.lods) l.push(a, a + 1, b, b, a + 1, b + 1);
  }
}

/** A shape's geometry; its three steps of detail are index buffers (userData.lods) the blocks swap in. */
function shapeGeometry(s: Shape): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(s.pos, 3));
  g.setAttribute('pc0', new THREE.Float32BufferAttribute(s.p0, 3));
  g.setAttribute('pc1', new THREE.Float32BufferAttribute(s.p1, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(s.nrm, 3));
  g.setAttribute('pinfo', new THREE.Float32BufferAttribute(s.part, 2));
  g.setAttribute('ball', new THREE.Float32BufferAttribute(s.ball, 3));
  g.setAttribute('clump', new THREE.Float32BufferAttribute(s.clump, 3));
  const lods = s.lods.map(l => new THREE.Uint16BufferAttribute(l, 1));
  g.setIndex(lods[2]);
  g.userData.lods = lods;
  return g;
}

// --- The material --------------------------------------------------------------------------------------------------

const TREE_VERT = /* glsl */ `${HEADER}
uniform mat4 modelMatrix, modelViewMatrix, projectionMatrix;
uniform vec3 cameraPos;
uniform float pxPerRadR, crownNear, coniferWidth, treeCast, ballLift;
uniform vec2 coneShape;
uniform vec2 treePx, treeGrow, treeLod;
${LIFT}
in vec3 position;
in vec3 pc0, pc1;
in vec3 normal;
in vec2 pinfo;
in vec3 ball;
in vec3 clump;

// conifer, turn, 1 grows in from nothing), C (the smoothed ground normal's x and z, zones barren and cold),

// its corners (x, height, z; the block's cells) and their weight times their canopy lift)
in vec4 iA, iB, iC, iD, iV0, iV1, iV2;
out vec3 vWorld;
out vec3 vNormal;
out vec4 vTree;    // the crown's middle (x, z, world cells), its radius, how far it has risen
out vec4 vLook;    // id, kind, part, height over the crown's middle (crown radii)
out vec4 vZone;    // smoothed ground normal x, z; barren; cold
out vec2 vZone2;   // snowfield, curvature
out vec3 vLocal;   // from the tree's foot (cells): its own pattern of leaves, in full precision
out vec3 vFull;    // where this point is on the risen tree, from its foot (cells)
out vec4 vClump;   // the middle of its clump on the risen tree, from the foot (cells); w the crown's middle's height
out float vPx;     // its painted crown's grid in renderer pixels
out float vFloor;  // the canopy's height under it (cells)
out vec2 vSquash;  // how squashed the painted crowns are in a low view, balls and cones (terrain.ts crownBalls)
void main() {
  vec3 org = vec3(modelMatrix[3].x, 0.0, modelMatrix[3].z);
  vec3 G = iA.xyz;
  float R = iA.w;
  vec3 Gw = org + G;
  // the floor under it as the terrain draws it (terrain.ts VERT): the triangle's corners lifted alike
  float floorY = G.y + iV0.w * canopyLift(length(org + iV0.xyz - cameraPos)) + iV1.w * canopyLift(length(org + iV1.xyz - cameraPos))
               + iV2.w * canopyLift(length(org + iV2.xyz - cameraPos));
  // how far it has risen: its painted crown's grid in renderer pixels as the terrain measures it on screen (cells
  // per pixel, the mean of across and along the view over the ground as drawn); a little ahead of the terrain's
  // floor, so the flat crown already covers the painted one when that gives way
  vec3 toCam = cameraPos - vec3(Gw.x, floorY, Gw.z);
  float d = length(toCam);
  vec3 gn = vec3(iD.z, sqrt(max(1.0 - dot(iD.zw, iD.zw), 0.0)), iD.w);
  float sn = max(abs(dot(toCam / d, gn)), 0.05);
  float cpp = d / pxPerRadR * 0.5 * (1.0 + 1.0 / sn);
  float f = treesOn * smoothstep(treePx.x * 0.85, treePx.y, crownNear / cpp);
  vPx = crownNear / cpp;
  vFloor = floorY;

  // treeLod.x to twice that, then from treeLod.y (renderer pixels, seen from straight over its foot); a block swaps
  // to the finer triangles before any of its trees starts to morph (ForestLayer.update), so nothing pops
  float pxB = crownNear * pxPerRadR / max(length(cameraPos - Gw), 1e-9);
  vec3 P = mix(mix(pc0, pc1, smoothstep(treeLod.x, 2.0 * treeLod.x, pxB)), position, smoothstep(treeLod.y, 2.0 * treeLod.y, pxB));
  float c = cos(iB.z), s = sin(iB.z);
  bool trunk = pinfo.x < 0.5;
  vec2 xz = mat2(c, s, -s, c) * P.xz;
  // risen, trees of different sizes and heights, the crowns a little wider than the painted ones so the canopy
  // closes (sizes from the tree's id)
  float sz = mix(1.0, treeGrow.x + treeGrow.y * fract(iB.x * 7.31), f), hz = mix(1.0, 0.86 + 0.28 * fract(iB.x * 13.7), f);
  if (iB.y > 0.5) xz *= mix(1.0, coniferWidth, f);
  xz *= trunk ? f : sz;
  float y = trunk ? P.y * hz : pinfo.y * hz + (P.y - pinfo.y) * sz;
  vec3 full = vec3(G.x + xz.x * R, G.y + y * R, G.z + xz.y * R);
  vec2 cxz = mat2(c, s, -s, c) * clump.xz * sz;
  vClump = vec4(cxz.x * R, (pinfo.y * hz + (clump.y - pinfo.y) * sz) * R, cxz.y * R, pinfo.y * hz * R);
  vFull = full - G;
  // not risen: the painted crown it stands on (terrain.ts crownBalls), a ball or a cone on the canopy; the trunk
  // under the canopy
  // under the camera's ray to its foot (squashed in a low view as terrain.ts crownBalls; CROWN_REACH 3.5 crowns,
  // the widest crown radius 0.74 of the grid)
  vec2 sl = -iC.xy / sqrt(max(1.0 - dot(iC.xy, iC.xy), 1e-4));
  float L = length(toCam.xz), g = L > 1e-9 ? max((toCam.y + dot(sl, -toCam.xz)) / L, 1e-3) : 1e3;
  vSquash = min(vec2(1.0), 3.5 * g / (vec2(ballLift + 1.0, coneShape.y) * 0.74));
  vec2 bxz = mat2(c, s, -s, c) * ball.xz;
  if (iB.y < 0.5) {
    float ban = atan(bxz.y, bxz.x), bph = iB.x * 6.2831853;
    float bbump = (1.0 - f) * (0.08 * sin(5.0 * ban + bph) + 0.055 * sin(8.0 * ban + 2.3 * bph) + 0.035 * sin(13.0 * ban + 4.1 * bph));
    bxz *= 1.0 + bbump;
  }
  vec3 onFloor = trunk ? vec3(G.x, floorY - 0.2 * R, G.z) : vec3(G.x + bxz.x * R, floorY + ball.y * (iB.y > 0.5 ? vSquash.y : vSquash.x) * R, G.z + bxz.y * R);
  vec3 p = iB.w > 0.5 ? mix(vec3(G.x, floorY, G.z), full, f) : mix(onFloor, full, f);
  // the painted crowns cast no shadows, so a crown on the canopy casts none either: its shadow grows as it rises
  if (treeCast > 0.5) p = mix(vec3(p.x, floorY - 0.05 * R, p.z), p, smoothstep(0.0, 0.6, f));
  if (f <= 0.0) p = vec3(G.x, floorY - 1.0, G.z);   // not risen: the painted crown is all there is
  vec2 nxz = mat2(c, s, -s, c) * normal.xz;
  vNormal = normalize(vec3(nxz.x, normal.y, nxz.y));
  vWorld = org + p;
  vLocal = p - G;
  vTree = vec4(Gw.x, Gw.z, R * (iB.y > 0.5 ? mix(1.0, coniferWidth, f) : sz), f);
  vLook = vec4(iB.x, iB.y, pinfo.x, P.y - pinfo.y);
  vZone = vec4(iC);
  vZone2 = iD.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const TREE_FRAG = /* glsl */ `${HEADER}
uniform mat4 viewMatrix;
uniform vec3 sunDir, sunColor, cameraPos;
uniform float time, celT, celS, celMid, celMidMix, unit;
uniform vec3 forestLit, forestShade, barrenForestLit, barrenForestShade, coldForestLit, coldForestShade;
uniform vec3 snowLit, snowShade, trunkColor, townShade;
uniform float treeUp, treeShadow, leafM, leafBump, crownDepth, crownNear;
uniform float townLamps;
in vec3 vWorld;
in vec3 vNormal;
in vec4 vTree;
in vec4 vLook;
in vec4 vZone;
in vec2 vZone2;
in vec3 vLocal;
in vec3 vFull;
in vec4 vClump;
in float vPx;
in float vFloor;
in vec2 vSquash;
${NOISE}
${COLOR}
${HAZE}
${GRADE}
${SUNLIGHT}
${CROWNS}
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outInfo;
void main() {
  float f = vTree.w, id = vLook.x;
  bool conifer = vLook.y > 0.5, trunk = vLook.z < 0.5, clumped = vLook.z > 1.5;
  vec3 ns = vec3(vZone.x, sqrt(max(1.0 - dot(vZone.xy, vZone.xy), 0.0)), vZone.y);
  float barren = vZone.z, cold = vZone.w, sfield = vZone2.x, curv = vZone2.y;
  // not risen, it is lit as the painted crown (terrain.ts crownBalls): a ball's or a cone's normal, darker low down
  vec3 rel = vWorld - vec3(vTree.x, vFloor, vTree.y), cn;
  float bz;
  if (conifer) {
    float hc = coneShape.y * vSquash.y, k2 = (coneShape.x / hc) * (coneShape.x / hc);
    vec3 u = rel - vec3(0.0, hc * vTree.z, 0.0);
    cn = normalize(vec3(u.x, -k2 * u.y, u.z));
    bz = rel.y / (hc * vTree.z);
  } else {
    vec3 X = rel - vec3(0.0, ballLift * vSquash.x * vTree.z, 0.0);
    cn = normalize(vec3(X.x, X.y / (vSquash.x * vSquash.x), X.z));
    bz = rel.y / ((ballLift + 1.0) * vSquash.x * vTree.z);
  }
  // its own shade as terrain.ts crownDark
  float side = dot(cn, normalize(cameraPos - vWorld));
  float ao = mix(0.76, 1.0, smoothstep(0.0, 0.55, bz)) * mix(1.0, crownRim, smoothstep(0.55, 1.0, sqrt(max(1.0 - side * side, 0.0))));
  vec3 cnRaw = cn;
  cn = normalize(cn + ns * 0.3);
  vec3 n3 = normalize(vNormal);
  // close up, well past the hand-over, each clump stands more on its own: more of its own light and less of the
  // sky's from above, a highlight on its sunny cap and shade where it turns in under its neighbours
  float near = smoothstep(120.0, 400.0, vPx) * f;
  float inward = 1.0;
  // a broadleaf crown: each clump a true sphere, leant towards the whole crown's (the mesh's normals, but smooth)
  if (clumped) {
    vec3 g = (vFull - vec3(0.0, vClump.w, 0.0)) / vec3(1.0, crownDepth * crownDepth, 1.0);
    vec3 cd = normalize(vFull - vClump.xyz);
    n3 = normalize(mix(0.55, 0.8, near) * cd + mix(0.45, 0.2, near) * normalize(g));
    inward = dot(cd, normalize(vFull - vec3(0.0, vClump.w, 0.0)));
  }

  vec3 n = trunk ? n3 : normalize(mix(cn, normalize(n3 + vec3(0.0, treeUp * (1.0 - 0.7 * near), 0.0)), f));
  float ndlG = dot(ns, sunDir);

  float sl = max(dot(n, sunDir), ndlG);
  float shadow = min(min(farShadow(vWorld, sl), mix(1.0, nearShadow(vWorld, sl), trunk ? 1.0 : treeShadow)), 1.0 - 0.75 * cloudShadow(vWorld, sunDir));
  // not risen, the shadows of the painted crowns round it as terrain.ts paints them (crownShadow); they give way to
  // the shadow map's as it rises and casts its own (TREE_VERT treeCast)
  if (!trunk && f < 0.6) {
    vec2 Pg = vTree.xy / crownNear;
    float occ = crownShadow(rel / crownNear, Pg, floor(Pg), -ns.xz / ns.y, true, smoothstep(0.15, 0.4, cold), vSquash.x, vSquash.y);
    shadow *= 1.0 - crownShade * occ * (1.0 - smoothstep(0.0, 0.6, f));
  }
  vec3 tint = mix(vec3(0.92, 1.0, 0.9), vec3(1.08, 1.04, 0.9), id);
  vec3 fl = mix(mix(forestLit, barrenForestLit, barren), coldForestLit, cold);
  vec3 fs = mix(mix(forestShade, barrenForestShade, barren), coldForestShade, cold);
  fl = mix(fl, snowLit * 0.82, sfield * 0.5 * (1.0 - f));
  fs = mix(fs, snowShade * 0.88, sfield * 0.5 * (1.0 - f));

  // cool and deeper; each tree its own green, from blue-green to yellow-green
  fl *= vec3(1.10, 1.08, 0.80); fs *= vec3(0.70, 0.84, 1.04);
  vec3 coldLift = mix(vec3(1.0), vec3(1.28, 1.24, 1.18), cold * (1.0 - sfield * 0.85));
  fl *= coldLift; fs *= coldLift;
  tint = mix(vec3(0.86, 0.98, 0.98), vec3(1.14, 1.08, 0.82), id);
  vec3 litC, shadeC;
  if (trunk) {
    float tl = cel(dot(n, sunDir), 0.1, 0.1) * shadow;
    litC = trunkColor * mix(0.55, 1.0, tl);
    shadeC = trunkColor * townShade;
  } else {
    // risen, the leaves get a ragged edge of shade (towns.ts m == 8), clumps of lighter and darker green, and the
    // underside of the crown, which the sky does not reach, darker
    float baseClp = conifer ? 0.0 : ((ivnoise(cnRaw.xz * 2.8 + id * 37.0) - 0.5) * 0.95 + (ivnoise(cnRaw.xy * 5.5 + id * 13.0) - 0.5) * 0.5) * 0.45 * (1.0 - f);
    float baseGap = conifer ? 0.0 : smoothstep(0.42, 0.58, worley(cnRaw.xz * 2.4 + id * 29.0, 0.85).x) * 0.26 * (1.0 - f);
    float rag = (vnoise(vLocal.xz / unit * 0.45 + vLocal.y / unit * 0.6 + id * 17.0) - 0.5) * 0.5 * mix(0.35, 1.0, f);
    vec3 an = abs(n3);
    bool top = an.y > max(an.x, an.z);
    vec2 q = (top ? vFull.xz : an.x > an.z ? vFull.zy : vFull.xy) / (unit * leafM);
    float lk = mix(0.55, 1.0, f) * (1.0 - smoothstep(0.12, 0.3, max(fwidth(q.x), fwidth(q.y)))) * (conifer ? 0.0 : 1.0);
    float gap = 0.0, scal = 0.0;
    if (lk > 0.0) {
      vec4 wo = worley(q + id * 37.0, 0.9);
      scal = (0.5 - smoothstep(0.1, 0.55, wo.x)) * leafBump * lk;
      gap = smoothstep(0.42, 0.56, wo.x) * lk * f;
      vec3 V = normalize(cameraPos - vWorld);
      float rim = 1.0 - abs(dot(n3, V));
      if (clumped && f > 0.45 && rim > 0.55 && wo.x > mix(0.85, 0.3, smoothstep(0.55, 0.95, rim)) && lk > 0.5) discard;
    }
    float sunTerm = dot(n, sunDir) + baseClp + rag + scal;
    float cl = cel(sunTerm, 0.12, 0.08) * shadow;
    float hl = cel(sunTerm + scal, conifer ? 0.5 : mix(0.46, 0.5, f), 0.06) * shadow * (conifer ? max(near, 0.6 * f) : max(near, mix(0.65, 0.6, f)));
    float leaf = mix(1.0, 0.9 + 0.2 * vnoise(vWorld.xz / unit * 0.3 + vWorld.y / unit * 0.2), f);
    float under = mix(ao, mix(0.48, 1.0, smoothstep(-0.7, 0.2, vLook.w + n3.y * 0.3)), f) * (1.0 - baseGap);
    under *= 1.0 - 0.2 * near * rstep(0.1, -0.5, inward);
    litC = mix(mix(fs, fl * tint, cl), fl * tint * vec3(1.28, 1.24, 0.82), hl * 0.80 * (1.0 - sfield * 0.85)) * leaf * under * (1.0 - 0.35 * gap);
    shadeC = fs * tint * leaf * under * (1.0 - 0.35 * gap);
    // snow on the tiers of a snowfield's conifers, in clumps where they face up, the dark needles between them

    if (conifer && sfield > 0.0) {
      float sn = vnoise(vFull.xz / unit * 0.7 + vFull.y / unit * 0.9 + id * 23.0) + 0.5 * vnoise(vFull.xz / unit * 2.1 - vFull.y / unit * 1.7);
      float sw = smoothstep(0.86, 0.94, n3.y * 0.5 + sn * 0.62) * sfield * f;
      litC = mix(litC, mix(snowShade, snowLit, cl), sw);
      shadeC = mix(shadeC, snowShade, sw);
    }
  }

  float lit = cel(ndlG, celT, celS) * shadow;
  float full = cel(ndlG, celMid, celS * 0.8);
  vec3 litFull = litC * mix(vec3(1.0), sunColor, 0.4);
  vec3 col = mix(shadeC, mix(mix(litFull, shadeC, celMidMix), litFull, full), lit);
  col *= 1.0 - 0.1 * rstep(-0.15, -0.6, curv);
  float cpp = 0.5 * (length(dFdx(vWorld.xz)) + length(dFdy(vWorld.xz)));
  col = nearGrade(col, nearOf(cpp));
  col = applyHaze(col, vWorld, cameraPos);
  vec3 vn = (viewMatrix * vec4(trunk ? n3 : normalize(mix(ns, n3, f)), 0.0)).xyz;
  outColor = vec4(toSRGB(col), 1.0);
  outInfo = vec4(normalize(vn).xy * 0.5 + 0.5, f * smoothstep(0.3, 1.0, f) * (trunk ? 1.0 : 0.6), 1.0);
}`;

const TREE_DEPTH_FRAG = /* glsl */ `${HEADER}
in vec3 vWorld;
in vec3 vNormal;
in vec4 vTree;
in vec4 vLook;
in vec4 vZone;
in vec2 vZone2;
in vec3 vLocal;
in vec3 vFull;
in vec4 vClump;
out vec4 outColor;
void main() { outColor = vec4(1.0); }`;

// --- Where the trees stand -----------------------------------------------------------------------------------------

/** A block of trees: its geometries (one per shape, `shape` its index), and its box (x0, z0, size, the lowest and
 *  highest feet) for how near the camera comes. */
interface Chunk {
  meshes: THREE.Mesh[]; casters: THREE.Mesh[]; geoms: { g: THREE.InstancedBufferGeometry; shape: number }[];
  box: number[]; lastUsed: number; count: number;
}

const SHAPES = 3;   // two broadleaf trees and a conifer

export class ForestLayer {
  group = new THREE.Group();
  shadowGroup = new THREE.Group();
  on = true;
  private chunks = new Map<string, Promise<Chunk>>();
  private ready = new Map<string, Chunk>();
  private shapes: THREE.BufferGeometry[];
  private mat: THREE.RawShaderMaterial;
  private depthMat: THREE.RawShaderMaterial;
  private frame = 0;
  private roadsShown: [boolean, boolean] = [false, false];
  private gen = 0;   // bumped when the blocks are thrown away (a road layer shown or hidden)
  private u = { pxPerRadR: { value: 2000 } };
  shown = 0;

  constructor(private store: TileStore, private shared: Shared & TownUniforms, terrainUniforms: Record<string, THREE.IUniform>, private opts: { stride: number }) {
    const s = STYLE, T = s.trees;
    this.shapes = [shapeGeometry(broadleaf(11)), shapeGeometry(broadleaf(29)), shapeGeometry(conifer(7))];
    const pick = (k: string) => terrainUniforms[k];
    const uniforms = {
      ...shared, ...this.u,
      crownNear: { value: s.towns.crownNearCells }, coniferWidth: { value: T.conifer.width }, treeCast: { value: 0 },
      treeGrow: { value: new THREE.Vector2(...T.grow) }, treeLod: { value: new THREE.Vector2(...T.lod) }, treeUp: { value: T.up }, treeShadow: { value: T.shadow },
      leafM: { value: T.leaf[0] }, leafBump: { value: T.leaf[1] }, crownDepth: { value: T.crownDepth },
      unit: { value: s.towns.unitCells }, trunkColor: { value: v3(T.trunk) }, townShade: { value: v3(s.towns.shade) },
      celT: { value: s.cel.threshold }, celS: { value: s.cel.softness }, celMid: { value: s.cel.mid }, celMidMix: { value: s.cel.midMix },
      forestLit: pick('forestLit'), forestShade: pick('forestShade'), barrenForestLit: pick('barrenForestLit'),
      barrenForestShade: pick('barrenForestShade'), coldForestLit: pick('coldForestLit'), coldForestShade: pick('coldForestShade'),
      snowLit: pick('snowLit'), snowShade: pick('snowShade'),
    };
    this.mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: TREE_VERT, fragmentShader: TREE_FRAG, uniforms });
    this.depthMat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: TREE_VERT, fragmentShader: TREE_DEPTH_FRAG, uniforms: { ...uniforms, treeCast: { value: 1 } } });
  }

  setOn(on: boolean) { this.on = on; this.shared.treesOn.value = on ? 1 : 0; }

  /** Which road layers show: the trees keep off the roads drawn (terrain.ts ROADS). Rebuilds the blocks on a change. */
  setRoads(canon: boolean, filler: boolean) {
    if (canon === this.roadsShown[0] && filler === this.roadsShown[1]) return;
    this.roadsShown = [canon, filler];
    this.gen++;
    for (const c of this.ready.values()) this.drop(c);
    this.chunks.clear();
    this.ready.clear();
  }

  /** Build and show the blocks of trees round the camera (pxPerRad: video pixels per radian, ss the supersampling),
   *  and set where the forest floor lies (terrain.ts LIFT). */
  async update(cam: THREE.Vector3, pxPerRad: number, ss: number, lineK = 1, wait = true) {
    this.frame++;

    // preset's own sampling, so a finer-sampled render (render4) shows the same woods
    const T = STYLE.trees, sk = STYLE.towns.crownNearCells, pr = pxPerRad * Math.min(ss, 2) / lineK;   // and a taller frame (Preset.px) keeps the 1080p frame's trees
    this.u.pxPerRadR.value = pr;
    // no tree has risen beyond far (seen straight down, the best case); all have within near
    const far = (sk * pr) / (T.px[0] * 0.85), near = (sk * pr) / T.px[1];
    this.shared.sinkCells.value.set(near, far);
    this.shared.treesOn.value = this.on ? 1 : 0;
    const want = new Set<string>();
    if (this.on && cam.y - (this.store.maxH + STYLE.forest.canopyCells) < far) {

      const gy = (wait ? null : this.store.heightNow(cam.x, cam.z, 0)) ?? await this.store.heightAt(cam.x, cam.z, 0);
      const size = CHUNK * sk, margin = STYLE.forest.canopyCells + size * 0.85;
      for (let j = Math.floor((cam.z - far) / size); j <= Math.floor((cam.z + far) / size); j++) {
        for (let i = Math.floor((cam.x - far) / size); i <= Math.floor((cam.x + far) / size); i++) {
          const dx = Math.max(i * size - cam.x, 0, cam.x - (i + 1) * size), dz = Math.max(j * size - cam.z, 0, cam.z - (j + 1) * size);
          if (Math.hypot(dx, dz) >= far) continue;
          const key = `${i}/${j}`, rdy = this.ready.get(key);
          if (rdy && rdy.count === 0) continue;
          const nx = Math.max(i * size, Math.min((i + 1) * size, cam.x)), nz = Math.max(j * size, Math.min((j + 1) * size, cam.z));
          const topY = rdy ? rdy.box[4] + STYLE.forest.canopyCells : ((this.store.heightNow(nx, nz, 0) ?? gy) + margin);
          const dy = Math.max(0, cam.y - topY);
          if (Math.hypot(dx, dy, dz) < far) want.add(key);
        }
      }
    }
    await Promise.all([...want].map(async key => {
      let p = this.chunks.get(key);
      if (!p) {
        const [i, j] = key.split('/').map(Number);
        const gen = this.gen;
        p = this.build(i, j);
        this.chunks.set(key, p);
        p.then(c => { if (gen === this.gen) this.ready.set(key, c); else this.drop(c); });
      }
      (await p).lastUsed = this.frame;
    }));
    this.shown = 0;
    for (const [key, c] of this.ready) {
      const on = want.has(key);
      for (const m of c.meshes) m.visible = on;
      for (const m of c.casters) m.visible = on;
      if (!on) continue;
      this.shown += c.count;
      // its detail (TREE_VERT): the finer triangles from when its nearest tree may start to morph to them
      const [bx, bz, bs, lo, hi] = c.box;
      const dx = Math.max(bx - cam.x, 0, cam.x - bx - bs), dz = Math.max(bz - cam.z, 0, cam.z - bz - bs), dy = Math.max(lo - cam.y, 0, cam.y - hi);
      const px = ((sk * pr) / Math.max(Math.hypot(dx, dy, dz), 1e-9)) * 1.02;
      const lod = px < T.lod[0] ? 0 : px < T.lod[1] ? 1 : 2;
      for (const { g, shape } of c.geoms) g.index = this.shapes[shape].userData.lods[lod];
    }
    // keep the blocks seen most lately
    if (this.ready.size > T.maxChunks) {
      const old = [...this.ready.entries()].filter(([k]) => !want.has(k)).sort((a, b) => a[1].lastUsed - b[1].lastUsed).slice(0, this.ready.size - T.maxChunks);
      for (const [key, c] of old) { this.drop(c); this.ready.delete(key); this.chunks.delete(key); }
    }
  }

  /** Whether any tree stands near the camera this frame. */
  get anyShown(): boolean { return this.on && this.shown > 0; }

  warmMeshes(): { main: THREE.Mesh[]; near: THREE.Mesh[] } {
    const g = new THREE.InstancedBufferGeometry(), base = this.shapes[0];
    g.index = base.index;
    for (const name of ['position', 'pc0', 'pc1', 'normal', 'pinfo', 'ball', 'clump']) g.setAttribute(name, base.getAttribute(name));
    for (const name of ['iA', 'iB', 'iC', 'iD', 'iV0', 'iV1', 'iV2']) g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(4), 4));
    g.instanceCount = 1;
    return { main: [new THREE.Mesh(g, this.mat)], near: [new THREE.Mesh(g, this.depthMat)] };
  }

  private drop(c: Chunk) {
    for (const m of c.meshes) { this.group.remove(m); m.geometry.dispose(); }
    for (const m of c.casters) this.shadowGroup.remove(m);
  }

  private async build(ci: number, cj: number): Promise<Chunk> {
    const sk = STYLE.towns.crownNearCells, size = CHUNK * sk, x0 = ci * size, z0 = cj * size;
    const ground = new Ground(this.store, this.opts.stride);
    await ground.load(x0 - 0.04, z0 - 0.04, x0 + size + 0.04, z0 + size + 0.04);
    const rows: number[][][] = Array.from({ length: SHAPES }, () => []);
    const towns = this.store.towns.filter(t => Math.abs(t.x - (x0 + size / 2)) < t.fields * 1.6 + size && Math.abs(t.y - (z0 + size / 2)) < t.fields * 1.6 + size);
    const roads = this.roadSegs(x0 - 0.002, z0 - 0.002, x0 + size + 0.002, z0 + size + 0.002);
    const streams = this.streamSegs(x0 - 0.004, z0 - 0.004, x0 + size + 0.004, z0 + size + 0.004);
    let lo = Infinity, hi = -Infinity;
    for (let j = 0; j < CHUNK; j++) for (let i = 0; i < CHUNK; i++) {
      const I = ci * CHUNK + i, J = cj * CHUNK + j;
      const [fx, fz] = iworleyPoint(I, J, JITTER), x = fx * sk, z = fz * sk, id = ihash12(I, J);
      const t = this.treeAt(ground, x, z, towns, roads, streams, I, J, id);
      if (!t) continue;
      const tri = ground.tri(x, z);
      if (!tri) continue;
      const gy = ground.at(x, z);
      lo = Math.min(lo, gy); hi = Math.max(hi, gy);
      const R = crownR(id) * sk * t.scale;
      const ex = ground.sample(x, z, 'extra'), su = ground.sample(x, z, 'surface');
      const nsx = ex[1] * 2 - 1, nsz = ex[2] * 2 - 1, gnx = su[0] * 2 - 1, gnz = su[1] * 2 - 1;
      const [h1] = ihash22(I + 7, J + 3);
      const row = [
        x - x0, gy, z - z0, R,
        id, t.conifer ? 1 : 0, h1 * Math.PI * 2, t.grow ? 1 : 0,
        nsx, nsz, t.barren, t.cold,
        t.sfield, su[2] * 2 - 1, gnx, gnz,
      ];
      for (let k = 0; k < 3; k++) row.push(tri.v[k][0] - x0, tri.v[k][1], tri.v[k][2] - z0, tri.w[k] * tri.canopy[k]);
      rows[t.conifer ? 2 : (ihash12(I + 11, J + 5) < 0.5 ? 0 : 1)].push(row);
    }
    const c: Chunk = { meshes: [], casters: [], geoms: [], box: [x0, z0, size, lo, hi], lastUsed: this.frame, count: 0 };
    rows.forEach((list, k) => {
      if (!list.length) return;
      const g = new THREE.InstancedBufferGeometry();
      const base = this.shapes[k];
      g.index = base.index;
      for (const name of ['position', 'pc0', 'pc1', 'normal', 'pinfo', 'ball', 'clump']) g.setAttribute(name, base.getAttribute(name));
      const names = ['iA', 'iB', 'iC', 'iD', 'iV0', 'iV1', 'iV2'];
      const data = names.map(() => new Float32Array(list.length * 4));
      list.forEach((row, n) => names.forEach((_, a) => data[a].set(row.slice(a * 4, a * 4 + 4), n * 4)));
      names.forEach((name, a) => g.setAttribute(name, new THREE.InstancedBufferAttribute(data[a], 4)));
      g.instanceCount = list.length;
      const top = hi + 0.004;
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(size / 2, (lo + top) / 2, size / 2), Math.hypot(size / 2, size / 2, (top - lo) / 2) + 0.002);
      const m = new THREE.Mesh(g, this.mat), caster = new THREE.Mesh(g, this.depthMat);
      for (const o of [m, caster]) o.position.set(x0, 0, z0);
      this.group.add(m);
      this.shadowGroup.add(caster);
      c.meshes.push(m); c.casters.push(caster); c.geoms.push({ g, shape: k });
      c.count += list.length;
    });
    return c;
  }

  /** The land road segments of the shown road layers near a box: [x0, z0, x1, z1, half width (cells)]. */
  private roadSegs(x0: number, z0: number, x1: number, z1: number): number[][] {
    const r = this.store.roads, out: number[][] = [];
    if (!r) return out;
    const b = r.bucketCells, kw: Record<string, number> = { highway: 1, road: 0.78, track: 0.55 };
    const seen = new Set<number>();
    for (let by = Math.floor(z0 / b); by <= Math.floor(z1 / b); by++) for (let bx = Math.floor(x0 / b); bx <= Math.floor(x1 / b); bx++) {
      if (bx < 0 || by < 0 || bx >= r.gridW || by >= r.gridH) continue;
      const start = r.grid[(by * r.gridW + bx) * 2], count = r.grid[(by * r.gridW + bx) * 2 + 1];
      for (let k = start; k < start + count; k++) {
        if (seen.has(k)) continue;
        seen.add(k);
        const it = r.list[r.segs[k * 8 + 5]];
        if (!it || !(it.kind in kw)) continue;
        if (!(it.canon === 'CANON' ? this.roadsShown[0] : this.roadsShown[1])) continue;
        out.push([r.segs[k * 8], r.segs[k * 8 + 1], r.segs[k * 8 + 2], r.segs[k * 8 + 3], STYLE.towns.roadSurfaceCells * kw[it.kind]]);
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

  /** Whether a tree stands on the crown at (x, z): the terrain's forest there (TERRAIN_FRAG close up), or a lone tree
   *  round the woods; null if none. */
  private treeAt(g: Ground, x: number, z: number, towns: TileStore['towns'], roads: number[][], streams: number[][], I: number, J: number, id: number):
    { grow: boolean; scale: number; conifer: boolean; barren: number; cold: number; sfield: number } | null {
    const co = g.sample(x, z, 'cover'), su = g.sample(x, z, 'surface'), ex = g.sample(x, z, 'extra');
    const h = g.at(x, z), sea = this.store.seaLevel;
    const wStep = this.store.waterStepCells, pad = crownR(id) * STYLE.towns.crownNearCells * STYLE.trees.grow[0];
    if (h < sea + 0.00005 || su[3] * 255 < 128.5) return null;
    // inland water over the ground there (or under the crown's rim)
    if ((ex[3] * 255 - 128) * wStep > -0.00015) return null;
    for (const [px, pz] of [[x - pad, z], [x + pad, z], [x, z - pad], [x, z + pad]] as [number, number][]) {
      if (g.at(px, pz) < sea + 0.00005 || g.sample(px, pz, 'surface')[3] * 255 < 128.5) return null;
      if ((g.sample(px, pz, 'extra')[3] * 255 - 128) * wStep > -0.0001) return null;
    }
    const zn = this.zonesAt(x, z), cold = zn[0], arid = zn[1], barren = zn[2];
    const isCold = smooth(0.15, 0.4, cold), sfield = smooth(0.1, 0.45, zn[3]) * isCold;
    const nx = su[0] * 2 - 1, nz = su[1] * 2 - 1, ny = Math.sqrt(Math.max(0, 1 - nx * nx - nz * nz));
    const n1 = fbm(x * 1.7, z * 1.7), n2 = fbm(x * 5.3 + 11, z * 5.3 + 11), n3 = vnoise(x * 23, z * 23);
    // towns: none in one (they have their own), no copses in their farmland or round them
    let tw = 0, edgeTown = false;
    for (const t of towns) {
      if (t.sky !== undefined) continue;
      const d = Math.hypot(x - t.x, z - t.y), p = paintOf(t);
      if (d > t.fields * 1.6 + t.radius * 1.6) continue;
      // the town's own ground clears the woods (terrain.ts townPaint clearing: to its wall, softly for an open town);
      // a crown's reach more, so none overhangs its wall
      if (p && p.ground > -0.5) {
        const wr = t.radius * wallRing({ phases: townPhases(t.id), fieldAngle: 0, seed: 0 }, Math.atan2(z - t.y, x - t.x));
        const edge = p.ring > 0.5 ? 1e-9 : 0.12 * t.radius;
        const ins = 1 - smooth(wr - edge, wr + edge, d);
        if (ins > 0.5 || d < wr + crownR(id) * STYLE.towns.crownNearCells * STYLE.trees.grow[0]) return null;
        if (ins > 0.1) edgeTown = true;
      }
      const fr = p && p.fields > 0.5 ? 1 - smooth(0.85, 1.08, d / t.fields) : 0;
      tw = Math.max(tw, fr, 1 - smooth(t.radius * 1.1, t.radius * 1.5, d));
    }
    const steep = smooth(0.62, 0.42, ny);
    const rock = Math.min(1, Math.max(smooth(0.35, 0.65, co[1] + (n2 - 0.5) * 0.3), steep));
    let sand = smooth(0.3, 0.6, co[2] + (n3 - 0.5) * 0.2);
    sand *= 1 - (1 - arid) * smooth(0.6, 1.6, (h - sea) / STYLE.towns.unitCells + (n3 - 0.5) * 0.8);
    const water = smooth(0.4, 0.6, co[3]);

    const hl = Math.min(1, Math.max(0, ex[0] * 2)), hlb = smooth(0.1, 0.3, hl) * (1 - smooth(0.6, 0.9, hl));
    let copse = fbm(x * 14 + 31, z * 14 + 31) + (fbm(x * 1.6 + 7, z * 1.6 + 7) - 0.5) * 0.45 - 0.47 + 0.2 * hlb;
    copse -= Math.max(arid, barren * 0.8) * 0.6 + tw * 1.5;
    let fw = Math.max(co[0] + (n2 - 0.5) * 0.25, copse * (1 - rock) * (1 - sand) * (1 - water));
    fw += (ivnoise(x * 300, z * 300) - 0.5) * 0.14 + (ivnoise(x * 900, z * 900) - 0.5) * 0.12 + (ivnoise(x * 2600, z * 2600) - 0.5) * 0.06;
    // snow on the mountains hides the woods (TERRAIN_FRAG sn, its gullies taken at their middle)
    const S = STYLE.snow, sDrop = cold * STYLE.zones.cold.snowDropCells;
    const nsy = Math.sqrt(Math.max(0, 1 - (ex[1] * 2 - 1) ** 2 - (ex[2] * 2 - 1) ** 2));
    const sn = smooth(S.fromCells - sDrop, S.fullCells - sDrop, h + (n1 - 0.5) * 0.05 + (n3 - 0.5) * 0.012 + 0.0125)
      * smooth(0.45, 0.7, nsy + 0.1 * n2) * smooth(0.25, 0.6, Math.min(1, Math.max(0, ex[0] * 2 - 1))) * (1 - arid);
    if (sn > 0.4) return null;
    let grow = false, scale = 1;
    if (fw < 0.5) {
      // a lone tree round the woods, about as many as the terrain paints far off (TERRAIN_FRAG dens), on open ground
      const dens = smooth(0.3, 0.45, fw) * 0.08 * STYLE.trees.lone * (1 - rock) * (1 - sand) * (1 - water) * (1 - tw);
      if (ihash12(I + 101, J + 57) >= dens * 2.2) return null;   // per crown cell (the painted ones' grid is coarser)
      grow = true; scale = 0.7 + 0.25 * id;
    } else if (fw < 0.53 || edgeTown) grow = true;   // right on the edge: the engine and the GPU may disagree
    // the roads and streams: a cut through the woods, the crowns reaching a little over the verges (a third of the widest
    // risen crowns' radius), so from above the road or stream shows
    const R = crownR(id) * STYLE.towns.crownNearCells * scale;
    for (const s of roads) if (segDist(x, z, s) < s[4] + R * (STYLE.trees.grow[0] + STYLE.trees.grow[1] * 0.67)) return null;
    for (const s of streams) if (segDist(x, z, s) < s[4] + R * (STYLE.trees.grow[0] + STYLE.trees.grow[1] * 0.5)) return null;
    const conifer = ihash12(I + 37, J + 91) < isCold * 1.15 - 0.05;
    return { grow, scale, conifer, barren, cold, sfield };
  }

  /** The look zones at a point (tiles.ts Zones: cold, arid, barren, lush), as the terrain's linear filter reads them. */
  private zonesAt(x: number, z: number): [number, number, number, number] {
    const zd = this.store.zones, fx = x * zd.pxPerCell, fz = z * zd.pxPerCell;
    const i = Math.min(zd.width - 2, Math.max(0, Math.floor(fx))), j = Math.min(zd.height - 2, Math.max(0, Math.floor(fz)));
    const u = Math.min(1, Math.max(0, fx - i)), v = Math.min(1, Math.max(0, fz - j)), out: [number, number, number, number] = [0, 0, 0, 0];
    for (let c = 0; c < 4; c++) {
      const at = (p: number, q: number) => zd.data[(q * zd.width + p) * 4 + c] / 255;
      out[c] = (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
    }
    return out;
  }
}

function segDist(x: number, z: number, s: number[]): number {
  const ax = s[0], az = s[1], bx = s[2] - ax, bz = s[3] - az, l2 = bx * bx + bz * bz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * bx + (z - az) * bz) / l2)) : 0;
  return Math.hypot(x - ax - bx * t, z - az - bz * t);
}
