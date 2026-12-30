/**
 * Outlines (ARCHITECTURE section 4: depth and normal edges) and the final picture. The scene renders once into two
 * targets (colour, and normal + outline weight) plus depth. Silhouettes come from the Laplacian of 1/depth, which is
 * zero on any plane, so slopes seen at a grazing angle do not draw false lines; creases come from normal changes.
 * Lines take the colour under them, darkened (coloured lines, not black), and fade with distance like the haze.
 * With supersampling the scene renders at ss x the size and is averaged down at the end, with a soft glow over
 * the bright parts.
 */
import * as THREE from 'three';
import { HEADER, COLOR, NOISE } from './glsl.ts';
import { JOURNEY_GLSL } from './journey.ts';
import { STYLE } from './style.ts';

const QUAD_VERT = /* glsl */ `${HEADER}
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const OUTLINE_FRAG = /* glsl */ `${HEADER}
uniform sampler2D tColor, tInfo, tDepth;
uniform vec2 texel;
uniform float near, far, strength, fadeCells, lineScale;
uniform vec3 lineColor;

// wrote alpha below 1 is a light (a lamp, a star) and keeps its own colour by that much
uniform vec3 gradeMul;
uniform float gradeSat, gradeOn, gradeKnee;

// sky or a background at least twice as far takes rimColor by rimAmt, most on faces turned up or towards the sun
uniform vec3 rimColor, rimSun;
uniform float rimAmt, rimPx;

// far blue hills. closeLines: up close the lines are lighter (40% at a view distance of 0.05 cells and less, full again

uniform float viewDist, viewHazeReach, closeLines;
uniform vec2 viewHazeFade, viewHazeNear;
in vec2 vUv;
out vec4 fragColor;
${COLOR}
${NOISE}
${JOURNEY_GLSL}
float invZ(vec2 uv) {
  float ndc = texture(tDepth, uv).r * 2.0 - 1.0;
  return (far + near - ndc * (far - near)) / (2.0 * near * far);
}
vec4 graded(vec3 c, float a) {
  if (gradeOn < 0.5) return vec4(c, 1.0);
  vec3 l = toLinear(c);
  float y = dot(l, vec3(0.2126, 0.7152, 0.0722));

  vec3 g = max(mix(vec3(y), l, gradeSat), 0.0) / (1.0 + gradeKnee * y) * gradeMul;
  return vec4(toSRGB(mix(g, l, 1.0 - a)), 1.0);
}

vec4 withJourney(vec4 c, vec3 w, float fp, bool sky) { return vec4(journey(c.rgb, vUv, w, fp, sky), c.a); }
void main() {
  vec4 c0 = texture(tColor, vUv);
  vec3 c = c0.rgb;
  vec4 i0 = texture(tInfo, vUv);
  // the pixel's map spot and footprint first, outside any branch (derivatives need every pixel of a quad)
  bool sky = texture(tDepth, vUv).r >= 1.0;
  float zv = 1.0 / invZ(vUv);
  vec3 wv = jWorld(vUv, zv);
  float fpv = jFootprint(wv, zv);
  if (i0.w < 0.5 || i0.z <= 0.0) { fragColor = withJourney(graded(c, c0.a), wv, fpv, sky); return; }
  vec2 o = texel * lineScale;
  float r0 = invZ(vUv);
  float rl = invZ(vUv - vec2(o.x, 0.0)), rr = invZ(vUv + vec2(o.x, 0.0));
  float rd = invZ(vUv - vec2(0.0, o.y)), ru = invZ(vUv + vec2(0.0, o.y));
  float lap = (rl + rr + rd + ru - 4.0 * r0) / r0;
  float sil = smoothstep(0.02, 0.06, -lap);
  vec2 n0 = i0.xy * 2.0 - 1.0;
  float crease = 0.0;
  vec4 nb[4];
  nb[0] = texture(tInfo, vUv - vec2(o.x, 0.0)); nb[1] = texture(tInfo, vUv + vec2(o.x, 0.0));
  nb[2] = texture(tInfo, vUv - vec2(0.0, o.y)); nb[3] = texture(tInfo, vUv + vec2(0.0, o.y));
  for (int i = 0; i < 4; i++) {
    if (nb[i].w < 0.5) continue;
    crease = max(crease, smoothstep(0.32, 0.55, length(nb[i].xy * 2.0 - 1.0 - n0)) * min(1.0, nb[i].z));
  }
  float e = max(sil, crease * 0.7) * i0.z;
  float z = 1.0 / r0;
  float hazed = (1.0 - exp(-max(z - viewDist, 0.0) / (viewHazeReach * viewDist))) * (1.0 - smoothstep(viewHazeFade.x, viewHazeFade.y, viewDist))
              * smoothstep(viewHazeNear.x, viewHazeNear.y, z);
  float fade = exp(-z / fadeCells) * (1.0 - 0.9 * hazed);
  e *= strength * fade * closeLines;
  if (rimAmt > 0.0) {
    float rim = 0.0;
    for (int i = 1; i <= 4; i++) {
      float ri = invZ(vUv + vec2(0.0, texel.y * rimPx * float(i) * 0.25));
      rim += rstep(0.55, 0.3, ri / r0) * (1.25 - 0.25 * float(i));   // nearer taps count more: the line is soft
    }
    rim *= 1.0 / 2.5;
    vec2 sunScr = normalize(rimSun.xy + vec2(0.0, 1e-4));
    float face = clamp(0.45 + 0.35 * n0.y + 0.4 * dot(n0, sunScr), 0.0, 1.0);
    c = mix(c, rimColor, clamp(rim * face * rimAmt * fade, 0.0, 1.0));
  }
  vec3 lc = lineColor * (0.55 + 0.45 * c);
  fragColor = withJourney(graded(mix(c, lc, clamp(e, 0.0, 1.0)), c0.a), wv, fpv, sky);
}`;

const BLUR_FRAG = /* glsl */ `${HEADER}
uniform sampler2D tSrc;
uniform vec2 dir;
uniform float threshold;
in vec2 vUv;
out vec4 fragColor;
void main() {
  // 9 taps of a gaussian along dir; with threshold > 0 only the bright part passes (the first pass)
  float w[5] = float[](0.227, 0.194, 0.122, 0.054, 0.016);
  vec3 s = vec3(0.0);
  for (int i = -4; i <= 4; i++) {
    vec3 c = texture(tSrc, vUv + dir * float(i)).rgb;
    if (threshold > 0.0) c = max(c - threshold, 0.0) / (1.0 - threshold);
    s += c * w[abs(i)];
  }
  fragColor = vec4(s, 1.0);
}`;

/** The last pass: average the supersampled picture down, optionally grade (fast/single-target), add soft glow. */
const FINAL_FRAG = /* glsl */ `${HEADER}
uniform sampler2D tSrc, tGlow;
uniform float glow, gradeOn, gradeSat, gradeKnee;
uniform vec3 gradeMul;
in vec2 vUv;
out vec4 fragColor;
${COLOR}
void main() {
  vec4 s = texture(tSrc, vUv);
  vec3 c = s.rgb;
  if (gradeOn > 0.5) {
    vec3 l = toLinear(c);
    float y = dot(l, vec3(0.2126, 0.7152, 0.0722));
    vec3 g = max(mix(vec3(y), l, gradeSat), 0.0) / (1.0 + gradeKnee * y) * gradeMul;
    c = toSRGB(mix(g, l, 1.0 - s.a));
  }
  vec3 gl = texture(tGlow, vUv).rgb * glow;
  fragColor = vec4(1.0 - (1.0 - c) * (1.0 - gl), 1.0);
}`;

export class Post {
  target: THREE.WebGLRenderTarget | null = null;
  private outTarget: THREE.WebGLRenderTarget | null = null;
  private glowA: THREE.WebGLRenderTarget | null = null;
  private glowB: THREE.WebGLRenderTarget | null = null;
  private singleTarget: THREE.WebGLRenderTarget | null = null;
  private quadScene = new THREE.Scene();
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad: THREE.Mesh;
  private outline: THREE.RawShaderMaterial;
  private blur: THREE.RawShaderMaterial;
  private final: THREE.RawShaderMaterial;
  private dummyGlow: THREE.DataTexture;
  private mrtChecked = false;
  private forceSingle = false;
  private w: number;
  private h: number;

  constructor(public width: number, public height: number, public ss: number, journey: Record<string, THREE.IUniform> = {}, lineK = 1) {
    const w = this.w = Math.round(width * ss), h = this.h = Math.round(height * ss);
    this.dummyGlow = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.dummyGlow.minFilter = this.dummyGlow.magFilter = THREE.LinearFilter;
    this.dummyGlow.generateMipmaps = false;
    this.dummyGlow.needsUpdate = true;
    const lc = STYLE.line.color.map(c => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
    this.outline = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: QUAD_VERT, fragmentShader: OUTLINE_FRAG, depthTest: false, depthWrite: false,
      uniforms: {
        tColor: { value: null }, tInfo: { value: null }, tDepth: { value: null },
        texel: { value: new THREE.Vector2(1 / w, 1 / h) }, near: { value: 0.1 }, far: { value: 400 },
        strength: { value: STYLE.line.strength }, fadeCells: { value: STYLE.line.fadeCells },
        lineScale: { value: Math.max(1, ss * 0.75 * lineK) }, lineColor: { value: new THREE.Vector3(lc[0], lc[1], lc[2]) },
        gradeMul: { value: new THREE.Vector3(1, 1, 1) }, gradeSat: { value: 1 }, gradeOn: { value: 0 }, gradeKnee: { value: 0 },
        rimColor: { value: new THREE.Vector3(...STYLE.rim.color.map(c => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055))) },
        closeLines: { value: 1 }, viewDist: { value: 1 }, viewHazeReach: { value: STYLE.haze.view.reach }, viewHazeFade: { value: new THREE.Vector2(...STYLE.haze.view.fade) }, viewHazeNear: { value: new THREE.Vector2(...STYLE.haze.view.near) },
        rimAmt: { value: STYLE.rim.amount }, rimPx: { value: STYLE.rim.px * ss * lineK }, rimSun: { value: new THREE.Vector3(0, 1, 0) },
        ...journey,
      },
    });
    this.blur = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: QUAD_VERT, fragmentShader: BLUR_FRAG, depthTest: false, depthWrite: false,
      uniforms: { tSrc: { value: null }, dir: { value: new THREE.Vector2() }, threshold: { value: 0 } },
    });
    this.final = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: QUAD_VERT, fragmentShader: FINAL_FRAG, depthTest: false, depthWrite: false,
      uniforms: {
        tSrc: { value: null }, tGlow: { value: this.dummyGlow }, glow: { value: STYLE.glow.strength },
        gradeMul: { value: new THREE.Vector3(1, 1, 1) }, gradeSat: { value: 1 }, gradeOn: { value: 0 }, gradeKnee: { value: 0 },
      },
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.outline);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  private ensureMrt() {
    if (this.target) return;
    const { w, h } = this;
    this.target = new THREE.WebGLRenderTarget(w, h, {
      count: 2, depthTexture: new THREE.DepthTexture(w, h), type: THREE.UnsignedByteType,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    });
    this.target.depthTexture!.type = THREE.UnsignedIntType;
    const u = this.outline.uniforms;
    u.tColor.value = this.target.textures[0];
    u.tInfo.value = this.target.textures[1];
    u.tDepth.value = this.target.depthTexture;
    const lin = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
    this.outTarget = new THREE.WebGLRenderTarget(w, h, lin);
    const gw = Math.round(this.width / 4), gh = Math.round(this.height / 4);
    this.glowA = new THREE.WebGLRenderTarget(gw, gh, lin);
    this.glowB = new THREE.WebGLRenderTarget(gw, gh, lin);
  }

  private disposeMrt() {
    if (!this.target) return;
    this.target.depthTexture?.dispose();
    for (const t of [this.target, this.outTarget, this.glowA, this.glowB]) t?.dispose();
    this.target = this.outTarget = this.glowA = this.glowB = null;
  }

  private ensureSingle(): THREE.WebGLRenderTarget {
    return this.singleTarget ??= new THREE.WebGLRenderTarget(this.w, this.h, {
      type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      depthBuffer: true, stencilBuffer: false,
    });
  }

  setGrade(mul: [number, number, number] | null, sat = 1, knee = 0) {
    const u = this.outline.uniforms;
    u.gradeOn.value = mul ? 1 : 0;
    if (mul) u.gradeMul.value.set(mul[0], mul[1], mul[2]);
    u.gradeSat.value = sat;
    u.gradeKnee.value = knee;
  }

  private pass(material: THREE.RawShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = material;
    this.renderer!.setRenderTarget(target);
    this.renderer!.render(this.quadScene, this.quadCam);
  }
  private renderer: THREE.WebGLRenderer | null = null;

  glowK = 1;

  dispose() {
    this.disposeMrt();
    this.singleTarget?.dispose();
    this.singleTarget = null;
    this.dummyGlow.dispose();
    for (const m of [this.outline, this.blur, this.final]) m.dispose();
    this.quad.geometry.dispose();
  }

  sunDir = new THREE.Vector3(0, 1, 0);

  setRim(color: [number, number, number], amount: number) {
    const u = this.outline.uniforms;
    u.rimColor.value.set(...color.map(c => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055)) as [number, number, number]);
    u.rimAmt.value = amount;
  }

  viewDist = 1;

  copyLook(from: Post) {
    const a = this.outline.uniforms, b = from.outline.uniforms;
    for (const k of ['gradeOn', 'gradeSat', 'gradeKnee', 'rimAmt']) a[k].value = b[k].value;
    for (const k of ['gradeMul', 'rimColor']) (a[k].value as THREE.Vector3).copy(b[k].value as THREE.Vector3);
    this.sunDir.copy(from.sunDir);
  }

  private renderSingle(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const st = this.target ? this.target : this.ensureSingle();
    renderer.setRenderTarget(st);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, true);
    renderer.render(scene, camera);
    const f = this.final.uniforms, u = this.outline.uniforms;
    f.tSrc.value = this.target ? this.target.textures[0] : st.texture;
    f.tGlow.value = this.dummyGlow;
    f.glow.value = 0;
    f.gradeOn.value = u.gradeOn.value;
    f.gradeSat.value = u.gradeSat.value;
    f.gradeKnee.value = u.gradeKnee.value;
    (f.gradeMul.value as THREE.Vector3).copy(u.gradeMul.value as THREE.Vector3);
    this.pass(this.final, null);
    f.gradeOn.value = 0;
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, lines = true) {
    this.outline.uniforms.viewDist.value = this.viewDist;
    this.outline.uniforms.closeLines.value = 1 - 0.6 * (1 - Math.min(1, Math.max(0, (Math.log(this.viewDist) - Math.log(0.05)) / (Math.log(0.5) - Math.log(0.05)))));
    this.renderer = renderer;
    if (!lines || this.forceSingle) {
      this.renderSingle(renderer, scene, camera);
      return;
    }
    this.ensureMrt();
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, true);
    renderer.render(scene, camera);

    this.outline.uniforms.rimSun.value.copy(this.sunDir).transformDirection(camera.matrixWorldInverse);
    this.outline.uniforms.near.value = camera.near;
    this.outline.uniforms.far.value = camera.far;
    this.pass(this.outline, this.outTarget);
    if (!this.mrtChecked) {
      this.mrtChecked = true;
      const px = new Uint8Array(4);
      renderer.readRenderTargetPixels(this.outTarget!, this.outTarget!.width >> 1, this.outTarget!.height >> 1, 1, 1, px);
      if (px[0] === 0 && px[1] === 0 && px[2] === 0) {
        this.forceSingle = true;
        this.disposeMrt();
        this.renderSingle(renderer, scene, camera);
        return;
      }
    }
    // glow: bright parts, blurred at a quarter size, twice
    const gw = this.glowA!.width / this.glowK, gh = this.glowA!.height / this.glowK, b = this.blur.uniforms;
    b.tSrc.value = this.outTarget!.texture; b.dir.value.set(1.6 / gw, 0); b.threshold.value = STYLE.glow.threshold;
    this.pass(this.blur, this.glowA);
    b.tSrc.value = this.glowA!.texture; b.dir.value.set(0, 1.6 / gh); b.threshold.value = 0;
    this.pass(this.blur, this.glowB);
    b.tSrc.value = this.glowB!.texture; b.dir.value.set(3.2 / gw, 0);
    this.pass(this.blur, this.glowA);
    b.tSrc.value = this.glowA!.texture; b.dir.value.set(0, 3.2 / gh);
    this.pass(this.blur, this.glowB);
    const f = this.final.uniforms;
    f.tSrc.value = this.outTarget!.texture;
    f.tGlow.value = this.glowB!.texture;
    f.glow.value = STYLE.glow.strength;
    f.gradeOn.value = 0;
    this.pass(this.final, null);
  }
}
