import * as THREE from 'three';
import { HEADER } from './glsl.ts';
import type { Light, RGB } from './style.ts';

/** Each 0 to 1. */
export interface Weather { overcast?: number; rain?: number; snow?: number; mist?: number }

const VERT = /* glsl */ `${HEADER}
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const FRAG = /* glsl */ `${HEADER}
uniform float time, rain, snow, aspect;
in vec2 vUv;
out vec4 fragColor;
float h12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// one depth of rain: thin streaks slanting a little, falling fast; scale: cells across the picture's height.

// each streak leans a little differently; thin bright lines (a soft core, no dark edge)
float streaks(vec2 uv, float scale, float speed, float seed, float density) {
  vec2 p = vec2(uv.x * aspect * scale, uv.y * scale * 0.22 + time * speed);
  p.x += p.y * 0.16;
  p.y += h12(vec2(floor(p.x), seed)) * 7.3;          // this column's own phase
  vec2 c = floor(p), f = fract(p);
  if (h12(c + seed) > density) return 0.0;
  float lean = (h12(c + seed + 6.1) - 0.5) * 0.12;
  float x0 = 0.15 + 0.7 * h12(c + seed + 3.7) + lean * (f.y - 0.5), len = 0.3 + 0.45 * h12(c + seed + 9.1);
  float y0 = h12(c + seed + 2.9) * (1.0 - len);       // where in the cell the streak starts
  float across = rstep(0.035, 0.0, abs(f.x - x0));
  float along = smoothstep(y0, y0 + 0.1, f.y) * rstep(y0 + len, y0 + len - 0.1, f.y);
  return across * along * (0.6 + 0.4 * h12(c + seed + 4.4));
}
// one depth of snow: round flakes drifting down and swaying
float flakes(vec2 uv, float scale, float speed, float seed, float density, float size) {
  vec2 p = vec2(uv.x * aspect * scale, uv.y * scale + time * speed);
  vec2 c = floor(p);
  p.x += 0.25 * sin(time * 0.8 + c.y * 1.7 + seed);
  c = floor(p);
  vec2 f = fract(p);
  if (h12(c + seed) > density) return 0.0;
  vec2 o = vec2(h12(c + seed + 1.3), h12(c + seed + 5.9)) * 0.6 + 0.2;
  return rstep(size, size * 0.45, length(f - o));
}
void main() {
  float a = 0.0;
  vec3 col = vec3(0.0);
  if (rain > 0.0) {
    float r = streaks(vUv, 18.0, 5.0, 1.0, 0.5 * rain) * 0.5 + streaks(vUv, 30.0, 6.5, 7.0, 0.55 * rain) * 0.36
            + streaks(vUv, 48.0, 8.0, 13.0, 0.6 * rain) * 0.24;
    a = max(a, min(r, 0.5));
    col = vec3(0.93, 0.95, 1.0);
  }
  if (snow > 0.0) {
    float s = max(max(flakes(vUv, 14.0, 0.9, 2.0, 0.35 * snow, 0.16), flakes(vUv, 26.0, 0.7, 8.0, 0.4 * snow, 0.14) * 0.85),
                  flakes(vUv, 44.0, 0.5, 17.0, 0.45 * snow, 0.12) * 0.7);
    col = mix(col, vec3(0.97, 0.98, 1.0), step(a, s));
    a = max(a, s * 0.9);
  }
  fragColor = vec4(col * a, a);   // premultiplied
}`;

/** The falling rain or snow over the finished picture (engine.ts draws it after the post pass, before labels). */
export class Precip {
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private mat: THREE.RawShaderMaterial;

  constructor(width: number, height: number) {
    this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthTest: false, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      uniforms: { time: { value: 0 }, rain: { value: 0 }, snow: { value: 0 }, aspect: { value: width / height } },
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    quad.frustumCulled = false;
    this.scene.add(quad);
  }

  setAspect(a: number) { this.mat.uniforms.aspect.value = a; }

  render(renderer: THREE.WebGLRenderer, t: number, w: Weather) {
    const rain = w.rain ?? 0, snow = w.snow ?? 0;
    if (rain <= 0 && snow <= 0) return;
    const u = this.mat.uniforms;
    u.time.value = t; u.rain.value = rain; u.snow.value = snow;
    renderer.setRenderTarget(null);
    renderer.render(this.scene, this.cam);
  }
}

const mixRGB = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const grey = (c: RGB, tint: RGB): RGB => {
  const y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return [y * tint[0], y * tint[1], y * tint[2]];
};

/** A light under the weather: cloud cover (overcast, and the clouds that bring rain or snow) greys and flattens the
 *  sun, the sky and the clouds and hides the sun's disc; mist greys the haze (engine.ts thickens it). */
export function withWeather(l: Light, w: Required<Weather>): Light {
  const o = Math.min(1, w.overcast + 0.8 * w.rain + 0.6 * w.snow), m = w.mist;
  if (o <= 0 && m <= 0) return l;
  const cool: RGB = [0.94, 0.97, 1.05], cloud: RGB = [0.88, 0.9, 0.96];
  return {
    ...l,
    sun: { ...l.sun, color: mixRGB(l.sun.color, grey(l.sun.color, cool), o).map(v => v * (1 - 0.45 * o)) as RGB },
    sky: {
      zenith: mixRGB(l.sky.zenith, grey(l.sky.zenith, cool), o * 0.85), mid: mixRGB(l.sky.mid, grey(l.sky.mid, cool), o * 0.85),
      horizon: mixRGB(l.sky.horizon, grey(l.sky.horizon, cool), o * 0.8), sunGlow: mixRGB(l.sky.sunGlow, grey(l.sky.sunGlow, cool), o),
    },
    haze: mixRGB(mixRGB(l.haze, grey(l.haze, cool), o * 0.7), grey(l.haze, [1.02, 1.03, 1.05]), m * 0.6),
    viewHaze: ((h: RGB) => mixRGB(mixRGB(h, grey(h, cool), o * 0.7), grey(h, [1.02, 1.03, 1.05]), m * 0.6))(l.viewHaze ?? l.haze),

    // grey sky), lit sides darker and closer to their shade
    cloud: {
      lit: mixRGB(l.cloud.lit, grey(l.cloud.lit, cloud).map(v => v * 0.72) as RGB, o * 0.95),
      shade: mixRGB(l.cloud.shade, grey(l.cloud.shade, cloud).map(v => v * 0.78) as RGB, o * 0.95),
      base: mixRGB(l.cloud.base, grey(l.cloud.base, cloud).map(v => v * 0.8) as RGB, o * 0.95),
    },
    // falling snow: the bright ground darkens more and a little cooler (lavender-blue shade), so white flakes stand
    // out against it (on flat white they read as grey specks)
    grade: {
      mul: l.grade.mul.map((v, i) => v * (1 - 0.18 * o - 0.08 * w.rain) * (1 - w.snow * [0.17, 0.12, 0.0][i])) as RGB,
      sat: l.grade.sat * (1 - 0.35 * o) + 0.3 * w.snow, knee: (l.grade.knee ?? 0) + 0.7 * w.snow,
    },
    disc: l.disc * (1 - o),
  };
}
