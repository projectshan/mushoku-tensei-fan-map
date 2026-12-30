import type { RawTile, TileData } from './tiles.ts';
import type { TownInfo, TownShape, Seg, TownMeshData } from './towns.ts';

type Pending = { ok: (v: unknown) => void; no: (e: Error) => void };

export class Loader {
  alive = true;
  private next = 1;
  private pending = new Map<number, Pending>();

  private constructor(private worker: Worker) {
    worker.onmessage = (e: MessageEvent) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.ok) p.ok(e.data.value); else p.no(new Error(e.data.error));
    };
    worker.onerror = (e: ErrorEvent) => this.die(`the loading worker failed: ${e.message}`);
    worker.onmessageerror = () => this.die('the loading worker sent what could not be read');
  }

  /** The worker, ready, or null where none can run (then the page loads everything itself). terrainBase: the page's
   *  terrain folder (made absolute: the worker's own address is under assets/). */
  static async start(terrainBase: string, lightSmoothCells: number): Promise<Loader | null> {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./loader.worker.ts', import.meta.url), { type: 'module', credentials: 'same-origin' });
    } catch (err) {
      console.warn('no loading worker (everything loads on the page):', err);
      return null;
    }
    const l = new Loader(worker);
    try {
      await Promise.race([
        l.ask({ op: 'init', base: new URL(terrainBase, location.href).href, light: lightSmoothCells }),
        new Promise((_, no) => setTimeout(() => no(new Error('no answer in 20 s')), 20000)),
      ]);
      return l;
    } catch (err) {
      console.warn('no loading worker (everything loads on the page):', err);
      l.die(String(err));
      return null;
    }
  }

  raw(level: number, x: number, y: number): Promise<RawTile | null> {
    return this.ask({ op: 'raw', level, x, y }).then(v => {
      const r = v as { h: Uint16Array; info: Uint8Array; ic: number } | null;
      return r ? { level, x, y, ...r } : null;
    });
  }
  tile(level: number, x: number, y: number): Promise<{ data: TileData | null; raw: RawTile | null }> {
    return this.ask({ op: 'tile', level, x, y }).then(v => {
      const r = v as { data: TileData | null; raw: { h: Uint16Array; info: Uint8Array; ic: number } | null };
      return { data: r.data, raw: r.raw ? { level, x, y, ...r.raw } : null };
    });
  }
  place(info: TownInfo, stride: number): Promise<{ cx: number; cz: number; roads: Seg[] } | null> {
    return this.ask({ op: 'place', info, stride }) as Promise<{ cx: number; cz: number; roads: Seg[] } | null>;
  }
  build(stride: number, info: TownInfo, shape: TownShape, roads: Seg[], cx: number, cz: number): Promise<TownMeshData> {
    return this.ask({ op: 'build', stride, info, shape, roads, cx, cz }) as Promise<TownMeshData>;
  }

  private ask(msg: Record<string, unknown>): Promise<unknown> {
    if (!this.alive) return Promise.reject(new Error('the loading worker is not running'));
    const id = this.next++;
    return new Promise((ok, no) => {
      this.pending.set(id, { ok, no });
      this.worker.postMessage({ ...msg, id });
    });
  }

  private die(why: string) {
    if (!this.alive) return;
    this.alive = false;
    console.warn(`${why}: everything loads on the page from now on`);
    for (const p of this.pending.values()) p.no(new Error(why));
    this.pending.clear();
    this.worker.terminate();
  }
}
