export type Conf = 'CANON' | 'CALCULATED' | 'ESTIMATED';
export type XY = [number, number];
export interface Claim { conf: Conf; src?: unknown[]; why?: string; calc?: string; note?: string }
export interface ValueClaim extends Claim { value: number }
export interface Mode { id: string; label: string; km_per_day: ValueClaim | null; hours_per_day?: number; note?: string }
export interface WorldData {
  scale: { km_per_cell: ValueClaim | null };
  modes: Mode[];
  travel: { kind_factor: Record<string, number>; offroad_factor: number };
}
export interface PlaceData { id: string; name: string; type?: string; pos: (Claim & { x: number | null; y: number | null }) | null }
export interface Feature { type: 'Feature'; properties: Record<string, any>; geometry: { type: string; coordinates: any } | null }
export interface FeatureCollection { type?: string; features: Feature[]; [k: string]: unknown }

const RANK: Record<Conf, number> = { ESTIMATED: 0, CALCULATED: 1, CANON: 2 };

/** The weakest of some tags (D5: a value built from others takes the weakest input). */
export function weakest(...c: Conf[]): Conf {
  return c.reduce((a, b) => (RANK[b] < RANK[a] ? b : a), 'CANON' as Conf);
}

/** A piece of road between two neighbouring nodes. */
export interface Edge {
  a: string; b: string;
  road: string;               // road id ('' for a cross-country join)
  kind: string;               // highway, road, track, sea-route, teleport; 'offroad' for open country
  modes: string[];
  line: XY[];                 // from a to b
  cells: number;
  conf: Conf;                 // the course's tag
  canon: Conf;                // is the road itself in the novels (CANON) or ours (ESTIMATED)
}

/** One stretch of a route: an edge travelled by one mode. */
export interface Piece { road: string; kind: string; mode: string; from: string; to: string; cells: number; km: number | null; days: number; conf: Conf; canon: Conf }

export interface Route {
  from: string; to: string;
  pieces: Piece[];
  line: XY[];
  cells: number;
  km: number | null;           // null until km_per_cell is fitted
  days: number | null;
  conf: { cells: Conf; km: Conf; days: Conf };
  offroad: boolean;            // some stretch had no road
}

export interface RouteOptions {
  modes: string[];                   // allowed modes; on each edge the fastest allowed one is used
  via?: (string | XY)[];             // node ids (routed through the graph) or [x, y] cells (joined straight)
  roads?: string[];                  // if given, only these roads (and cross-country joins) may be used
}

function dist(p: XY, q: XY): number { return Math.hypot(q[0] - p[0], q[1] - p[1]); }

function lengths(line: XY[]): number[] {
  const out = [0];
  for (let i = 1; i < line.length; i++) out.push(out[i - 1] + dist(line[i - 1], line[i]));
  return out;
}

/** The part of a polyline between distances s0 and s1 along it (s0 < s1). */
export function cut(line: XY[], cum: number[], s0: number, s1: number): XY[] {
  const at = (s: number): XY => {
    let i = 1;
    while (i < cum.length - 1 && cum[i] < s) i++;
    const seg = cum[i] - cum[i - 1] || 1;
    const t = Math.min(1, Math.max(0, (s - cum[i - 1]) / seg));
    return [line[i - 1][0] + t * (line[i][0] - line[i - 1][0]), line[i - 1][1] + t * (line[i][1] - line[i - 1][1])];
  };
  const out: XY[] = [at(s0)];
  for (let i = 0; i < line.length; i++) if (cum[i] > s0 + 1e-9 && cum[i] < s1 - 1e-9) out.push(line[i]);
  out.push(at(s1));
  return out;
}

export class Travel {
  readonly nodes = new Map<string, { xy: XY; conf: Conf; name: string }>();
  readonly adj = new Map<string, Edge[]>();
  readonly modes = new Map<string, Mode>();
  readonly kmPerCell: number | null;
  readonly factor: Record<string, number>;
  readonly offroad: number;

  constructor(world: WorldData, places: PlaceData[], roads: FeatureCollection) {
    for (const m of world.modes) this.modes.set(m.id, m);
    this.kmPerCell = world.scale.km_per_cell?.value ?? null;
    this.factor = world.travel.kind_factor;
    this.offroad = world.travel.offroad_factor;
    for (const p of places) {
      if (p.pos && p.pos.x != null && p.pos.y != null) this.nodes.set(p.id, { xy: [p.pos.x, p.pos.y], conf: p.pos.conf, name: p.name });
    }
    for (const f of roads.features) {
      const pr = f.properties;
      if (f.geometry?.type === 'Point') this.nodes.set(pr.id, { xy: f.geometry.coordinates as XY, conf: pr.conf, name: pr.id });
    }
    for (const f of roads.features) if (f.geometry?.type === 'LineString') this.addRoad(f);
  }

  /** Split a road at its ends and every node along it (nodes_on), and join stops beside it by a short piece. */
  private addRoad(f: Feature) {
    const pr = f.properties;
    const line = f.geometry!.coordinates as XY[];
    const cum = lengths(line);
    const total = cum[cum.length - 1];
    const marks: { id: string; at: number }[] = [{ id: pr.from, at: 0 }];
    for (const [id, at, off] of (pr.nodes_on ?? []) as [string, number, number][]) {
      if (off > 0) {
        // a stop beside the road: a junction on the road and a join from the stop to it
        const j = `${pr.id}@${at.toFixed(4)}`;
        const xy = cut(line, cum, at, at)[0];
        this.nodes.set(j, { xy, conf: pr.conf, name: j });
        marks.push({ id: j, at });
        const stop = this.nodes.get(id);
        if (stop) this.link({ a: id, b: j, road: pr.id, kind: pr.kind, modes: pr.modes, line: [stop.xy, xy], cells: off, conf: 'ESTIMATED', canon: pr.canon.conf });
      } else marks.push({ id, at });
    }
    marks.push({ id: pr.to, at: total });
    marks.sort((p, q) => p.at - q.at);
    for (let i = 1; i < marks.length; i++) {
      const s0 = marks[i - 1].at, s1 = marks[i].at;
      if (marks[i - 1].id === marks[i].id) continue;
      // nodes at one point (a palace in its city) are joined by a piece of no length, so either can be an end
      const piece = s1 - s0 < 1e-9 ? [line[0], line[0]].map(() => cut(line, cum, s0, s0)[0]) : cut(line, cum, s0, s1);
      this.link({ a: marks[i - 1].id, b: marks[i].id, road: pr.id, kind: pr.kind, modes: pr.modes, line: piece, cells: Math.max(0, s1 - s0), conf: pr.conf, canon: pr.canon.conf });
    }
  }

  private link(e: Edge) {
    const back: Edge = { ...e, a: e.b, b: e.a, line: [...e.line].reverse() };
    for (const x of [e, back]) {
      if (!this.adj.has(x.a)) this.adj.set(x.a, []);
      this.adj.get(x.a)!.push(x);
    }
  }

  /** km a day by `mode` on a road of `kind` (null for a mode with no speed, like teleport: no time). */
  speed(mode: string, kind: string): number | null {
    const v = this.modes.get(mode)?.km_per_day?.value;
    if (v == null) return null;
    return v * (kind === 'offroad' ? this.offroad : (this.factor[kind] ?? 1));
  }

  /** Days per cell on an edge by a mode (relative when km_per_cell is not fitted yet: it scales all alike). */
  private cost(kind: string, mode: string): number {
    const s = this.speed(mode, kind);
    return s == null ? 0 : (this.kmPerCell ?? 1) / s;
  }

  /** The fastest allowed mode on an edge, or null if none may use it. */
  private best(e: Edge, modes: string[]): string | null {
    let best: string | null = null, bc = Infinity;
    for (const m of modes) {
      if (!e.modes.includes(m)) continue;
      const c = this.cost(e.kind, m);
      if (c < bc) { bc = c; best = m; }
    }
    return best;
  }

  /** Shortest-time path between two graph nodes (Dijkstra), as edges with their modes; null if not connected. */
  path(a: string, b: string, o: RouteOptions): { e: Edge; mode: string }[] | null {
    if (!this.nodes.has(a) || !this.nodes.has(b)) return null;
    const allow = o.roads ? new Set(o.roads) : null;
    const best = new Map<string, number>([[a, 0]]);
    const prev = new Map<string, { e: Edge; mode: string }>();
    const done = new Set<string>();
    const queue: [number, string][] = [[0, a]];
    while (queue.length) {
      let k = 0;
      for (let i = 1; i < queue.length; i++) if (queue[i][0] < queue[k][0] || (queue[i][0] === queue[k][0] && queue[i][1] < queue[k][1])) k = i;
      const [d, n] = queue.splice(k, 1)[0];
      if (done.has(n)) continue;
      done.add(n);
      if (n === b) break;
      for (const e of this.adj.get(n) ?? []) {
        if (allow && !allow.has(e.road)) continue;
        const m = this.best(e, o.modes);
        if (!m) continue;
        const nd = d + e.cells * this.cost(e.kind, m) + e.cells * 1e-9;   // ties: the shorter way
        if (nd < (best.get(e.b) ?? Infinity)) {
          best.set(e.b, nd);
          prev.set(e.b, { e, mode: m });
          queue.push([nd, e.b]);
        }
      }
    }
    if (!done.has(b)) return null;
    const out: { e: Edge; mode: string }[] = [];
    for (let n = b; n !== a;) {
      const p = prev.get(n)!;
      out.push(p);
      n = p.e.a;
    }
    return out.reverse();
  }

  private xy(v: string | XY): XY {
    if (Array.isArray(v)) return v;
    const n = this.nodes.get(v);
    if (!n) throw new Error(`${v} is not a placed place or a road node`);
    return n.xy;
  }

  /**
   * The route of a leg from `from` to `to` through `via`: graph nodes are routed along the roads, [x, y] points
   * and places with no road between them are joined straight across open country (offroad).
   */
  route(from: string | XY, to: string | XY, o: RouteOptions): Route {
    const stops: (string | XY)[] = [from, ...(o.via ?? []), to];
    const pieces: Piece[] = [];
    const line: XY[] = [];
    let offroad = false;
    const confs: Conf[] = [];
    for (const v of stops) if (typeof v === 'string') confs.push(this.nodes.get(v)?.conf ?? 'ESTIMATED');
    const add = (pts: XY[]) => { for (const p of line.length ? pts.slice(1) : pts) line.push(p); };
    const name = (v: string | XY) => (typeof v === 'string' ? v : `[${v[0].toFixed(2)}, ${v[1].toFixed(2)}]`);
    for (let i = 1; i < stops.length; i++) {
      const p = stops[i - 1], q = stops[i];
      const graph = typeof p === 'string' && typeof q === 'string' ? this.path(p, q, o) : null;
      if (graph) {
        for (const { e, mode } of graph) {
          add(e.line);
          confs.push(e.conf);
          pieces.push(this.piece(e.road, e.kind, mode, e.a, e.b, e.cells, e.conf, e.canon));
        }
      } else {
        const a = this.xy(p), b = this.xy(q);

        const land = o.modes.filter(m => m !== 'ship');
        const mode = this.fastest(land.length ? land : o.modes, 'offroad');
        add([a, b]);
        offroad = true;
        confs.push('ESTIMATED');
        pieces.push(this.piece('', 'offroad', mode, name(p), name(q), dist(a, b), 'ESTIMATED', 'ESTIMATED'));
      }
    }
    // one piece per stretch of one road by one mode (the graph splits roads at every node along them)
    const merged: Piece[] = [];
    for (const p of pieces) {
      const m = merged[merged.length - 1];
      if (m && m.road === p.road && p.road && m.mode === p.mode && m.kind === p.kind && m.conf === p.conf) {
        m.to = p.to; m.cells += p.cells; m.days += p.days;
        if (m.km != null && p.km != null) m.km += p.km;
      } else if (p.cells > 0) merged.push({ ...p });
    }
    if (!merged.length && pieces.length) merged.push({ ...pieces[0] });   // a route of no length (two names for one point)
    pieces.splice(0, pieces.length, ...merged);
    const cells = pieces.reduce((s, x) => s + x.cells, 0);
    const c = weakest(...confs);
    return {
      from: name(from), to: name(to), pieces, line, cells, offroad,
      km: this.kmPerCell == null ? null : cells * this.kmPerCell,
      days: this.kmPerCell == null ? null : pieces.reduce((s, x) => s + x.days, 0),
      conf: { cells: c, km: weakest('CALCULATED', c), days: weakest('CALCULATED', c) },
    };
  }

  private fastest(modes: string[], kind: string): string {
    let best = modes[0], bs = -1;
    for (const m of modes) {
      const s = this.speed(m, kind);
      if (s != null && s > bs) { bs = s; best = m; }
    }
    return best;
  }

  private piece(road: string, kind: string, mode: string, from: string, to: string, cells: number, conf: Conf, canon: Conf): Piece {
    const km = this.kmPerCell == null ? null : cells * this.kmPerCell;
    const s = this.speed(mode, kind);
    return { road, kind, mode, from, to, cells, km, days: km == null || s == null ? 0 : km / s, conf, canon };
  }

  spanDays(value: Record<string, number | [number, number]>, mode: string | null, daysPerYear = 365): [number, number] {
    const hpd = (mode && this.modes.get(mode)?.hours_per_day) || 24;
    const per: Record<string, number> = { hours: 1 / hpd, days: 1, weeks: 7, months: 30, years: daysPerYear };
    for (const [u, f] of Object.entries(per)) {
      const v = value[u];
      if (v == null) continue;
      return Array.isArray(v) ? [v[0] * f, v[1] * f] : [v * f, v * f];
    }
    throw new Error(`no time unit in ${JSON.stringify(value)}`);
  }
}
