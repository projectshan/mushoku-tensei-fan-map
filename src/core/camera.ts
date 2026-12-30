/**
 * The airship camera (ARCHITECTURE section 4, camera rig): a target on the map, a distance, a heading (the way the
 * camera faces, clockwise from north), a pitch (degrees below the horizon) and a roll (banking). Shots are key
 * views at times; between them the target follows a smooth curve, the distance eases in log space (zooms feel
 * even), and the whole shot eases in and out so the flight starts and stops gently.
 */
import * as THREE from 'three';
import type { Weather } from './weather.ts';

export interface View {
  target: [number, number];   // cells: x east, y south
  dist: number;               // cells
  heading: number;            // degrees, 0 = north, 90 = east
  pitch: number;              // degrees below the horizon
  roll?: number;              // degrees, positive banks to the right
  fov?: number;               // vertical, degrees
  time?: number;
  weather?: Weather;
  lift?: number;

  // the line shown (1) or not (0); between keys they run straight in the shot's eased time, so `drawn` never runs back
  drawn?: number;
  fog?: number;
  line?: number;
}
export interface Key extends View { t: number }
/** `ease`: how much the flight starts and stops gently, 0 (a steady glide cut from a longer flight) to 1 (default). */
export interface Shot { id: string; seconds: number; fps: number; ease?: number; keys: Key[] }

export const DEFAULT_FOV = 40;

/** Smoothstep-like easing with zero speed at both ends (quintic). */
export function ease(x: number): number {
  x = Math.min(1, Math.max(0, x));
  return x * x * x * (x * (6 * x - 15) + 10);
}

/** Catmull-Rom through p1..p2 (p0, p3 the neighbours), u in 0..1. */
function cr(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const u2 = u * u, u3 = u2 * u;
  return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
}

/** Headings unwrapped so a turn takes the short way round. */
function unwrap(keys: Key[]): number[] {
  const out = [keys[0].heading];
  for (let i = 1; i < keys.length; i++) {
    let d = keys[i].heading - keys[i - 1].heading;
    d -= 360 * Math.round(d / 360);
    out.push(out[i - 1] + d);
  }
  return out;
}

/** The view at time t (seconds) of a shot. */
export function sampleShot(shot: Shot, t: number): View {
  const k = shot.keys;
  if (k.length === 1) return { ...k[0] };
  const t0 = k[0].t, t1 = k[k.length - 1].t;
  const x = Math.min(1, Math.max(0, (t - t0) / (t1 - t0))), a = shot.ease ?? 1;
  const tt = t0 + (x + (ease(x) - x) * a) * (t1 - t0);
  let i = 0;
  while (i < k.length - 2 && tt > k[i + 1].t) i++;
  const u = (tt - k[i].t) / (k[i + 1].t - k[i].t);
  const head = unwrap(k), n = k.length;
  // beyond the first and last keys the curve carries on straight (mirrored keys), so a steady glide stays steady
  const f = (g: (q: Key, j: number) => number) => {
    const val = (j: number): number => j < 0 ? 2 * val(0) - val(1) : j >= n ? 2 * val(n - 1) - val(n - 2) : g(k[j], j);
    return cr(val(i - 1), val(i), val(i + 1), val(i + 2), u);
  };
  const hAt = (j: number) => head[j];
  return {
    target: [f(q => q.target[0]), f(q => q.target[1])],
    dist: Math.exp(f(q => Math.log(q.dist))),
    heading: f((_, j) => hAt(j)),
    pitch: f(q => q.pitch),
    roll: f(q => q.roll ?? 0),
    fov: f(q => q.fov ?? DEFAULT_FOV),
    ...(k.some(q => q.lift) ? { lift: Math.max(0, f(q => q.lift ?? 0)) } : {}),

    ...(['drawn', 'fog', 'line'] as const).reduce((o, name) => k.some(q => q[name] !== undefined)
      ? { ...o, [name]: linear(k, i, u, name) } : o, {} as Partial<View>),
    // the hour, where the keys give one (a key without one holds the nearest earlier hour, or the first given)
    ...(k.some(q => q.time !== undefined) ? { time: f((_, j) => timeAt(k, j)) } : {}),
    // the weather, where the keys give it: each part blended between the keys (a key without one holds the last)
    ...(k.some(q => q.weather) ? { weather: Object.fromEntries((['overcast', 'rain', 'snow', 'mist'] as const).map(p =>
      [p, Math.min(1, Math.max(0, f((_, j) => weatherAt(k, j)[p] ?? 0)))])) as Weather } : {}),
  };
}

/** A journey value between keys i and i+1 at u, straight; a key without one holds the last given (or the first). */
function linear(k: Key[], i: number, u: number, name: 'drawn' | 'fog' | 'line'): number {
  const at = (j: number) => { for (let q = j; q >= 0; q--) if (k[q][name] !== undefined) return k[q][name]!; return k.find(q => q[name] !== undefined)![name]!; };
  return at(i) + (at(i + 1) - at(i)) * u;
}

/** A key's weather; a key without one keeps the last one before it (or the first one given). */
function weatherAt(k: Key[], j: number): Weather {
  for (let i = j; i >= 0; i--) if (k[i].weather) return k[i].weather!;
  return k.find(q => q.weather)!.weather!;
}

/** A key's hour; a key without one takes the last hour before it (or the first one given). */
function timeAt(k: Key[], j: number): number {
  for (let i = j; i >= 0; i--) if (k[i].time !== undefined) return k[i].time!;
  return k.find(q => q.time !== undefined)!.time!;
}

/** Where the camera is for a view, in world axes: x east, y up, z south (so north is -z). */
export function cameraPosition(v: View, groundY: number): [number, number, number] {
  const h = (v.heading * Math.PI) / 180, p = (v.pitch * Math.PI) / 180;
  return [v.target[0] - Math.sin(h) * Math.cos(p) * v.dist, groundY + Math.sin(p) * v.dist, v.target[1] + Math.cos(h) * Math.cos(p) * v.dist];
}

/** Place a three.js camera for a view. */
export function applyView(cam: THREE.PerspectiveCamera, v: View, groundY: number): void {
  const target = new THREE.Vector3(v.target[0], groundY, v.target[1]);
  cam.position.set(...cameraPosition(v, groundY));
  cam.up.set(0, 1, 0);
  cam.lookAt(target);
  if (v.roll) cam.rotateZ(-THREE.MathUtils.degToRad(v.roll));
  cam.fov = v.fov ?? DEFAULT_FOV;
  // close to the ground (a drone over a town) the near plane must stay under the camera's height over it
  const above = Math.sin((v.pitch * Math.PI) / 180) * v.dist;
  cam.near = Math.max(Math.min(0.005, Math.max(above * 0.4, 0.0002)), v.dist * 0.004);
  cam.far = 400;
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
}
