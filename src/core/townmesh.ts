/** Material ids, read by the town shader (towns.ts) and coloured in style.ts `towns`. */
export const MAT = {
  plaster: 0, timber: 1, stone: 2, roof: 3, slate: 4, shingle: 5, rock: 6, grass: 7, leaf: 8, trunk: 9,
  cobble: 10, earth: 11, dark: 12, cloth: 13, wood: 14, straw: 15,

  crag: 16, adobe: 17, black: 18, gold: 19,

  painted: 20,

  bark: 21,

  // stone, the guild headquarters' silver roofs
  water: 22, marble: 23, silver: 24,

  brick: 25, bluestone: 26,

  bone: 27,

  snowroof: 28, dojowall: 29,

  sandstone: 30,

  // drifted sand
  desertrock: 31, sand: 32,

  shell: 33,

  reef: 34, abyss: 35, foam: 36, reefrock: 37,

  mudwall: 38,

  thatch: 39,

  logs: 40,

  medina: 41,

  teal: 42,

  // timbers are built, not painted; leaded windows of small diamond panes; climbing roses and flower beds in bloom;

  cottage: 43, leaded: 44, roses: 45, verdigris: 46,

  foliage: 47,

  // @03:25, @02:40): the island's dark slate-teal rock; its crystal (the teal plates round its rim, the pale lavender
  // spikes and pods under it, by variant); the castle's white stone; its slate-blue roofs; the magic circle where
  // visitors arrive (dark blue flagstones, the pattern glowing cyan); the lawn on top
  skyrock: 48, crystal: 49, castlewhite: 50, skyroof: 51, magiccircle: 52, skylawn: 53,

  roaroof: 54,

  plank: 55, plankroof: 56,

  jade: 57,

  // laid in courses like stone
  creamstone: 58,
  sandrock: 59,
} as const;

/** How many materials the town shader colours (towns.ts townLit). */
export const MAT_COUNT = 60;

type V3 = [number, number, number];
type V2 = [number, number];

/** What a face belongs to: material, variant (0..1), the building's size (cells) and its base height (cells). */
export interface Part { mat: number; v: number; size: number; base: number }

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

export class MeshBuilder {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  meta: number[] = [];   // mat, variant, size, base
  tris = 0;

  /** A triangle facing `out` (its winding is fixed to face that way); flat normal unless normals are given. */
  tri(a: V3, b: V3, c: V3, ua: V2, ub: V2, uc: V2, p: Part, out?: V3, ns?: [V3, V3, V3]) {
    let n = norm(cross(sub(b, a), sub(c, a)));
    if (out && dot(n, out) < 0) { [b, c] = [c, b]; [ub, uc] = [uc, ub]; if (ns) ns = [ns[0], ns[2], ns[1]]; n = [-n[0], -n[1], -n[2]]; }
    const vs = [a, b, c], us = [ua, ub, uc];
    for (let i = 0; i < 3; i++) {
      this.pos.push(vs[i][0], vs[i][1], vs[i][2]);
      const nn = ns ? ns[i] : n;
      this.nrm.push(nn[0], nn[1], nn[2]);
      this.uv.push(us[i][0], us[i][1]);
      this.meta.push(p.mat, p.v, p.size, p.base);
    }
    this.tris++;
  }

  /** A quad a b c d (in order round its edge) facing `out`. */
  quad(a: V3, b: V3, c: V3, d: V3, ua: V2, ub: V2, uc: V2, ud: V2, p: Part, out?: V3) {
    this.tri(a, b, c, ua, ub, uc, p, out);
    this.tri(a, c, d, ua, uc, ud, p, out);
  }
}

/** A point (x, z) of a footprint turned by `rot` radians (from east towards south: clockwise seen from above) and
 *  moved to (cx, cz). */
export function place(cx: number, cz: number, rot: number, x: number, z: number): V2 {
  const c = Math.cos(rot), s = Math.sin(rot);
  return [cx + x * c - z * s, cz + x * s + z * c];
}

/** Walls of a box footprint w (along local x) by d (along local z), from y0 up h; optional flat top. */
export function box(b: MeshBuilder, cx: number, cz: number, w: number, d: number, y0: number, h: number, rot: number,
  p: Part, top: Part | null = null) {
  const cs: V2[] = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([x, z]) => place(cx, cz, rot, x, z));
  const len = [w, d, w, d];
  for (let i = 0; i < 4; i++) {   // each face's pattern starts at its own corner, so timbering meets the corners
    const a = cs[i], c = cs[(i + 1) % 4];
    const mid: V2 = [(a[0] + c[0]) / 2 - cx, (a[1] + c[1]) / 2 - cz];
    const out: V3 = [mid[0], 0, mid[1]];
    b.quad([a[0], y0, a[1]], [c[0], y0, c[1]], [c[0], y0 + h, c[1]], [a[0], y0 + h, a[1]],
      [0, 0], [len[i], 0], [len[i], h], [0, h], p, out);
  }
  if (top) {
    const t = cs.map(([x, z]): V3 => [x, y0 + h, z]);
    b.quad(t[0], t[1], t[2], t[3], [cs[0][0], cs[0][1]], [cs[1][0], cs[1][1]], [cs[2][0], cs[2][1]], [cs[3][0], cs[3][1]], top, [0, 1, 0]);
  }
}

/** A gable roof over a w x d footprint: the ridge runs along local x at yTop, the eaves at yEave, overhanging by oh;
 *  the two triangular gable ends take the wall's part (`gable`), with wall pattern coordinates (u along, v up from
 *  `vBase`). Roof pattern coordinates: u along the ridge, v down the slope from the ridge. */
export function gableRoof(b: MeshBuilder, cx: number, cz: number, w: number, d: number, yEave: number, yTop: number,
  rot: number, roof: Part, gable: Part | null, oh = 0.00008, vBase = 0) {
  const hw = w / 2 + oh * 0.6, hd = d / 2 + oh;
  const slope = (yTop - yEave) / (d / 2);
  const yLow = yEave - oh * slope;
  const P = (x: number, z: number, y: number): V3 => { const q = place(cx, cz, rot, x, z); return [q[0], y, q[1]]; };
  const sl = Math.hypot(hd, yTop - yLow);
  for (const side of [-1, 1]) {
    const n = place(0, 0, rot, 0, side);   // the way this slope faces, seen from above
    b.quad(P(-hw, 0, yTop), P(hw, 0, yTop), P(hw, side * hd, yLow), P(-hw, side * hd, yLow),
      [0, 0], [2 * hw, 0], [2 * hw, sl], [0, sl], roof, [n[0], 1, n[1]]);
  }
  if (gable) {
    for (const end of [-1, 1]) {
      const n = place(0, 0, rot, end, 0);
      const x = end * w / 2;
      b.tri(P(x, -d / 2, yEave), P(x, d / 2, yEave), P(x, 0, yTop), [0, yEave - vBase], [d, yEave - vBase], [d / 2, yTop - vBase], gable, [n[0], 0, n[1]]);
    }
  }
}

/** A hip roof: like a gable roof but its ends slope too (the ridge is shorter by d on each end). */
export function hipRoof(b: MeshBuilder, cx: number, cz: number, w: number, d: number, yEave: number, yTop: number,
  rot: number, roof: Part, oh = 0.00008) {
  const hw = w / 2 + oh, hd = d / 2 + oh, ridge = Math.max(0, hw - hd);
  const slope = (yTop - yEave) / (d / 2);
  const yLow = yEave - oh * slope;
  const P = (x: number, z: number, y: number): V3 => { const q = place(cx, cz, rot, x, z); return [q[0], y, q[1]]; };
  const sl = Math.hypot(hd, yTop - yLow);
  for (const side of [-1, 1]) {
    const n = place(0, 0, rot, 0, side);
    b.quad(P(-ridge, 0, yTop), P(ridge, 0, yTop), P(hw, side * hd, yLow), P(-hw, side * hd, yLow),
      [hw - ridge, 0], [hw + ridge, 0], [2 * hw, sl], [0, sl], roof, [n[0], 1, n[1]]);
  }
  for (const end of [-1, 1]) {
    const n = place(0, 0, rot, end, 0);
    b.tri(P(end * ridge, 0, yTop), P(end * hw, -hd, yLow), P(end * hw, hd, yLow), [hd, 0], [0, sl], [2 * hd, sl], roof, [n[0], 1, n[1]]);
  }
}

/** A pyramid roof (square towers): apex at yTop over a w x d base at y0. */
export function pyramid(b: MeshBuilder, cx: number, cz: number, w: number, d: number, y0: number, yTop: number, rot: number, p: Part, oh = 0.00006) {
  const hw = w / 2 + oh, hd = d / 2 + oh;
  const cs: V2[] = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([x, z]) => place(cx, cz, rot, x, z));
  const apex: V3 = [cx, yTop, cz];
  const yl = y0 - oh * (yTop - y0) / Math.min(hw, hd);
  for (let i = 0; i < 4; i++) {
    const a = cs[i], c = cs[(i + 1) % 4];
    const out: V3 = [(a[0] + c[0]) / 2 - cx, 1, (a[1] + c[1]) / 2 - cz];
    const e = Math.hypot(a[0] - c[0], a[1] - c[1]), sl = Math.hypot(yTop - yl, e / 2);
    b.tri([a[0], yl, a[1]], [c[0], yl, c[1]], apex, [0, sl], [e, sl], [e / 2, 0], p, out);
  }
}

/** A round (many-sided) tower wall from y0 up h, radius r; smooth normals so the cel light rounds it. */
export function cylinder(b: MeshBuilder, cx: number, cz: number, r: number, y0: number, h: number, p: Part, sides = 12) {
  const per = 2 * Math.PI * r;
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * 2 * Math.PI, a1 = ((i + 1) / sides) * 2 * Math.PI;
    const p0: V3 = [cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r], p1: V3 = [cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * r];
    const n0: V3 = [Math.cos(a0), 0, Math.sin(a0)], n1: V3 = [Math.cos(a1), 0, Math.sin(a1)];
    const u0 = (i / sides) * per, u1 = ((i + 1) / sides) * per;
    const q0: V3 = [p0[0], y0 + h, p0[2]], q1: V3 = [p1[0], y0 + h, p1[2]];
    b.tri(p0, p1, q1, [u0, 0], [u1, 0], [u1, h], p, n0, [n0, n1, n1]);
    b.tri(p0, q1, q0, [u0, 0], [u1, h], [u0, h], p, n0, [n0, n1, n0]);
  }
}

/** A cone roof (round towers) from radius r at y0 to a point at yTop, with a small overhang. */
export function cone(b: MeshBuilder, cx: number, cz: number, r: number, y0: number, yTop: number, p: Part, sides = 12, oh = 0.00006) {
  const R = r + oh, yl = y0 - oh * (yTop - y0) / r, sl = Math.hypot(R, yTop - yl);
  const k = R / (yTop - yl);
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * 2 * Math.PI, a1 = ((i + 1) / sides) * 2 * Math.PI, am = (a0 + a1) / 2;
    const n0 = norm([Math.cos(a0), k, Math.sin(a0)]), n1 = norm([Math.cos(a1), k, Math.sin(a1)]), nm = norm([Math.cos(am), k, Math.sin(am)]);
    b.tri([cx + Math.cos(a0) * R, yl, cz + Math.sin(a0) * R], [cx + Math.cos(a1) * R, yl, cz + Math.sin(a1) * R], [cx, yTop, cz],
      [a0 * R, sl], [a1 * R, sl], [am * R, 0], p, nm, [n0, n1, nm]);
  }
}

/** A polygon (cells, around its own centre) extruded from y0 up h, the top `taper` times as wide; with a top. */
export function prism(b: MeshBuilder, cx: number, cz: number, ring: V2[], y0: number, h: number, p: Part, top: Part, taper = 1) {
  const n = ring.length;
  let u = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i], c = ring[(i + 1) % n];
    const e = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const out: V3 = [(a[0] + c[0]) / 2, 0, (a[1] + c[1]) / 2];
    b.quad([cx + a[0], y0, cz + a[1]], [cx + c[0], y0, cz + c[1]], [cx + c[0] * taper, y0 + h, cz + c[1] * taper], [cx + a[0] * taper, y0 + h, cz + a[1] * taper],
      [u, 0], [u + e, 0], [u + e, h], [u, h], p, out);
    u += e;
  }
  for (let i = 1; i < n - 1; i++) {
    const A = ring[0], B = ring[i], C = ring[i + 1];
    b.tri([cx + A[0] * taper, y0 + h, cz + A[1] * taper], [cx + B[0] * taper, y0 + h, cz + B[1] * taper], [cx + C[0] * taper, y0 + h, cz + C[1] * taper],
      [cx + A[0], cz + A[1]], [cx + B[0], cz + B[1]], [cx + C[0], cz + C[1]], top, [0, 1, 0]);
  }
}

/** A shard of rock (the crater's rim): a footprint polygon (cells, around (cx, cz)) rising from y0, its top drawn in
 *  towards `top` (cells, around (cx, cz)) by `taper` and each top corner at its own height (`tops`, absolute), the
 *  top a fan of flat faces up to the peak at `peak`: flat faces everywhere, so the cel light breaks it into facets. */
export function shard(b: MeshBuilder, cx: number, cz: number, ring: V2[], y0: number, tops: number[], peak: number, p: Part,
  taper = 0.7, top: V2 = [0, 0]) {
  const n = ring.length;
  const up = ring.map(([x, z], i): V3 => [cx + top[0] + (x - top[0]) * taper, tops[i], cz + top[1] + (z - top[1]) * taper]);
  let u = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i], c = ring[(i + 1) % n], e = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const out: V3 = [(a[0] + c[0]) / 2, 0, (a[1] + c[1]) / 2];
    const A: V3 = [cx + a[0], y0, cz + a[1]], C: V3 = [cx + c[0], y0, cz + c[1]], D = up[(i + 1) % n], B = up[i];
    b.quad(A, C, D, B, [u, 0], [u + e, 0], [u + e, D[1] - y0], [u, B[1] - y0], p, out);
    u += e;
  }
  const apex: V3 = [cx + top[0], peak, cz + top[1]];
  for (let i = 0; i < n; i++) {
    const a = up[i], c = up[(i + 1) % n];
    b.tri(a, c, apex, [a[0] - cx, a[2] - cz], [c[0] - cx, c[2] - cz], [top[0], top[1]], p, [0, 1, 0]);
  }
}

/** A tube from p0 to p1 (any direction), radius r0 at p0 and r1 at p1, smooth normals round it: a leaning pillar's
 *  piece, a palm's trunk. */
export function tube(b: MeshBuilder, p0: V3, p1: V3, r0: number, r1: number, p: Part, sides = 8) {
  const ax = norm(sub(p1, p0));
  const ref: V3 = Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = norm(cross(ax, ref)), w = cross(ax, u);
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  const at = (c: V3, r: number, a: number): V3 => [c[0] + (u[0] * Math.cos(a) + w[0] * Math.sin(a)) * r, c[1] + (u[1] * Math.cos(a) + w[1] * Math.sin(a)) * r, c[2] + (u[2] * Math.cos(a) + w[2] * Math.sin(a)) * r];
  const nAt = (a: number): V3 => norm([u[0] * Math.cos(a) + w[0] * Math.sin(a), u[1] * Math.cos(a) + w[1] * Math.sin(a), u[2] * Math.cos(a) + w[2] * Math.sin(a)]);
  const per = 2 * Math.PI * Math.max(r0, r1);
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * 2 * Math.PI, a1 = ((i + 1) / sides) * 2 * Math.PI, n0 = nAt(a0), n1 = nAt(a1);
    const A = at(p0, r0, a0), B = at(p0, r0, a1), C = at(p1, r1, a1), D = at(p1, r1, a0);
    const ua = (i / sides) * per, ub = ((i + 1) / sides) * per;
    b.tri(A, B, C, [ua, 0], [ub, 0], [ub, len], p, n0, [n0, n1, n1]);
    b.tri(A, C, D, [ua, 0], [ub, len], [ua, len], p, n0, [n0, n1, n0]);
  }
}

/** A grassy mound (a small hill): rings of a dome, height h, radius r, smooth normals. */
export function mound(b: MeshBuilder, cx: number, cz: number, r: number, y0: number, h: number, p: Part, sides = 18, rings = 5) {
  const pt = (ri: number, si: number): V3 => {
    const t = ri / rings, a = (si / sides) * 2 * Math.PI, rr = r * Math.sin((t * Math.PI) / 2);
    return [cx + Math.cos(a) * rr, y0 + h * Math.cos((t * Math.PI) / 2) ** 1.6, cz + Math.sin(a) * rr];
  };
  const nr = (ri: number, si: number): V3 => {
    const t = ri / rings, a = (si / sides) * 2 * Math.PI, s = Math.sin((t * Math.PI) / 2);
    return norm([Math.cos(a) * s * (h * 1.6 / r), 1, Math.sin(a) * s * (h * 1.6 / r)]);
  };
  for (let ri = 0; ri < rings; ri++) for (let si = 0; si < sides; si++) {
    const a = pt(ri, si), c = pt(ri + 1, si), d = pt(ri + 1, si + 1), e = pt(ri, si + 1);
    const uvA: V2 = [a[0], a[2]], uvC: V2 = [c[0], c[2]], uvD: V2 = [d[0], d[2]], uvE: V2 = [e[0], e[2]];
    // at the top ring a and e are both the summit: only the first triangle there
    b.tri(a, c, d, uvA, uvC, uvD, p, [0, 1, 0], [nr(ri, si), nr(ri + 1, si), nr(ri + 1, si + 1)]);
    if (ri > 0) b.tri(a, d, e, uvA, uvD, uvE, p, [0, 1, 0], [nr(ri, si), nr(ri + 1, si + 1), nr(ri, si + 1)]);
  }
}

/** A low-poly ball (a tree crown): an icosahedron, subdivided `sub` times for a rounder one, normals from the centre
 *  so the cel light rounds it. With `lean` the normals lean that much (k) towards the whole crown's, an ellipsoid round
 *  `mid` (half width r, half height h), so a crown of clumps reads as one mass in two tones with each clump's edge in
 *  it (as the forest's broadleaves, forest.ts). */
const ICOS: { v: V3[]; f: number[][] }[] = [];
function icos(n: number): { v: V3[]; f: number[][] } {
  if (ICOS[n]) return ICOS[n];
  if (n === 0) {
    const t = (1 + Math.sqrt(5)) / 2;
    const v: V3[] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(p => norm(p as V3));
    const f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
      [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    return (ICOS[0] = { v, f });
  }
  const prev = icos(n - 1), v = [...prev.v], f: number[][] = [], mid = new Map<string, number>();
  const m = (a: number, b: number) => {
    const k = a < b ? `${a}/${b}` : `${b}/${a}`;
    let i = mid.get(k);
    if (i === undefined) { i = v.length; v.push(norm([(v[a][0] + v[b][0]) / 2, (v[a][1] + v[b][1]) / 2, (v[a][2] + v[b][2]) / 2])); mid.set(k, i); }
    return i;
  };
  for (const [a, b, c] of prev.f) { const ab = m(a, b), bc = m(b, c), ca = m(c, a); f.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
  return (ICOS[n] = { v, f });
}
export function ball(b: MeshBuilder, cx: number, cy: number, cz: number, rx: number, ry: number, p: Part, sub = 0,
  lean?: { mid: V3; r: number; h: number; k: number }) {
  const ico = icos(sub);
  const P = (n: V3): V3 => [cx + n[0] * rx, cy + n[1] * ry, cz + n[2] * rx];
  const N = (n: V3): V3 => {
    const own = norm([n[0] / rx, n[1] / ry, n[2] / rx]);
    if (!lean) return own;
    const q = P(n), g = norm([(q[0] - lean.mid[0]) / lean.r, (q[1] - lean.mid[1]) * lean.r / (lean.h * lean.h), (q[2] - lean.mid[2]) / lean.r]);
    return norm([own[0] * (1 - lean.k) + g[0] * lean.k, own[1] * (1 - lean.k) + g[1] * lean.k, own[2] * (1 - lean.k) + g[2] * lean.k]);
  };
  for (const [i, j, k] of ico.f) {
    const a = ico.v[i], c = ico.v[j], d = ico.v[k];
    b.tri(P(a), P(c), P(d), [a[0], a[1]], [c[0], c[1]], [d[0], d[1]], p, [a[0] + c[0] + d[0], a[1] + c[1] + d[1], a[2] + c[2] + d[2]], [N(a), N(c), N(d)]);
  }
}

/** A flat piece of ground (a street, a yard, a plaza) at height y: a ribbon along a polyline, width w. */
export function ribbon(b: MeshBuilder, pts: V2[], w: number, y: number, p: Part) {
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], c = pts[i + 1];
    const dx = c[0] - a[0], dz = c[1] - a[1], l = Math.hypot(dx, dz) || 1;
    const nx = (-dz / l) * w / 2, nz = (dx / l) * w / 2;
    // extend each piece a little so joints have no gaps
    const ex = (dx / l) * w * 0.3, ez = (dz / l) * w * 0.3;
    const A: V3 = [a[0] - ex + nx, y, a[1] - ez + nz], B: V3 = [c[0] + ex + nx, y, c[1] + ez + nz];
    const C: V3 = [c[0] + ex - nx, y, c[1] + ez - nz], D: V3 = [a[0] - ex - nx, y, a[1] - ez - nz];
    b.quad(A, B, C, D, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], [D[0], D[2]], p, [0, 1, 0]);
  }
}

/** A flat convex polygon on the ground at height y. */
export function flat(b: MeshBuilder, ring: V2[], y: number, p: Part) {
  for (let i = 1; i < ring.length - 1; i++) {
    const A = ring[0], B = ring[i], C = ring[i + 1];
    b.tri([A[0], y, A[1]], [B[0], y, B[1]], [C[0], y, C[1]], A, B, C, p, [0, 1, 0]);
  }
}

export function foliage(b: MeshBuilder, cx: number, cy: number, cz: number, rx: number, ry: number, p: Part, m: number,
  rnd: () => number, clumps = 14, card = 1, even = false) {
  const mid: V3 = [cx, cy, cz];
  for (let k = 0; k < clumps; k++) {
    // outer clumps over the crown's surface, more on top; a few inside
    const inner = k >= clumps - Math.max(1, Math.round(clumps / 6));
    const yaw = rnd() * Math.PI * 2, el = Math.asin(Math.min(1, even ? -1 + 2 * rnd() : -0.55 + 1.5 * rnd())), d = inner ? 0.25 + 0.25 * rnd() : 0.6 + 0.3 * rnd();
    const dir: V3 = [Math.cos(el) * Math.cos(yaw), Math.sin(el), Math.cos(el) * Math.sin(yaw)];
    const at: V3 = [cx + dir[0] * rx * d, cy + dir[1] * ry * d, cz + dir[2] * rx * d];
    const rc = Math.min(rx, ry) * (0.42 + 0.2 * rnd()) * card, v = Math.min(1, Math.max(0, (inner ? 0.15 : 0.45 + 0.55 * (d - 0.6) / 0.3) * 0.8 + 0.25 * (dir[1] + 0.5) * 0.4));
    const part: Part = { ...p, v: v * (0.55 + 0.45 * p.v) };   // a dark tree (low variant, a cypress) darker all over
    // three cards square to one another, turned at random
    const a1 = rnd() * Math.PI, a2 = rnd() * Math.PI, ca = Math.cos(a1), sa = Math.sin(a1), cb = Math.cos(a2), sb = Math.sin(a2);
    const X: V3 = [ca * cb, sb, sa * cb], Y: V3 = norm(cross([-sa, 0, ca], X)), Z: V3 = norm(cross(X, Y));
    for (const [e1, e2, nf] of [[X, Y, Z], [Y, Z, X], [Z, X, Y]] as [V3, V3, V3][]) {
      const cs: V3[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s1, s2]) => [at[0] + (e1[0] * s1 + e2[0] * s2) * rc, at[1] + (e1[1] * s1 + e2[1] * s2) * rc, at[2] + (e1[2] * s1 + e2[2] * s2) * rc]);
      const ns = cs.map((q): V3 => norm([(q[0] - mid[0]) / rx, (q[1] - mid[1]) / ry + 0.35, (q[2] - mid[2]) / rx]));
      const u0 = k * 3 + (nf === Z ? 0 : nf === X ? 1 : 2), U = (s1: number, s2: number): V2 => [(u0 * 10 + 5 + 5 * s1) * m, (5 + 5 * s2) * m];
      const us = [U(-1, -1), U(1, -1), U(1, 1), U(-1, 1)];
      for (const sd of [1, -1]) {
        const out: V3 = [nf[0] * sd, nf[1] * sd, nf[2] * sd];
        b.tri(cs[0], cs[1], cs[2], us[0], us[1], us[2], part, out, [ns[0], ns[1], ns[2]]);
        b.tri(cs[0], cs[2], cs[3], us[0], us[2], us[3], part, out, [ns[0], ns[2], ns[3]]);
      }
    }
  }
}
