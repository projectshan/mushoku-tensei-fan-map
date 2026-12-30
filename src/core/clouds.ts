import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { HEADER, NOISE, COLOR, HAZE, OUT } from './glsl.ts';
import { STYLE, type Light, type RGB } from './style.ts';
import { rng } from './rng.ts';
import type { Shared } from './terrain.ts';

const v3 = (c: RGB) => new THREE.Vector3(c[0], c[1], c[2]);

export interface CloudOptions {
  seed: number;
  area: [number, number, number, number];   // x0, z0, x1, z1 in cells
  count: number;
  base: [number, number];                   // base height range, cells
  width: [number, number];                  // cells
  keepClear: [number, number][];            // points (x, z) the clouds stay away from (the camera's path)
  clearRadius: number;
  wind: [number, number];                   // cells per second
}

interface Puff { x: number; y: number; z: number; r: number; base: number; top: number }

/** 3D value noise for the lumps (seeded through the lattice hash). */
function noise3(x: number, y: number, z: number, seed: number): number {
  const h = (i: number, j: number, k: number) => {
    let n = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k, 2147483647) ^ seed;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const s = (t: number) => t * t * (3 - 2 * t), u = s(xf), v = s(yf), w = s(zf);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  return l(
    l(l(h(xi, yi, zi), h(xi + 1, yi, zi), u), l(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), u), v),
    l(l(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), u), l(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), u), v), w);
}

function layout(o: CloudOptions): Puff[] {
  const r = rng(o.seed), puffs: Puff[] = [], centres: [number, number, number][] = [];
  let tries = 0;
  while (centres.length < o.count && tries++ < o.count * 60) {
    const x = o.area[0] + r() * (o.area[2] - o.area[0]), z = o.area[1] + r() * (o.area[3] - o.area[1]);
    const w = o.width[0] + r() * (o.width[1] - o.width[0]);
    if (o.keepClear.some(([px, pz]) => Math.hypot(px - x, pz - z) < o.clearRadius + w * 0.5)) continue;
    if (centres.some(([cx, cz, cw]) => Math.hypot(cx - x, cz - z) < (cw + w) * 0.45)) continue;
    centres.push([x, z, w]);
    const base = o.base[0] + r() * (o.base[1] - o.base[0]);
    const tall = 0.55 + r() * 0.45;
    const top = base + w * 0.42 * tall;
    // a big middle puff, a ring of middle-sized ones, small ones on top for the cauliflower crown
    const add = (px: number, pz: number, pr: number, lift: number) =>
      puffs.push({ x: px, y: base + pr * 0.35 + lift, z: pz, r: pr, base, top });
    add(x, z, w * 0.24 * tall, w * 0.06 * tall);
    const ring = 9 + Math.floor(r() * 6);
    for (let i = 0; i < ring; i++) {
      const a = (i / ring) * Math.PI * 2 + r() * 0.4, d = 0.45 + r() * 0.55;
      const pr = w * (0.09 + r() * 0.09);
      add(x + Math.cos(a) * w * 0.48 * d, z + Math.sin(a) * w * 0.3 * d, pr, r() * w * 0.05 * (1 - d));
    }
    const crown = 5 + Math.floor(r() * 5);
    for (let i = 0; i < crown; i++) {
      const a = r() * Math.PI * 2, d = r() * 0.3;
      const pr = w * (0.07 + r() * 0.07);
      add(x + Math.cos(a) * w * d, z + Math.sin(a) * w * d * 0.7, pr, w * (0.1 + r() * 0.14) * tall);
    }
  }
  return puffs;
}

function puffGeometry(p: Puff, seed: number): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, p.r > 0.12 ? 4 : 3);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const k = 2.2;
    const bump = 1 + 0.2 * (noise3(v.x * k + p.x * 3, v.y * k, v.z * k + p.z * 3, seed) - 0.5) * 2
      + 0.1 * (noise3(v.x * k * 2.7, v.y * k * 2.7 + 5, v.z * k * 2.7, seed + 1) - 0.5) * 2;
    v.multiplyScalar(p.r * bump);
    v.y *= v.y < 0 ? 0.4 : 0.85;   // the lower half squashed: a rounded underside, not a wall down to the base
    v.add(new THREE.Vector3(p.x, p.y, p.z));
    pos.setXYZ(i, v.x, Math.max(v.y, p.base), v.z);
  }
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  const ng = mergeVertices(g, 1e-6);   // shared corners, so the normals come out smooth
  ng.computeVertexNormals();
  const n = ng.attributes.position.count, cloud = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { cloud[i * 2] = p.base; cloud[i * 2 + 1] = p.top; }
  ng.setAttribute('aCloud', new THREE.BufferAttribute(cloud, 2));
  return ng;
}

const VERT = /* glsl */ `${HEADER}
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
in vec3 position, normal;
in vec2 aCloud;
out vec3 vWorld, vN;
out vec2 vCloud;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  vN = normal;
  vCloud = aCloud;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const FRAG = /* glsl */ `${HEADER}
uniform mat4 viewMatrix;
uniform vec3 sunDir, sunColor, cameraPos, cloudLit, cloudShade, cloudBaseColor;
in vec3 vWorld, vN;
in vec2 vCloud;
${NOISE}
${COLOR}
${HAZE}
${OUT}
void main() {
  vec3 n = normalize(vN);
  // small lumps on the surface, so the shade edge breaks up like painted cumulus
  vec2 q = vWorld.xz * 9.0 + vWorld.y * 7.0;
  n = normalize(n + 0.18 * vec3(vnoise(q) - 0.5, vnoise(q + 5.1) - 0.5, vnoise(q + 9.7) - 0.5));
  float ndl = dot(n, sunDir);
  float lit = smoothstep(0.05, 0.14, ndl);
  float hgt = clamp((vWorld.y - vCloud.x) / max(vCloud.y - vCloud.x, 0.01), 0.0, 1.0);
  vec3 shade = mix(cloudBaseColor, cloudShade, smoothstep(0.05, 0.55, hgt));
  vec3 c = mix(shade, cloudLit, lit);
  vec3 v = normalize(cameraPos - vWorld);
  float rim = pow(1.0 - max(dot(normalize(vN), v), 0.0), 4.0);
  float toward = max(dot(-v, sunDir), 0.0);
  c += rim * (0.1 + 0.6 * toward * toward) * sunColor * (1.0 - 0.5 * lit);
  vec3 hc = applyHaze(c, vWorld, cameraPos);
  c = mix(c, hc, 0.75);
  writeOut(c, (viewMatrix * vec4(n, 0.0)).xyz, 0.0);
}`;

export class Clouds {
  mesh: THREE.Mesh;
  shadowTexture!: THREE.DataTexture;
  rect!: THREE.Vector4;
  wind: THREE.Vector2;
  private mat: THREE.RawShaderMaterial;
  private puffs: ReturnType<typeof layout>;
  private castKey = '';

  constructor(private o: CloudOptions, private shared: Shared) {
    const puffs = this.puffs = layout(o);
    const geos = puffs.map((p, i) => puffGeometry(p, o.seed + i * 7919));
    const s = STYLE.cloud;
    const mat = this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG,
      uniforms: { ...shared, cloudLit: { value: v3(s.lit) }, cloudShade: { value: v3(s.shade) }, cloudBaseColor: { value: v3(s.base) } },
    });
    this.mesh = new THREE.Mesh(geos.length ? mergeGeometries(geos) : new THREE.BufferGeometry(), mat);
    this.mesh.frustumCulled = false;
    this.wind = new THREE.Vector2(...o.wind);
    this.cast();
  }

  setLight(l: Light) {
    const u = this.mat.uniforms;
    u.cloudLit.value.set(...l.cloud.lit); u.cloudShade.value.set(...l.cloud.shade); u.cloudBaseColor.value.set(...l.cloud.base);
    this.cast();
  }

  /** The clouds' footprints cast along the sun onto y = 0 (the shadow texture); only when the sun has moved since
   *  the last cast, so the texture depends on the sun alone (D10). */
  private cast() {
    const sun = this.shared.sunDir.value, key = sun.toArray().map(v => v.toFixed(5)).join(',');
    if (key === this.castKey) return;
    this.castKey = key;
    const o = this.o, puffs = this.puffs, shared = this.shared, R = 512;
    const pad = 4, x0 = o.area[0] - pad, z0 = o.area[1] - pad, x1 = o.area[2] + pad, z1 = o.area[3] + pad;
    const cov = new Float32Array(R * R), sx = (x1 - x0) / R, sz = (z1 - z0) / R;
    for (const p of puffs) {
      const cx = p.x - (sun.x * p.y) / sun.y, cz = p.z - (sun.z * p.y) / sun.y, rr = p.r * 0.9;
      const i0 = Math.max(0, Math.floor((cx - rr - x0) / sx)), i1 = Math.min(R - 1, Math.ceil((cx + rr - x0) / sx));
      const j0 = Math.max(0, Math.floor((cz - rr - z0) / sz)), j1 = Math.min(R - 1, Math.ceil((cz + rr - z0) / sz));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(x0 + (i + 0.5) * sx - cx, z0 + (j + 0.5) * sz - cz) / rr;
        const c = 1 - Math.min(1, Math.max(0, (d - 0.75) / 0.25));
        if (c > cov[j * R + i]) cov[j * R + i] = c;
      }
    }
    const data = new Uint8Array(R * R);
    for (let i = 0; i < data.length; i++) data[i] = Math.round(cov[i] * 255);
    this.shadowTexture?.dispose();
    this.shadowTexture = new THREE.DataTexture(data, R, R, THREE.RedFormat, THREE.UnsignedByteType);
    this.shadowTexture.magFilter = this.shadowTexture.minFilter = THREE.LinearFilter;
    this.shadowTexture.needsUpdate = true;
    this.rect = new THREE.Vector4(x0, z0, 1 / (x1 - x0), 1 / (z1 - z0));
    shared.tCloudShadow.value = this.shadowTexture;
    shared.cloudShadowRect.value = this.rect;
  }

  /** Drift with the wind (render time, D10). */
  update(t: number, shared: Shared) {
    this.mesh.position.set(this.wind.x * t, 0, this.wind.y * t);
    shared.cloudShift.value.set(this.wind.x * t, this.wind.y * t);
  }
}
