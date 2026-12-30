/** GLSL pieces shared by the shaders. All materials are GLSL 3 RawShaderMaterials that write two targets:
 *  location 0: the colour, already in sRGB (the post pass draws the outlines over it and shows it as is),
 *  location 1: the view-space normal in xy, the outline weight in z, and in w 1 for solid surfaces.
 */

export const HEADER = /* glsl */ `
precision highp float;
precision highp int;

// fragment shader's samplers lowp unless told otherwise, and ANGLE on Vulkan (the RunPod 4090, the Colab G4) honours
// it: the outline pass then read the depth texture at about 10 bits, 1/depth stepped every half cell of ground, and
// its silhouette test drew a line at every step (the CPU renderer ignores the qualifier, so it never showed here)
precision highp sampler2D;
// GLSL ES 3.00 spec leaves smoothstep(edge0, edge1, x) undefined when edge0 >= edge1; use rstep(hi, lo, x) instead.
float rstep(float hi, float lo, float x) { return 1.0 - smoothstep(lo, max(hi, lo + 1e-7), x); }
`;

export const NOISE = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
// detail with this period (cells) fades out as it nears the pixel size, so it does not shimmer in motion
float keep(vec2 p, float period) { return 1.0 - smoothstep(0.25, 0.5, length(fwidth(p)) / period); }
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(17.1, 3.7); a *= 0.5; }
  return s / 0.9375;
}
// Worley: distance to the nearest jittered point (x), that point's offset (yz) and its id (w)
vec4 worley(vec2 p, float jitter) {
  vec2 i = floor(p), f = fract(p);
  float best = 8.0; vec2 off = vec2(0); float id = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(x, y), o = g + 0.5 + (hash22(i + g) - 0.5) * jitter - f;
    float d = dot(o, o);
    if (d < best) { best = d; off = o; id = hash12(i + g + 0.37); }
  }
  return vec4(sqrt(best), off, id);
}

// the engine can place a 3D tree on the very crown the terrain paints. Cells by their integer index; values k / 2^24
uvec2 pcg2d(uvec2 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v = v ^ (v >> 16u);
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v = v ^ (v >> 16u);
  return v;
}
vec2 ihash22(ivec2 c) { return vec2(pcg2d(uvec2(c)) >> 8u) / 16777216.0; }
float ihash12(ivec2 c) { uvec2 h = pcg2d(uvec2(c) + uvec2(40503u, 31153u)); return float((h.x ^ h.y) >> 8u) / 16777216.0; }
float ivnoise(vec2 p) {
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(ihash12(i), ihash12(i + ivec2(1, 0)), u.x), mix(ihash12(i + ivec2(0, 1)), ihash12(i + ivec2(1, 1)), u.x), u.y);
}
// Worley as above on the integer hashes: the feature point of cell c at c + 0.5 + (ihash22(c) - 0.5) * jitter
vec4 iworley(vec2 p, float jitter) {
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p);
  float best = 8.0; vec2 off = vec2(0); float id = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 g = ivec2(x, y);
    vec2 o = vec2(g) + 0.5 + (ihash22(i + g) - 0.5) * jitter - f;
    float d = dot(o, o);
    if (d < best) { best = d; off = o; id = ihash12(i + g); }
  }
  return vec4(sqrt(best), off, id);
}
`;

export const COLOR = /* glsl */ `
vec3 toSRGB(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(max(c, vec3(1e-7)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
vec3 toLinear(vec3 c) {
  return mix(c / 12.92, pow(max((c + 0.055) / 1.055, vec3(1e-7)), vec3(2.4)), step(0.04045, c));
}
float cel(float x, float t, float s) { return smoothstep(t - s, t + s, x); }
`;

/** Aerial perspective: distant things fade into the haze, high things less (anime backgrounds do this strongly).
 *  The haze also thins with height along the ray (hazeLift cells), so a view from high up looks down through
 *  clear air instead of drowning in the haze of the ground below. */
export const HAZE = /* glsl */ `
uniform vec3 hazeColor, skyHorizon;
uniform float hazePerCell, hazeFalloff, hazeLift;

// sunWardDir is towards the sun's disc, sunWardAmt 0 by day (engine.ts setTime)
uniform vec3 sunWardDir, sunWardColor;
uniform float sunWardAmt;

// hundreds of view distances off and need the anime's haze, so this one goes by the view, and it fades out above
// viewHazeFade[0] cells of view distance and is gone at [1] (the world views keep their approved look)
// The haze keeps some of what lies under it: its colour is scaled by the square root of the land's own brightness
// (viewHazeKeep.x + viewHazeKeep.y * sqrt(luminance)), so far snow stays a pale blue-white and a shaded face a deeper
// blue, as the anime paints far mountains, instead of one flat blue cut-out

// camera, full from viewHazeNear.y (a town and its fields are 0.01 to 0.1 cells across; the anime keeps a whole town

uniform vec3 viewHazeColor;
uniform float viewDist, viewHazeMax, viewHazeReach;
uniform vec2 viewHazeFade, viewHazeKeep, viewHazeNear;
vec3 applyHaze(vec3 c, vec3 world, vec3 cam) {
  float d = length(world - cam);
  float kv = viewHazeMax * (1.0 - exp(-max(d - viewDist, 0.0) / (viewHazeReach * viewDist)))
           * (1.0 - smoothstep(viewHazeFade.x, viewHazeFade.y, viewDist)) * smoothstep(viewHazeNear.x, viewHazeNear.y, d);
  float yv = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(c, viewHazeColor * (viewHazeKeep.x + viewHazeKeep.y * sqrt(max(yv, 0.0))), kv);
  float h = max(world.y, 0.0);
  float rise = max(cam.y - world.y, 0.0);
  float ray = rise > 1e-3 ? (1.0 - exp(-rise / hazeLift)) * hazeLift / rise : 1.0;
  float k = 1.0 - exp(-d * hazePerCell * exp(-h * hazeFalloff) * ray);
  if (sunWardAmt > 0.0) {
    float fw = pow(max(dot(normalize(world - cam), sunWardDir), 0.0), 5.0) * sunWardAmt;
    c += sunWardColor * fw * 0.22 * (1.0 - exp(-d * 0.6));
    c = mix(c, mix(hazeColor, sunWardColor, min(fw, 1.0)), k);
  } else c = mix(c, hazeColor, k);
  float level = 1.0 - smoothstep(0.03, 0.2, rise / max(d, 1e-3));    // only rays that run nearly level
  return mix(c, skyHorizon, smoothstep(60.0, 180.0, d) * level);   // meet the sky at the horizon
}
`;

export const GRADE = /* glsl */ `
uniform vec3 gradeTint;
uniform float gradeSat, gradeVal;
vec3 nearGrade(vec3 c, float t) {
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return mix(c, mix(vec3(y), c, gradeSat) * gradeVal * gradeTint, t);
}
// how close for the grade, from cells per renderer pixel (the same steps as terrain.ts near1)
float nearOf(float cpp) { return smoothstep(120.0, 400.0, 0.03 / max(cpp, 1e-9)); }
`;

export const OUT = /* glsl */ `
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outInfo;
void writeOut(vec3 linearColor, vec3 viewNormal, float lineWeight) {
  outColor = vec4(toSRGB(linearColor), 1.0);
  outInfo = vec4(normalize(viewNormal).xy * 0.5 + 0.5, lineWeight, 1.0);
}
`;
