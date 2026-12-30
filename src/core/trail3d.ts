/**
 * GPU-rendered 3D interactive journey trail (Season 1 -> Season 3 Cour 1):
 * - Season-colored terrain-hugging ribbons (S1 gold, S2 cyan, S3 crimson)
 * - Solid core for CANON/CALCULATED roads, smooth non-shimmering dashes for ESTIMATED/sea routes
 * - Glowing 3D parabolic teleport arcs with animated energy pulses (Mana Disaster, Begaritt, Chaos Breaker, Demon Continent)
 * - Camera-facing pulsing Traveler Beacon + concentric Stop Halo Rings
 *
 * All materials write both MRT attachments (`outColor` + zero-alpha `outInfo`) with CustomBlending so they
 * work identically in Sharp (MRT) and Fast (single-target / mobile) modes without affecting outlines or goldens.
 */
import * as THREE from 'three';
import { HEADER } from './glsl.ts';
import type { TileStore } from './tiles.ts';
import {
  legWeights,
  sampleJourneyHead,
  teleportLiftAt,
  type JourneyData,
  type TeleportStyle,
} from '../ui/journey_helpers.ts';

const TP_STYLE_IDX: Record<TeleportStyle, number> = { disaster: 0, circle: 1, sky: 2, demon: 3 };
const ARC_STEPS = 44;

const RIBBON_VERT = /* glsl */ `${HEADER}
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 uCamPos;
in vec3 position;
in vec3 aDir;
in float aSide;
in float aS;
in float aAlong;
in vec4 aStyle; // x=season(0..2), y=kind(0=solid,1=dash,2=teleport), z=arcT/tpStyleFrac, w=tpStyle(0..3)
out float vSide;
out float vS;
out float vAlong;
out float vCamDist;
out vec4 vStyle;
void main() {
  vec3 toCam = uCamPos - position;
  float camDist = max(length(toCam), 1e-4);
  vec3 viewDir = toCam / camDist;
  vec3 sideDir = cross(aDir, viewDir);
  float sl = length(sideDir);
  if (sl < 1e-4) {
    sideDir = normalize(vec3(-aDir.z, 0.0, aDir.x) + vec3(1e-4, 0.0, 0.0));
  } else {
    sideDir /= sl;
  }
  float isTp = step(1.5, aStyle.y);
  // Lift land/sea ribbons cleanly above exact Level-0 terrain & town micro-roll hills to avoid clipping/z-fighting
  float lift = mix(clamp(camDist * 0.011, 0.0022, 0.14), 0.0, isTp);
  float hw = clamp(camDist * mix(0.0125, 0.0185, isTp), 0.00095, mix(0.30, 0.48, isTp));
  vec3 wp = position + vec3(0.0, lift, 0.0) + sideDir * (aSide * hw);
  vSide = aSide;
  vS = aS;
  vAlong = aAlong;
  vCamDist = camDist;
  vStyle = aStyle;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

const RIBBON_FRAG = /* glsl */ `${HEADER}
uniform float uProgress;
uniform float uTime;
uniform float uDimBefore; // dim segments with vS < uDimBefore to highlight an active season
in float vSide;
in float vS;
in float vAlong;
in float vCamDist;
in vec4 vStyle;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outInfo;

vec3 seasonCol(float s) {
  if (s < 0.5) return vec3(0.97, 0.75, 0.30);      // S1: warm gold
  if (s < 1.5) return vec3(0.22, 0.85, 0.84);      // S2: luminous teal-cyan
  return vec3(0.95, 0.34, 0.34);                   // S3: vivid crimson
}
vec3 seasonRim(float s) {
  if (s < 0.5) return vec3(0.24, 0.14, 0.04);
  if (s < 1.5) return vec3(0.04, 0.20, 0.22);
  return vec3(0.28, 0.05, 0.07);
}
vec3 seasonHalo(float s) {
  if (s < 0.5) return vec3(1.0, 0.95, 0.80);
  if (s < 1.5) return vec3(0.84, 1.0, 0.99);
  return vec3(1.0, 0.85, 0.82);
}
vec3 tpCol(float st) {
  if (st < 0.5) return vec3(0.82, 0.56, 1.0);      // Mana Disaster: arcane violet
  if (st < 1.5) return vec3(0.28, 0.88, 1.0);      // Begaritt circle: cyan-blue
  if (st < 2.5) return vec3(1.0, 0.86, 0.44);      // Chaos Breaker sky ascent: radiant gold
  return vec3(1.0, 0.40, 0.62);                    // Perugius Demon Continent circle: crimson-violet
}

void main() {
  if (vS > uProgress) discard;
  float ad = abs(vSide);
  float kind = vStyle.y;
  float dim = vS < uDimBefore ? 0.32 : 1.0;
  float headGlow = exp(-max(0.0, uProgress - vS) * 28.0);
  vec3 col;
  float alpha;

  if (kind > 1.5) {
    // Glowing 3D parabolic teleport arc with animated energy pulses
    float arcT = vStyle.z;
    vec3 tc = tpCol(vStyle.w);
    float core = rstep(0.46, 0.0, ad);
    float glow = rstep(1.0, 0.10, ad);
    float pulse = pow(0.5 + 0.5 * sin(arcT * 26.0 - uTime * 5.2), 4.0);
    float ends = smoothstep(0.0, 0.05, arcT) * smoothstep(1.0, 0.95, arcT);
    col = mix(tc, vec3(1.0, 0.99, 0.97), clamp(core * 0.76 + pulse * 0.40 + headGlow * 0.45, 0.0, 1.0));
    alpha = clamp((glow * (0.58 + 0.34 * pulse) + core * 0.72) * (0.45 + 0.55 * ends), 0.0, 0.98);
    alpha *= dim;
  } else {
    vec3 base = seasonCol(vStyle.x);
    vec3 rim = seasonRim(vStyle.x);
    vec3 halo = seasonHalo(vStyle.x);
    float mask = 1.0;
    if (kind > 0.5) {
      // Smooth non-shimmering dashes scaled to camera distance (power-of-two octave crossfade)
      float want = max(1e-4, vCamDist * 0.036);
      float lv = log2(want);
      float P = exp2(floor(lv));
      float fr = fract(lv);
      float p0 = abs(fract(vAlong / P + 0.5) - 0.5) * 2.0;
      float p1 = abs(fract(vAlong / (P * 2.0) + 0.5) - 0.5) * 2.0;
      float d0 = rstep(0.62, 0.46, p0);
      float d1 = rstep(0.62, 0.46, p1);
      mask = mix(d0, d1, smoothstep(0.15, 0.85, fr));
    }
    float core = rstep(0.46, 0.30, ad);
    float border = rstep(0.66, 0.48, ad);
    float outer = rstep(1.0, 0.64, ad);
    vec3 cBody = mix(rim, base, core);
    cBody = mix(cBody, vec3(1.0, 0.98, 0.92), headGlow * 0.55);
    col = mix(halo, cBody, border);
    alpha = clamp((border * 0.95 + outer * 0.38) * mask, 0.0, 0.96) * dim;
  }

  if (alpha < 0.02) discard;
  outColor = vec4(col, alpha);
  outInfo = vec4(0.0, 0.0, 0.0, 0.0);
}`;

const BEACON_VERT = /* glsl */ `${HEADER}
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 uPos, uCamPos;
uniform float uScale;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy;
  vec3 fwd = normalize(uCamPos - uPos);
  vec3 rawRight = cross(vec3(0.0, 1.0, 0.0), fwd);
  float rl = length(rawRight);
  vec3 right = rl > 1e-4 ? rawRight / rl : vec3(1.0, 0.0, 0.0);
  vec3 up = cross(fwd, right);
  float camDist = max(length(uCamPos - uPos), 1e-4);
  float r = clamp(camDist * 0.032, 0.0022, 0.72) * uScale;
  float lift = clamp(camDist * 0.007, 0.001, 0.11);
  vec3 wp = uPos + vec3(0.0, lift, 0.0) + (right * position.x + up * position.y) * r;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

const BEACON_FRAG = /* glsl */ `${HEADER}
uniform vec3 uColor;
uniform float uTime;
in vec2 vUv;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outInfo;
void main() {
  float d = length(vUv);
  if (d > 1.0) discard;
  float pulse = 0.5 + 0.5 * sin(uTime * 4.0);
  float outerRing = rstep(0.11, 0.03, abs(d - (0.64 + 0.14 * pulse))) * (0.85 - 0.35 * pulse);
  float innerRing = rstep(0.09, 0.02, abs(d - 0.36));
  float diamond = rstep(0.28, 0.14, abs(vUv.x) + abs(vUv.y));
  float glow = rstep(0.95, 0.0, d) * 0.42;
  float a = clamp(glow + outerRing * 0.85 + innerRing * 0.9 + diamond, 0.0, 1.0);
  vec3 col = mix(uColor, vec3(1.0, 0.99, 0.95), clamp(diamond * 0.85 + innerRing * 0.35, 0.0, 1.0));
  if (a < 0.02) discard;
  outColor = vec4(col, a);
  outInfo = vec4(0.0, 0.0, 0.0, 0.0);
}`;

const RINGS_VERT = /* glsl */ `${HEADER}
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 uCamPos;
in vec3 position;
in vec3 aCenter;
in float aStopIdx;
in float aSeason;
out vec2 vUv;
out float vStopIdx;
out float vSeason;
void main() {
  vUv = position.xy;
  vStopIdx = aStopIdx;
  vSeason = aSeason;
  float camDist = max(length(uCamPos - aCenter), 1e-4);
  float r = clamp(camDist * 0.019, 0.0018, 0.42);
  float lift = clamp(camDist * 0.011, 0.0024, 0.14);
  // Lie flat parallel to ground plane (xz)
  vec3 wp = aCenter + vec3(position.x * r, lift, position.y * r);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

const RINGS_FRAG = /* glsl */ `${HEADER}
uniform float uProgress;
uniform float uDimBefore;
in vec2 vUv;
in float vStopIdx;
in float vSeason;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outInfo;
vec3 seasonCol(float s) {
  if (s < 0.5) return vec3(0.97, 0.75, 0.30);
  if (s < 1.5) return vec3(0.22, 0.85, 0.84);
  return vec3(0.95, 0.34, 0.34);
}
void main() {
  if (vStopIdx > uProgress + 0.001) discard;
  float d = length(vUv);
  if (d > 1.0) discard;
  float dim = vStopIdx < uDimBefore ? 0.35 : 1.0;
  float ring = rstep(0.16, 0.04, abs(d - 0.68));
  float dotC = rstep(0.38, 0.22, d);
  float dark = rstep(0.88, 0.72, d) * (1.0 - ring * 0.5);
  vec3 col = mix(vec3(0.05, 0.14, 0.16), mix(seasonCol(vSeason), vec3(1.0), dotC * 0.72), clamp(ring + dotC, 0.0, 1.0));
  float a = clamp(max(ring * 0.92, max(dotC * 0.95, dark * 0.55)), 0.0, 0.95) * dim;
  if (a < 0.02) discard;
  outColor = vec4(col, a);
  outInfo = vec4(0.0, 0.0, 0.0, 0.0);
}`;

const SEASON_RGB: Record<1 | 2 | 3, [number, number, number]> = {
  1: [0.97, 0.75, 0.30],
  2: [0.22, 0.85, 0.84],
  3: [0.95, 0.34, 0.34],
};

function mrtBlendOpts() {
  return {
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.CustomBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  } as const;
}

export class Trail3D {
  readonly group = new THREE.Group();
  private ribbonMesh: THREE.Mesh | null = null;
  private ringsMesh: THREE.Mesh | null = null;
  private beaconMesh: THREE.Mesh;
  private ribbonMat: THREE.RawShaderMaterial;
  private ringsMat: THREE.RawShaderMaterial;
  private beaconMat: THREE.RawShaderMaterial;
  private data: JourneyData | null = null;
  private stopY: number[] = [];
  private active = false;
  private progress = 0;
  private dimBefore = 0;

  constructor(private store: TileStore) {
    this.group.visible = false;
    this.group.renderOrder = 5;

    this.ribbonMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: RIBBON_VERT,
      fragmentShader: RIBBON_FRAG,
      ...mrtBlendOpts(),
      uniforms: {
        uCamPos: { value: new THREE.Vector3() },
        uProgress: { value: 0 },
        uTime: { value: 0 },
        uDimBefore: { value: 0 },
      },
    });

    this.ringsMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: RINGS_VERT,
      fragmentShader: RINGS_FRAG,
      ...mrtBlendOpts(),
      uniforms: {
        uCamPos: { value: new THREE.Vector3() },
        uProgress: { value: 0 },
        uDimBefore: { value: 0 },
      },
    });

    this.beaconMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: BEACON_VERT,
      fragmentShader: BEACON_FRAG,
      ...mrtBlendOpts(),
      uniforms: {
        uCamPos: { value: new THREE.Vector3() },
        uPos: { value: new THREE.Vector3() },
        uColor: { value: new THREE.Vector3(...SEASON_RGB[1]) },
        uTime: { value: 0 },
        uScale: { value: 1 },
      },
    });

    const bGeo = new THREE.PlaneGeometry(2, 2);
    this.beaconMesh = new THREE.Mesh(bGeo, this.beaconMat);
    this.beaconMesh.frustumCulled = false;
    this.beaconMesh.renderOrder = 7;
    this.group.add(this.beaconMesh);
  }

  get isActive(): boolean { return this.active; }

  setActive(on: boolean) {
    this.active = on && !!this.data;
    this.group.visible = this.active;
  }

  setState(progress: number, dimBefore = 0) {
    this.progress = progress;
    this.dimBefore = dimBefore;
  }

  /** Sample ground height cleanly at coarse LOD (level 2, or baked town height if near a known town). */
  private async sampleGround(x: number, z: number): Promise<number> {
    const sea = this.store.seaLevel;
    try {
      const h = await this.store.heightAt(x, z, Math.min(2, this.store.top));
      return Math.max(sea, Number.isFinite(h) ? h : sea);
    } catch {
      return sea;
    }
  }

  /** Build all 3D ribbons, parabolic teleport arcs, and stop rings once from journey.json. */
  async build(data: JourneyData): Promise<void> {
    this.data = data;
    const sea = data.seaLevel ?? this.store.seaLevel;
    const townById = new Map(this.store.towns.map(t => [t.id, t]));
    const hasBakedHeights = data.stops.every(s => typeof s.y === 'number');

    // Only fetch coarse tiles if loading legacy journey JSON without baked Level-0 heights
    if (!hasBakedHeights) {
      const coarseLv = Math.min(2, this.store.top);
      const lvInfo = this.store.level(coarseLv);
      await Promise.all(lvInfo.tiles.map(t => this.store.raw_(coarseLv, t.x, t.y).catch(() => null)));
    }

    // 1. Resolve exact Y for every stop
    this.stopY = [];
    for (const st of data.stops) {
      if (typeof st.y === 'number' && Number.isFinite(st.y)) {
        this.stopY.push(st.y);
      } else {
        const tw = st.placeId ? townById.get(st.placeId) : undefined;
        if (st.lift && tw?.sky !== undefined) {
          this.stopY.push(tw.sky);
        } else if (tw && Number.isFinite(tw.ground)) {
          this.stopY.push(Math.max(sea, tw.ground) + (st.lift ?? 0));
        } else {
          this.stopY.push((await this.sampleGround(st.at[0], st.at[1])) + (st.lift ?? 0));
        }
      }
    }

    // 2. Build batched 3D ribbon triangles across every leg of every stop
    const positions: number[] = [];
    const dirs: number[] = [];
    const sides: number[] = [];
    const sVals: number[] = [];
    const alongs: number[] = [];
    const styles: number[] = [];
    const indices: number[] = [];
    let vCount = 0;

    const pushStrip = (
      pts3: [number, number, number][],
      sArr: number[],
      alongArr: number[],
      seasonIdx: number,
      kindNum: number,
      arcTArr: number[],
      tpStyleNum: number,
    ) => {
      const n = pts3.length;
      if (n < 2) return;
      const baseV = vCount;
      for (let i = 0; i < n; i++) {
        const p = pts3[i];
        const prev = pts3[Math.max(0, i - 1)];
        const next = pts3[Math.min(n - 1, i + 1)];
        let dx = next[0] - prev[0], dy = next[1] - prev[1], dz = next[2] - prev[2];
        const len = Math.hypot(dx, dy, dz) || 1;
        dx /= len; dy /= len; dz /= len;
        for (const side of [-1, 1]) {
          positions.push(p[0], p[1], p[2]);
          dirs.push(dx, dy, dz);
          sides.push(side);
          sVals.push(sArr[i]);
          alongs.push(alongArr[i]);
          styles.push(seasonIdx, kindNum, arcTArr[i], tpStyleNum);
          vCount++;
        }
        if (i < n - 1) {
          const a = baseV + i * 2;
          indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
    };

    for (let si = 1; si < data.stops.length; si++) {
      const st = data.stops[si];
      const weights = legWeights(st.legs);
      const seasonIdx = st.season - 1;
      let accW = 0;

      for (let li = 0; li < st.legs.length; li++) {
        const lg = st.legs[li];
        const w = weights[li];
        const s0 = (si - 1) + accW;
        const s1 = (si - 1) + accW + w;
        accW += w;

        if (lg.kind === 'teleport') {
          const a = lg.points[0], b = lg.points[lg.points.length - 1];
          const gA = a.length >= 3 && typeof a[2] === 'number' ? a[2] : await this.sampleGround(a[0], a[1]);
          const gB = b.length >= 3 && typeof b[2] === 'number' ? b[2] : await this.sampleGround(b[0], b[1]);
          const pts3: [number, number, number][] = [];
          const sArr: number[] = [];
          const alongArr: number[] = [];
          const arcTArr: number[] = [];
          let accD = 0;
          for (let k = 0; k <= ARC_STEPS; k++) {
            const t = k / ARC_STEPS;
            const x = a[0] + (b[0] - a[0]) * t;
            const z = a[1] + (b[1] - a[1]) * t;
            const y = gA + (gB - gA) * t + teleportLiftAt(lg, t);
            if (k > 0) {
              const p = pts3[k - 1];
              accD += Math.hypot(x - p[0], y - p[1], z - p[2]);
            }
            pts3.push([x, y, z]);
            sArr.push(s0 + (s1 - s0) * t);
            alongArr.push(accD);
            arcTArr.push(t);
          }
          const tpNum = TP_STYLE_IDX[lg.style ?? 'circle'] ?? 1;
          pushStrip(pts3, sArr, alongArr, seasonIdx, 2, arcTArr, tpNum);
        } else {
          const pts = lg.points;
          if (pts.length < 2) continue;
          const pts3: [number, number, number][] = [];
          const cum: number[] = [0];
          for (let k = 0; k < pts.length; k++) {
            const pt = pts[k];
            const x = pt[0], z = pt[1];
            const y = lg.kind === 'sea'
              ? sea
              : (pt.length >= 3 && typeof pt[2] === 'number' ? pt[2] : await this.sampleGround(x, z));
            pts3.push([x, y, z]);
            if (k > 0) cum.push(cum[k - 1] + Math.hypot(x - pts[k - 1][0], z - pts[k - 1][1]));
          }
          const total = cum[cum.length - 1] || 1;
          const sArr = cum.map(c => s0 + (s1 - s0) * (c / total));
          const arcTArr = cum.map(c => c / total);
          const kindNum = lg.kind === 'land' && (lg.conf === 'CANON' || lg.conf === 'CALCULATED') ? 0 : 1;
          pushStrip(pts3, sArr, cum, seasonIdx, kindNum, arcTArr, 0);
        }
      }
    }

    const rGeo = new THREE.BufferGeometry();
    rGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    rGeo.setAttribute('aDir', new THREE.Float32BufferAttribute(dirs, 3));
    rGeo.setAttribute('aSide', new THREE.Float32BufferAttribute(sides, 1));
    rGeo.setAttribute('aS', new THREE.Float32BufferAttribute(sVals, 1));
    rGeo.setAttribute('aAlong', new THREE.Float32BufferAttribute(alongs, 1));
    rGeo.setAttribute('aStyle', new THREE.Float32BufferAttribute(styles, 4));
    rGeo.setIndex(indices);

    if (this.ribbonMesh) {
      this.group.remove(this.ribbonMesh);
      this.ribbonMesh.geometry.dispose();
    }
    this.ribbonMesh = new THREE.Mesh(rGeo, this.ribbonMat);
    this.ribbonMesh.frustumCulled = false;
    this.ribbonMesh.renderOrder = 5;
    this.group.add(this.ribbonMesh);

    // 3. Build batched ground/sky stop rings for all 21 milestones
    const rPos: number[] = [], rCenter: number[] = [], rStop: number[] = [], rSeason: number[] = [], rIdx: number[] = [];
    for (let i = 0; i < data.stops.length; i++) {
      const st = data.stops[i];
      const y = this.stopY[i];
      const base = i * 4;
      const quad: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      for (const [qx, qy] of quad) {
        rPos.push(qx, qy, 0);
        rCenter.push(st.at[0], y, st.at[1]);
        rStop.push(i);
        rSeason.push(st.season - 1);
      }
      rIdx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const ringGeo = new THREE.BufferGeometry();
    ringGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
    ringGeo.setAttribute('aCenter', new THREE.Float32BufferAttribute(rCenter, 3));
    ringGeo.setAttribute('aStopIdx', new THREE.Float32BufferAttribute(rStop, 1));
    ringGeo.setAttribute('aSeason', new THREE.Float32BufferAttribute(rSeason, 1));
    ringGeo.setIndex(rIdx);

    if (this.ringsMesh) {
      this.group.remove(this.ringsMesh);
      this.ringsMesh.geometry.dispose();
    }
    this.ringsMesh = new THREE.Mesh(ringGeo, this.ringsMat);
    this.ringsMesh.frustumCulled = false;
    this.ringsMesh.renderOrder = 6;
    this.group.add(this.ringsMesh);
  }

  /** Update camera-adaptive uniforms and traveler beacon position for the current frame. */
  update(camera: THREE.PerspectiveCamera, t: number) {
    if (!this.active || !this.data) return;
    const head = sampleJourneyHead(this.data, this.progress);

    // Use exact baked Level-0 elevation + teleport/sky lift when available
    const sea = this.data.seaLevel ?? this.store.seaLevel;
    let gy = this.stopY[head.stopIndex] ?? sea;
    if (head.kind === 'stop') {
      gy = this.stopY[head.stopIndex] ?? sea;
    } else if (head.kind === 'sea') {
      gy = sea;
    } else if (head.groundY !== undefined && Number.isFinite(head.groundY)) {
      gy = head.groundY + head.lift;
    } else if (head.kind === 'teleport') {
      const yA = this.stopY[head.stopIndex] ?? sea;
      const yB = this.stopY[head.nextIndex] ?? sea;
      const baseA = yA - (this.data.stops[head.stopIndex].lift ?? 0);
      const baseB = yB - (this.data.stops[head.nextIndex].lift ?? 0);
      gy = baseA + (baseB - baseA) * head.u + head.lift;
    } else {
      const hNow = this.store.heightNow(head.x, head.y, 0) ?? this.store.heightNow(head.x, head.y, 2);
      const yA = this.stopY[head.stopIndex] ?? sea;
      const yB = this.stopY[head.nextIndex] ?? sea;
      gy = hNow !== null ? Math.max(sea, hNow) : Math.max(sea, yA + (yB - yA) * head.u);
    }

    this.ribbonMat.uniforms.uCamPos.value.copy(camera.position);
    this.ribbonMat.uniforms.uProgress.value = this.progress;
    this.ribbonMat.uniforms.uTime.value = t;
    this.ribbonMat.uniforms.uDimBefore.value = this.dimBefore;

    this.ringsMat.uniforms.uCamPos.value.copy(camera.position);
    this.ringsMat.uniforms.uProgress.value = this.progress;
    this.ringsMat.uniforms.uDimBefore.value = this.dimBefore;

    this.beaconMat.uniforms.uCamPos.value.copy(camera.position);
    this.beaconMat.uniforms.uPos.value.set(head.x, gy, head.y);
    this.beaconMat.uniforms.uTime.value = t;
    this.beaconMat.uniforms.uScale.value = head.kind === 'teleport' ? 1.25 : 1.0;
    const rgb = head.kind === 'teleport' && head.teleportStyle === 'disaster'
      ? [0.88, 0.68, 1.0] as [number, number, number]
      : SEASON_RGB[head.season];
    this.beaconMat.uniforms.uColor.value.set(rgb[0], rgb[1], rgb[2]);
  }
}
