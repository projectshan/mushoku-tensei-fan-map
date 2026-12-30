import * as THREE from 'three';
import { HEADER, COLOR, NOISE } from './glsl.ts';
import { STYLE, TIMES, type RGB } from './style.ts';

const v3 = (c: RGB) => new THREE.Vector3(c[0], c[1], c[2]);

const VERT = /* glsl */ `${HEADER}
uniform mat4 viewMatrix, projectionMatrix;
in vec3 position;
out vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = p.xyww;   // on the far plane, never clipped
}`;

const FRAG = /* glsl */ `${HEADER}
uniform vec3 zenith, mid, skyHorizon, sunGlow, discDir, cloudLit, cloudShade, cloudBase;
uniform float sunHaze;
uniform float stars, disc, cloudCover, cloudForm, time;
in vec3 vDir;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outInfo;
${COLOR}
${NOISE}

// by day: big soft white heaps with height standing over the horizon, the largest a quarter of the sky tall, pale

// are drawn in angle (azimuth across, elevation up), not on a flat ceiling: a ceiling seen from a low camera

// a dome of a width and height of its own with lumps on its outline and billows on its top; small puffs high
// in the sky; a row of small far heaps at the horizon; the weather closes the deck over. The field is in radians,
// positive inside; its edge is never sharper than a pixel and the lumps fade where their period nears the pixel, so
// a slow pan does not shimmer.
const float TAU = 6.28318530718, PI = 3.14159265359;
// a smooth union: two masses meet in a rounded join, never a cut
float smax(float a, float b, float k) { float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0); return mix(a, b, h) + k * h * (1.0 - h); }
// one layer of heaps on a grid of n cells round the sky (wrapping) by rows ch tall, the first row's base at vb0..vb0+vbJ;
// a heap's half width r0..r0+rJ and its height hK..hK+hJ times that; px: the angle one pixel covers. Two cells are
// searched each side across (a heap reaches past its neighbour cell; one cell cut its far side straight).
// Returns x: the field (radians inside the nearest heap), y: the height in its bank (0 at the base, 1 at the top),
// z: the place across it (-1 at its left edge, 1 at its right), w: the shade of its own round masses (the lower
// side of each billow and bump).
vec4 heaps(float u, float v, float n, float ch, float vb0, float vbJ, float r0, float rJ, float hK, float hJ, float presence, float seed, float lump, float px) {
  float cw = TAU / n;
  float iu = floor(u / cw), iv = floor((v - vb0) / ch);
  vec4 best = vec4(-1.0, 0.0, 0.0, 0.0);
  float hTop = 0.0, vBase = 1.0;                    // the tallest heap near this point and the lowest base: the height
                                                    // in a bank of overlapping heaps is read against those
  for (int y = -1; y <= 1; y++) for (int x = -2; x <= 2; x++) {
    float idy = iv + float(y);
    if (idy < 0.0) continue;
    float idx = mod(iu + float(x), n);
    vec2 id = vec2(idx, idy) + seed;
    if (hash12(id) > presence) continue;
    vec2 j = hash22(id + 3.3);
    float cu = (iu + float(x) + 0.5 + (j.x - 0.5) * 0.6) * cw;
    float vb = vb0 + idy * ch + vbJ * j.y;
    float r = r0 + rJ * hash12(id + 5.5);
    float hgt = r * (hK + hJ * hash12(id + 7.7));
    vec2 o = vec2(mod(u - cu + PI, TAU) - PI, v - vb);
    if (abs(o.x) > r * 1.9) continue;               // out of this heap's reach
    float t = o.y / hgt;
    // flat below the base, a dome above (r wide, hgt tall), five billows on its top joined smoothly (the anime's
    // towers are a few round masses, not one), each billow's lower side shaded
    float d = o.y < 0.0 ? length(vec2(o.x, o.y * 3.0)) : length(vec2(o.x, o.y * r / hgt));
    float f = r - d, bsh = 0.0;
    for (int k = 0; k < 5; k++) {
      vec2 bj = hash22(id + 11.0 + float(k) * 2.9);
      vec2 bc = vec2((bj.x - 0.5) * 1.5 * r, hgt * (0.4 + 0.55 * bj.y));
      float br = r * (0.2 + 0.22 * hash12(id + 13.0 + float(k)));
      vec2 ob = o - bc;
      f = smax(f, br - length(ob), 0.12 * r);
      bsh = max(bsh, rstep(br, br * 0.5, length(ob)) * rstep(0.1, -0.5, ob.y / br));
    }

    // set of points each a small dome, the outline bulging where a bump sits and the lower side of each bump in
    // shade; the bumps fade where they near the pixel, the broad lumps strongest on top, flat at the base
    vec2 q = o / r;
    float kb = 1.0 - smoothstep(0.08, 0.2, px * 4.5 / r), kc = 1.0 - smoothstep(0.25, 0.5, px * 2.2 / r);
    vec4 w = worley(q * 4.5 + id * 1.7, 0.9);
    // bumps of varied size, fading away outside the outline (else a bump stands alone as a droplet)
    float bR = 0.38 + 0.18 * w.w;
    float bump = smoothstep(0.0, bR, bR - w.x) * bR * r * 0.3 * kb * smoothstep(-0.07 * r, 0.0, f);   // a rounded dome, flat at its foot (no crease where two meet);

    float lumps = (vnoise(q * 2.2 + id * 3.1) - 0.5) * 0.7 * kc * lump * r * (0.5 + clamp(t, 0.0, 1.0));
    f += lumps + bump;

    bsh = max(bsh, smoothstep(-0.15, 0.5, w.z) * rstep(0.5 + 0.2 * w.w, 0.15, w.x) * kb * 0.4);
    if (f > -0.03) { hTop = max(hTop, hgt); vBase = min(vBase, vb); }
    if (f > best.x) best = vec4(f, t, o.x / r, bsh);
  }
  if (best.x > -1.0) best.y = (v - vBase) / max(hTop, 1e-3);
  return best;
}

// light): flat wisps in rows across the sky, 14 to 48 degrees long and about a degree tall, overlapping, ragged ends, no height;
// the same returns as heaps (y: 0 at the wisp's lower edge, 1 at its upper)
vec4 streaks(float u, float v, float px) {
  float cw = TAU / 22.0, ch = 0.045;
  float iu = floor(u / cw), iv = floor(v / ch);
  vec4 best = vec4(-1.0, 0.0, 0.0, 0.0);
  for (int y = -1; y <= 1; y++) for (int x = -2; x <= 2; x++) {
    float idy = iv + float(y);
    if (idy < 0.0) continue;
    vec2 id = vec2(mod(iu + float(x), 22.0), idy) + 23.0;
    if (hash12(id) > 0.42) continue;
    vec2 j = hash22(id + 3.3);
    float cu = (iu + float(x) + 0.5 + (j.x - 0.5) * 0.9) * cw, vc = (idy + 0.1 + 0.8 * j.y) * ch;
    float len = 0.12 + 0.3 * hash12(id + 5.5) * hash12(id + 6.6), hgt = 0.008 + 0.014 * hash12(id + 7.7);
    vec2 o = vec2(mod(u - cu + PI, TAU) - PI, v - vc);
    if (abs(o.x) > len * 1.6) continue;
    float f = (1.0 - length(o / vec2(len, hgt))) * hgt;
    float kc = 1.0 - smoothstep(0.25, 0.5, max(px * 4.0 / len, px * 0.8 / hgt));
    f += (vnoise(vec2(o.x / len * 4.0, o.y / hgt * 0.8) + id * 2.3) - 0.5) * hgt * 2.0 * kc;
    // y: most of a wisp is in the shade colour, its upper rim lit (the anime's lavender streaks with peach edges)
    if (f > best.x) best = vec4(f, clamp(o.y / hgt * 0.35 + 0.3, 0.0, 1.0), o.x / len, 0.0);
  }
  return best;
}
vec4 deck(float u, float v, float farCut, float px) {
  float pres = mix(0.85, 1.0, cloudCover);
  // the big heaps: 9 to 23 degrees wide, up to 15 degrees tall, overlapping into banks, their bases just over the horizon
  vec4 cv = heaps(u, v, 26.0, 2.0, 0.0, 0.04, 0.08, 0.12, 0.55, 0.75, pres, 1.0, 0.3, px);
  // small puffs high in the sky
  vec4 high = heaps(u, v, 30.0, 0.13, 0.18, 0.08, 0.03, 0.04, 0.5, 0.4, mix(0.2, 0.8, cloudCover), 9.0, 0.4, px);
  if (high.x > cv.x) cv = high;
  // a far row of small heaps along the horizon (the anime's distant rows of cloud), only low in the sky
  vec4 far = heaps(u, v, 64.0, 2.0, -0.012, 0.02, 0.02, 0.025, 0.5, 0.4, 0.55, 17.0, 0.3, px);
  far.x -= farCut;
  if (far.x > cv.x) cv = far;
  return cv;
}
vec4 skyClouds(vec3 d, float e) {
  if (e <= 0.012) return vec4(0.0);
  float px = length(fwidth(d));                       // the angle one pixel covers, the same all over the sky
  float u = atan(d.x, d.z) + time * 0.0012, v = asin(clamp(e, -1.0, 1.0));   // a slow drift across
  float farCut = smoothstep(0.03, 0.12, e);           // the far row only low in the sky
  float edge = 0.0012 + 0.7 * px;                     // the edge never sharper than about two pixels (the bumps' creases crawled at one)

  vec4 cv = vec4(-1.0, 0.0, 0.0, 0.0);
  float a = 0.0;
  if (cloudForm < 1.0) { cv = deck(u, v, farCut, px); a = smoothstep(-edge, edge, cv.x) * (1.0 - cloudForm); }
  if (cloudForm > 0.0) { vec4 sv = streaks(u, v, px); float sa = smoothstep(-edge, edge, sv.x) * cloudForm; if (sa > a) { a = sa; cv = sv; } }
  a *= smoothstep(0.012, 0.035, e);
  if (cloudCover > 0.0) a = max(a, cloudCover * smoothstep(0.3, 0.8, cloudCover) * smoothstep(0.012, 0.05, e));
  if (a <= 0.001) return vec4(0.0);
  // shaded like the anime's: the lower part of a heap and its side away from the sun in the shade colour, each
  // billow's and bump's lower side shaded, soft shade between the billows and patches of a mid tone, the base
  // colour deep under a heap
  float sunSide = sign(sin(atan(discDir.x, discDir.z) - u + time * 0.0012) + 1e-4);   // which way round the sky the sun is
  float under = rstep(0.6, 0.1, cv.y);
  float away = rstep(0.1, -0.7, cv.z * sunSide) * 0.45;
  float core = smoothstep(0.03, 0.14, cv.x);
  float bil = smoothstep(0.4, 0.7, vnoise(vec2(u, v) * 9.0 + 3.0)) * 0.35 * core;
  float tone = smoothstep(0.45, 0.6, vnoise(vec2(u, v) * 16.0 + 7.0)) * 0.18 * core;
  float shade = clamp(max(under * 0.9, away + bil + tone + cv.w * 0.5), 0.0, 1.0);
  vec3 c = mix(cloudLit, cloudShade, shade);
  c = mix(c, cloudBase, under * core * 0.5);
  c = mix(c, skyHorizon, 0.45 * (1.0 - smoothstep(0.0, 0.05, e)));                            // the bases sink into the haze
  return vec4(c, a);
}
float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
// a star in about one cell in six of a grid on the sky (about half a degree a cell), each a little dot of its own
// brightness; dots fade out low over the horizon
float starAt(vec3 d) {
  vec3 p = d * 140.0, c = floor(p);
  if (hash13(c) < 0.83) return 0.0;
  vec3 o = vec3(hash13(c + 1.3), hash13(c + 2.7), hash13(c + 5.1)) * 0.6 + 0.2;
  float r = length(p - c - o);
  return (0.35 + 0.65 * hash13(c + 9.1)) * rstep(0.11, 0.03, r);
}
void main() {
  vec3 d = normalize(vDir);
  float e = d.y;
  vec3 c = mix(skyHorizon, mid, smoothstep(-0.01, 0.08, e));
  c = mix(c, zenith, smoothstep(0.08, 0.6, e));

  c = mix(c, skyHorizon, sunHaze * smoothstep(0.6, 0.98, dot(d, discDir)) * (1.0 - smoothstep(0.1, 0.8, e)));
  float s = max(dot(d, discDir), 0.0);
  float glow = pow(s, 48.0) * 0.35 + pow(s, 6.0) * 0.08;
  c += sunGlow * glow;
  float dm = smoothstep(0.99955, 0.9997, s) * disc, st = 0.0;
  c = mix(c, mix(vec3(0.86, 0.9, 1.0), vec3(1.0, 0.99, 0.95), step(0.99, disc)), dm);
  if (stars > 0.0) {
    st = starAt(d) * stars * smoothstep(0.02, 0.25, e);
    c = mix(c, vec3(1.0, 0.98, 0.92), st);
  }
  vec4 cl = skyClouds(d, e);
  cl.rgb += sunGlow * glow * 0.9;
  c = mix(c, cl.rgb, cl.a);
  outColor = vec4(toSRGB(c), 1.0 - max(dm, st) * (1.0 - cl.a));
  outInfo = vec4(0.5, 0.5, 0.0, 0.0);
}`;

export function makeSky(sunDir: { value: THREE.Vector3 }, skyHorizon: { value: THREE.Vector3 }): THREE.Mesh {

  const s = STYLE.sky;
  const mat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG,
    uniforms: {
      zenith: { value: v3(s.zenith) }, mid: { value: v3(s.mid) }, skyHorizon, sunGlow: { value: v3(s.sunGlow) },
      discDir: { value: sunDir.value.clone() },
      stars: { value: 0 }, disc: { value: 1 },
      cloudLit: { value: v3(STYLE.cloud.lit) }, cloudShade: { value: v3(STYLE.cloud.shade) }, cloudBase: { value: v3(STYLE.cloud.base) },
      cloudCover: { value: 0 }, cloudForm: { value: 0 }, time: { value: 0 }, sunHaze: { value: TIMES.day.sunHaze ?? 0 },
    },
    depthWrite: false, depthTest: false, side: THREE.BackSide,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), mat);
  m.renderOrder = -2;
  m.frustumCulled = false;
  return m;
}
