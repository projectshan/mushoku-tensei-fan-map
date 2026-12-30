/**
 * The engine shared by the web app and the video renderer (ARCHITECTURE D1, D10, D11): one scene, one clock.
 * A frame: place the camera, load and build every tile it needs (a frame is never drawn half loaded) and the towns
 * near it, cast the sun's shadow map around the view (and close to a town a small sharp one of its buildings), then
 * draw the scene into the outline targets and out to the canvas.
 */
import * as THREE from 'three';
import { TileStore } from './tiles.ts';
import { TerrainLayer, sharedUniforms, type Shared, type Layers } from './terrain.ts';
import { TownLayer } from './towns.ts';
import { ForestLayer } from './forest.ts';
import { HedgeLayer } from './hedges.ts';
import { LabelLayer, type LabelOptions } from './labels.ts';
import { Precip, withWeather, type Weather } from './weather.ts';
import { makeSky } from './sky.ts';
import { Clouds, type CloudOptions } from './clouds.ts';
import { Post } from './post.ts';
import { applyView, type View } from './camera.ts';
import { Journey } from './journey.ts';
import { Trail3D } from './trail3d.ts';
import { STYLE, TIMES, lightAt, lightDirection, type Light } from './style.ts';

export interface Preset {
  name: string;
  width: number;
  height: number;
  ss: number;          // supersampling: the scene renders at ss x the size, averaged down
  lodFactor: number;   // a tile splits while the camera is closer than lodFactor x its size

  lodPx?: number;
  stride: number;      // mesh vertex every `stride` samples
  shadowSize: number;  // sun shadow map, texels

  px?: number;
  hedgeShadePx?: number;
  interactive?: boolean;
  mobile?: boolean;
  detail?: 'sharp' | 'fast';
}

export const PRESETS: Record<string, Preset> = {
  render: { name: 'render', width: 1920, height: 1080, ss: 2, lodFactor: 1.2, stride: 2, shadowSize: 4096 },

  // 2 x 2: a line a pixel wide then shades in sixteenths as it moves, not quarters, so the thin ink lines stop
  // crawling on slow moves. On the Colab G4 0.17 s a frame against 0.13 (G4_TESTS 9a); here about 4 times slower
  render4: { name: 'render4', width: 1920, height: 1080, ss: 4, lodFactor: 1.2, stride: 2, shadowSize: 4096 },

  render1440: { name: 'render1440', width: 2560, height: 1440, ss: 2, lodFactor: 1.2, stride: 2, shadowSize: 4096, px: 1080 },
  render1440x4: { name: 'render1440x4', width: 2560, height: 1440, ss: 4, lodFactor: 1.2, stride: 2, shadowSize: 4096, px: 1080 },
  paintsq: { name: 'paintsq', width: 2048, height: 2048, ss: 2, lodFactor: 1.2, stride: 2, shadowSize: 4096 },
  paintwide: { name: 'paintwide', width: 2048, height: 1152, ss: 2, lodFactor: 1.2, stride: 2, shadowSize: 4096 },
  preview: { name: 'preview', width: 1280, height: 720, ss: 1.5, lodFactor: 1.0, stride: 2, shadowSize: 2048 },
  desktop: { name: 'desktop', width: 1600, height: 900, ss: 1, lodFactor: 1.0, stride: 2, shadowSize: 2048 },

  phone: { name: 'phone', width: 960, height: 540, ss: 1, lodFactor: 0.7, stride: 4, shadowSize: 1024 },
};

export class Engine {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.05, 400);
  shared: Shared;
  terrain: TerrainLayer;
  towns: TownLayer;
  forest: ForestLayer;
  hedges: HedgeLayer;
  clouds: Clouds | null = null;
  post: Post;
  sky: THREE.Mesh;

  light: Light = TIMES.day;

  weather: Required<Weather> = { overcast: 0, rain: 0, snow: 0, mist: 0 };
  private timeKey = 'day';
  private precip: Precip;
  private shadowTarget: THREE.WebGLRenderTarget;
  private shadowCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  private shadowScene = new THREE.Scene();
  private nearTarget: THREE.WebGLRenderTarget;
  private nearCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 0.2);
  private nearScene = new THREE.Scene();
  lastTiles = 0;

  journey = new Journey();
  trail3d: Trail3D;

  speed = { shadows: true, nearShadows: true, lines: true, scale: 1, lazyShadows: false, hedgeShadows: true, hedge3D: true };

  lastWait = { tiles: 0, towns: 0, trees: 0 };

  lastWarm: { programs: number; ms: number } | null = null;

  waitLoads = true;
  /** Interactive viewer leaves gl.finish() off so frames do not stall the pipeline unless metering asks for it. */
  syncGpu = false;

  get loading(): boolean { return this.terrain.loading || this.towns.loading || this.hedges.loading; }
  /** called when something loaded in the background is ready to draw (the viewer asks for a frame) */
  set onLoaded(f: (() => void) | null) { this.terrain.onLoaded = this.towns.onLoaded = this.hedges.onLoaded = f; }
  private warmNext = false;

  warmUp() { this.warmNext = true; }

  private castFor: Record<'sun' | 'near', number[] | null> = { sun: null, near: null };
  private lowPosts = new Map<number, Post>();
  private postArgs!: [Record<string, THREE.IUniform>, number];   // the journey's uniforms and lineK, for a smaller post pass

  private constructor(canvas: HTMLCanvasElement, public store: TileStore, public preset: Preset, public labels: LabelLayer) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(preset.width, preset.height, false);
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.autoClear = false;
    this.renderer.info.autoReset = false;
    this.camera.aspect = preset.width / preset.height;
    this.shared = sharedUniforms(store.seaLevel);
    const lineK = preset.height / (preset.px ?? preset.height);   // widths in video pixels, scaled to the frame's height (Preset.px)
    this.terrain = new TerrainLayer(store, this.shared, { lodFactor: preset.lodFactor, lodPx: preset.lodPx, stride: preset.stride, ss: preset.ss, lineK });
    this.towns = new TownLayer(store, this.shared, { stride: preset.stride });
    this.forest = new ForestLayer(store, this.shared, this.terrain.uniforms, { stride: preset.stride });
    this.hedges = new HedgeLayer(store, this.shared, this.terrain.uniforms, () => this.towns.hedgeTowns(), { stride: preset.stride, shadePx: preset.hedgeShadePx });
    this.sky = makeSky(this.shared.sunDir, this.shared.skyHorizon);
    this.trail3d = new Trail3D(store);
    this.scene.add(this.sky, this.terrain.group, this.towns.group, this.forest.group, this.hedges.group, this.trail3d.group);
    this.shadowScene.add(this.terrain.shadowGroup);
    this.nearScene.add(this.towns.shadowGroup, this.forest.shadowGroup, this.hedges.shadowGroup);
    this.nearTarget = new THREE.WebGLRenderTarget(preset.shadowSize, preset.shadowSize, {
      depthTexture: new THREE.DepthTexture(preset.shadowSize, preset.shadowSize),
    });
    this.nearTarget.depthTexture!.type = THREE.UnsignedIntType;
    this.shared.tShadowNear.value = this.nearTarget.depthTexture;
    this.shared.shadowNearTexel.value = 1 / preset.shadowSize;
    this.shadowTarget = new THREE.WebGLRenderTarget(preset.shadowSize, preset.shadowSize, {
      depthTexture: new THREE.DepthTexture(preset.shadowSize, preset.shadowSize),
    });
    this.shadowTarget.depthTexture!.type = THREE.UnsignedIntType;
    this.shared.tShadow.value = this.shadowTarget.depthTexture;
    this.shared.shadowTexel.value = 1 / preset.shadowSize;
    const ju = this.journey.uniforms, J = STYLE.journey;
    ju.jSea.value = this.journey.seaY = store.seaLevel; this.journey.ss = preset.ss; ju.jResY.value = preset.height * preset.ss; ju.jPx.value = J.linePx * preset.ss * lineK;
    // (the post pass works in sRGB, as post.ts's line colour)
    const enc = (c: readonly number[]) => c.map(v => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)) as [number, number, number];
    ju.jInk.value.set(...enc(J.ink)); ju.jParch.value.set(...enc(J.parchment)); ju.jParchDark.value.set(...enc(J.parchmentDark));
    this.post = new Post(preset.width, preset.height, preset.ss, ju, lineK);
    this.postArgs = [ju, lineK];
    this.post.sunDir.copy(this.shared.sunDir.value);
    this.precip = new Precip(preset.width, preset.height);
  }

  static async create(canvas: HTMLCanvasElement, terrainBase: string, preset: Preset): Promise<Engine> {
    const store = await new TileStore(terrainBase, STYLE.cel.smoothCells).init();
    return new Engine(canvas, store, preset, await LabelLayer.create(store, terrainBase, preset.width, preset.height));
  }

  setLayers(l: Layers) {
    this.terrain.setLayers(l);
    const r = this.terrain.uniforms.showRoads.value as THREE.Vector2;
    this.forest.setRoads(r.x > 0.5, r.y > 0.5);
    this.hedges.setRoads(r.x > 0.5, r.y > 0.5);
    if (l.trees !== undefined) this.forest.setOn(l.trees);
    if (l.towns !== undefined) this.towns.setOn(l.towns);
    if (l.towns !== undefined) this.hedges.setOn(l.towns);
    if (l.labels !== undefined) this.labels.on = l.labels;
  }

  setLabelOptions(o: LabelOptions) { this.labels.setOptions(o); }

  setTime(hours: number | null, weather: Weather = {}) {
    const w = this.weather = { overcast: 0, rain: 0, snow: 0, mist: 0, ...weather };
    const wet = w.overcast > 0 || w.rain > 0 || w.snow > 0 || w.mist > 0;
    const key = (hours === null ? 'day' : hours.toFixed(5)) + (wet ? `|${w.overcast},${w.rain},${w.snow},${w.mist}` : '');
    if (key !== this.timeKey) {
      this.timeKey = key;
      const l = this.light = withWeather(hours === null ? TIMES.day : lightAt(hours), w);
      this.shared.hazePerCell.value = STYLE.haze.perCell * (1 + 10 * w.mist);
      const sh = this.shared, u = (this.sky.material as THREE.RawShaderMaterial).uniforms;
      sh.sunDir.value.set(...lightDirection(l));
      u.discDir.value.set(...lightDirection(l, true));
      u.cloudLit.value.set(...l.cloud.lit); u.cloudShade.value.set(...l.cloud.shade); u.cloudBase.value.set(...l.cloud.base);
      u.cloudCover.value = Math.min(1, w.overcast + 0.8 * w.rain + 0.6 * w.snow);   // the sky's cloud deck closes over (sky.ts)
      u.cloudForm.value = l.cloudForm ?? 0;
      u.sunHaze.value = (l.sunHaze ?? 0) * (1 - u.cloudCover.value);
      sh.sunColor.value.set(...l.sun.color);
      sh.sunTint.value = l.tint ?? 0.4;
      sh.hazeColor.value.set(...l.haze);
      sh.viewHazeColor.value.set(...(l.viewHaze ?? l.haze));
      sh.skyHorizon.value.set(...l.sky.horizon);
      u.zenith.value.set(...l.sky.zenith); u.mid.value.set(...l.sky.mid); u.sunGlow.value.set(...l.sky.sunGlow);
      u.stars.value = l.stars; u.disc.value = l.disc;
      sh.townLamps.value = l.lamps;

      const lum = 0.2126 * l.grade.mul[0] + 0.7152 * l.grade.mul[1] + 0.0722 * l.grade.mul[2], N = STYLE.labels.night;
      const x = Math.min(1, Math.max(0, (N.to - lum) / (N.to - N.from))), dk = x * x * (3 - 2 * x);
      this.labels.tint.value.set(...(N.dim.map(c => 1 + (c / 255 - 1) * dk) as [number, number, number]));
      const g = l.grade, plain = g.sat === 1 && !g.knee && g.mul.every(v => v === 1);
      this.post.setGrade(plain ? null : g.mul, g.sat, g.knee ?? 0);

      // towards the horizon's colour, fainter under the moon and under cloud cover
      this.post.sunDir.copy(sh.sunDir.value);
      const rimC = hours === null ? STYLE.rim.color : l.sun.color.map((v, i) => v + (l.sky.horizon[i] - v) * 0.35) as [number, number, number];
      this.post.setRim(rimC, STYLE.rim.amount * (hours === null ? 1 : Math.min(1, 0.35 + 0.65 * l.disc)) * (1 - 0.7 * u.cloudCover.value));

      sh.sunWardDir.value.set(...lightDirection(l, true));
      sh.sunWardColor.value.set(...l.sky.sunGlow);
      const de = l.sun.discDeg;
      sh.sunWardAmt.value = hours === null ? 0 : l.disc * Math.max(0, Math.min(1, (24 - de) / 18)) * (de > -4 ? 1 : 0);
    }
    this.clouds?.setLight(this.light);
  }

  setClouds(o: CloudOptions) {
    if (this.clouds) this.scene.remove(this.clouds.mesh);
    this.clouds = new Clouds(o, this.shared);
    this.scene.add(this.clouds.mesh);
  }

  private pastCams: THREE.PerspectiveCamera[] = [];

  async frame(view: View, t: number, past: View[] = []): Promise<void> {
    this.renderer.info.reset();
    this.setTime(view.time ?? null, view.weather);
    applyView(this.camera, view, await this.viewGround(view));
    const pxPerRad = this.preset.height / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
    let w0 = performance.now();
    this.lastTiles = await this.terrain.update(this.camera.position, pxPerRad, this.waitLoads);
    this.lastWait.tiles = performance.now() - w0;
    this.terrain.syncShadowCasters();
    this.shared.time.value = t;
    (this.sky.material as THREE.RawShaderMaterial).uniforms.time.value = t;
    this.shared.cameraPos.value.copy(this.camera.position);
    this.shared.viewDist.value = this.post.viewDist = view.dist;
    w0 = performance.now();
    await this.towns.update(this.camera.position, view.target, pxPerRad, this.waitLoads);

    this.hedges.setOn(this.towns.on && this.speed.hedge3D);
    this.shared.hedge3D.value = this.hedges.on ? 1 : 0;
    await this.hedges.update(this.camera.position, pxPerRad, this.preset.ss, this.waitLoads);
    this.hedges.renderShade(this.renderer, this.camera.position);

    // its own pass with the rest of this frame
    const warm = this.warmNext ? { main: [] as THREE.Mesh[], near: [] as THREE.Mesh[], n: this.renderer.info.programs?.length ?? 0, t0: performance.now() } : null;
    this.warmNext = false;
    if (warm) {
      for (const w of [this.towns.warmMeshes(), this.forest.warmMeshes(), this.hedges.warmMeshes()]) { warm.main.push(...w.main); warm.near.push(...w.near); }
      for (const m of [...warm.main, ...warm.near]) m.frustumCulled = false;
      this.scene.add(...warm.main);
      this.nearScene.add(...warm.near);
      this.hedges.warmShade(this.renderer);
    }
    this.lastWait.towns = performance.now() - w0;
    w0 = performance.now();
    await this.forest.update(this.camera.position, pxPerRad, this.preset.ss, this.preset.height / (this.preset.px ?? this.preset.height), this.waitLoads);
    this.lastWait.trees = performance.now() - w0;
    this.clouds?.update(t, this.shared);
    if (this.labels.on) {
      while (this.pastCams.length < past.length) this.pastCams.push(new THREE.PerspectiveCamera(40, this.camera.aspect, 0.05, 400));
      for (let i = 0; i < past.length; i++) applyView(this.pastCams[i], past[i], await this.viewGround(past[i]));
      await this.labels.update(this.camera, this.pastCams.slice(0, past.length));
    } else await this.labels.update(this.camera);
    this.journey.update(this.camera, { drawn: view.drawn ?? 0, fog: view.fog ?? 0, line: (view.line ?? 0) > 0.5, t, dist: view.dist });
    this.trail3d.update(this.camera, t);
    this.shared.hedgeShadowOn.value = this.speed.hedgeShadows ? 1 : 0;
    if (this.speed.shadows) this.castShadows(view);
    const nearOn = !!warm || (this.speed.nearShadows && (this.towns.anyShown || this.forest.anyShown || this.hedges.anyShown) && view.dist < 0.8);
    if (nearOn) {
      const gy = this.towns.groundNear(view.target[0], view.target[1], view.lift ?? 0) ?? (warm && view.dist >= 0.8 ? this.store.seaLevel : await this.heightAt(view.target[0], view.target[1]));
      this.castNearShadows(view, !!warm, gy);
    } else {
      this.shared.shadowNearOn.value = 0;
      this.castFor.near = null;
    }
    this.postFor(this.speed.scale).render(this.renderer, this.scene, this.camera, this.speed.lines);
    this.precip.render(this.renderer, t, this.weather);
    this.labels.render(this.renderer);
    if (!this.preset.interactive || this.syncGpu) {
      this.renderer.getContext().finish();
    }
    if (warm) {
      this.scene.remove(...warm.main);
      this.nearScene.remove(...warm.near);
      this.lastWarm = { programs: (this.renderer.info.programs?.length ?? 0) - warm.n, ms: performance.now() - warm.t0 };
    }
  }

  resize(width: number, height: number) {
    if (width === this.preset.width && height === this.preset.height) return;

    const old = this.post;
    old.dispose();
    for (const p of this.lowPosts.values()) p.dispose();
    this.lowPosts.clear();
    this.preset.width = width; this.preset.height = height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    for (const c of this.pastCams) c.aspect = this.camera.aspect;
    const [ju, lineK] = this.postArgs;
    ju.jResY.value = height * this.preset.ss;
    this.post = new Post(width, height, this.preset.ss, ju, lineK);
    this.post.copyLook(old);
    this.post.viewDist = old.viewDist;
    this.precip.setAspect(width / height);
    this.labels.resize(width, height);
  }

  private prefetchCam = new THREE.PerspectiveCamera(40, 16 / 9, 0.05, 400);

  async prefetch(view: View) {
    const cam = this.prefetchCam;
    cam.aspect = this.camera.aspect;
    applyView(cam, view, await this.viewGround(view));
    const pxPerRad = this.preset.height / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2));
    // the land first, then the towns (a town's ground needs the finest tiles), each a piece at a time
    await this.terrain.prefetch(cam.position, pxPerRad);
    await this.towns.prefetch(cam.position, view.target, pxPerRad);
  }

  private postFor(k: number): Post {
    if (k >= 0.999) return this.post;
    const key = Math.round(k * 1000);
    let p = this.lowPosts.get(key);
    if (!p) {
      p = new Post(Math.round(this.preset.width * k), Math.round(this.preset.height * k), this.preset.ss, this.postArgs[0], this.postArgs[1] * k);
      p.glowK = k;
      this.lowPosts.set(key, p);
    }
    p.copyLook(this.post);
    p.viewDist = this.post.viewDist;
    return p;
  }

  async viewGround(view: View): Promise<number> {
    return (await this.groundUnder(view)) + (view.lift ?? 0);
  }

  async heightAt(x: number, z: number): Promise<number> {
    return (this.waitLoads ? null : this.store.heightNow(x, z, 0)) ?? await this.store.heightAt(x, z, 0);
  }

  private async groundUnder(view: View): Promise<number> {
    const sea = this.store.seaLevel;
    if (view.dist >= 1) return sea;

    // drone over Bazaar sat under it (eased in from 0.06 to 0.02 cells, so a fly-in does not jump)
    let g = Math.max(sea, await this.heightAt(view.target[0], view.target[1]));
    const near = Math.min(1, Math.max(0, (0.06 - view.dist) / 0.04));

    const mesh = near <= 0 ? null : this.waitLoads ? await this.store.meshHeightAt(view.target[0], view.target[1], this.preset.stride) : this.store.meshHeightNow(view.target[0], view.target[1], this.preset.stride);
    if (mesh !== null) g = Math.max(g, g + (mesh - g) * near * near * (3 - 2 * near));
    const x = Math.min(1, Math.max(0, (view.dist - 0.3) / 0.7)), k = 1 - x * x * (3 - 2 * x);
    return sea + (g - sea) * k;
  }

  /** Half the width of the sun's shadow box in cells; a shot fixes it (setShadowExtent) so it does not change size
   *  from frame to frame, which would make shadow edges swim. */
  shadowHalf: number | null = null;
  setShadowExtent(half: number | null) { this.shadowHalf = half; }

  /** The sun's shadow map: an orthographic box along the sun around the part of the map the camera looks at. The
   *  box moves in whole texels, so shadow edges stay still while the camera flies. */
  private castShadows(view: View) {
    const sun = this.shared.sunDir.value;
    const half = this.shadowHalf ?? Math.min(48, Math.max(4, view.dist * 1.6));
    const h = THREE.MathUtils.degToRad(view.heading);
    const centre = new THREE.Vector3(view.target[0] + Math.sin(h) * half * 0.35, this.store.seaLevel, view.target[1] - Math.cos(h) * half * 0.35);
    if (this.keepCast('sun', centre, half)) return;
    const c = this.shadowCam;
    c.left = -half; c.right = half; c.top = half; c.bottom = -half;
    c.near = 0.1; c.far = 60;
    c.position.set(0, 0, 0);
    c.up.set(0, 1, 0);
    c.lookAt(-sun.x, -sun.y, -sun.z);
    c.updateMatrixWorld();
    const texel = (2 * half) / this.preset.shadowSize;
    this.shared.shadowBias.value = Math.max(1, texel / 0.032);
    const lc = centre.clone().applyMatrix4(c.matrixWorldInverse);
    lc.x = Math.round(lc.x / texel) * texel;
    lc.y = Math.round(lc.y / texel) * texel;
    const snapped = lc.applyMatrix4(c.matrixWorld);
    c.position.copy(snapped).addScaledVector(sun, 30);
    c.lookAt(snapped);
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
    const bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.shared.shadowMatrix.value.copy(bias).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);
    this.renderer.setRenderTarget(this.shadowTarget);
    this.renderer.setClearColor(0xffffff, 1);
    this.renderer.clear(true, true, true);
    this.renderer.render(this.shadowScene, c);
  }

  private keepCast(which: 'sun' | 'near', centre: THREE.Vector3, half: number): boolean {
    const s = this.shared.sunDir.value, now = [centre.x, centre.y, centre.z, half, s.x, s.y, s.z], was = this.castFor[which];
    if (this.speed.lazyShadows && was && Math.hypot(now[0] - was[0], now[1] - was[1], now[2] - was[2]) < 0.1 * was[3]
      && Math.abs(half / was[3] - 1) < 0.1 && now[4] === was[4] && now[5] === was[5] && now[6] === was[6]) return true;
    this.castFor[which] = now;
    return false;
  }

  private castNearShadows(view: View, force: boolean, gy: number) {
    const on = force || (this.towns.anyShown || this.forest.anyShown || this.hedges.anyShown) && view.dist < 0.8;
    this.shared.shadowNearOn.value = on ? 1 : 0;
    if (!on) { this.castFor.near = null; return; }
    const sun = this.shared.sunDir.value, depth = this.shared.shadowNearDepth.value;
    const half = Math.min(0.09, Math.max(0.012, view.dist * 1.3));
    const h = THREE.MathUtils.degToRad(view.heading);
    const centre = new THREE.Vector3(view.target[0] + Math.sin(h) * half * 0.35, gy, view.target[1] - Math.cos(h) * half * 0.35);
    if (!force && this.keepCast('near', centre, half)) return;
    const c = this.nearCam;
    c.left = -half; c.right = half; c.top = half; c.bottom = -half;
    c.near = 0; c.far = depth;
    c.position.set(0, 0, 0);
    c.up.set(0, 1, 0);
    c.lookAt(-sun.x, -sun.y, -sun.z);
    c.updateMatrixWorld();
    const texel = (2 * half) / this.preset.shadowSize;
    const lc = centre.clone().applyMatrix4(c.matrixWorldInverse);
    lc.x = Math.round(lc.x / texel) * texel;
    lc.y = Math.round(lc.y / texel) * texel;
    const snapped = lc.applyMatrix4(c.matrixWorld);
    c.position.copy(snapped).addScaledVector(sun, depth / 2);
    c.lookAt(snapped);
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
    const bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.shared.shadowNearMatrix.value.copy(bias).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);
    this.renderer.setRenderTarget(this.nearTarget);
    this.renderer.setClearColor(0xffffff, 1);
    this.renderer.clear(true, true, true);
    this.renderer.render(this.nearScene, c);
  }

  info() {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      tiles: this.lastTiles,
      triangles: this.renderer.info.render.triangles,
      calls: this.renderer.info.render.calls,
      gpu: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    };
  }
}
