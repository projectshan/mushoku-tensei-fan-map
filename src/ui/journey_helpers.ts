/**
 * Pure data types, polyline/teleport interpolation, smooth moving-camera framing, and preload window
 * helpers for the interactive Rudeus Journey Tracker (Season 1 -> Season 3 Cour 1, Ep. 14 "Resolve").
 * No DOM or Three.js dependencies so all math is directly unit-tested under `npm test`.
 */

export type JourneyLegKind = 'land' | 'sea' | 'teleport';
export type JourneyConf = 'CANON' | 'CALCULATED' | 'ESTIMATED';
export type TeleportStyle = 'disaster' | 'circle' | 'sky' | 'demon';
export type JourneyPoint = [number, number] | [number, number, number];

export interface JourneyLegData {
  kind: JourneyLegKind;
  conf: JourneyConf;
  style?: TeleportStyle;
  points: JourneyPoint[];
  arcH?: number;
  fromLift?: number;
  toLift?: number;
}

export interface JourneyStopView {
  dist: number;
  pitch: number;
  heading: number;
  lift?: number;
}

export interface JourneyStopData {
  index: number;
  id: string;
  placeId: string | null;
  season: 1 | 2 | 3;
  ep: string;
  age: string;
  year: number;
  eraYear: number;
  title: string;
  region: string;
  mode: string;
  companions: string;
  summary: string;
  at: [number, number];
  y?: number;
  lift?: number;
  view: JourneyStopView;
  legs: JourneyLegData[];
  legKm: number;
  totalKm: number;
  teleports: number;
}

export interface JourneySeasonData {
  id: 1 | 2 | 3;
  label: string;
  short: string;
  color: string;
  start: number;
  end: number;
  sub: string;
}

export interface JourneyData {
  version: number;
  scope: string;
  title: string;
  subtitle: string;
  kmPerCell: number;
  seaLevel?: number;
  seasons: JourneySeasonData[];
  stops: JourneyStopData[];
}

export interface HeadSample {
  x: number;
  y: number;          // map south coordinate (world z)
  groundY?: number;   // baked exact Level-0 terrain height (world y) when present
  lift: number;       // extra height above ground (teleport arc or Chaos Breaker sky height)
  season: 1 | 2 | 3;
  stopIndex: number;  // active milestone index (floor when moving, exact at stop)
  nextIndex: number;
  u: number;          // 0..1 within stopIndex -> nextIndex
  kind: JourneyLegKind | 'stop';
  teleportStyle?: TeleportStyle;
  km: number;
  teleports: number;
}

export interface CameraTarget {
  target: [number, number];
  dist: number;
  pitch: number;
  heading: number;
  lift: number;
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const smooth = (x: number) => {
  const t = clamp(x, 0, 1);
  return t * t * t * (t * (6 * t - 15) + 10);
};

export function polylineLength(pts: JourneyPoint[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return s;
}

/** Sample point (and optional baked elevation) at fraction f (0..1) along a polyline. */
export function samplePolyline(pts: JourneyPoint[], f: number): JourneyPoint {
  if (!pts.length) return [0, 0];
  const copyPt = (p: JourneyPoint): JourneyPoint => (p.length >= 3 ? [p[0], p[1], p[2]!] : [p[0], p[1]]);
  if (pts.length === 1 || f <= 0) return copyPt(pts[0]);
  if (f >= 1) return copyPt(pts[pts.length - 1]);
  const total = polylineLength(pts);
  if (total <= 1e-12) return copyPt(pts[0]);
  const want = f * total;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (acc + seg >= want && seg > 1e-12) {
      const t = clamp((want - acc) / seg, 0, 1);
      const x = a[0] + (b[0] - a[0]) * t;
      const z = a[1] + (b[1] - a[1]) * t;
      if (a.length >= 3 && b.length >= 3) return [x, z, a[2]! + (b[2]! - a[2]!) * t];
      return [x, z];
    }
    acc += seg;
  }
  return copyPt(pts[pts.length - 1]);
}

/** Weight each sub-leg of a stop transition so teleports get dramatic arcs and short approaches remain visible. */
export function legWeights(legs: JourneyLegData[]): number[] {
  if (!legs.length) return [];
  const raw = legs.map(lg => {
    if (lg.kind === 'teleport') {
      const d = polylineLength(lg.points);
      return d > 1 ? 0.95 : 0.55;
    }
    const d = polylineLength(lg.points);
    return Math.max(0.16, Math.sqrt(Math.max(d, 0.002)));
  });
  const sum = raw.reduce((a, b) => a + b, 0) || 1;
  return raw.map(w => w / sum);
}

/** Parabolic height offset above ground at fraction t (0..1) of a teleport arc. */
export function teleportLiftAt(lg: JourneyLegData, t: number): number {
  const f = clamp(t, 0, 1);
  const base = (lg.fromLift ?? 0) + ((lg.toLift ?? 0) - (lg.fromLift ?? 0)) * f;
  const arc = (lg.arcH ?? 0.5) * 4 * f * (1 - f);
  return base + arc;
}

/** Compute exact traveler position, lift, leg kind, and interpolated odometer at continuous progress [0..N-1]. */
export function sampleJourneyHead(data: JourneyData, progress: number): HeadSample {
  const stops = data.stops;
  const maxIdx = Math.max(0, stops.length - 1);
  const p = clamp(progress, 0, maxIdx);
  const idx = Math.min(maxIdx, Math.floor(p));
  const cur = stops[idx];
  const u = p - idx;

  if (idx >= maxIdx || u <= 1e-6) {
    return {
      x: cur.at[0],
      y: cur.at[1],
      groundY: cur.y !== undefined ? cur.y - (cur.lift ?? 0) : undefined,
      lift: cur.lift ?? 0,
      season: cur.season,
      stopIndex: idx,
      nextIndex: idx,
      u: 0,
      kind: 'stop',
      km: cur.totalKm,
      teleports: cur.teleports,
    };
  }

  const next = stops[idx + 1];
  const legs = next.legs;
  if (!legs.length) {
    const e = smooth(u);
    const gA = cur.y !== undefined ? cur.y - (cur.lift ?? 0) : undefined;
    const gB = next.y !== undefined ? next.y - (next.lift ?? 0) : undefined;
    return {
      x: cur.at[0] + (next.at[0] - cur.at[0]) * e,
      y: cur.at[1] + (next.at[1] - cur.at[1]) * e,
      groundY: gA !== undefined && gB !== undefined ? gA + (gB - gA) * e : undefined,
      lift: (cur.lift ?? 0) + ((next.lift ?? 0) - (cur.lift ?? 0)) * e,
      season: next.season,
      stopIndex: idx,
      nextIndex: idx + 1,
      u,
      kind: 'land',
      km: Math.round(cur.totalKm + (next.totalKm - cur.totalKm) * e),
      teleports: next.teleports,
    };
  }

  const weights = legWeights(legs);
  let accW = 0;
  let kmAcc = cur.totalKm;
  let tpAcc = cur.teleports;

  for (let i = 0; i < legs.length; i++) {
    const lg = legs[i];
    const w = weights[i];
    const legKm = lg.kind === 'teleport' ? 0 : polylineLength(lg.points) * data.kmPerCell;
    const isLast = i === legs.length - 1;
    if (u <= accW + w || isLast) {
      const lt = w > 1e-9 ? clamp((u - accW) / w, 0, 1) : 1;
      const pt = samplePolyline(lg.points, lt);
      const lift = lg.kind === 'teleport' ? teleportLiftAt(lg, lt) : 0;
      const tpNow = lg.kind === 'teleport' && lt > 0.05 ? tpAcc + 1 : tpAcc;
      return {
        x: pt[0],
        y: pt[1],
        groundY: pt.length >= 3 ? pt[2] : undefined,
        lift,
        season: next.season,
        stopIndex: idx,
        nextIndex: idx + 1,
        u,
        kind: lg.kind,
        teleportStyle: lg.style,
        km: Math.round(kmAcc + legKm * lt),
        teleports: tpNow,
      };
    }
    accW += w;
    kmAcc += legKm;
    if (lg.kind === 'teleport') tpAcc += 1;
  }

  return {
    x: next.at[0],
    y: next.at[1],
    groundY: next.y !== undefined ? next.y - (next.lift ?? 0) : undefined,
    lift: next.lift ?? 0,
    season: next.season,
    stopIndex: idx + 1,
    nextIndex: idx + 1,
    u: 0,
    kind: 'stop',
    km: next.totalKm,
    teleports: next.teleports,
  };
}

/** Suggested glide duration (ms) for moving from stop[i] to stop[i+1] at 1x speed. */
export function transitionDurationMs(data: JourneyData, fromIndex: number): number {
  const next = data.stops[fromIndex + 1];
  if (!next || !next.legs.length) return 3200;
  let totalSpan = 0;
  let tpCount = 0;
  for (const lg of next.legs) {
    const d = polylineLength(lg.points);
    if (lg.kind === 'teleport') {
      tpCount++;
      totalSpan += Math.min(8, d * 0.35);
    } else {
      totalSpan += d;
    }
  }
  const base = 3600 + Math.sqrt(Math.max(0.05, totalSpan)) * 1250 + tpCount * 950;
  return Math.round(clamp(base, 3600, 8200));
}

/** Smooth shortest-arc degree interpolation. */
export function lerpHeading(a: number, b: number, t: number): number {
  let d = b - a;
  d -= 360 * Math.round(d / 360);
  return ((a + d * t) % 360 + 360) % 360;
}

/**
 * Compute smooth cinematic camera view following Rudeus along the route.
 * Pulls up cleanly between distant places (and higher over long teleport arcs so both endpoints & the
 * sky arc frame cleanly) then glides smoothly down into the arrival town.
 */
export function journeyCameraAt(
  data: JourneyData,
  progress: number,
  homeDist: number,
  orbitOffsetDeg = 0,
): CameraTarget {
  const head = sampleJourneyHead(data, progress);
  const cur = data.stops[head.stopIndex];
  if (head.kind === 'stop' || head.stopIndex === head.nextIndex) {
    return {
      target: [cur.at[0], cur.at[1]],
      dist: clamp(cur.view.dist, 0.015, homeDist),
      pitch: cur.view.pitch,
      heading: ((cur.view.heading + orbitOffsetDeg) % 360 + 360) % 360,
      lift: cur.view.lift ?? cur.lift ?? 0,
    };
  }

  const next = data.stops[head.nextIndex];
  const u = head.u;
  const e = smooth(u);
  const bell = Math.sin(Math.PI * u);

  // Determine transition scale (max span across this step's legs) for smooth cruise altitude
  let maxLegSpan = Math.hypot(next.at[0] - cur.at[0], next.at[1] - cur.at[1]);
  let hasGlobalTeleport = false;
  for (const lg of next.legs) {
    const d = polylineLength(lg.points);
    if (d > maxLegSpan) maxLegSpan = d;
    if (lg.kind === 'teleport' && d > 4) hasGlobalTeleport = true;
  }

  const distA = clamp(cur.view.dist, 0.018, homeDist);
  const distB = clamp(next.view.dist, 0.018, homeDist);
  const wantCruise = hasGlobalTeleport
    ? clamp(maxLegSpan * 0.52, 6.5, Math.min(homeDist * 0.85, 22))
    : clamp(maxLegSpan * 0.48, Math.max(distA, distB) * 1.45, Math.min(homeDist * 0.72, 14));

  const logBase = Math.log(distA) + (Math.log(distB) - Math.log(distA)) * e;
  const logBump = Math.max(0, Math.log(wantCruise) - Math.max(Math.log(distA), Math.log(distB)));
  const dist = clamp(Math.exp(logBase + logBump * Math.pow(bell, 0.78)), 0.018, homeDist);

  // Smooth pitch lift at cruise height so the trail reads like an animated atlas
  const pitchBase = cur.view.pitch + (next.view.pitch - cur.view.pitch) * e;
  const pitchBoost = hasGlobalTeleport ? 26 : clamp(Math.log10(1 + maxLegSpan * 4) * 16, 4, 24);
  const pitch = clamp(pitchBase + pitchBoost * bell, 10, 72);

  const heading = lerpHeading(cur.view.heading, next.view.heading, e);
  const liftA = cur.view.lift ?? cur.lift ?? 0;
  const liftB = next.view.lift ?? next.lift ?? 0;
  // Blend lift smoothly along sky ascents (Chaos Breaker) and gently lift camera target on teleport arcs
  const lift = head.kind === 'teleport'
    ? Math.max(liftA + (liftB - liftA) * e, Math.min(head.lift * 0.35, 1.2))
    : liftA + (liftB - liftA) * e;

  return {
    target: [head.x, head.y],
    dist,
    pitch,
    heading,
    lift,
  };
}

/** Pick the ordered list of unique stop indices to preload ahead of `startIndex` for smooth playback. */
export function preloadWindowIndices(data: JourneyData, startIndex: number, maxStops: number, endIndex?: number): number[] {
  const n = data.stops.length;
  const start = clamp(Math.floor(startIndex), 0, Math.max(0, n - 1));
  const end = clamp(endIndex ?? n - 1, start, Math.max(0, n - 1));
  const out: number[] = [];
  const seenPlace = new Set<string>();
  for (let i = start; i <= end && out.length < maxStops; i++) {
    const key = data.stops[i].placeId ?? data.stops[i].id;
    if (seenPlace.has(key)) continue;
    seenPlace.add(key);
    out.push(i);
  }
  return out;
}

export function formatKm(km: number): string {
  return `${Math.max(0, Math.round(km)).toLocaleString('en-US')} km`;
}
