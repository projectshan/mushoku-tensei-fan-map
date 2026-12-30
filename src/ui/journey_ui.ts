/**
 * Interactive Rudeus Journey Tracker UI & Pre-Render Playback Controller (Season 1 -> Season 3 Ep. 14 "Resolve"):
 * - Dedicated Journey Pre-Render Loading Screen that fetches journey.json, builds 3D season-colored ribbons +
 *   parabolic teleport arcs, pre-fetches & builds upcoming towns/terrain tiles, and renders a hidden warm frame
 *   before revealing the smooth moving camera.
 * - Continuous moving-camera glide from stop to stop with rolling lookahead prefetch, arrival readiness hold,
 *   manual free-explore pan override, Season tabs (All / S1 / S2 / S3), continuous scrubber, live km odometer,
 *   and collapsible 21-stop chapter list.
 */
import type { Engine } from '../core/engine.ts';
import type { View } from '../core/camera.ts';
import { fetchOk } from '../core/tiles.ts';
import type { Card } from './card_helpers.ts';
import {
  formatKm,
  journeyCameraAt,
  preloadWindowIndices,
  sampleJourneyHead,
  transitionDurationMs,
  type JourneyData,
  type JourneyStopData,
} from './journey_helpers.ts';

export const JOURNEY_CSS = `
/* Journey Pre-Render Loading Screen */
.mt-jload { position: fixed; inset: 0; z-index: 56; pointer-events: auto; display: none; place-items: center; padding: 20px;
  background: radial-gradient(ellipse at 50% 42%, rgba(21,69,76,0.92) 0%, rgba(10,33,36,0.95) 58%, rgba(7,20,21,0.97) 100%);
  backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px); opacity: 0; transition: opacity 0.28s ease; }
.mt-jload.open { display: grid; opacity: 1; }
.mt-jload.out { opacity: 0; pointer-events: none; }
.mt-jload-card { max-width: 376px; width: 100%; text-align: center; padding: 24px 22px 20px; border-radius: 24px;
  background: linear-gradient(180deg, rgba(21,69,76,0.9), rgba(7,20,21,0.95));
  border: 1.5px solid rgba(159,214,204,0.3); box-shadow: 0 20px 56px rgba(0,0,0,0.6); }
.mt-jload-sigil { width: 62px; height: 62px; margin: 0 auto 10px; color: var(--acc); filter: drop-shadow(0 0 12px rgba(244,187,76,0.38)); }
.mt-jload-sigil .mt-spin { transform-origin: 60px 60px; animation: mtSpin 16s linear infinite; }
.mt-jload-kicker { font-size: 11px; font-weight: 700; letter-spacing: 0.14em; color: var(--acc); margin-bottom: 4px; }
.mt-jload-card h2 { margin: 0 0 4px; font: 700 22px/1.18 MtUiTitle, sans-serif; color: #fff; }
.mt-jload-sub { margin: 0 0 14px; font-size: 13px; color: var(--ink2); }
.mt-jload-bar { position: relative; width: 100%; height: 7px; border-radius: 99px; overflow: hidden;
  background: rgba(159,214,204,0.18); margin-bottom: 9px; }
.mt-jload-bar i { display: block; height: 100%; width: 0%; border-radius: 99px;
  background: linear-gradient(90deg, #f6be4f 0%, #38d6d4 55%, #f25757 100%); transition: width 0.22s ease; }
.mt-jload-msg { font-size: 12.5px; font-weight: 600; color: var(--see); min-height: 18px; margin-bottom: 12px; }
.mt-jload-cancel { height: 32px; padding: 0 16px; border-radius: 99px; border: 1px solid var(--edge);
  background: rgba(255,255,255,0.06); color: var(--ink2); font-size: 12.5px; font-weight: 600; }
.mt-jload-cancel:hover { background: rgba(255,255,255,0.12); color: var(--ink); }

/* Compact Journey Panel */
.mt-jpanel { position: absolute; left: max(12px, env(safe-area-inset-left)); top: max(12px, env(safe-area-inset-top));
  width: 318px; max-height: calc(100% - max(14px, env(safe-area-inset-bottom)) - 96px);
  display: none; flex-direction: column; overflow: hidden; pointer-events: auto; border-radius: 20px;
  background: var(--panel); border: 1.5px solid var(--edge); box-shadow: var(--shadow);
  backdrop-filter: var(--blur); -webkit-backdrop-filter: var(--blur); }
.mt-jpanel.open { display: flex; }
.mt-jtabs { display: flex; gap: 4px; padding: 7px 10px 6px; border-bottom: 1px solid var(--line); background: rgba(7,20,21,0.28); flex: none; }
.mt-jtabs button { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 28px;
  border-radius: 99px; border: 1px solid transparent; background: rgba(255,255,255,0.05); color: var(--ink2); font-size: 12px; font-weight: 700; }
.mt-jtabs button i { width: 7px; height: 7px; border-radius: 50%; flex: none; }
.mt-jtabs button.on { background: linear-gradient(180deg, var(--b1), var(--b2)); color: #fff; border-color: rgba(255,255,255,0.22); box-shadow: 0 2px 8px var(--b-glow); }
.mt-jbody { flex: 1; overflow-y: auto; -webkit-overflow-scrolling: touch; padding: 9px 11px 10px; }
.mt-jmeta { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; margin-bottom: 5px; }
.mt-jbadge { padding: 2px 8px; border-radius: 99px; font-size: 11px; font-weight: 800; color: #071415; letter-spacing: 0.02em; }
.mt-jbadge.s1 { background: #f6be4f; }
.mt-jbadge.s2 { background: #38d6d4; }
.mt-jbadge.s3 { background: #f25757; color: #fff; }
.mt-jstep { font-size: 11.5px; font-weight: 700; color: var(--ink2); font-variant-numeric: tabular-nums; }
.mt-jage { font-size: 11px; font-weight: 600; color: var(--see); margin-left: auto; }
.mt-jtitle-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 2px; }
.mt-jtitle-row h2 { margin: 0; font: 700 17px/1.2 MtUiTitle, sans-serif; color: #fff; }
.mt-jopen { flex: none; height: 24px; padding: 0 9px; border-radius: 99px; border: 1px solid color-mix(in srgb, var(--see) 45%, transparent);
  background: transparent; color: var(--see); font-size: 11.5px; font-weight: 700; }
.mt-jopen:hover { background: rgba(159,214,204,0.12); }
.mt-jreg { font-size: 11.5px; font-weight: 600; color: var(--acc); margin-bottom: 6px; }
.mt-jsum { margin: 0 0 7px; font-size: 12.8px; line-height: 1.44; color: var(--ink); }
.mt-jchips { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 6px; }
.mt-jchips span { padding: 2px 8px; border-radius: 99px; background: var(--chip); border: 1px solid var(--edge);
  font-size: 11px; font-weight: 600; color: var(--ink2); font-variant-numeric: tabular-nums; }
.mt-jchips span.km { color: var(--acc); border-color: rgba(244,187,76,0.38); }
.mt-jcomp { font-size: 11.5px; color: var(--ink2); margin: 0 0 8px; }
.mt-jcomp b { color: var(--ink); font-weight: 600; }

/* Scrubber & Controls */
.mt-jctrl { flex: none; padding: 8px 11px 9px; border-top: 1px solid var(--line); background: rgba(7,20,21,0.34); }
.mt-jhold { height: 2.5px; border-radius: 99px; background: rgba(255,255,255,0.08); overflow: hidden; margin-bottom: 6px; }
.mt-jhold i { display: block; height: 100%; width: 0%; background: var(--acc); transition: width 0.08s linear; }
.mt-jrange { -webkit-appearance: none; appearance: none; width: 100%; height: 6px; border-radius: 99px; outline: none; margin: 2px 0 9px;
  background: linear-gradient(90deg, #f6be4f 0%, #f6be4f 55%, #38d6d4 55%, #38d6d4 85%, #f25757 85%, #f25757 100%); }
.mt-jrange::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 16px; height: 16px; border-radius: 50%;
  background: #fff; border: 2.5px solid #071415; box-shadow: 0 0 0 2px var(--acc), 0 2px 6px rgba(0,0,0,0.45); cursor: pointer; }
.mt-jrange::-moz-range-thumb { width: 16px; height: 16px; border-radius: 50%;
  background: #fff; border: 2.5px solid #071415; box-shadow: 0 0 0 2px var(--acc), 0 2px 6px rgba(0,0,0,0.45); cursor: pointer; }
.mt-jbtns { display: flex; align-items: center; gap: 4px; }
.mt-jbtns button { height: 31px; border-radius: 99px; border: 1px solid var(--edge); background: var(--card);
  color: var(--ink); font-size: 11.5px; font-weight: 700; padding: 0 8px; white-space: nowrap; flex: none;
  display: inline-flex; align-items: center; justify-content: center; gap: 4px; }
.mt-jbtns button.nav { width: 28px; padding: 0; font-size: 16px; }
.mt-jbtns button.play { flex: 1; min-width: 72px; padding: 0 8px; border: 0; background: linear-gradient(180deg, #f8c864, #d89628); color: #071415;
  box-shadow: 0 3px 12px rgba(244,187,76,0.34); }
.mt-jbtns button.on { background: linear-gradient(180deg, var(--b1), var(--b2)); color: #fff; border-color: rgba(255,255,255,0.22); }
.mt-jleg { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-top: 7px; font-size: 10.5px; font-weight: 600; color: var(--ink2); opacity: 0.9; }
.mt-jleg span { display: inline-flex; align-items: center; gap: 4px; }
.mt-jleg .sw-solid { width: 14px; height: 3px; border-radius: 99px; background: #f6be4f; }
.mt-jleg .sw-dash { width: 14px; height: 0; border-top: 2.5px dashed #38d6d4; }
.mt-jleg .sw-tp { width: 14px; height: 3px; border-radius: 99px; background: linear-gradient(90deg, #b584ff, #fff, #38d6d4); box-shadow: 0 0 6px rgba(181,132,255,0.8); }

/* Collapsible Stop List */
.mt-jlist { display: none; margin-top: 8px; padding-top: 6px; border-top: 1px solid var(--line); }
.mt-jlist.open { display: block; }
.mt-jlist-s { font-size: 11px; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; margin: 7px 2px 4px; display: flex; align-items: center; gap: 6px; }
.mt-jlist-s i { width: 7px; height: 7px; border-radius: 50%; }
.mt-jitem { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; padding: 5px 8px; margin-bottom: 4px;
  border-radius: 10px; border: 1px solid var(--line); background: var(--card); }
.mt-jitem.cur { border-color: var(--acc); box-shadow: 0 0 0 2px color-mix(in srgb, var(--acc) 22%, transparent); }
.mt-jitem .n { width: 20px; height: 20px; border-radius: 50%; flex: none; display: grid; place-items: center;
  font-size: 10.5px; font-weight: 800; color: #071415; background: var(--acc); }
.mt-jitem.s2 .n { background: #38d6d4; }
.mt-jitem.s3 .n { background: #f25757; color: #fff; }
.mt-jitem b { display: block; font-size: 12.8px; font-weight: 700; color: var(--ink); line-height: 1.2; }
.mt-jitem small { display: block; font-size: 11px; color: var(--ink2); }

/* Portrait Phones */
@media (max-width: 700px) {
  .mt-jpanel { left: 8px; right: 8px; width: auto; top: auto; bottom: calc(max(14px, env(safe-area-inset-bottom)) + 78px);
    max-height: 46%; border-radius: 18px; }
  .mt-jbody { padding: 7px 10px 8px; }
  .mt-jsum { font-size: 12.2px; margin-bottom: 5px; }
  .mt-jctrl { padding: 6px 10px 8px; }
  .mt-jbtns button { height: 29px; font-size: 11.5px; padding: 0 8px; }
  .mt-jbtns button.nav { width: 29px; }
  .mt-jleg { font-size: 10px; }
}
/* Landscape Phones */
@media (max-height: 500px) {
  .mt-jpanel { left: max(10px, env(safe-area-inset-left)); right: auto; top: max(8px, env(safe-area-inset-top)); bottom: auto;
    width: min(296px, 42vw); max-height: calc(100% - max(8px, env(safe-area-inset-bottom)) - 62px); border-radius: 16px; }
  .mt-jtabs { padding: 5px 8px; }
  .mt-jtabs button { height: 24px; font-size: 11px; }
  .mt-jbody { padding: 6px 9px; }
  .mt-jtitle-row h2 { font-size: 15px; }
  .mt-jsum { font-size: 11.8px; line-height: 1.38; margin-bottom: 4px; }
  .mt-jcomp { display: none; }
  .mt-jctrl { padding: 5px 8px 7px; }
  .mt-jbtns { gap: 3px; }
  .mt-jbtns button { height: 26px; font-size: 10.5px; padding: 0 6px; }
  .mt-jbtns button.nav { width: 24px; }
  .mt-jbtns button.play { min-width: 62px; }
  .mt-jleg { display: none; }
}
`;

export interface JourneyUIHooks {
  engine: Engine;
  terrainBase: string;
  uiRoot: HTMLElement;
  homeView: () => View;
  getView: () => View;
  setView: (v: View) => void;
  warmFrame: () => Promise<void>;
  cardById: Map<string, Card>;
  onOpenPlaceCard: (c: Card) => void;
  onCloseOtherPanels: () => void;
  onStateChange: () => void;
  kick: () => void;
}

const HOLD_MS = 3800;
const SPEEDS = [1, 1.5, 2] as const;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export class JourneyController {
  private data: JourneyData | null = null;
  private builtTrail = false;
  private preloadedStops = new Set<number>();
  private prefetching = new Map<number, Promise<void>>();
  private openState = false;
  private loading = false;
  private loadAbort = 0;

  private seasonFilter: 0 | 1 | 2 | 3 = 0; // 0 = All (S1-S3)
  private progress = 0;
  private playing = false;
  private phase: 'glide' | 'hold' = 'hold';
  private holdElapsed = 0;
  private lastTick = 0;
  private legHeldMs = 0;
  private follow = true;
  private speedIdx = 0;
  private lastEraYear: number | null = null;
  private lastStopRendered = -1;
  private lastKmRendered = -1;

  // DOM elements
  private loadEl: HTMLElement;
  private loadTitle: HTMLElement;
  private loadSub: HTMLElement;
  private loadFill: HTMLElement;
  private loadMsg: HTMLElement;
  private panel: HTMLElement;
  private headSub: HTMLElement;
  private tabBtns: HTMLButtonElement[] = [];
  private bodyEl: HTMLElement;
  private badgeEl: HTMLElement;
  private stepEl: HTMLElement;
  private ageEl: HTMLElement;
  private titleEl: HTMLElement;
  private openPlaceBtn: HTMLButtonElement;
  private regEl: HTMLElement;
  private sumEl: HTMLElement;
  private modeChip: HTMLElement;
  private kmChip: HTMLElement;
  private tpChip: HTMLElement;
  private compEl: HTMLElement;
  private holdFill: HTMLElement;
  private rangeEl: HTMLInputElement;
  private playBtn: HTMLButtonElement;
  private followBtn: HTMLButtonElement;
  private speedBtn: HTMLButtonElement;
  private listBtn: HTMLButtonElement;
  private listEl: HTMLElement;
  private listRows: HTMLButtonElement[] = [];

  constructor(private hooks: JourneyUIHooks) {
    // 1. Journey Pre-Render Loading Overlay
    this.loadEl = el('div', 'mt-jload');
    this.loadEl.setAttribute('role', 'dialog');
    this.loadEl.setAttribute('aria-modal', 'true');
    this.loadEl.setAttribute('aria-label', 'Preparing Rudeus Journey');
    this.loadEl.innerHTML =
      `<div class="mt-jload-card">`
      + `<svg class="mt-jload-sigil" viewBox="0 0 120 120" fill="none" stroke="currentColor">`
      + `<circle cx="60" cy="60" r="50" stroke-width="1.6" stroke-opacity="0.7"/>`
      + `<circle cx="60" cy="60" r="42" stroke-width="1.4" stroke-dasharray="3 5" class="mt-spin"/>`
      + `<path d="M60 16 L68 52 L104 60 L68 68 L60 104 L52 68 L16 60 L52 52 Z" stroke-width="1.5" fill="currentColor" fill-opacity="0.16"/>`
      + `<circle cx="60" cy="60" r="5" fill="currentColor"/></svg>`
      + `<div class="mt-jload-kicker">PRE-RENDERING JOURNEY</div>`
      + `<h2 class="mt-jload-h">Rudeus's Journey</h2>`
      + `<p class="mt-jload-sub">Season 1 → Season 3 (Ep. 14 "Resolve")</p>`
      + `<div class="mt-jload-bar"><i></i></div>`
      + `<div class="mt-jload-msg">Loading route &amp; elevation…</div>`
      + `<button type="button" class="mt-jload-cancel">Cancel</button>`
      + `</div>`;
    this.loadTitle = this.loadEl.querySelector('.mt-jload-h')!;
    this.loadSub = this.loadEl.querySelector('.mt-jload-sub')!;
    this.loadFill = this.loadEl.querySelector('.mt-jload-bar i')!;
    this.loadMsg = this.loadEl.querySelector('.mt-jload-msg')!;
    this.loadEl.querySelector('.mt-jload-cancel')!.addEventListener('click', () => {
      this.loadAbort++;
      this.loading = false;
      this.loadEl.classList.remove('open', 'out');
      this.hooks.onStateChange();
    });
    hooks.uiRoot.appendChild(this.loadEl);

    // 2. Compact Journey Control & Story Panel
    this.panel = el('div', 'mt-jpanel');
    const hd = el('div', 'mt-head');
    this.headSub = el('div', 'mt-sub', 'Season 1 → Season 3 · Ep. 14');
    hd.append(this.headSub, el('h1', '', "Rudeus's Journey"));
    const closeBtn = el('button', 'mt-round close', '✕');
    closeBtn.type = 'button';
    closeBtn.title = 'Exit Journey Mode';
    closeBtn.addEventListener('click', () => this.close());
    hd.append(closeBtn);

    const tabs = el('div', 'mt-jtabs');
    const tabSpecs: { id: 0 | 1 | 2 | 3; label: string; color?: string }[] = [
      { id: 0, label: 'All' },
      { id: 1, label: 'S1', color: '#f6be4f' },
      { id: 2, label: 'S2', color: '#38d6d4' },
      { id: 3, label: 'S3', color: '#f25757' },
    ];
    for (const ts of tabSpecs) {
      const b = el('button');
      b.type = 'button';
      b.innerHTML = `${ts.color ? `<i style="background:${ts.color}"></i>` : ''}${ts.label}`;
      b.classList.toggle('on', ts.id === 0);
      b.addEventListener('click', () => void this.selectSeason(ts.id));
      tabs.append(b);
      this.tabBtns.push(b);
    }

    this.bodyEl = el('div', 'mt-jbody');
    const meta = el('div', 'mt-jmeta');
    this.badgeEl = el('span', 'mt-jbadge s1', 'S1 Ep 1–4');
    this.stepEl = el('span', 'mt-jstep', '1 / 21');
    this.ageEl = el('span', 'mt-jage', 'Age 3–7 · Y.A.D. 412');
    meta.append(this.badgeEl, this.stepEl, this.ageEl);

    const trow = el('div', 'mt-jtitle-row');
    this.titleEl = el('h2', '', 'Buena Village');
    this.openPlaceBtn = el('button', 'mt-jopen', 'Place ›');
    this.openPlaceBtn.type = 'button';
    this.openPlaceBtn.addEventListener('click', () => {
      const st = this.currentStop();
      if (!st?.placeId) return;
      const c = this.hooks.cardById.get(st.placeId);
      if (c) {
        this.playing = false;
        this.follow = false;
        this.syncControls();
        this.hooks.onOpenPlaceCard(c);
      }
    });
    trow.append(this.titleEl, this.openPlaceBtn);

    this.regEl = el('div', 'mt-jreg');
    this.sumEl = el('p', 'mt-jsum');
    const chips = el('div', 'mt-jchips');
    this.kmChip = el('span', 'km', '0 km');
    this.modeChip = el('span', '', 'Home');
    this.tpChip = el('span', '', '');
    chips.append(this.kmChip, this.modeChip, this.tpChip);
    this.compEl = el('div', 'mt-jcomp');
    this.listEl = el('div', 'mt-jlist');
    this.bodyEl.append(meta, trow, this.regEl, this.sumEl, chips, this.compEl, this.listEl);

    const ctrl = el('div', 'mt-jctrl');
    const holdTrack = el('div', 'mt-jhold');
    this.holdFill = el('i');
    holdTrack.append(this.holdFill);

    this.rangeEl = el('input', 'mt-jrange');
    this.rangeEl.type = 'range';
    this.rangeEl.min = '0';
    this.rangeEl.max = '20';
    this.rangeEl.step = '0.005';
    this.rangeEl.value = '0';
    this.rangeEl.setAttribute('aria-label', 'Journey timeline scrubber');
    this.rangeEl.addEventListener('input', () => {
      if (!this.data) return;
      this.playing = false;
      this.follow = true;
      this.phase = 'hold';
      this.holdElapsed = 0;
      this.progress = Number(this.rangeEl.value);
      this.applyProgress(true);
      this.syncControls();
      this.hooks.kick();
    });

    const btns = el('div', 'mt-jbtns');
    const prevBtn = el('button', 'nav', '‹'); prevBtn.type = 'button'; prevBtn.title = 'Previous stop';
    prevBtn.addEventListener('click', () => this.jumpRelative(-1));
    this.playBtn = el('button', 'play', '▶ Play'); this.playBtn.type = 'button';
    this.playBtn.addEventListener('click', () => this.togglePlay());
    const nextBtn = el('button', 'nav', '›'); nextBtn.type = 'button'; nextBtn.title = 'Next stop';
    nextBtn.addEventListener('click', () => this.jumpRelative(1));
    this.followBtn = el('button', 'on', 'Follow'); this.followBtn.type = 'button'; this.followBtn.title = 'Camera follows Rudeus';
    this.followBtn.addEventListener('click', () => {
      this.follow = !this.follow;
      if (this.follow) {
        this.applyProgress(true);
        this.hooks.kick();
      }
      this.syncControls();
    });
    this.speedBtn = el('button', '', '1×'); this.speedBtn.type = 'button'; this.speedBtn.title = 'Playback speed';
    this.speedBtn.addEventListener('click', () => {
      this.speedIdx = (this.speedIdx + 1) % SPEEDS.length;
      this.speedBtn.textContent = `${SPEEDS[this.speedIdx]}×`;
    });
    this.listBtn = el('button', '', 'Stops'); this.listBtn.type = 'button'; this.listBtn.title = 'Show all 21 stops';
    this.listBtn.addEventListener('click', () => {
      const show = !this.listEl.classList.contains('open');
      this.listEl.classList.toggle('open', show);
      this.listBtn.classList.toggle('on', show);
      if (show) this.scrollListToCurrent();
    });
    btns.append(prevBtn, this.playBtn, nextBtn, this.followBtn, this.speedBtn, this.listBtn);

    const legend = el('div', 'mt-jleg');
    legend.innerHTML =
      `<span><i class="sw-solid"></i>Canon road</span>`
      + `<span><i class="sw-dash"></i>Estimated / Sea</span>`
      + `<span><i class="sw-tp"></i>Teleport arc</span>`;

    ctrl.append(holdTrack, this.rangeEl, btns, legend);
    this.panel.append(hd, tabs, this.bodyEl, ctrl);
    hooks.uiRoot.appendChild(this.panel);
  }

  get isOpen(): boolean { return this.openState; }
  get isPanelOpen(): boolean { return this.panel.classList.contains('open'); }
  get isLoading(): boolean { return this.loading; }
  get isPlaying(): boolean { return this.openState && this.playing; }
  get isGliding(): boolean { return this.openState && this.playing && this.phase === 'glide'; }
  get isFollowing(): boolean { return this.openState && this.follow; }
  get wantsFrame(): boolean { return this.openState && this.playing; }

  /** Called when the user drags/pinches/wheels manually so we never fight the user's camera. */
  onUserInteract() {
    if (!this.openState) return;
    if (this.follow) {
      this.follow = false;
      this.syncControls();
    }
  }

  /** Hide panel without clearing trail (used if user taps "Place ›" to peek at a place card). */
  hidePanelOnly() {
    this.panel.classList.remove('open');
  }

  /** Exit Journey Mode completely and restore default Atlas state. */
  close() {
    this.loadAbort++;
    this.loading = false;
    this.loadEl.classList.remove('open', 'out');
    this.playing = false;
    this.openState = false;
    this.panel.classList.remove('open');
    this.hooks.engine.trail3d.setActive(false);
    this.hooks.engine.towns.setDate(null);
    this.lastEraYear = null;
    this.hooks.onStateChange();
    this.hooks.kick();
  }

  /** Open Journey Mode: runs the real Pre-Render Loading Screen if data or starting season needs warming. */
  async open(season: 0 | 1 | 2 | 3 = 0, forceRestart = false): Promise<void> {
    if (this.loading) return;
    this.hooks.onCloseOtherPanels();

    if (!forceRestart && this.openState && this.data && this.builtTrail && season === this.seasonFilter) {
      this.panel.classList.add('open');
      this.hooks.onStateChange();
      return;
    }

    const token = ++this.loadAbort;
    this.loading = true;
    const isMobileOrFast = Boolean(this.hooks.engine.preset.mobile || this.hooks.engine.preset.detail === 'fast');
    // Pre-render the opening 2-3 stops upfront (fast launch + zero mobile tile LRU eviction),
    // then rolling lookahead continuously preloads upcoming stops ahead of the moving camera.
    const maxWarm = isMobileOrFast ? 2 : 3;

    const seasonTitles: Record<0 | 1 | 2 | 3, [string, string]> = {
      0: ["Rudeus's Journey", 'Season 1 → Season 3 (Ep. 14 "Resolve")'],
      1: ['Season 1 Journey', 'Fittoa → Demon Continent → Millis → Home'],
      2: ['Season 2 Journey', 'Northern Territories → Sharia → Begaritt Labyrinth'],
      3: ['Season 3 Journey', 'Chaos Breaker → Rikarisu → Turning Point 4'],
    };
    this.loadTitle.textContent = seasonTitles[season][0];
    this.loadSub.textContent = seasonTitles[season][1];
    this.loadFill.style.width = '6%';
    this.loadMsg.textContent = 'Loading route & elevation data…';
    this.loadEl.classList.remove('out');
    this.loadEl.classList.add('open');
    this.hooks.onStateChange();

    try {
      // 1. Load journey.json once (content-hashed with manifest.input_hash)
      if (!this.data) {
        const ih = (this.hooks.engine.store.manifest as { input_hash?: string }).input_hash;
        const url = this.hooks.terrainBase + 'journey.json' + (ih ? `?v=${ih.slice(0, 10)}` : '');
        this.data = (await (await fetchOk(url, 3, { cache: 'no-cache' })).json()) as JourneyData;
        if (token !== this.loadAbort) return;
        this.rangeEl.max = String(this.data.stops.length - 1);
        this.buildStopList();
      }

      // 2. Build 3D trail ribbons, teleport arcs & stop rings once
      if (!this.builtTrail) {
        this.loadFill.style.width = '18%';
        this.loadMsg.textContent = 'Sampling terrain heights & 3D teleport arcs…';
        await this.hooks.engine.trail3d.build(this.data);
        if (token !== this.loadAbort) return;
        this.builtTrail = true;
      }

      this.seasonFilter = season;
      const range = this.seasonBounds(season);
      const startIdx = range[0];
      const warmList = preloadWindowIndices(this.data, startIdx, maxWarm, range[1]);

      // 3. Pre-fetch & pre-build terrain tiles and 3D towns for the opening stops
      for (let i = 0; i < warmList.length; i++) {
        if (token !== this.loadAbort) return;
        const si = warmList[i];
        const st = this.data.stops[si];
        const pct = 22 + Math.round(((i + 0.5) / Math.max(1, warmList.length)) * 68);
        this.loadFill.style.width = `${pct}%`;
        this.loadMsg.textContent = `Pre-rendering ${st.title}… (${i + 1} / ${warmList.length})`;
        await this.ensureStopPreloaded(si);
      }
      if (token !== this.loadAbort) return;

      // 4. Activate Trail3D, set initial camera & era, and render one warm frame behind the loading card
      this.loadFill.style.width = '94%';
      this.loadMsg.textContent = 'Warming shaders & starting camera…';
      this.progress = startIdx;
      this.follow = true;
      this.phase = 'hold';
      this.holdElapsed = 0;
      this.legHeldMs = 0;
      this.openState = true;
      this.playing = true;
      this.lastTick = performance.now();

      this.hooks.engine.trail3d.setActive(true);
      this.applyProgress(true);
      await this.hooks.warmFrame();
      if (token !== this.loadAbort) return;

      this.loadFill.style.width = '100%';
      this.syncTabs();
      this.syncControls();
      this.panel.classList.add('open');
      this.hooks.onStateChange();

      // Fade out the Journey Loading Screen cleanly
      this.loadEl.classList.add('out');
      window.setTimeout(() => {
        if (token === this.loadAbort) this.loadEl.classList.remove('open', 'out');
      }, 300);

      // Start smoothly moving toward stop + 1 after a clean 2.2s hero beat at the opening stop
      this.holdElapsed = Math.max(0, HOLD_MS - 2200);
      this.lastTick = performance.now();
      this.loading = false;
      this.queueLookahead(startIdx);
      this.hooks.kick();
    } catch (err) {
      console.error('Journey preload failed:', err);
      this.loading = false;
      this.loadEl.classList.remove('open', 'out');
      this.hooks.onStateChange();
    }
  }

  private seasonBounds(season: 0 | 1 | 2 | 3): [number, number] {
    if (!this.data || season === 0) return [0, Math.max(0, (this.data?.stops.length ?? 1) - 1)];
    const s = this.data.seasons.find(x => x.id === season);
    return s ? [s.start, s.end] : [0, this.data.stops.length - 1];
  }

  private async selectSeason(season: 0 | 1 | 2 | 3) {
    if (!this.data) { await this.open(season, true); return; }
    const [start, end] = this.seasonBounds(season);
    const isMobileOrFast = Boolean(this.hooks.engine.preset.mobile || this.hooks.engine.preset.detail === 'fast');
    const needWarm = preloadWindowIndices(this.data, start, isMobileOrFast ? 2 : 3, end)
      .filter(i => !this.preloadedStops.has(i));
    if (needWarm.length >= 1) {
      // Quick targeted pre-render loading screen for the newly picked season
      await this.open(season, true);
      return;
    }
    this.seasonFilter = season;
    this.syncTabs();
    this.progress = start;
    this.follow = true;
    this.phase = 'hold';
    this.holdElapsed = Math.max(0, HOLD_MS - 2200);
    this.playing = true;
    this.lastTick = performance.now();
    this.applyProgress(true);
    this.syncControls();
    this.queueLookahead(start);
    this.hooks.kick();
  }

  private stopView(idx: number): View {
    const st = this.data!.stops[idx];
    const base = this.hooks.homeView();
    return {
      target: [st.at[0], st.at[1]],
      dist: Math.min(st.view.dist, base.dist),
      pitch: st.view.pitch,
      heading: st.view.heading,
      roll: 0,
      fov: base.fov,
      lift: st.view.lift ?? st.lift,
    };
  }

  private ensureStopPreloaded(idx: number): Promise<void> {
    if (!this.data || idx < 0 || idx >= this.data.stops.length) return Promise.resolve();
    if (this.preloadedStops.has(idx)) return Promise.resolve();
    let p = this.prefetching.get(idx);
    if (!p) {
      const st = this.data.stops[idx];
      const prevEra = this.lastEraYear;
      // Ensure town year includes this stop's era during prefetch so Fittoa Refugee Camp / Roa build accurately
      this.hooks.engine.towns.setDate(st.eraYear);
      p = this.hooks.engine.prefetch(this.stopView(idx))
        .then(() => { this.preloadedStops.add(idx); })
        .catch(() => { this.preloadedStops.add(idx); })
        .finally(() => {
          this.prefetching.delete(idx);
          if (this.openState && prevEra !== null) this.hooks.engine.towns.setDate(prevEra);
        });
      this.prefetching.set(idx, p);
    }
    return p;
  }

  /** Rolling background lookahead prefetch so upcoming destinations are always ready before arrival. */
  private queueLookahead(fromIndex: number) {
    if (!this.data) return;
    const isMobileOrFast = Boolean(this.hooks.engine.preset.mobile || this.hooks.engine.preset.detail === 'fast');
    const ahead = isMobileOrFast ? 2 : 3;
    const [, end] = this.seasonBounds(this.seasonFilter);
    for (let k = 1; k <= ahead; k++) {
      const i = fromIndex + k;
      if (i <= end && i < this.data.stops.length) void this.ensureStopPreloaded(i);
    }
  }

  private buildStopList() {
    if (!this.data) return;
    this.listEl.innerHTML = '';
    this.listRows = [];
    for (const s of this.data.seasons) {
      const sh = el('div', 'mt-jlist-s');
      sh.innerHTML = `<i style="background:${s.color}"></i><span>${esc(s.label)} — ${esc(s.sub)}</span>`;
      sh.style.color = s.color;
      this.listEl.append(sh);
      for (let i = s.start; i <= s.end; i++) {
        const st = this.data.stops[i];
        const row = el('button', `mt-jitem s${st.season}`);
        row.type = 'button';
        row.innerHTML = `<span class="n">${i + 1}</span><div><b>${esc(st.title)}</b><small>${esc(st.ep)} · ${esc(st.age)}</small></div>`;
        row.addEventListener('click', () => this.jumpToStop(i, false));
        this.listEl.append(row);
        this.listRows.push(row);
      }
    }
  }

  private scrollListToCurrent() {
    const idx = this.currentStopIndex();
    this.listRows[idx]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  private currentStopIndex(): number {
    if (!this.data) return 0;
    const head = sampleJourneyHead(this.data, this.progress);
    return head.u > 0.65 ? head.nextIndex : head.stopIndex;
  }

  private currentStop(): JourneyStopData | null {
    if (!this.data) return null;
    return this.data.stops[this.currentStopIndex()] ?? null;
  }

  private togglePlay() {
    if (!this.data) return;
    const [start, end] = this.seasonBounds(this.seasonFilter);
    if (!this.playing) {
      if (this.progress >= end - 0.001) {
        this.progress = start;
        this.applyProgress(true);
      }
      this.playing = true;
      this.follow = true;
      this.phase = this.progress % 1 > 0.001 ? 'glide' : 'glide';
      this.holdElapsed = 0;
      this.legHeldMs = 0;
      this.lastTick = performance.now();
      this.queueLookahead(Math.floor(this.progress));
    } else {
      this.playing = false;
    }
    this.syncControls();
    this.hooks.kick();
  }

  private jumpRelative(delta: number) {
    if (!this.data) return;
    const cur = Math.round(this.progress);
    const next = Math.max(0, Math.min(this.data.stops.length - 1, cur + delta));
    this.jumpToStop(next, false);
  }

  private jumpToStop(idx: number, autoPlay: boolean) {
    if (!this.data) return;
    this.progress = Math.max(0, Math.min(this.data.stops.length - 1, idx));
    this.playing = autoPlay;
    this.follow = true;
    this.phase = 'hold';
    this.holdElapsed = 0;
    this.legHeldMs = 0;
    this.lastTick = performance.now();
    void this.ensureStopPreloaded(idx);
    this.queueLookahead(idx);
    this.applyProgress(true);
    this.syncControls();
    this.hooks.kick();
  }

  /** Step continuous journey animation from viewer.ts pump() on every animation frame. */
  step(now: number) {
    if (!this.openState || !this.playing || !this.data) return;
    const rawDt = Math.max(0, now - this.lastTick);
    this.lastTick = now;
    const spd = SPEEDS[this.speedIdx];
    const [, end] = this.seasonBounds(this.seasonFilter);

    if (this.phase === 'hold') {
      const holdDt = Math.min(600, rawDt);
      if (this.progress >= end - 1e-4) {
        this.playing = false;
        this.holdFill.style.width = '100%';
        this.syncControls();
        return;
      }
      this.holdElapsed += holdDt * spd;
      this.holdFill.style.width = `${Math.min(100, (this.holdElapsed / HOLD_MS) * 100).toFixed(1)}%`;
      if (this.holdElapsed >= HOLD_MS) {
        this.phase = 'glide';
        this.holdElapsed = 0;
        this.legHeldMs = 0;
        this.holdFill.style.width = '0%';
        const curIdx = Math.floor(this.progress + 1e-4);
        this.queueLookahead(curIdx);
      } else {
        return;
      }
    }

    // Glide smoothly from curIdx -> curIdx + 1
    const dt = Math.min(250, rawDt);
    const curIdx = Math.min(end - 1, Math.floor(this.progress));
    const nextIdx = curIdx + 1;
    const dur = transitionDurationMs(this.data, curIdx);
    const frac = this.progress - curIdx;

    // If arrival town isn't preloaded yet near the end of the glide, ease gently until ready (max 4.5s)
    let rate = 1;
    const destReady = this.preloadedStops.has(nextIdx);
    if (!destReady && frac > 0.62) {
      rate = Math.max(0.08, (0.82 - frac) / 0.2);
      this.legHeldMs += dt;
      if (this.legHeldMs > 4500) this.preloadedStops.add(nextIdx);
    }

    const nextP = Math.min(nextIdx, this.progress + (dt * spd * rate) / dur);
    this.progress = nextP;
    this.applyProgress(this.follow);

    if (nextP >= nextIdx - 1e-5) {
      this.progress = nextIdx;
      this.phase = 'hold';
      this.holdElapsed = 0;
      this.legHeldMs = 0;
      this.applyProgress(this.follow);
      this.queueLookahead(nextIdx);
      if (nextIdx >= end) {
        this.playing = false;
        this.holdFill.style.width = '100%';
        this.syncControls();
      }
    }
  }

  /** Apply current progress to Trail3D, town era, optional Follow Camera, and live Story Card UI. */
  private applyProgress(moveCamera: boolean) {
    if (!this.data) return;
    const [seasonStart] = this.seasonBounds(this.seasonFilter);
    const dimBefore = this.seasonFilter === 0 ? 0 : seasonStart;
    this.hooks.engine.trail3d.setState(this.progress, dimBefore);

    const head = sampleJourneyHead(this.data, this.progress);
    const activeIdx = head.u > 0.65 ? head.nextIndex : head.stopIndex;
    const st = this.data.stops[activeIdx];

    if (st.eraYear !== this.lastEraYear) {
      this.lastEraYear = st.eraYear;
      this.hooks.engine.towns.setDate(st.eraYear);
    }

    if (moveCamera && this.follow) {
      const home = this.hooks.homeView();
      const cam = journeyCameraAt(this.data, this.progress, home.dist, 0);
      const cur = this.hooks.getView();
      const nextView: View = {
        ...cur,
        target: cam.target,
        dist: cam.dist,
        pitch: cam.pitch,
        heading: cam.heading,
      };
      if (cam.lift > 1e-5) nextView.lift = cam.lift;
      else delete nextView.lift;
      this.hooks.setView(nextView);
    }

    this.rangeEl.value = this.progress.toFixed(3);
    if (head.km !== this.lastKmRendered) {
      this.lastKmRendered = head.km;
      this.kmChip.textContent = formatKm(head.km);
    }
    this.tpChip.textContent = head.teleports ? `${head.teleports} Teleport${head.teleports === 1 ? '' : 's'}` : '0 Teleports';

    if (activeIdx !== this.lastStopRendered) {
      this.lastStopRendered = activeIdx;
      this.renderStopCard(st);
    }
  }

  private renderStopCard(st: JourneyStopData) {
    if (!this.data) return;
    this.badgeEl.className = `mt-jbadge s${st.season}`;
    this.badgeEl.textContent = st.ep;
    this.stepEl.textContent = `${st.index + 1} / ${this.data.stops.length}`;
    this.ageEl.textContent = `${st.age} · Y.A.D. ${st.year}`;
    this.titleEl.textContent = st.title;
    this.regEl.textContent = st.region;
    this.sumEl.textContent = st.summary;
    this.modeChip.textContent = st.mode;
    this.compEl.innerHTML = `<b>Companions:</b> ${esc(st.companions)}`;
    const hasCard = Boolean(st.placeId && this.hooks.cardById.has(st.placeId));
    this.openPlaceBtn.style.display = hasCard ? '' : 'none';
    this.listRows.forEach((r, i) => r.classList.toggle('cur', i === st.index));
    if (this.listEl.classList.contains('open')) this.scrollListToCurrent();
  }

  private syncTabs() {
    const ids: (0 | 1 | 2 | 3)[] = [0, 1, 2, 3];
    this.tabBtns.forEach((b, i) => b.classList.toggle('on', ids[i] === this.seasonFilter));
    const labels: Record<0 | 1 | 2 | 3, string> = {
      0: 'Season 1 → Season 3 · Ep. 14',
      1: 'Season 1 · Fittoa to Fittoa',
      2: 'Season 2 · North & Begaritt',
      3: 'Season 3 · Chaos Breaker to TP4',
    };
    this.headSub.textContent = labels[this.seasonFilter];
  }

  private syncControls() {
    this.playBtn.textContent = this.playing ? '❚❚ Pause' : '▶ Play';
    this.followBtn.classList.toggle('on', this.follow);
    if (!this.playing) this.holdFill.style.width = '0%';
  }
}
