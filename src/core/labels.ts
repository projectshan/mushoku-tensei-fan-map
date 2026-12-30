import * as THREE from 'three';
import { HEADER } from './glsl.ts';
import { STYLE, type Css, type LabelRank } from './style.ts';
import type { TileStore } from './tiles.ts';

export interface LabelInfo {
  id: string; name: string; rank: string; x: number; y: number; conf: string; reveal: string | null; scopes: string[];
  lift?: number;
}

export interface LabelOptions { scope?: string | null; only?: string[] | null; hide?: string[] }
/** Where a label sits in a frame (the per-frame track for the editing side, D11): its anchor (the place's pin, or
 *  the middle of the plate or text) in pixels of the picture from the top left, and how opaque it is drawn. */
export interface Placed { id: string; x: number; y: number; alpha: number }

const SS = 2;                 // labels are drawn at twice their size; the mipmaps bring them down (a 2 x 2 average)
const BASE_LINES = 1080;      // style sizes are pixels of a 1080-line picture

// settlements (Cinzel), a calligraphic italic for natural features (Cormorant Garamond); both OFL (app/public/fonts)
const FONTS: [string, string, FontFaceDescriptors][] = [
  ['MapTitle', 'Cinzel-Bold.woff2', { weight: '700' }],
  ['MapTitleSemi', 'Cinzel-SemiBold.woff2', { weight: '600' }],
  ['MapNature', 'CormorantGaramond-BoldItalic.woff2', { weight: '700', style: 'italic' }],
];

const VERT = /* glsl */ `${HEADER}
in vec3 position;
in vec2 uv;
uniform mat4 projectionMatrix, modelViewMatrix;
out vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
// the texture is uploaded premultiplied, so its edges filter without dark fringes
const FRAG = /* glsl */ `${HEADER}
uniform sampler2D tLabel;
uniform float alpha;
uniform vec3 tint;
in vec2 vUv;
out vec4 fragColor;
void main() { vec4 c = texture(tLabel, vUv) * alpha; fragColor = vec4(c.rgb * tint, c.a); }`;

interface Item {
  info: LabelInfo; rank: LabelRank; order: number;
  mesh: THREE.Mesh; mat: THREE.RawShaderMaterial;
  w: number; h: number; ax: number; ay: number;   // size and anchor in picture pixels
  box: [number, number, number, number];          // the plate (or the text) inside it, without the shadow's room
  ground: number | null;                          // the anchor's height (cells), once read
}

const rgb = (c: Css, a = 1) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** A name in one line, or like the official map's plates in two balanced lines when it is long. */
function split(ctx: CanvasRenderingContext2D, name: string, longer: number): string[] {
  const words = name.split(' ');
  if (words.length < 2 || name.length <= longer) return [name];
  let best = [name], widest = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' '), b = words.slice(i).join(' ');
    const w = Math.max(ctx.measureText(a).width, ctx.measureText(b).width);
    if (w < widest) { widest = w; best = [a, b]; }
  }
  return best;
}

/** Draws one label at q canvas pixels per picture pixel. Returns the canvas, its size, the anchor (the pin's middle
 *  for a settlement, else the label's middle) and the box of the plate or text, in picture pixels. */
function drawLabel(info: LabelInfo, r: LabelRank, q: number) {
  const P = STYLE.labels, ink = rgb(P.ink), paper = rgb(P.paper);
  const canvas = document.createElement('canvas');
  let ctx = canvas.getContext('2d')!;
  const plate = r.kind === 'plate' || r.kind === 'pin', title = r.kind === 'title', s = r.size;
  // sizes are picture pixels: measureText ignores the canvas transform, and the drawing below scales by q
  const font = plate ? `700 ${s}px MapTitle` : title ? `${r.dark ? 600 : 700} ${s}px ${r.dark ? 'MapTitleSemi' : 'MapTitle'}` : `italic 700 ${s}px MapNature`;

  const text = (info.rank === 'capital' ? '★ ' : '') + (plate || title ? info.name.toUpperCase() : info.name);
  const setFont = () => { ctx.font = font; ctx.letterSpacing = `${r.track}px`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; };
  setFont();
  const lines = split(ctx, text, plate ? 12 : title ? 11 : 16);
  // letter spacing adds a track after the last letter too, so take it off
  const tw = Math.max(...lines.map(l => ctx.measureText(l).width)) - r.track;
  const cap = ctx.measureText('H').actualBoundingBoxAscent;
  const pitch = cap + s * 0.36;                       // baseline to baseline between two lines
  const m = P.marginPx + 4;                           // room for the shadow
  let w: number, h: number, ax: number, ay: number, bw: number, bh: number;
  // a plate: outer ink frame, a paper gap, a thin inner line, then the padding round the text
  const fo = Math.max(2, s * 0.11), gap = Math.max(1.3, s * 0.07), fi = Math.max(1, s * 0.05), inner = fo + gap + fi;
  if (plate) {
    bw = tw + 2 * (s * 0.55 + inner);
    bh = cap + pitch * (lines.length - 1) + 2 * (s * 0.42 + inner);
  } else {
    bw = tw + s * 0.6;
    bh = cap + pitch * (lines.length - 1) + s * 0.6;
  }
  const pin = r.kind === 'pin';
  w = bw + 2 * m;
  h = bh + 2 * m + (pin ? P.stemPx + P.pinPx : 0);
  ax = w / 2;
  ay = pin ? m + bh + P.stemPx + P.pinPx / 2 : m + bh / 2;
  canvas.width = Math.ceil(w * q);
  canvas.height = Math.ceil(h * q);
  ctx = canvas.getContext('2d')!;
  ctx.scale(q, q);
  const x0 = m, y0 = m, cx = m + bw / 2;
  const baseline = (i: number) => y0 + (bh - cap - pitch * (lines.length - 1)) / 2 + cap + pitch * i;
  if (pin) {
    // the stem and pin, under the plate: paper edged ink so they read on dark and light ground
    const top = y0 + bh - 1, py = y0 + bh + P.stemPx + P.pinPx / 2, pr = P.pinPx / 2;
    ctx.lineCap = 'round';
    ctx.strokeStyle = paper; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(cx, top); ctx.lineTo(cx, py - pr); ctx.stroke();
    ctx.strokeStyle = ink; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(cx, top); ctx.lineTo(cx, py - pr); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, py, pr, 0, Math.PI * 2);
    if (info.conf === 'CANON') {
      ctx.fillStyle = ink; ctx.fill();
      ctx.strokeStyle = paper; ctx.lineWidth = 1.6; ctx.stroke();
    } else {   // ESTIMATED (or CALCULATED): a ring, the ground showing through
      ctx.strokeStyle = paper; ctx.lineWidth = 3.4; ctx.stroke();
      ctx.strokeStyle = ink; ctx.lineWidth = 1.7; ctx.stroke();
    }
  }
  if (plate) {
    ctx.save();
    ctx.shadowColor = P.shadow; ctx.shadowBlur = 5 * q; ctx.shadowOffsetY = 1.5 * q;
    ctx.fillStyle = ink; ctx.fillRect(x0, y0, bw, bh);
    ctx.restore();
    ctx.fillStyle = paper; ctx.fillRect(x0 + fo, y0 + fo, bw - 2 * fo, bh - 2 * fo);
    ctx.strokeStyle = ink; ctx.lineWidth = fi;
    ctx.strokeRect(x0 + fo + gap + fi / 2, y0 + fo + gap + fi / 2, bw - 2 * (fo + gap) - fi, bh - 2 * (fo + gap) - fi);
    setFont(); ctx.fillStyle = ink;
    lines.forEach((l, i) => ctx.fillText(l, cx + r.track / 2, baseline(i)));
  } else if (title) {

    // light (the continents): parchment cream over a thin ink line and a soft dark halo, a little see-through so the
    // land shows; dark (countries, regions): sepia ink inside a soft parchment halo, as a hand-lettered atlas names its
    // kingdoms
    setFont();
    ctx.lineJoin = 'round';
    ctx.globalAlpha = r.alpha ?? 1;
    const at = (i: number) => [cx + r.track / 2, baseline(i)] as const;
    if (r.dark) {
      ctx.save();
      ctx.strokeStyle = rgb(r.fill ?? P.paper, 0.55); ctx.lineWidth = s * 0.34;
      ctx.shadowColor = rgb(r.fill ?? P.paper, 0.6); ctx.shadowBlur = 6 * q;
      lines.forEach((l, i) => ctx.strokeText(l, ...at(i)));
      ctx.restore();
      ctx.fillStyle = rgb(P.ink);
      lines.forEach((l, i) => ctx.fillText(l, ...at(i)));
    } else {
      ctx.save();
      ctx.strokeStyle = rgb(P.ink, 0.22); ctx.lineWidth = s * 0.3;
      ctx.shadowColor = P.shadow; ctx.shadowBlur = 9 * q; ctx.shadowOffsetY = 1 * q;
      lines.forEach((l, i) => ctx.strokeText(l, ...at(i)));
      ctx.restore();
      ctx.strokeStyle = rgb(P.ink, 0.8); ctx.lineWidth = Math.max(1.2, s * 0.07);
      lines.forEach((l, i) => ctx.strokeText(l, ...at(i)));
      ctx.fillStyle = rgb(r.fill ?? P.paper);
      lines.forEach((l, i) => ctx.fillText(l, ...at(i)));
    }
    ctx.globalAlpha = 1;
  } else {

    // snow and pale rock too
    setFont();
    ctx.lineJoin = 'round';
    ctx.save();

    ctx.strokeStyle = rgb(P.ink, 0.2); ctx.lineWidth = s * 0.4;
    ctx.shadowColor = P.shadow; ctx.shadowBlur = 6 * q; ctx.shadowOffsetY = 1 * q;
    lines.forEach((l, i) => ctx.strokeText(l, cx + r.track / 2, baseline(i)));
    ctx.restore();
    ctx.strokeStyle = ink; ctx.lineWidth = s * 0.2;
    lines.forEach((l, i) => ctx.strokeText(l, cx + r.track / 2, baseline(i)));
    ctx.fillStyle = rgb(r.fill ?? P.natureFill);
    lines.forEach((l, i) => ctx.fillText(l, cx + r.track / 2, baseline(i)));
  }
  return { canvas, w: canvas.width / q, h: canvas.height / q, ax, ay, box: [x0, y0, x0 + bw, y0 + bh] as [number, number, number, number] };
}

/** A quad from (0, 0) to (1, 1) in pixels, y down, showing a texture the right way up. */
function quad(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 0, 0, 1, 0], 2));
  g.setIndex([0, 2, 1, 1, 2, 3]);
  return g;
}

export class LabelLayer {
  on = false;
  /** The labels of the last frame drawn (alpha above 0), for the per-frame track. */
  placed: Placed[] = [];
  private hitBoxes: { id: string; rank: string; x0: number; y0: number; x1: number; y1: number }[] = [];
  private items: Item[] = [];
  private scene = new THREE.Scene();
  private cam: THREE.OrthographicCamera;
  private opts: LabelOptions = {};
  private scale: number;

  tint = { value: new THREE.Vector3(1, 1, 1) };

  resize(width: number, height: number) {
    this.width = width; this.height = height;
    this.cam.right = width; this.cam.bottom = height; this.cam.updateProjectionMatrix();
    this.scale = height / BASE_LINES;
    for (const it of this.items) {
      const d = drawLabel(it.info, it.rank, SS * this.scale);
      const old = it.mat.uniforms.tLabel.value as THREE.CanvasTexture, tex = new THREE.CanvasTexture(d.canvas);
      tex.premultiplyAlpha = old.premultiplyAlpha; tex.generateMipmaps = true;
      tex.minFilter = old.minFilter; tex.magFilter = old.magFilter;
      it.mat.uniforms.tLabel.value = tex; old.dispose();
      const oc = old.image as HTMLCanvasElement | undefined;
      if (oc && 'width' in oc) { oc.width = 0; oc.height = 0; }   // iOS counts every canvas's memory until it is emptied
      Object.assign(it, { w: d.w, h: d.h, ax: d.ax, ay: d.ay, box: d.box });
    }
  }

  private constructor(private store: TileStore, infos: LabelInfo[], private width: number, private height: number) {
    this.cam = new THREE.OrthographicCamera(0, width, 0, height, -1, 1);
    this.scale = height / BASE_LINES;
    const ranks = Object.keys(STYLE.labels.ranks), geo = quad();
    for (const info of infos) {
      const rank = STYLE.labels.ranks[info.rank];
      if (!rank) continue;
      const d = drawLabel(info, rank, SS * this.scale);
      const tex = new THREE.CanvasTexture(d.canvas);
      tex.premultiplyAlpha = true;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      const mat = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthTest: false,
        depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
        uniforms: { tLabel: { value: tex }, alpha: { value: 0 }, tint: this.tint },
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.scale.set(d.w, d.h, 1);
      this.scene.add(mesh);
      this.items.push({ info, rank, order: ranks.indexOf(info.rank), mesh, mat, w: d.w, h: d.h, ax: d.ax, ay: d.ay, box: d.box, ground: null });
    }
    // the priority: rank order in style.ts, then the order of labels.json (places.json): fixed, so two labels never
    // swap places as the camera moves (a swap would pop)
    this.items.sort((a, b) => a.order - b.order);
    this.items.forEach((it, i) => { it.mesh.renderOrder = this.items.length - i; });
  }

  /** Loads labels.json from the baked terrain and the label fonts (app/public/fonts, OFL). No file, no labels. */
  static async create(store: TileStore, terrainBase: string, width: number, height: number): Promise<LabelLayer> {
    let infos: LabelInfo[] = [];
    const v = store.manifest.labels?.sha256 ? `?v=${store.manifest.labels.sha256.slice(0, 10)}` : '';
    const r = await fetch(`${terrainBase}labels.json${v}`, { credentials: 'same-origin', cache: 'no-cache' });
    if (r.ok) {
      infos = ((await r.json()) as { labels: LabelInfo[] }).labels;
      for (const [family, file, desc] of FONTS) {
        const f = new FontFace(family, `url(fonts/${file})`, desc);
        await f.load();
        document.fonts.add(f);
      }
    }
    return new LabelLayer(store, infos, width, height);
  }

  setOptions(o: LabelOptions) { this.opts = { ...this.opts, ...o }; }

  private wanted(info: LabelInfo): boolean {
    const o = this.opts;
    if (o.only && !o.only.includes(info.id)) return false;
    if (o.hide?.includes(info.id)) return false;
    return !o.scope || info.scopes.includes(o.scope);
  }

  private async groundOf(info: LabelInfo): Promise<number> {
    if (info.rank === 'sea') return this.store.seaLevel + (info.lift ?? 0);
    const sky = info.lift ? this.store.towns.find(t => t.id === info.id)?.sky : undefined;
    const lv = info.rank === 'continent' ? this.store.top : 1;
    return sky ?? Math.max(this.store.seaLevel, await this.store.heightAt(info.x, info.y, lv)) + (info.lift ?? 0);
  }

  /** The lowest the line of sight from the camera passes over the terrain on its way to a point, as a slope seen
   *  from the point (height over the ground per cell along); below 0 the point is hidden. Steps grow away from the
   *  point (where hills hide things); far out the line is high over any mountain. */
  async sight(px: number, py: number, pz: number, cam: THREE.Vector3): Promise<number> {
    const dx = cam.x - px, dy = cam.y - py, dz = cam.z - pz, D = Math.hypot(dx, dy, dz);
    let worst = Infinity;
    for (let d = 0.004; d < D; d *= 1.2) {
      const f = d / D, lv = d < 0.5 ? 1 : d < 3 ? 2 : 3;
      const g = Math.max(this.store.seaLevel, await this.store.heightAt(px + dx * f, pz + dz * f, lv));
      worst = Math.min(worst, (py + dy * f - g) / d);
    }
    return worst;
  }

  /** Works out every label for a camera (placed after applyView). In a shot, `past` holds the shot's own cameras
   *  over the 0.2 s before this frame (main.ts): each label's opacity is the mean over them and this one, so a
   *  label that slides out from under another fades in over 0.2 s instead of in one frame, and the frame still
   *  depends on the shot and its time alone (D10). */
  async update(camera: THREE.PerspectiveCamera, past: THREE.PerspectiveCamera[] = []) {
    this.placed = [];
    this.hitBoxes = [];
    for (const it of this.items) it.mesh.visible = false;
    if (!this.on) return;
    const now = await this.solve(camera), sum = new Map<Item, number>();
    for (const [it, r] of now) sum.set(it, r.a);
    for (const c of past) for (const [it, r] of await this.solve(c)) if (now.has(it)) sum.set(it, sum.get(it)! + r.a);
    const k = this.scale;
    for (const [it, r] of now) {
      const a = sum.get(it)! / (1 + past.length);
      if (a <= 0.001) continue;
      it.mesh.position.set(r.x0, r.y0, 0);
      it.mesh.scale.set(it.w * k, it.h * k, 1);
      it.mat.uniforms.alpha.value = a;
      it.mesh.visible = true;
      this.placed.push({ id: it.info.id, x: r.sx, y: r.sy, alpha: a });
      if (a >= 0.35) {
        this.hitBoxes.push({
          id: it.info.id,
          rank: it.info.rank,
          x0: r.x0 + it.box[0] * k,
          y0: r.y0 + it.box[1] * k,
          x1: r.x0 + it.box[2] * k,
          y1: r.y0 + it.box[3] * k,
        });
      }
    }
  }

  /** Hit-tests a click/tap in picture pixels (0..width, 0..height) against currently visible labels, preferring
   *  settlements and local features over broad continent/country titles. */
  hitAt(px: number, py: number): string | null {
    if (!this.on || !this.hitBoxes.length) return null;
    const pad = 6 * this.scale;
    const broad = new Set(['continent', 'sea', 'country', 'region', 'land']);
    for (const pass of [0, 1]) {
      for (let i = this.hitBoxes.length - 1; i >= 0; i--) {
        const b = this.hitBoxes[i];
        if ((pass === 0) === broad.has(b.rank)) continue;
        if (px >= b.x0 - pad && px <= b.x1 + pad && py >= b.y0 - pad && py <= b.y1 + pad) return b.id;
      }
    }
    return null;
  }

  /** Every label in the picture for a camera: its opacity (0 when it gives way or lies out of its band) and where
   *  it is drawn. */
  private async solve(camera: THREE.PerspectiveCamera) {
    const P = STYLE.labels, W = this.width, H = this.height, k = this.scale;
    const cam = camera.position, shown: { x0: number; y0: number; x1: number; y1: number; a: number }[] = [];
    const out = new Map<Item, { a: number; x0: number; y0: number; sx: number; sy: number }>();
    const lf = Math.log(P.fade), v = new THREE.Vector3();
    const need = this.items.filter(it => {
      if (it.ground !== null || !this.wanted(it.info)) return false;
      const dyMin = Math.max(0, cam.y - (this.store.maxH + (it.info.lift ?? 0) + 1));
      return Math.hypot(cam.x - it.info.x, dyMin, cam.z - it.info.y) < it.rank.band[1] * P.fade * 1.35;
    });
    if (need.length) await Promise.all(need.map(async it => { it.ground = await this.groundOf(it.info); }));
    for (const it of this.items) {
      if (!this.wanted(it.info) || it.ground === null) continue;
      const gx = it.info.x, gy = it.ground, gz = it.info.y;
      v.set(gx, gy, gz).applyMatrix4(camera.matrixWorldInverse);
      if (v.z > -camera.near) continue;   // behind the camera
      v.applyMatrix4(camera.projectionMatrix);
      const sx = (v.x * 0.5 + 0.5) * W, sy = (0.5 - v.y * 0.5) * H;
      const x0 = sx - it.ax * k, y0 = sy - it.ay * k, x1 = x0 + it.w * k, y1 = y0 + it.h * k;
      if (x1 < 0 || y1 < 0 || x0 > W || y0 > H) continue;
      const r = { a: 0, x0, y0, sx, sy };
      out.set(it, r);
      const dist = Math.hypot(cam.x - gx, cam.y - gy, cam.z - gz), ld = Math.log(dist);
      const [near, far] = it.rank.band;
      let a = smooth(Math.log(near) - lf, Math.log(near), ld) * (1 - smooth(Math.log(far), Math.log(far) + lf, ld));
      // a place seen at a grazing angle, out on the horizon of a low view, has no room for its name
      a *= smooth(P.horizonDeg[0], P.horizonDeg[1], Math.atan2(cam.y - gy, Math.hypot(cam.x - gx, cam.z - gz)) * 180 / Math.PI);

      const edge = Math.min(x0 + it.box[0] * k, y0 + it.box[1] * k, W - (x0 + it.box[2] * k), H - (y0 + it.box[3] * k));
      a *= smooth(P.edgePx[0] * k, P.edgePx[1] * k, edge);
      if (a <= 0.001) continue;
      // a town hidden behind the terrain fades out with its pin; plates over whole countries and the names of
      // natural features float over everything (their label point is only a middle or a gap: a ridge could hide it
      // from half the views and leave the name half faded)
      if (it.rank.kind === 'pin') {
        a *= smooth(-0.004, 0.006, await this.sight(gx, gy + 0.003, gz, cam));
        if (a <= 0.001) continue;
      }
      // give way to a higher-ranked label it runs into: fades out as its plate (or text), with marginPx round each,
      // runs overlapPx into the other's
      const mg = P.marginPx * k, op = P.overlapPx * k;
      const b0 = x0 + it.box[0] * k - mg, b1 = y0 + it.box[1] * k - mg, b2 = x0 + it.box[2] * k + mg, b3 = y0 + it.box[3] * k + mg;
      for (const o of shown) {
        const ox = Math.min(b2, o.x1) - Math.max(b0, o.x0), oy = Math.min(b3, o.y1) - Math.max(b1, o.y0);
        if (ox > 0 && oy > 0) a *= 1 - o.a * smooth(0, op, Math.min(ox, oy));
        if (a <= 0.001) break;
      }
      if (a <= 0.001) continue;
      shown.push({ x0: b0, y0: b1, x1: b2, y1: b3, a });
      r.a = a;
    }
    return out;
  }

  async track(camera: THREE.PerspectiveCamera): Promise<Placed[]> {
    const drawn = new Map(this.placed.map(p => [p.id, p.alpha])), out: Placed[] = [], v = new THREE.Vector3();
    for (const it of this.items) {
      if (!this.wanted(it.info)) continue;
      it.ground ??= await this.groundOf(it.info);
      v.set(it.info.x, it.ground, it.info.y).applyMatrix4(camera.matrixWorldInverse);
      if (v.z > -camera.near) continue;
      v.applyMatrix4(camera.projectionMatrix);
      const x = (v.x * 0.5 + 0.5) * this.width, y = (0.5 - v.y * 0.5) * this.height;
      if (x < 0 || y < 0 || x > this.width || y > this.height) continue;
      out.push({ id: it.info.id, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, alpha: Math.round((drawn.get(it.info.id) ?? 0) * 1000) / 1000 });
    }
    return out;
  }

  /** Draws the labels over the finished picture on the canvas (after the post pass). */
  render(renderer: THREE.WebGLRenderer) {
    if (!this.on || !this.placed.length) return;
    renderer.setRenderTarget(null);
    renderer.render(this.scene, this.cam);
  }
}
