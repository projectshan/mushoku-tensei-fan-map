/**
 * Entry point for the interactive 3D Mushoku Tensei World Map.
 * Initializes the WebGL2 engine with device-aware resolution & detail defaults,
 * supports deep-linked `#x,y,dist,heading,pitch,roll,fov[,lift]` views and `?detail=fast|sharp`,
 * boots the off-thread tile/town worker, and handles in-place viewport resizes.
 */
import { Engine, PRESETS } from './core/engine.ts';
import { Loader } from './core/loader.ts';
import { STYLE } from './core/style.ts';

const q = new URLSearchParams(location.search);
const terrainBase = './terrain/';
const base = PRESETS.desktop;

const isMobile = Math.min(innerWidth, innerHeight) <= 820
  || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
const savedDetail = (() => {
  try { return localStorage.getItem('mt-detail'); } catch { return null; }
})();
const urlDetail = q.get('detail');
const lowEnd = isMobile
  && (((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 6
    || (navigator.hardwareConcurrency || 8) <= 6);
const detail: 'sharp' | 'fast' = urlDetail === 'fast'
  ? 'fast'
  : urlDetail === 'sharp'
    ? 'sharp'
    : savedDetail === 'fast'
      ? 'fast'
      : savedDetail === 'sharp'
        ? 'sharp'
        : (lowEnd ? 'fast' : 'sharp');

const maxDpr = isMobile
  ? (detail === 'fast' ? 1.0 : 1.5)
  : (detail === 'fast' ? 1.25 : 2);
const scale = Math.min(window.devicePixelRatio || 1, maxDpr);

const preset = {
  ...base,
  name: 'viewer',
  width: Math.max(1, Math.round(innerWidth * scale)),
  height: Math.max(1, Math.round(innerHeight * scale)),
  lodPx: detail === 'fast' ? (isMobile ? 4.5 : 3.5) : (isMobile ? 2.6 : 2),
  stride: detail === 'fast' ? 4 : base.stride,
  shadowSize: isMobile || detail === 'fast' ? 1024 : base.shadowSize,
  hedgeShadePx: isMobile || detail === 'fast' ? 1024 : 2048,
  interactive: true,
  mobile: isMobile,
  detail,
};

const canvas = document.getElementById('map') as HTMLCanvasElement;
canvas.style.width = `${innerWidth}px`;
canvas.style.height = `${innerHeight}px`;

function showWebGLError(err: unknown) {
  const msg = String((err as Error)?.message ?? err);
  const isGl = /webgl|context|shader|gpu|framebuffer/i.test(msg);
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;inset:0;z-index:200;display:grid;place-items:center;padding:24px;background:radial-gradient(ellipse at 50% 40%,#15454c 0%,#071415 72%);color:#f6fcfa;font-family:-apple-system,"Segoe UI",sans-serif;text-align:center;';
  const card = document.createElement('div');
  card.style.cssText = 'max-width:400px;padding:26px 24px;border-radius:24px;background:linear-gradient(180deg,rgba(21,69,76,0.92),rgba(7,20,21,0.94));border:1.5px solid rgba(59,121,120,0.55);box-shadow:0 12px 32px rgba(0,0,0,0.5);';
  const k = document.createElement('div');
  k.style.cssText = 'font-size:12px;font-weight:700;letter-spacing:0.12em;color:#f4bb4c;margin-bottom:8px;';
  k.textContent = isGl ? '3D VIEW UNAVAILABLE' : 'MAP DATA ERROR';
  const h = document.createElement('h1');
  h.style.cssText = 'margin:0 0 10px;font-size:22px;font-weight:600;color:#fff;';
  h.textContent = isGl ? 'WebGL2 Required' : 'Could Not Load Map Data';
  const p = document.createElement('p');
  p.style.cssText = 'margin:0 0 14px;font-size:14.5px;line-height:1.55;color:#c4e2dd;';
  p.textContent = isGl
    ? 'This interactive 3D atlas requires WebGL2 and hardware acceleration. Please open it in Safari, Chrome, Firefox, or Edge with hardware acceleration enabled.'
    : 'A cached map file did not match the latest update or failed to download. Reloading cleanly usually fixes this.';
  const d = document.createElement('p');
  d.style.cssText = 'margin:0 0 18px;font-size:12px;line-height:1.4;color:#9fd6cc;opacity:0.85;word-break:break-word;';
  d.textContent = msg;
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = isGl ? 'Try Again' : 'Reload Fresh';
  b.style.cssText = 'height:38px;padding:0 20px;border-radius:99px;border:0;background:linear-gradient(180deg,#f4bb4c,#d89628);color:#071415;font-size:14px;font-weight:700;cursor:pointer;';
  b.addEventListener('click', () => {
    if (isGl) location.reload();
    else {
      const u = new URL(location.href);
      u.searchParams.set('fresh', String(Date.now()));
      location.replace(u.toString());
    }
  });
  card.append(k, h, p, d, b);
  box.append(card);
  document.body.append(box);
}

const ALIVE = 'mt-alive';
const WHY = 'mt-reload-why';
const restart = (() => {
  try {
    const prev = JSON.parse(sessionStorage.getItem(ALIVE) ?? 'null') as { t: number; hash: string; w: number; h: number } | null;
    const why = sessionStorage.getItem(WHY);
    sessionStorage.removeItem(WHY);
    if (!prev || Date.now() - prev.t > 20000) return null;
    return { hash: prev.hash, note: why ?? 'reloaded' };
  } catch {
    return null;
  }
})();

function reloadFor(why: string) {
  try { sessionStorage.setItem(WHY, why); } catch { /* ignore storage errors */ }
  location.reload();
}

function alive() {
  const note = () => {
    try {
      sessionStorage.setItem(ALIVE, JSON.stringify({
        t: Date.now(),
        hash: location.hash.slice(1),
        w: innerWidth,
        h: innerHeight,
      }));
    } catch { /* ignore storage errors */ }
  };
  note();
  setInterval(note, 1000);
  addEventListener('pagehide', note);
}

let viewerApi: { resize(w: number, h: number): void } | null = null;

function watchSize() {
  let pending = 0;
  const check = () => {
    const w = Math.round(innerWidth * scale);
    const h = Math.round(innerHeight * scale);
    if (Math.abs(w - preset.width) <= 2 && Math.abs(h - preset.height) <= 2) return;
    clearTimeout(pending);
    pending = window.setTimeout(() => {
      const w2 = Math.round(innerWidth * scale);
      const h2 = Math.round(innerHeight * scale);
      if (w2 !== w || h2 !== h) return;
      if (!viewerApi) {
        reloadFor('viewport resized while loading');
        return;
      }
      canvas.style.width = `${innerWidth}px`;
      canvas.style.height = `${innerHeight}px`;
      viewerApi.resize(w2, h2);
    }, 500);
  };
  addEventListener('resize', check);
  addEventListener('orientationchange', check);
  window.visualViewport?.addEventListener('resize', check);
  setInterval(check, 1500);
}

async function main() {
  const engine = await Engine.create(canvas, terrainBase, preset);
  if (isMobile) engine.store.limit = detail === 'fast' ? 28 : 48;
  if (detail === 'fast') {
    engine.speed.lines = false;
    engine.speed.nearShadows = false;
    engine.speed.hedge3D = false;
    engine.speed.hedgeShadows = false;
  }

  const h = (location.hash.slice(1) || restart?.hash || '').split(',').map(Number);
  const start = h.length >= 5 && h.every(n => Number.isFinite(n))
    ? {
        target: [h[0], h[1]] as [number, number],
        dist: h[2],
        heading: h[3],
        pitch: h[4],
        roll: h[5] || 0,
        fov: h[6] || 50,
        ...(h[7] ? { lift: h[7] } : {}),
      }
    : undefined;

  const { startViewer } = await import('./ui/viewer.ts');
  viewerApi = await startViewer(engine, canvas, terrainBase, start, restart?.note);

  window.setTimeout(() => {
    void Loader.start(terrainBase, STYLE.cel.smoothCells).then(l => {
      if (!l) return;
      engine.store.remote = l;
      engine.towns.loader = l;
    });
  }, isMobile ? 1200 : 200);

  alive();
}

watchSize();
main().catch(e => {
  console.error(e);
  showWebGLError(e);
});
