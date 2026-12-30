import { TileStore, type RawTile } from './tiles.ts';
import { placeTown, buildTownData, townBuffers } from './towns.ts';

let store: TileStore | null = null;
const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);
const rawOut = (r: RawTile | null) => r ? { h: r.h.slice(), info: r.info.slice(), ic: r.ic } : null;

self.onmessage = async (e: MessageEvent) => {
  const m = e.data, id = m.id;
  try {
    if (m.op === 'init') {
      store = await new TileStore(m.base, m.light).init();
      store.limit = 16;   // a town needs 1 to 4 finest tiles (4 cells each), a tile's preparing its 8 neighbours
      post({ id, ok: true });
    } else if (!store) throw new Error('the loading worker was not started');
    else if (m.op === 'raw') {
      const r = rawOut(await store.raw_(m.level, m.x, m.y));
      post({ id, ok: true, value: r }, r ? [r.h.buffer, r.info.buffer] : []);
    } else if (m.op === 'tile') {
      const d = await store.tile(m.level, m.x, m.y), r = rawOut(await store.raw_(m.level, m.x, m.y));
      const data = d ? { ...d, heights: d.heights.slice(), mat: d.mat.slice(), surface: d.surface.slice(), cover: d.cover.slice(), extra: d.extra.slice() } : null;
      const buffers = data ? [data.heights, data.mat, data.surface, data.cover, data.extra].map(v => v.buffer) : [];
      post({ id, ok: true, value: { data, raw: r } }, [...buffers, ...(r ? [r.h.buffer, r.info.buffer] : [])]);
    } else if (m.op === 'place') {
      post({ id, ok: true, value: await placeTown(store, m.stride, m.info) });
    } else if (m.op === 'build') {
      const d = await buildTownData(store, m.stride, m.info, m.shape, m.roads, m.cx, m.cz);
      post({ id, ok: true, value: d }, townBuffers(d));
    } else throw new Error(`unknown op ${m.op}`);
  } catch (err) {
    post({ id, ok: false, error: String((err as Error)?.stack ?? err) });
  }
};
