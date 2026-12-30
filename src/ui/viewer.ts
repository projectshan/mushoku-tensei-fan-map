/**
 * Interactive 3D World Atlas viewer UI:
 * - Touch/mouse/keyboard camera orbit, pan, pinch-zoom, and tilt with ground clearance
 * - Opening screen with 6 procedural engine-rendered scenic postcards
 * - Place directory with search, hierarchy grouping, Story Scope filter, and Place cards
 * - Integrated Rudeus 3D Journey Tracker (Season 1 to Season 3 Ep. 14)
 * - Lighting (Dawn/Day/Sunset/Night), Weather, Layer toggles, and Sharp/Fast performance presets
 */
import * as THREE from 'three';
import type { Engine } from '../core/engine.ts';
import { cameraPosition, DEFAULT_FOV, type View } from '../core/camera.ts';
import type { Weather } from '../core/weather.ts';
import { fetchOk } from '../core/tiles.ts';
import {
  akaShown,
  inSpoilerScope,
  isAreaType,
  isRoadFillerNode,
  targetViewParams,
  type Card,
} from './card_helpers.ts';
import { JOURNEY_CSS, JourneyController } from './journey_ui.ts';

export type { Card };

const TIMES: [string, number | null][] = [['Dawn', 6.2], ['Day', null], ['Sunset', 18.2], ['Night', 22]];
const WEATHERS: [string, Weather][] = [
  ['Clear', {}], ['Rain', { rain: 0.85, overcast: 0.7 }], ['Snow', { snow: 0.85, overcast: 0.5 }], ['Mist', { mist: 0.7 }], ['Overcast', { overcast: 0.9 }],
];
const DIST_MIN = 0.0015, DIST_MAX = 60, PITCH_MIN = 2, PITCH_MAX = 89;

// FLAT_FROM x the whole map's view, the camera rises toward straight down, reaching it as the whole map fills the screen
const FLAT_FROM = 0.4;
const NODE_PIN_DIST = 7;

const CSS = `


@font-face { font-family: 'MtUiTitle'; font-weight: 100 900; src: url(fonts/Lexend.woff2) format('woff2'); }
@font-face { font-family: 'MtUiText'; font-weight: 100 900; src: url(fonts/Lexend.woff2) format('woff2'); }
.mt-ui { --sky-top: #071415; --sky-mid: #15454c; --sky-low: #255c5e; --cloud: #255c5e; --cloud-shade: #173333;
  --b1: #3b7978; --b2: #255c5e; --b-ink: #eafff9; --b-glow: rgba(59,121,120,0.5); --sw-on: #3b7978; --acc: #f4bb4c; --see: #9fd6cc;
  --ink: #f6fcfa; --ink2: #c4e2dd; --head-ink: #fff; --head-sub: #ffffff; --head-ts: 0 1px 3px rgba(0,0,0,0.5);
  --panel: linear-gradient(180deg, rgba(21,69,76,0.92), rgba(7,20,21,0.92)); --card: rgba(23,51,51,0.85); --line: rgba(59,121,120,0.45);
  --edge: rgba(59,121,120,0.5); --chip: rgba(255,255,255,0.06); --round: rgba(255,255,255,0.12); --shadow: 0 10px 30px rgba(0,0,0,0.45);
  --blur: blur(16px) saturate(1.5); }
.mt-ui.noblur { --blur: none; }
.mt-ui, .mt-ui * { box-sizing: border-box; font-family: MtUiText, -apple-system, "Segoe UI", sans-serif; }
.mt-ui { position: fixed; inset: 0; pointer-events: none; color: var(--ink); -webkit-user-select: none; user-select: none; }
.mt-ui button { font: inherit; color: inherit; touch-action: manipulation; cursor: pointer; }
.mt-ui svg { display: block; }
/* the bar: one floating pill, bottom middle */
.mt-bar { position: absolute; left: 50%; bottom: max(14px, env(safe-area-inset-bottom)); transform: translateX(-50%); display: flex; gap: 4px; padding: 6px;
  border-radius: 24px; pointer-events: auto; background: var(--panel); border: 1.5px solid var(--edge); box-shadow: var(--shadow);
  backdrop-filter: var(--blur); -webkit-backdrop-filter: var(--blur); }
.mt-bar > button { display: flex; flex-direction: column; align-items: center; gap: 1px; min-width: 64px; padding: 6px 8px 5px; border: 0; border-radius: 18px;
  background: transparent; color: var(--ink); font-size: 13px; font-weight: 600; }   
.mt-bar > button svg { width: 28px; height: 28px; }
.mt-bar > button.on { background: linear-gradient(180deg, var(--b1), var(--b2)); color: var(--b-ink); box-shadow: 0 3px 10px var(--b-glow); }
/* the panels: Places (and a place's card in its place) on the left, Settings on the right; one open at a time */
.mt-side, .mt-set { position: absolute; display: none; flex-direction: column; overflow: hidden; pointer-events: auto; border-radius: 20px;
  background: var(--panel); border: 1.5px solid var(--edge); box-shadow: var(--shadow); backdrop-filter: var(--blur); -webkit-backdrop-filter: var(--blur); }
.mt-side { left: max(12px, env(safe-area-inset-left)); top: max(12px, env(safe-area-inset-top)); bottom: auto; width: 300px;
  height: min(500px, calc(100% - max(14px, env(safe-area-inset-bottom)) - 96px));
  max-height: calc(100% - max(14px, env(safe-area-inset-bottom)) - 96px); }
.mt-set { right: max(12px, env(safe-area-inset-right)); bottom: calc(max(14px, env(safe-area-inset-bottom)) + 84px); width: 316px; max-height: calc(100% - 116px); }
.mt-side.open, .mt-set.open { display: flex; }

.mt-side.fit { height: auto; }
/* compact fog-free header bar: minimal sky header for Places/Settings, clean clearance below back/close pills on cards */
.mt-head { position: relative; flex: none; min-height: 0; overflow: hidden; display: flex; flex-direction: column; justify-content: center;
  padding: 10px 46px 10px 15px; border-bottom: 1px solid var(--line);
  background: linear-gradient(180deg, var(--sky-top) 0%, var(--sky-mid) 62%, var(--sky-low) 100%); }
.mt-head.back { justify-content: flex-end; padding: 38px 15px 10px; }
.mt-set .mt-head { min-height: 0; padding: 11px 46px 11px 15px; }
.mt-head h1 { position: relative; margin: 0; z-index: 2; font: 600 19.5px/1.18 MtUiTitle, sans-serif; letter-spacing: 0;
  color: var(--head-ink); text-shadow: var(--head-ts); }
.mt-head .mt-sub { position: relative; margin: 0 0 2px 1px; z-index: 2; font-size: 11.5px; font-weight: 600; letter-spacing: 0.1px;
  color: var(--head-sub); text-shadow: var(--head-ts); line-height: 1.25; }
.mt-round { position: absolute; top: 8px; z-index: 3; height: 26px; min-width: 26px; padding: 0 9px; border-radius: 99px;
  background: var(--round); color: var(--acc); font-size: 12.5px; font-weight: 600; display: flex; align-items: center; gap: 3px; box-shadow: 0 2px 6px rgba(0,40,100,0.15);
  border: 1px solid rgba(255,255,255,0.25); }
.mt-round.close { right: 11px; padding: 0; justify-content: center; font-size: 13.5px; }
.mt-head:not(.back) .mt-round.close { top: 50%; transform: translateY(-50%); }
.mt-round.back { left: 11px; }
.mt-body { flex: 1; overflow-y: auto; -webkit-overflow-scrolling: touch; padding: 10px 12px 13px; }
.mt-search { width: 100%; height: 36px; padding: 0 13px; margin: 0 0 8px; border-radius: 99px; border: 1.5px solid var(--line); background: var(--card);
  color: var(--ink); font-size: 16px; outline: none; }
.mt-search::placeholder { color: var(--ink2); }
.mt-group { margin: 9px 2px 5px; display: flex; align-items: center; gap: 7px; font-size: 13px; font-weight: 700; letter-spacing: 0.1px; color: var(--acc); }
.mt-group i { width: 7px; height: 7px; border-radius: 2px; background: var(--acc); transform: rotate(45deg); flex: none; }
.mt-sub2 { margin: 6px 4px 4px; font-size: 13px; font-weight: 700; color: var(--ink2); }
.mt-row { display: flex; align-items: center; gap: 9px; width: 100%; text-align: left; padding: 6px 9px; margin: 0 0 5px; border-radius: 12px;
  background: var(--card); border: 1.5px solid var(--line); }
.mt-row .ic { width: 30px; height: 30px; flex: none; border-radius: 9px; display: grid; place-items: center; background: var(--chip); color: var(--acc); box-shadow: inset 0 0 0 1px var(--edge); }
.mt-row .ic svg { width: 18px; height: 18px; }
.mt-row b { display: block; font-size: 14.5px; font-weight: 700; color: var(--ink); }
.mt-row small { display: block; font-size: 12.5px; font-weight: 500; color: var(--ink2); }
.mt-row.sel { border-color: var(--acc); box-shadow: 0 0 0 3px color-mix(in srgb, var(--acc) 22%, transparent); }
/* a place's card */
.mt-see { display: inline-flex; align-items: center; gap: 6px; height: 31px; padding: 0 12px 0 10px; margin: 0 0 9px; border-radius: 99px; background: transparent;
  color: var(--see); border: 1px solid color-mix(in srgb, var(--see) 50%, transparent); font-size: 13px; font-weight: 700; }
.mt-see svg { width: 17px; height: 17px; }
.mt-desc { font-size: 14.5px; line-height: 1.52; font-weight: 400; margin: 0 2px 10px; color: var(--ink); -webkit-user-select: text; user-select: text; }
.mt-facts { display: flex; flex-wrap: wrap; gap: 5px; margin: 0 0 7px; }
.mt-facts span { padding: 3px 10px; border-radius: 99px; background: var(--chip); border: 1px solid var(--edge); font-size: 12.5px; font-weight: 600; color: var(--ink2); }
/* a phone: the bar across the bottom, the panels as sheets above it */
@media (max-width: 700px) {
  .mt-bar { left: 8px; right: 8px; transform: none; justify-content: space-between; gap: 2px; padding: 5px; }
  .mt-bar > button { min-width: 0; flex: 1; padding: 5px 1px 4px; font-size: 11px; }
  .mt-bar > button svg { width: 23px; height: 23px; }
  .mt-side, .mt-set { left: 8px; right: 8px; width: auto; top: auto; bottom: calc(max(14px, env(safe-area-inset-bottom)) + 78px); max-height: 48%; height: 48%; }
  .mt-side.fit { bottom: calc(max(14px, env(safe-area-inset-bottom)) + 78px); height: auto; max-height: 50%; }
  .mt-pop { max-width: calc(100vw - 16px); flex-wrap: wrap; justify-content: center; }
}
/* landscape phones (short viewports like 873x340): compact side card + compact floating pill bar without overlap */
@media (max-height: 500px) {
  .mt-bar { left: 50%; right: auto; transform: translateX(-50%); bottom: max(8px, env(safe-area-inset-bottom)); padding: 4px; border-radius: 18px; gap: 2px; }
  .mt-bar > button { min-width: 50px; flex: none; padding: 4px 6px 3px; font-size: 10.5px; border-radius: 14px; }
  .mt-bar > button svg { width: 18px; height: 18px; }
  .mt-pop { bottom: calc(max(8px, env(safe-area-inset-bottom)) + 56px); }
  .mt-side { left: max(10px, env(safe-area-inset-left)); right: auto; top: max(8px, env(safe-area-inset-top)); bottom: auto;
    width: min(252px, 35vw); height: calc(100% - 16px); max-height: calc(100% - 16px); border-radius: 16px; }
  .mt-side.fit { bottom: auto; height: auto; max-height: calc(100% - 16px); }
  .mt-set { left: auto; right: max(10px, env(safe-area-inset-right)); top: max(8px, env(safe-area-inset-top)); bottom: auto;
    width: min(272px, 40vw); height: auto; max-height: calc(100% - max(8px, env(safe-area-inset-bottom)) - 62px); border-radius: 16px; }
  .mt-head { padding: 7px 42px 7px 12px; }
  .mt-head.back { padding: 34px 12px 8px; }
  .mt-set .mt-head { padding: 8px 42px 8px 12px; }
  .mt-head h1 { font-size: 17.5px; }
  .mt-head .mt-sub { font-size: 10.5px; margin-bottom: 1px; }
}
@media (max-width: 880px) and (max-height: 500px) {
  .mt-side, .mt-side.fit { height: calc(100% - max(8px, env(safe-area-inset-bottom)) - 62px); max-height: calc(100% - max(8px, env(safe-area-inset-bottom)) - 62px); }
  .mt-side.fit { height: auto; }
}
/* About & Credits */
.mt-about { -webkit-user-select: text; user-select: text; }
.mt-about h3 { font-size: 13px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--acc); margin: 14px 0 6px; }
.mt-about h3:first-child { margin-top: 2px; }
.mt-about p { font-size: 14.5px; line-height: 1.55; margin: 0 0 8px; color: var(--ink2); }
.mt-about p b { color: var(--ink); }
.mt-about a { color: var(--acc); text-decoration: none; }
.mt-about a:hover { text-decoration: underline; }
.mt-about-links { display: flex; flex-wrap: wrap; gap: 7px; margin: 8px 0 12px; }
.mt-about-links a { display: inline-flex; align-items: center; gap: 5px; height: 32px; padding: 0 12px; border-radius: 99px;
  border: 1px solid rgba(244,187,76,0.42); background: rgba(244,187,76,0.1); color: #fff; font-size: 12.5px; font-weight: 700; text-decoration: none; }
.mt-about-links a:hover { background: rgba(244,187,76,0.2); border-color: var(--acc); text-decoration: none; }
.mt-intro-foot a { color: var(--acc); font-weight: 700; text-decoration: none; }
.mt-intro-foot a:hover { text-decoration: underline; }

.mt-intro { position: fixed; inset: 0; z-index: 60; pointer-events: auto; display: flex; flex-direction: column; align-items: center; justify-content: center;
  padding: max(16px, env(safe-area-inset-top)) 16px max(16px, env(safe-area-inset-bottom)); overflow-y: auto;
  background: radial-gradient(ellipse at 50% 38%, #1a545c 0%, #0d2b2f 56%, #071415 100%);
  transition: opacity 0.34s ease, visibility 0.34s ease; }
.mt-intro.out { opacity: 0; pointer-events: none; visibility: hidden; }
.mt-intro-stack { position: relative; z-index: 2; margin: auto 0; display: flex; flex-direction: column; align-items: center; gap: 12px; width: 100%; }
.mt-shot-band { display: flex; align-items: center; justify-content: center; gap: 9px; width: 100%; max-width: 540px; flex: none; }
.mt-shot { position: relative; flex: 1; min-width: 0; max-width: 172px; aspect-ratio: 16 / 10; padding: 4px; border-radius: 14px;
  border: 1.5px solid rgba(159,214,204,0.3); background: rgba(9,30,33,0.86); box-shadow: 0 12px 30px rgba(0,0,0,0.52);
  overflow: hidden; transform: rotate(var(--rot, 0deg)) translateY(var(--ty, 0px)); opacity: 0.88; cursor: default;
  transition: transform 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease, opacity 0.25s ease; }
.mt-shot img { width: 100%; height: 100%; object-fit: cover; border-radius: 10px; display: block; }
.mt-shot::after { content: ''; position: absolute; inset: 4px; border-radius: 10px; pointer-events: none;
  background: linear-gradient(180deg, rgba(7,20,21,0) 42%, rgba(7,20,21,0.88) 100%); }
.mt-shot-cap { position: absolute; left: 10px; right: 10px; bottom: 8px; z-index: 2; display: flex; align-items: flex-end; justify-content: space-between; gap: 4px; text-align: left; }
.mt-shot-cap b { display: block; font-size: 11.5px; font-weight: 700; line-height: 1.15; color: #fff; text-shadow: 0 1px 4px rgba(0,0,0,0.7); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mt-shot-cap small { display: block; font-size: 10px; font-weight: 600; color: var(--see); line-height: 1.15; }
.mt-shot-go { flex: none; font-size: 10px; font-weight: 700; color: #071415; background: var(--acc); padding: 2px 6px; border-radius: 99px; opacity: 0; transform: translateX(3px); transition: opacity 0.2s ease, transform 0.2s ease; }
.mt-intro.ready .mt-shot { opacity: 1; cursor: pointer; }
.mt-intro.ready .mt-shot:hover, .mt-intro.ready .mt-shot:focus-visible { border-color: var(--acc); box-shadow: 0 16px 36px rgba(0,0,0,0.62), 0 0 0 2px rgba(244,187,76,0.35);
  transform: rotate(0deg) translateY(-3px) scale(1.03); z-index: 5; outline: none; }
.mt-intro.ready .mt-shot:hover .mt-shot-go, .mt-intro.ready .mt-shot:focus-visible .mt-shot-go { opacity: 1; transform: translateX(0); }
.mt-shot.s0 { --rot: -3.5deg; } .mt-shot.s3 { --rot: 0deg; --ty: -3px; } .mt-shot.s2 { --rot: 3.5deg; }
.mt-shot.s1 { --rot: 3.5deg; } .mt-shot.s4 { --rot: 0deg; --ty: 3px; } .mt-shot.s5 { --rot: -3.5deg; }
@media (min-width: 961px) and (min-height: 560px) {
  .mt-intro-stack, .mt-shot-band { display: contents; }
  .mt-shot { position: absolute; flex: none; width: clamp(168px, 18.5vw, 250px); max-width: none; z-index: 2; padding: 5px; border-radius: 16px;
    animation: mtFloat 7s ease-in-out infinite; animation-delay: var(--del, 0s); }
  .mt-shot img, .mt-shot::after { border-radius: 11px; }
  .mt-shot::after { inset: 5px; }
  .mt-shot-cap { left: 13px; right: 13px; bottom: 10px; }
  .mt-shot-cap b { font-size: 13px; } .mt-shot-cap small { font-size: 11.5px; } .mt-shot-go { font-size: 11px; padding: 2px 8px; }
  .mt-shot.s0 { top: max(22px, 5%); left: max(18px, calc(50% - 236px - clamp(168px, 18.5vw, 250px))); --rot: -4deg; --del: 0s; }
  .mt-shot.s1 { top: 50%; left: max(12px, calc(50% - 262px - clamp(168px, 18.5vw, 250px))); --rot: 2deg; --ty: -50%; --del: -2.2s; }
  .mt-shot.s2 { bottom: max(22px, 5%); left: max(18px, calc(50% - 236px - clamp(168px, 18.5vw, 250px))); --rot: 3.5deg; --del: -4.4s; }
  .mt-shot.s3 { top: max(22px, 5%); right: max(18px, calc(50% - 236px - clamp(168px, 18.5vw, 250px))); --rot: 4deg; --del: -1.1s; }
  .mt-shot.s4 { top: 50%; right: max(12px, calc(50% - 262px - clamp(168px, 18.5vw, 250px))); --rot: -2deg; --ty: -50%; --del: -3.3s; }
  .mt-shot.s5 { bottom: max(22px, 5%); right: max(18px, calc(50% - 236px - clamp(168px, 18.5vw, 250px))); --rot: -3.5deg; --del: -5.5s; }
  .mt-intro.ready .mt-shot:hover, .mt-intro.ready .mt-shot:focus-visible { transform: rotate(0deg) translateY(calc(var(--ty, 0px) - 4px)) scale(1.04); }
}
@keyframes mtFloat { 0%, 100% { transform: translateY(var(--ty, 0px)) rotate(var(--rot, 0deg)); } 50% { transform: translateY(calc(var(--ty, 0px) - 5px)) rotate(var(--rot, 0deg)); } }
.mt-intro-card { position: relative; z-index: 3; max-width: 392px; width: 100%; text-align: center; padding: 24px 22px 18px;
  border-radius: 26px; background: linear-gradient(180deg, rgba(21,69,76,0.82), rgba(7,20,21,0.92));
  border: 1.5px solid rgba(159,214,204,0.28); box-shadow: 0 20px 60px rgba(0,0,0,0.58);
  backdrop-filter: var(--blur); -webkit-backdrop-filter: var(--blur); }
.mt-sigil { width: 84px; height: 84px; margin: 0 auto 12px; color: var(--acc); filter: drop-shadow(0 0 14px rgba(244,187,76,0.35)); }
.mt-sigil .mt-spin { transform-origin: 60px 60px; animation: mtSpin 28s linear infinite; }
.mt-sigil .mt-spin-rev { transform-origin: 60px 60px; animation: mtSpinRev 20s linear infinite; }
@keyframes mtSpin { to { transform: rotate(360deg); } }
@keyframes mtSpinRev { to { transform: rotate(-360deg); } }
.mt-intro-kicker { font-size: 11.5px; font-weight: 700; letter-spacing: 0.14em; color: var(--acc); margin-bottom: 5px; }
.mt-intro-card h1 { margin: 0 0 7px; font: 700 26px/1.15 MtUiTitle, sans-serif; color: #fff; text-shadow: 0 2px 10px rgba(0,0,0,0.45); }
.mt-intro-sub { margin: 0 0 16px; font-size: 14px; line-height: 1.45; color: var(--ink2); }
.mt-intro-act { min-height: 54px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; margin-bottom: 14px; }
.mt-intro-load { display: flex; flex-direction: column; align-items: center; gap: 9px; width: 220px; }
.mt-intro-bar { position: relative; width: 100%; height: 6px; border-radius: 99px; overflow: hidden; background: rgba(159,214,204,0.18); }
.mt-intro-bar i { position: absolute; inset: 0 auto 0 0; width: 42%; border-radius: 99px;
  background: linear-gradient(90deg, var(--see), var(--acc)); animation: mtBar 1.35s ease-in-out infinite; }
@keyframes mtBar { 0% { transform: translateX(-110%); } 100% { transform: translateX(260%); } }
.mt-intro-msg { font-size: 13px; font-weight: 600; color: var(--see); }
.mt-enter { display: none; align-items: center; justify-content: center; height: 46px; padding: 0 30px; border-radius: 99px; border: 0;
  background: linear-gradient(180deg, #f8c864, #d89628); color: #071415; font-size: 15.5px; font-weight: 700; letter-spacing: 0.01em;
  box-shadow: 0 6px 24px rgba(244,187,76,0.42), inset 0 1px 0 rgba(255,255,255,0.45); transition: transform 0.14s ease, box-shadow 0.14s ease; }
.mt-enter:hover { transform: translateY(-1px); box-shadow: 0 8px 28px rgba(244,187,76,0.55); }
.mt-enter:active { transform: translateY(1px); }
.mt-intro-tap { display: none; font-size: 12px; font-weight: 600; color: var(--see); }
.mt-intro.ready .mt-intro-load { display: none; }
.mt-intro.ready .mt-enter { display: inline-flex; }
.mt-intro.ready .mt-intro-tap { display: block; }
.mt-intro-hint { margin: 0 0 8px; font-size: 12px; line-height: 1.4; color: var(--ink2); opacity: 0.88; }
.mt-intro-foot { font-size: 11px; line-height: 1.4; color: var(--see); opacity: 0.8; }
@media (max-width: 700px) {
  .mt-intro { gap: 10px; }
  .mt-intro-card { padding: 18px 16px 14px; border-radius: 22px; }
  .mt-sigil { width: 68px; height: 68px; margin-bottom: 9px; }
  .mt-intro-card h1 { font-size: 22px; }
  .mt-intro-sub { margin-bottom: 12px; font-size: 13px; }
  .mt-intro-act { margin-bottom: 10px; }
  .mt-shot-cap { left: 7px; right: 7px; bottom: 6px; }
  .mt-shot-cap b { font-size: 10px; } .mt-shot-cap small { font-size: 9px; } .mt-shot-go { display: none; }
}
`;

// bar's icons: a map scroll, a compass rose, a magic lantern, a cloud with a wind curl, a magic circle
const EMB = (d: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = {
  map: EMB('<rect x="3.5" y="3" width="17" height="3.2" rx="1.6" fill="currentColor" fill-opacity=".22"/><rect x="3.5" y="17.8" width="17" height="3.2" rx="1.6" fill="currentColor" fill-opacity=".22"/><path d="M5.5 6.2v11.6M18.5 6.2v11.6"/><path d="M8 15.2c1.6-.6 2.2-2.8 4-2.8s2.6-1.6 3.2-3" stroke-dasharray="1.3 1.7"/><path d="M14.6 8l2 2M16.6 8l-2 2"/>'),
  places: EMB('<circle cx="12" cy="12" r="8.8" stroke-opacity=".45"/><path d="M12 2.2l2.3 7.5 7.5 2.3-7.5 2.3-2.3 7.5-2.3-7.5L2.2 12l7.5-2.3z"/><path d="M12 2.2l2.3 7.5L12 12z" fill="currentColor"/><path d="M12 21.8l-2.3-7.5L12 12z" fill="currentColor" fill-opacity=".35"/>'),
  journey: EMB('<circle cx="5.2" cy="18.2" r="2.2" fill="currentColor" fill-opacity=".45"/><path d="M7.1 16.8c2.6-1.6 1.5-5.6 4.8-6.4 2.4-.6 3.5-2 4.6-4.2" stroke-dasharray="2.1 2.2"/><path d="M17.8 3.2l1.1 2.8 2.9 1.1-2.9 1.1-1.1 2.8-1.1-2.8-2.9-1.1 2.9-1.1z" fill="currentColor" fill-opacity=".85"/>'),
  light: EMB('<path d="M12 1.8v1.8"/><path d="M8.6 5.2h6.8l-1.2 1.6H9.8z" fill="currentColor" fill-opacity=".22"/><rect x="7.6" y="6.8" width="8.8" height="10.6" rx="2.2"/><path d="M12 15.4c-1.3 0-2.1-.9-2.1-2 0-1.5 2.1-3.3 2.1-3.3s2.1 1.8 2.1 3.3c0 1.1-.8 2-2.1 2z" fill="currentColor" fill-opacity=".55"/><path d="M8.6 17.4h6.8l1.2 2.6H7.4z" fill="currentColor" fill-opacity=".22"/><path d="M3.6 10.5h1.6M18.8 10.5h1.6M4.6 6.6l1.2.9M19.4 6.6l-1.2.9" stroke-opacity=".6"/>'),
  weather: EMB('<path d="M6.8 14.6a3.1 3.1 0 01.2-6.2 4.7 4.7 0 019-1 3.5 3.5 0 011.9 6.6" fill="currentColor" fill-opacity=".18"/><path d="M2.8 17.4h11.4a2.2 2.2 0 10-2.2-2.2"/><path d="M5.5 20.4h9.2a1.7 1.7 0 11-1.7 1.7" stroke-opacity=".7"/>'),
  settings: EMB('<circle cx="12" cy="12" r="9.2"/><circle cx="12" cy="12" r="6.4" stroke-dasharray="1.1 1.7" stroke-width="1.3"/><path d="M12 5.6l5.5 9.6H6.5zM12 18.4L6.5 8.8h11z" stroke-width="1.2"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/>'),
};
// the place list's small icons, by the kind of place
const KIND = {
  castle: EMB('<path d="M4 20V9l2.5 1.5V7h3v3L12 8l2.5 2V7h3v3.5L20 9v11z"/><path d="M10 20v-4h4v4"/>'),
  city: EMB('<path d="M3 20h18M5 20V10l4-3 4 3v10M13 20v-7h6v7"/><path d="M8 13h2M8 16h2"/>'),
  village: EMB('<path d="M4 20V11l5-4 5 4v9M14 20v-6h6v6M2 20h20"/><path d="M8 20v-4h2v4"/>'),
  port: EMB('<circle cx="12" cy="5" r="2"/><path d="M12 7v13M8 11h8M5 14a7 7 0 0014 0"/>'),
  site: EMB('<path d="M4 20h16M6.5 20V9.5M11 20v-8.5M15.5 20V7.5M5.5 9.5h2M10 11.5h2M14.5 7.5h2"/><path d="M18.5 20v-4.5" stroke-opacity=".6"/>'),
};
function typeIcon(c: { type?: string; town?: { kit_label?: string } }) {
  const t = `${c.type ?? ''} ${c.town?.kit_label ?? ''}`;
  return /capital|castle|fort/i.test(t) ? KIND.castle : /port/i.test(t) ? KIND.port : /village|camp/i.test(t) ? KIND.village : /city|town/i.test(t) ? KIND.city : KIND.site;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const smooth = (x: number) => x * x * x * (x * (6 * x - 15) + 10);

export function viewString(v: View): string {
  const f = (n: number, d: number) => Number(n.toFixed(d)).toString();
  return [f(v.target[0], 5), f(v.target[1], 5), f(v.dist, 5), f(((v.heading % 360) + 360) % 360, 1), f(v.pitch, 1), f(v.roll ?? 0, 1), f(v.fov ?? DEFAULT_FOV, 1), ...(v.lift ? [f(v.lift, 5)] : [])].join(',');
}

const SUB_PIN_DIST = 0.4;

export async function startViewer(engine: Engine, canvas: HTMLCanvasElement, terrainBase: string, start?: View, restarted?: string) {
  const urlParams = new URLSearchParams(location.search);
  const store = engine.store;
  const baseSpeed = { ...engine.speed };
  const frame: [number, number, number, number] = (store.manifest as { frame: [number, number, number, number] }).frame;
  const ih = (store.manifest as { input_hash?: string }).input_hash;
  const cards: Card[] = (await (await fetchOk(terrainBase + 'cards.json' + (ih ? `?v=${ih.slice(0, 10)}` : ''), 3, { cache: 'no-cache' })).json()).cards;
  const cardById = new Map(cards.map(c => [c.id, c]));
  const built = cards.filter(c => c.built);
  const pinned = built.filter(c => !c.no_pin);
  // the whole map, flat: straight down from above, north up, the frame filling the screen (the start without a view
  // in the address, and the Map button)
  const homeView = (): View => {
    const fov = view?.fov ?? 50, aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    const fw = frame[2] - frame[0], fh = frame[3] - frame[1];
    const dist = clamp((Math.max(fh, fw / aspect) * 1.04) / (2 * Math.tan((fov * Math.PI) / 360)), DIST_MIN, DIST_MAX);
    return { target: [(frame[0] + frame[2]) / 2, (frame[1] + frame[3]) / 2], dist, heading: 0, pitch: PITCH_MAX, roll: 0, fov };
  };
  let view: View = undefined as unknown as View;
  view = start ?? homeView();
  // the lowest the camera may look at this zoom: free up close, rising to straight down at the whole map's view
  const pitchFloor = () => {
    const home = homeView().dist, x = clamp(Math.log(view.dist / (home * FLAT_FROM)) / Math.log(1 / FLAT_FROM), 0, 1);
    return PITCH_MIN + (PITCH_MAX - PITCH_MIN) * x * x * (3 - 2 * x);
  };

  // once its destination is loaded (until then it slows and hovers on its last stretch), last the clock at the last step
  type Flight = { from: View; to: View; ms: number; bump: number; p: number; last: number; ready: boolean; held: number };
  let time: number | null = null, weather: Weather = {}, layers = new Set(['towns', 'labels', 'roads', 'trees']);
  let spoilerScope: string | null = (() => {
    const fromUrl = urlParams.get('scope');
    if (fromUrl) return fromUrl;
    try { return localStorage.getItem('mt-scope') === 'part1' ? 'part1' : null; } catch { return null; }
  })();
  engine.setLabelOptions({ scope: spoilerScope });
  let dirty = true, busy = false, flight: Flight | null = null;

  let loadedT = 0;
  const LOADED_MS = 120;
  const SETTLE_MS = 250;
  const MOVING_PX = 750_000;
  const lowScale = () => Math.min(0.5, Math.round(100 * Math.sqrt(MOVING_PX / Math.max(1, canvas.width * canvas.height))) / 100);
  let pendingMove = false, lowShown = false, settleT = 0;

  const applyLayers = () => engine.setLayers({
    countries: layers.has('countries'), 'race-lands': layers.has('race-lands'), 'roads-canon': layers.has('roads'),
    'roads-filler': layers.has('roads'), towns: layers.has('towns'), labels: layers.has('labels'), trees: layers.has('trees'),
  });
  applyLayers();

  const style = el('style'); style.textContent = CSS + JOURNEY_CSS; document.head.appendChild(style);
  const ui = el('div', 'mt-ui'), pins = el('div', 'mt-pins'), bar = el('div', 'mt-bar');
  const side = el('div', 'mt-side'), setPanel = el('div', 'mt-set'), toast = el('div', 'mt-toast'), busyDot = el('div', 'mt-busy');
  const lightPop = el('div', 'mt-pop'), weatherPop = el('div', 'mt-pop');
  ui.append(pins, side, setPanel, lightPop, weatherPop, bar, toast, busyDot);
  document.body.appendChild(ui);
  const btn = (label: string, on: () => void, cls = '') => { const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', on); return b; };

  const head = (title: string, sub: string, o: { back?: () => void; backLabel?: string; close: () => void; small?: boolean }) => {

    const h = el('div', o.back ? 'mt-head back' : 'mt-head');
    if (sub) h.append(el('div', 'mt-sub', sub));
    h.append(el('h1', '', title));
    if (o.back) h.append(btn(o.backLabel ?? '‹ Places', o.back, 'mt-round back'));
    h.append(btn('✕', o.close, 'mt-round close'));
    return h;
  };

  const INTRO_SCENES: { img: string; title: string; sub: string; view: View; time: number | null }[] = [
    { img: 'intro/p1.webp', title: 'Sharia', sub: 'Night', view: { target: [7.8935, 4.4718], dist: 0.022, heading: 88, pitch: 11, roll: 0, fov: 50 }, time: 22 },
    { img: 'intro/p2.webp', title: 'Buena Village', sub: 'Day', view: { target: [8.78, 8.402], dist: 0.028, heading: 18, pitch: 17, roll: 0, fov: 50 }, time: null },
    { img: 'intro/p3.webp', title: 'Capital of Ars', sub: 'Sunset', view: { target: [5.69394, 10.43066], dist: 0.085, heading: 35, pitch: 19, roll: 0, fov: 50 }, time: 18.2 },
    { img: 'intro/p4.webp', title: 'Millishion', sub: 'Dawn', view: { target: [36.79009, 24.38485], dist: 0.072, heading: 215, pitch: 21, roll: 0, fov: 50 }, time: 6.2 },
    { img: 'intro/p5.webp', title: 'Rikarisu', sub: 'Demon Continent', view: { target: [40.32791, 5.13335], dist: 0.068, heading: 325, pitch: 24, roll: 0, fov: 50 }, time: null },
    { img: 'intro/p6.webp', title: 'Chaos Breaker', sub: 'Sky Fortress', view: { target: [7.96, 4.41], dist: 0.062, heading: 135, pitch: 10, roll: 0, fov: 50, lift: 0.1 }, time: null },
  ];
  const shotBtn = (i: number) => {
    const s = INTRO_SCENES[i];
    return `<button type="button" class="mt-shot s${i}" data-scene="${i}" aria-label="Jump to ${esc(s.title)} (${esc(s.sub)})">`
      + `<img src="${esc(s.img)}" alt="${esc(s.title)} — ${esc(s.sub)}" loading="eager" decoding="async">`
      + `<span class="mt-shot-cap"><span><b>${esc(s.title)}</b><small>${esc(s.sub)}</small></span><span class="mt-shot-go">Fly &#8250;</span></span>`
      + `</button>`;
  };
  const showIntro = !restarted || urlParams.get('intro') === '1';
  const introStart = performance.now();
  let introEl: HTMLElement | null = null;
  let introBtn: HTMLButtonElement | null = null;
  let introMsg: HTMLElement | null = null;
  let introDone = !showIntro, firstFrameMs: number | null = null, introTimer = 0;
  const setIntroReady = () => {
    if (introDone || !introEl) return;
    introDone = true;
    clearTimeout(introTimer);
    introEl.classList.add('ready');
  };
  const dismissIntro = () => {
    if (!introEl) return;
    const ref = introEl;
    introEl = null;
    ref.classList.add('out');
    kick();
    window.setTimeout(() => ref.remove(), 360);
  };
  if (showIntro) {
    introEl = el('div', 'mt-intro');
    introEl.setAttribute('role', 'dialog');
    introEl.setAttribute('aria-modal', 'true');
    introEl.setAttribute('aria-label', 'World of Mushoku Tensei Opening Screen');
    introEl.innerHTML = `<div class="mt-intro-stack">`
      + `<div class="mt-shot-band top">${shotBtn(0)}${shotBtn(3)}${shotBtn(2)}</div>`
      + `<div class="mt-intro-card">`
      + `<svg class="mt-sigil" viewBox="0 0 120 120" fill="none" stroke="currentColor">`
      + `<circle cx="60" cy="60" r="52" stroke-width="1.5" stroke-opacity="0.75"/>`
      + `<circle cx="60" cy="60" r="46" stroke-width="1.2" stroke-dasharray="2.5 4.2" class="mt-spin"/>`
      + `<circle cx="60" cy="60" r="35" stroke="#9fd6cc" stroke-width="1.1" stroke-opacity="0.7"/>`
      + `<g class="mt-spin-rev"><polygon points="60,22 93,79 27,79" stroke-width="1.4" stroke-opacity="0.9"/><polygon points="60,98 27,41 93,41" stroke="#9fd6cc" stroke-width="1.4" stroke-opacity="0.85"/></g>`
      + `<circle cx="60" cy="60" r="9" stroke-width="1.5"/><circle cx="60" cy="60" r="3.2" fill="currentColor" stroke="none"/></svg>`
      + `<div class="mt-intro-kicker">UNOFFICIAL 3D FAN ATLAS</div>`
      + `<h1>World of Mushoku Tensei</h1>`
      + `<p class="mt-intro-sub">Explore the Six-Faced World from orbit down to every town.</p>`
      + `<div class="mt-intro-act"><div class="mt-intro-load"><div class="mt-intro-bar"><i></i></div><span class="mt-intro-msg">Preparing terrain &amp; shaders…</span></div>`
      + `<button type="button" class="mt-enter">Enter the World</button><span class="mt-intro-tap">Or tap any postcard to jump straight there</span></div>`
      + `<p class="mt-intro-hint">Drag to pan · Pinch or scroll to zoom · Two fingers or right-drag to tilt</p>`
      + `<div class="mt-intro-foot">Fan-made by <a href="https://www.youtube.com/channel/UC3S1VdWZdgb0bqEZ5DX6V-A" target="_blank" rel="noopener noreferrer">Shanjeeverse</a> · © Rifujin na Magonote / KADOKAWA (Unofficial)</div>`
      + `</div>`
      + `<div class="mt-shot-band bot">${shotBtn(1)}${shotBtn(4)}${shotBtn(5)}</div>`
      + `</div>`;
    ui.appendChild(introEl);
    introMsg = introEl.querySelector('.mt-intro-msg');
    introBtn = introEl.querySelector('.mt-enter');
    introBtn?.addEventListener('click', dismissIntro);
    introEl.querySelectorAll<HTMLButtonElement>('.mt-shot').forEach(b => {
      b.addEventListener('click', () => {
        if (!introDone) return;
        const sc = INTRO_SCENES[Number(b.dataset.scene)];
        if (!sc) return;
        time = sc.time;
        timeBtns.forEach((tb, idx) => tb.classList.toggle('on', TIMES[idx][1] === time));
        flight = null;
        view = { ...sc.view, target: [sc.view.target[0], sc.view.target[1]] };
        void preload(view);
        kick();
        dismissIntro();
      });
    });
    window.setTimeout(setIntroReady, 20000);
  }

  // the bar: Map · Places · Journey · Light · Weather · Settings
  const barBtn = (key: keyof typeof ICON, label: string, on: () => void) => {
    const b = el('button'); b.type = 'button'; b.innerHTML = `${ICON[key]}<span>${label}</span>`; b.addEventListener('click', on); bar.appendChild(b); return b;
  };
  let journeyCtl: JourneyController | null = null;
  barBtn('map', 'Map', () => { closeAll(); journeyCtl?.onUserInteract(); flyHome(); }).title = 'Back to the whole map';
  const placesBtn = barBtn('places', 'Places', () => (side.classList.contains('open') ? closeSide() : openList()));
  const journeyBtn = barBtn('journey', 'Journey', () => {
    if (!journeyCtl) return;
    if (journeyCtl.isPanelOpen) journeyCtl.close();
    else void journeyCtl.open();
  });
  journeyBtn.title = "Track Rudeus's Journey (Season 1 → Season 3)";
  const lightBtn = barBtn('light', 'Light', () => togglePop(lightPop, lightBtn));
  const weatherBtn = barBtn('weather', 'Weather', () => togglePop(weatherPop, weatherBtn));
  const setBtn = barBtn('settings', 'Settings', () => (setPanel.classList.contains('open') ? closeSet() : openSet()));
  // one panel at a time: Places (or a card in its place), Journey, or Settings; the Light and Weather rows close Settings (and, on a
  // phone, the sheet: there is no room for both)
  const phone = () => innerWidth <= 700 || innerHeight <= 500;
  const sync = () => {
    placesBtn.classList.toggle('on', side.classList.contains('open'));
    journeyBtn.classList.toggle('on', Boolean(journeyCtl?.isOpen || journeyCtl?.isLoading));
    setBtn.classList.toggle('on', setPanel.classList.contains('open'));
    lightBtn.classList.toggle('on', lightPop.classList.contains('open'));
    weatherBtn.classList.toggle('on', weatherPop.classList.contains('open'));
  };
  function closePops() { lightPop.classList.remove('open'); weatherPop.classList.remove('open'); sync(); }
  function closeSide() { keepListScroll(); side.classList.remove('open'); sync(); }
  function closeSet() { setPanel.classList.remove('open'); sync(); }
  function closeAll() { side.classList.remove('open'); setPanel.classList.remove('open'); journeyCtl?.hidePanelOnly(); closePops(); }
  function showSide() { setPanel.classList.remove('open'); journeyCtl?.hidePanelOnly(); if (phone()) closePops(); side.classList.add('open'); sync(); }
  function openSet() { side.classList.remove('open'); journeyCtl?.hidePanelOnly(); closePops(); setPanel.classList.add('open'); sync(); }
  function togglePop(p: HTMLElement, b: HTMLElement) {
    const was = p.classList.contains('open');
    closePops(); setPanel.classList.remove('open'); if (phone()) { side.classList.remove('open'); journeyCtl?.hidePanelOnly(); }
    if (!was) {
      p.classList.add('open');
      const r = b.getBoundingClientRect(), half = p.offsetWidth / 2;
      p.style.left = `${clamp(r.left + r.width / 2, half + 8, innerWidth - half - 8)}px`;
    }
    sync();
  }
  journeyCtl = new JourneyController({
    engine,
    terrainBase,
    uiRoot: ui,
    homeView,
    getView: () => view,
    setView: v => { flight = null; view = v; },
    warmFrame: async () => {
      for (let i = 0; i < 60 && busy; i++) await new Promise(r => setTimeout(r, 25));
      if (busy) return;
      busy = true;
      try {
        await keepClear();
        await engine.frame({ ...view, time: time ?? undefined, weather }, performance.now() / 1000);
        placePins();
        try { history.replaceState(null, '', `#${viewString(view)}`); } catch { /* not allowed here: fine */ }
      } finally {
        busy = false;
      }
    },
    cardById,
    onOpenPlaceCard: c => { openCard(c); flyTo(c); },
    onCloseOtherPanels: () => { side.classList.remove('open'); setPanel.classList.remove('open'); closePops(); },
    onStateChange: sync,
    kick,
  });

  // Light and Weather: small rows above their buttons
  const timeBtns = TIMES.map(([label, h]) => btn(label, () => { time = h; timeBtns.forEach((b, i) => b.classList.toggle('on', TIMES[i][1] === h)); kick(); }));
  timeBtns[1].classList.add('on');
  lightPop.append(...timeBtns);
  const weatherBtns = WEATHERS.map(([label, w], i) => btn(label, () => { weather = w; weatherBtns.forEach((b, k) => b.classList.toggle('on', k === i)); kick(); }));
  weatherBtns[0].classList.add('on');
  weatherPop.append(...weatherBtns);

  // About & Credits, and (in private builds only) the speed check and Copy View.
  setPanel.append(head('Settings', '', { close: closeSet, small: true }));
  const setBody = el('div', 'mt-body');
  setPanel.append(setBody);
  const TOGS: [string, string, string][] = [
    ['labels', 'Labels and pins', 'Place names and their markers'], ['towns', 'Towns', 'Buildings, fields and lanes'],
    ['roads', 'Roads', 'Solid from the books, dotted our guess'], ['trees', '3D Trees', 'Real trees close over the woods'],
    ['countries', 'Countries', 'The borders of the kingdoms'], ['race-lands', 'Race Lands', 'Where each race lives'],
  ];
  for (const [key, label, sub] of TOGS) {
    const b = el('button', 'mt-tog'); b.type = 'button';
    b.innerHTML = `<div><b>${esc(label)}</b><small>${esc(sub)}</small></div><div class="mt-sw"></div>`;
    b.classList.toggle('on', layers.has(key));
    b.addEventListener('click', () => { layers.has(key) ? layers.delete(key) : layers.add(key); b.classList.toggle('on', layers.has(key)); applyLayers(); syncPins(); kick(); });
    setBody.appendChild(b);
  }
  const scopeRow = el('div', 'mt-tog'), scopeSeg = el('div', 'mt-seg');
  scopeRow.innerHTML = '<div><b>Story Scope</b><small>Hide late-novel locations</small></div>';
  const scopeOpts: [string, string | null][] = [['All', null], ['Anime', 'part1']];
  const scopeBtns = scopeOpts.map(([label, val]) => {
    const b = btn(label, () => {
      if (spoilerScope === val) return;
      spoilerScope = val;
      try {
        if (val) localStorage.setItem('mt-scope', val);
        else localStorage.removeItem('mt-scope');
      } catch { /* not kept */ }
      scopeBtns.forEach((sb, idx) => sb.classList.toggle('on', scopeOpts[idx][1] === val));
      engine.setLabelOptions({ scope: spoilerScope });
      if (side.classList.contains('open') && side.contains(listBody)) drawList();
      placePins();
      kick();
    });
    b.classList.toggle('on', spoilerScope === val);
    scopeSeg.appendChild(b);
    return b;
  });
  scopeRow.appendChild(scopeSeg);
  setBody.appendChild(scopeRow);

  const getDetail = () => engine.preset.detail ?? (() => { try { return localStorage.getItem('mt-detail') === 'fast' ? 'fast' : 'sharp'; } catch { return 'sharp'; } })();
  const detail = el('div', 'mt-tog'), seg = el('div', 'mt-seg');
  detail.innerHTML = '<div><b>Detail</b><small>Fast for older devices</small></div>';
  for (const label of ['Sharp', 'Fast'] as const) {
    const b = btn(label, () => {
      if (getDetail() === label.toLowerCase()) return;
      try { localStorage.setItem('mt-detail', label.toLowerCase()); } catch { /* not kept: this time only */ }
      try { sessionStorage.setItem('mt-reload-why', `Detail ${label}`); } catch { /* not kept */ }   // main.ts restart
      location.reload();
    });
    b.classList.toggle('on', getDetail() === label.toLowerCase());
    seg.appendChild(b);
  }
  detail.appendChild(seg);
  setBody.appendChild(detail);

  function openAbout() {
    keepListScroll();
    const body = el('div', 'mt-body mt-about');
    body.innerHTML =
      `<h3>Unofficial Fan Project</h3>`
      + `<p>Created by <a href="https://www.youtube.com/channel/UC3S1VdWZdgb0bqEZ5DX6V-A" target="_blank" rel="noopener noreferrer"><b>Shanjeeverse</b></a>. This is a free, non-commercial, fan-made interactive 3D atlas built for readers and viewers of <i>Mushoku Tensei</i>.</p>`
      + `<div class="mt-about-links">`
      + `<a href="https://www.youtube.com/channel/UC3S1VdWZdgb0bqEZ5DX6V-A" target="_blank" rel="noopener noreferrer">▶ Shanjeeverse on YouTube ↗</a>`
      + `<a href="https://github.com/projectshan/mushoku-tensei-fan-map" target="_blank" rel="noopener noreferrer">Open-Source Code (GitHub) ↗</a>`
      + `</div>`
      + `<h3>Copyright &amp; Disclaimer</h3>`
      + `<p><i>Mushoku Tensei: Jobless Reincarnation</i> (無職転生 〜異世界行ったら本気だす〜) is <b>© Rifujin na Magonote / MF Books / KADOKAWA / Mushoku Tensei Production Committee</b>.</p>`
      + `<p>This project is unofficial and is not affiliated with, endorsed, or sponsored by the copyright holders. No official artwork, anime stills, or novel text are hosted here.</p>`
      + `<h3>Open-Source Licenses</h3>`
      + `<p>Map source code released under the <b>MIT License</b>. 3D engine powered by <b>Three.js</b> (MIT License). Map and interface typography set in <b>Lexend</b>, <b>Cinzel</b>, and <b>Cormorant Garamond</b> (SIL Open Font License 1.1).</p>`;
    side.innerHTML = '';
    side.classList.add('fit');
    side.append(head('About & Credits', 'Unofficial Fan Atlas', { back: openSet, backLabel: '‹ Settings', close: closeSide }), body);
    showSide();
  }
  const aboutBtn = el('button', 'mt-tog');
  aboutBtn.type = 'button';
  aboutBtn.innerHTML = '<div><b>About &amp; Credits</b><small>Fan-made atlas, copyright &amp; licenses</small></div><span style="color:var(--acc);font-weight:700;font-size:18px;padding:0 6px">&#8250;</span>';
  aboutBtn.addEventListener('click', openAbout);
  setBody.appendChild(aboutBtn);

  const search = el('input', 'mt-search'), listBody = el('div');
  search.type = 'search'; search.placeholder = 'Find a place';
  search.addEventListener('input', () => { drawList(); if (listBody.parentElement) listBody.parentElement.scrollTop = 0; });
  let cardId = '';

  // card replaces it, and given back when the list returns
  let listScroll = 0;
  const keepListScroll = () => { const b = listBody.parentElement; if (b && side.contains(b)) listScroll = b.scrollTop; };
  function openList() {
    side.innerHTML = '';
    side.classList.remove('fit');
    const body = el('div', 'mt-body');
    body.append(search, listBody);
    side.append(head('Places', 'The world', { close: closeSide }), body);
    drawList();
    showSide();
    body.scrollTop = listScroll;
  }
  function drawList() {
    const q = search.value.trim().toLowerCase();
    listBody.innerHTML = '';

    const shown = cards.filter(c => !isRoadFillerNode(c) && inSpoilerScope(c, spoilerScope) && c.built
      && (q ? [c.name, ...c.where, ...(c.aka ?? []), c.in_town ?? '', c.near ?? '', c.type ?? '', c.town?.kit_label ?? ''].join(' ').toLowerCase().includes(q) : (c.built || !isAreaType(c.type))));
    type Node = { kids: Map<string, Node>; items: Card[]; tag: 'g' | 'c' | 'r' };
    const root: Node = { kids: new Map(), items: [], tag: 'g' };
    for (const c of shown) {
      const t = c.tree ?? {};
      const path: [string | undefined, 'g' | 'c' | 'r'][] = c.built
        ? [[t.continent ?? 'Elsewhere', 'g'], [t.area, 'c'], [t.country, 'c'], [t.region, 'r']] : [['Named, not built', 'g']];
      let n = root;
      for (const [k, tag] of path) {
        if (!k) continue;
        if (!n.kids.has(k)) n.kids.set(k, { kids: new Map(), items: [], tag });
        n = n.kids.get(k)!;
      }
      n.items.push(c);
    }
    const draw = (n: Node) => {
      for (const c of n.items) {
        const it = el('button', 'mt-row' + (c.id === cardId ? ' sel' : '')); it.type = 'button';

        const kind = c.town?.kit_label ?? c.type ?? '', alias = akaShown(c);
        const line = kind.toLowerCase() === c.name.toLowerCase() && alias.length ? alias.join(' · ') : kind;
        const loc = c.in_town ? `in ${c.in_town}` : c.near ? `near ${c.near}` : '';
        it.innerHTML = `<div class="ic">${typeIcon(c)}</div><div><b>${esc(c.name)}</b><small>${esc([line, loc].filter(Boolean).join(' · '))}</small></div>`;
        it.addEventListener('click', () => { flyTo(c); openCard(c); });
        listBody.appendChild(it);
      }

      const rank = (k: string) => (k === 'Central Continent' ? -1 : k === 'Named, not built' ? 1 : 0);
      const keys = [...n.kids.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
      for (const k of keys) {
        const kid = n.kids.get(k)!;
        if (kid.tag === 'g') { const g = el('div', 'mt-group'); g.append(el('i'), document.createTextNode(k)); listBody.appendChild(g); }
        else { const h = el('div', 'mt-sub2', k); if (kid.tag === 'r') h.style.fontWeight = '600'; listBody.appendChild(h); }
        draw(kid);
      }
    };
    draw(root);
  }

  // production notes & direct novel quotes are compiled out completely in PUBLIC mode
  function openCard(c: Card) {
    cardId = c.id;

    void preload(viewFor(c));
    const t = c.town, tr = c.tree ?? {};
    const sub = [t?.kit_label ?? c.type ?? '', tr.region, tr.country ?? tr.continent].filter(Boolean).join(' · ');
    const body = el('div', 'mt-body');
    const facts = [akaShown(c).length ? `Also called ${akaShown(c).join(', ')}` : '', c.in_town ? `In ${c.in_town}` : '', c.near ? `Near ${c.near}` : ''].filter(Boolean);

    // while exploring") a pin opens the card where the view is; this flies there (the quiet button of his mock-up pick)
    const see = el('button', 'mt-see'); see.type = 'button';
    see.innerHTML = `${ICON.places}<span>Fly there</span>`;
    see.addEventListener('click', () => flyTo(c));
    body.innerHTML = `${facts.length ? `<div class="mt-facts">${facts.map(f => `<span>${esc(f)}</span>`).join('')}</div>` : ''}${c.desc ? `<p class="mt-desc">${esc(c.desc)}</p>` : ''}`;
    keepListScroll();
    side.innerHTML = '';
    side.classList.add('fit');
    body.prepend(see);
    side.append(head(c.name, sub, { back: openList, close: closeSide }), body);
    showSide();
  }

  // the pins over the built places (drawn each frame where they are on screen), on with the labels
  const pinEls = new Map<string, HTMLElement>();
  for (const c of pinned) {

    const p = el('div', 'mt-pin');
    p.innerHTML = `<span>${esc(c.name)}</span><i></i>`;
    p.addEventListener('click', e => { e.stopPropagation(); openCard(c); p.classList.toggle('show'); });
    pins.appendChild(p);
    pinEls.set(c.id, p);
  }
  function syncPins() { pins.classList.toggle('off', !layers.has('labels')); }
  syncPins();
  const pinY = new Map<string, number>();
  const townById = new Map(store.towns.map(t => [t.id, t]));
  const needPinY: Card[] = [];

  // for a town in the sky the height it floats at as baked
  for (const c of pinned) {
    const tw = townById.get(c.id);
    const skyH = c.lift ? tw?.sky : undefined;
    if (skyH !== undefined) pinY.set(c.id, skyH);
    else if (tw && Number.isFinite(tw.ground)) pinY.set(c.id, Math.max(store.seaLevel, tw.ground) + (c.lift ?? 0));
    else { pinY.set(c.id, store.seaLevel + (c.lift ?? 0)); needPinY.push(c); }
  }
  let needPinStarted = !needPinY.length;

  // view moves off it, so its card's flight and a pan round it look at the fortress, not at the land under it.

  // within 1.5 of its radii, none past 2.4. It reached 8 radii (0.13 cells for Chaos Breaker), so Sharia, the office,
  // Greyrat House, Scott Fortress and the abandoned village were looked at from a point up to 0.08 cells over their
  // ground, and the place fell below the screen. The nearest built place is 2.5 radii off (the abandoned village).
  const sky = built.filter(c => c.lift);
  const liftAt = (x: number, y: number) => Math.max(0, ...sky.map(c => {
    const r = c.radius ?? 0.01, d = Math.hypot(x - c.x, y - c.y);
    return c.lift! * (1 - smooth(clamp((d - 1.5 * r) / (0.9 * r), 0, 1)));
  }));
  function placePins() {
    const cam = engine.camera, w = canvas.clientWidth, h = canvas.clientHeight;
    const v = new THREE.Vector3();
    for (const c of pinned) {
      const p = pinEls.get(c.id)!;
      if (!inSpoilerScope(c, spoilerScope)) {
        p.style.display = 'none';
        continue;
      }

      // middle on the point (.mt-pin: its padding and half the dot, 14 px), as the label's ring is on its anchor (was a nudge of 0.003 cells up, right at
      // one distance only)
      v.set(c.x, pinY.get(c.id)!, c.y).project(cam);

      const subOnly = Boolean(c.in_town || c.id === 'aluce-hill');
      const on = v.z > -1 && v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05
        && (!c.node || view.dist < NODE_PIN_DIST) && (!subOnly || view.dist < SUB_PIN_DIST);
      p.style.display = on ? 'flex' : 'none';
      if (on) { p.style.left = `${((v.x + 1) / 2) * w}px`; p.style.top = `${((1 - v.y) / 2) * h}px`; }
    }
  }

  function showToast(html: string, ms = 4000) {
    toast.innerHTML = html;
    toast.classList.add('open');
    clearTimeout((showToast as unknown as { t?: number }).t);
    (showToast as unknown as { t?: number }).t = window.setTimeout(() => toast.classList.remove('open'), ms);
  }

  // --- the camera ----------------------------------------------------------------------------------------------------
  const cellsPerPx = () => (view.dist * 2 * Math.tan(((view.fov ?? DEFAULT_FOV) * Math.PI) / 360)) / canvas.clientHeight;
  function pan(dx: number, dy: number) {
    const s = cellsPerPx(), h = (view.heading * Math.PI) / 180, sp = Math.max(0.25, Math.sin((view.pitch * Math.PI) / 180));
    const fwd = (dy * s) / sp, side = -dx * s;
    view.target = [
      clamp(view.target[0] + Math.cos(h) * side + Math.sin(h) * fwd, frame[0], frame[2]),
      clamp(view.target[1] + Math.sin(h) * side - Math.cos(h) * fwd, frame[1], frame[3]),
    ];
    move();
  }
  const zoom = (k: number) => {
    view.dist = clamp(view.dist * k, DIST_MIN, Math.min(DIST_MAX, homeView().dist * 1.25));
    // zooming out lifts the camera toward straight down (and, past the whole map, north up)
    if (k > 1) {
      view.pitch = Math.max(view.pitch, pitchFloor());
      if (view.pitch >= PITCH_MAX - 0.5 && view.dist >= homeView().dist) {
        let dh = -view.heading; dh -= 360 * Math.round(dh / 360);
        view.heading = (view.heading + dh * 0.25 + 360) % 360;
      }
    }
    move();
  };
  const turn = (deg: number) => { view.heading = (view.heading + deg + 360) % 360; move(); };
  const tilt = (deg: number) => { view.pitch = clamp(view.pitch + deg, Math.max(PITCH_MIN, deg < 0 ? Math.min(view.pitch, pitchFloor()) : PITCH_MIN), PITCH_MAX); move(); };

  // there to wait; nothing is drawn by it, and a failure only means the frame loads it as before
  function preload(to: View): Promise<void> { return engine.prefetch({ ...to, time: time ?? undefined, weather }).catch(() => { /* loaded by the frame instead */ }); }

  const viewFor = (c: Card): View => {
    const { dist, pitch } = targetViewParams(c);
    return { ...view, target: [c.x, c.y], dist: clamp(dist, DIST_MIN, homeView().dist), pitch };
  };
  function flyTo(c: Card) {
    const to = viewFor(c);
    const far = Math.hypot(c.x - view.target[0], c.y - view.target[1]);
    const bump = Math.max(0, Math.log(Math.max(far * 0.9, 1e-6) / Math.max(view.dist, to.dist)));
    const f: Flight = { from: { ...view, target: [...view.target] as [number, number] }, to, ms: clamp(900 + far * 160, 1200, 3600), bump, p: 0, last: performance.now(), ready: false, held: 0 };
    flight = f;

    // its land are loaded (engine.ts prefetch, begun when its card opened); until then it slows on its last stretch
    void preload(to).then(() => { f.ready = true; kick(); });
    kick();
  }

  function flyHome() {
    flight = { from: { ...view, target: [...view.target] as [number, number] }, to: homeView(), ms: 1600, bump: 0, p: 0, last: performance.now(), ready: true, held: 0 };
    void preload(flight.to);
    closeSide();
    kick();
  }

  // the town is small: its far look reads right), and lands anyway after HOLD_MAX_MS of waiting
  const HOLD_FROM = 0.5, HOLD_AT = 0.68, HOLD_MAX_MS = 8000;
  function stepFlight() {
    if (!flight) return;
    const now = performance.now(), dt = Math.min(100, now - flight.last);
    flight.last = now;
    let rate = 1;
    if (!flight.ready && flight.p > HOLD_FROM) {
      rate = clamp((HOLD_AT - flight.p) / (HOLD_AT - HOLD_FROM), 0.03, 1);
      flight.held += dt;
      if (flight.held > HOLD_MAX_MS) flight.ready = true;
    }
    flight.p = Math.min(1, flight.p + (rate * dt) / flight.ms);
    const x = flight.p, e = smooth(x), f = flight.from, t = flight.to;
    let dh = t.heading - f.heading; dh -= 360 * Math.round(dh / 360);
    view.target = [f.target[0] + (t.target[0] - f.target[0]) * e, f.target[1] + (t.target[1] - f.target[1]) * e];
    view.dist = Math.exp(Math.log(f.dist) + (Math.log(t.dist) - Math.log(f.dist)) * e + flight.bump * Math.sin(Math.PI * e));
    view.pitch = f.pitch + (t.pitch - f.pitch) * e;
    view.heading = f.heading + dh * e;
    if (x >= 1) flight = null;
  }

  // touch and mouse: pointer events, one or two pointers
  const pts = new Map<number, { x: number; y: number }>();
  let last: { x: number; y: number; span: number; ang: number } | null = null, moved = 0, rightDrag = false, maxPointers = 0;
  const gesture = () => {
    const p = [...pts.values()];
    if (p.length === 1) return { x: p[0].x, y: p[0].y, span: 0, ang: 0 };
    const [a, b] = p;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.hypot(b.x - a.x, b.y - a.y), ang: Math.atan2(b.y - a.y, b.x - a.x) };
  };
  canvas.style.touchAction = 'none';
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('pointerdown', e => {
    try { canvas.setPointerCapture(e.pointerId); } catch { /* no capture: the gesture still works */ }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    maxPointers = Math.max(maxPointers, pts.size);
    rightDrag = e.button === 2 || e.shiftKey;
    last = gesture();
    if (pts.size === 1) moved = 0;
    flight = null;
    if (lightPop.classList.contains('open') || weatherPop.classList.contains('open')) closePops();
  });
  canvas.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture();
    if (!last) { last = g; return; }
    const dx = g.x - last.x, dy = g.y - last.y;
    moved += Math.abs(dx) + Math.abs(dy);
    if (moved > 5) journeyCtl?.onUserInteract();
    if (pts.size >= 2 && last.span > 0) {
      if (g.span > 0) zoom(last.span / g.span);
      let da = g.ang - last.ang; da -= 2 * Math.PI * Math.round(da / (2 * Math.PI));
      turn((-da * 180) / Math.PI);
      tilt(dy * 0.25);
    } else if (pts.size === 1) {
      if (rightDrag) { turn(dx * 0.3); tilt(dy * 0.25); } else pan(dx, dy);
    }
    last = g;
  });
  const up = (e: PointerEvent) => {
    const wasTap = maxPointers === 1 && moved < 6 && !rightDrag && e.type === 'pointerup';
    pts.delete(e.pointerId);
    last = pts.size ? gesture() : null;
    if (!pts.size) {
      maxPointers = 0;
      if (lowShown) settleSoon();
    }
    if (wasTap && layers.has('labels')) {
      const rect = canvas.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / Math.max(1, rect.width)) * canvas.width;
      const py = ((e.clientY - rect.top) / Math.max(1, rect.height)) * canvas.height;
      const hitId = engine.labels.hitAt(px, py);
      if (hitId) {
        const hitCard = cardById.get(hitId);
        if (hitCard && inSpoilerScope(hitCard, spoilerScope)) openCard(hitCard);
      }
    }
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', e => { e.preventDefault(); journeyCtl?.onUserInteract(); zoom(Math.exp(e.deltaY * 0.0015)); }, { passive: false });
  // Safari's own pinch and double-tap zoom stay off the page
  for (const t of ['gesturestart', 'gesturechange', 'dblclick']) document.addEventListener(t, e => e.preventDefault(), { passive: false });
  addEventListener('keydown', e => {
    if (introEl) {
      if (introDone && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); dismissIntro(); }
      return;
    }
    if (e.key === 'Escape') {
      if (side.classList.contains('open') || setPanel.classList.contains('open') || lightPop.classList.contains('open') || weatherPop.classList.contains('open')) closeAll();
      else if (journeyCtl?.isOpen || journeyCtl?.isLoading) journeyCtl.close();
      return;
    }
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    const step = 60;
    const k: Record<string, () => void> = {
      ArrowLeft: () => pan(step, 0), ArrowRight: () => pan(-step, 0), ArrowUp: () => pan(0, step), ArrowDown: () => pan(0, -step),
      '+': () => zoom(0.8), '=': () => zoom(0.8), '-': () => zoom(1.25), q: () => turn(-10), e: () => turn(10), w: () => tilt(4), s: () => tilt(-4),
      m: () => flyHome(), Home: () => flyHome(),
    };
    k[e.key]?.();
  });

  // WebGL context-loss handling: count + toast in private speed checks, and automatic reload recovery (at the exact #hash spot)
  let ctxLost = false, ctxTimer = 0;
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    ctxLost = true;
    (window as unknown as { mtLost?: boolean }).mtLost = true;
    clearTimeout(ctxTimer);
    ctxTimer = window.setTimeout(() => {
      if (!ctxLost) return;
      try {
        const now = Date.now();
        const prev = (JSON.parse(sessionStorage.getItem('mt-ctx-rec') ?? '[]') as number[]).filter(t => now - t < 45000);
        if (prev.length < 2) {
          prev.push(now);
          sessionStorage.setItem('mt-ctx-rec', JSON.stringify(prev));
          if (prev.length === 2) localStorage.setItem('mt-detail', 'fast');
          sessionStorage.setItem('mt-reload-why', 'recovering 3D view');
          location.reload();
          return;
        }
      } catch { /* fall through to toast */ }
      showToast('Graphics memory ran low. Try switching Detail to Fast in Settings and reloading.', 10000);
    }, 1500);
  });
  canvas.addEventListener('webglcontextrestored', () => {
    ctxLost = false;
    clearTimeout(ctxTimer);
    (window as unknown as { mtLost?: boolean }).mtLost = false;
    kick();
  });

  // --- the loop: a frame when the view changed, rain and snow keep it going ------------------------------------------
  function kick() { dirty = true; nextFrame(); }

  // for at a time: every kick (a finger, a flight, a piece loaded) asked the browser again, and each ask runs; once
  // frames stopped waiting for loading (version 15) a second ask in the same screen refresh found the map free and drew

  let frameAsked = false;
  function nextFrame() {
    if (frameAsked) return;
    frameAsked = true;
    requestAnimationFrame(() => { frameAsked = false; void pump(); });
  }

  function move() { pendingMove = true; kick(); }
  // the Sharp frame once the map has stopped for SETTLE_MS with no finger down (a finger held still keeps it light)
  function settleSoon() {
    clearTimeout(settleT);
    settleT = window.setTimeout(() => {
      if (!lowShown || flight || pendingMove) return;   // still moving: the next light frame asks again
      if (pts.size) { settleSoon(); return; }
      kick();
    }, SETTLE_MS);
  }
  async function keepClear() {
    if (view.pitch >= PITCH_MAX) return;
    const topGround = Math.max(store.seaLevel, store.maxH), clear = Math.max(0.0006, view.dist * 0.02);
    // the camera stays over the ground: tilt up until it is
    for (let i = 0; i < 12; i++) {
      if (view.pitch >= PITCH_MAX) return;
      const gy = await engine.viewGround(view), [cx, cy, cz] = cameraPosition(view, gy);
      if (cy - topGround > clear) return;
      const ground = Math.max(store.seaLevel, await engine.heightAt(cx, cz));
      if (cy - ground > clear) return;
      view.pitch = Math.min(PITCH_MAX, view.pitch + 3);
    }
  }
  async function pump() {
    if (busy || journeyCtl?.isLoading) return;
    if (!(dirty || flight || journeyCtl?.wantsFrame || weather.rain || weather.snow)) return;
    busy = true; dirty = false;
    busyDot.classList.add('on');
    const jGlide = Boolean(journeyCtl?.isGliding);
    const moving = !!flight || jGlide || pendingMove;
    pendingMove = false;
    Object.assign(engine.speed, moving
      ? { scale: lowScale(), lazyShadows: true, hedgeShadows: false }
      : { scale: baseSpeed.scale, lazyShadows: false, hedgeShadows: baseSpeed.hedgeShadows, lines: baseSpeed.lines, nearShadows: baseSpeed.nearShadows, hedge3D: baseSpeed.hedge3D });
    try {
      if (journeyCtl?.wantsFrame) journeyCtl.step(performance.now());
      else stepFlight();
      const lift = liftAt(view.target[0], view.target[1]);
      const jLift = journeyCtl?.isFollowing ? (view.lift ?? 0) : 0;
      const effLift = Math.max(lift, jLift);
      if (effLift > 1e-5) view.lift = effLift; else delete view.lift;
      await keepClear();
      await engine.frame({ ...view, time: time ?? undefined, weather }, performance.now() / 1000);
      placePins();
      if (!needPinStarted && view.dist < 8) {
        needPinStarted = true;
        void Promise.all(needPinY.map(async c => {
          pinY.set(c.id, Math.max(store.seaLevel, await store.heightAt(c.x, c.y, 1)) + (c.lift ?? 0));
        })).then(() => placePins()).catch(() => {});
      }
      if (engine.waitLoads) {
        engine.waitLoads = false;
        engine.onLoaded = () => { clearTimeout(loadedT); loadedT = window.setTimeout(kick, LOADED_MS); };
      }
      lowShown = moving;
      if (moving) settleSoon();
      try { history.replaceState(null, '', `#${viewString(view)}`); } catch { /* ignore history restrictions */ }
    } catch (err) {
      console.error(err);
      showToast(`Error: ${esc(String(err))}`, 8000);
    }
    busy = false;
    busyDot.classList.toggle('on', engine.loading);
    if (firstFrameMs === null) {
      firstFrameMs = performance.now() - introStart;
      if (introEl && !introDone) {
        if (introMsg) introMsg.textContent = 'Loading world details…';
        if (!engine.preset.mobile && getDetail() !== 'fast' && firstFrameMs < 4000) {
          for (const id of ['buena-village', 'sharia']) {
            const c = cardById.get(id);
            if (c) void preload(viewFor(c));
          }
        }
        const checkIntro = () => {
          if (introDone) return;
          const elapsed = performance.now() - introStart;
          if (firstFrameMs !== null && ((elapsed >= 600 && !engine.loading) || elapsed >= 20000)) setIntroReady();
          else introTimer = window.setTimeout(checkIntro, 250);
        };
        checkIntro();
      }
    }
    if (dirty || flight || journeyCtl?.wantsFrame || weather.rain || weather.snow) nextFrame();
  }
  if (!engine.preset.mobile && getDetail() !== 'fast') engine.warmUp();
  kick();
  function resize(w: number, h: number) { engine.resize(w, h); kick(); }
  return { view, flyTo, openCard, cards, resize };
}
