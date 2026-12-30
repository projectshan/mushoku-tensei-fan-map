/**
 * Minimal PNG decoder for the baked terrain tiles: 8-bit grey, RGB or RGBA and 16-bit grey, not interlaced.
 * Browsers turn 16-bit PNGs into 8 bits when they decode them, which would throw away the height precision,
 * so the tiles are decoded here (zlib through the platform's DecompressionStream, then the five PNG filters).
 */
export interface Png {
  width: number;
  height: number;
  channels: number;
  depth: 8 | 16;
  data: Uint8Array | Uint16Array;
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

export async function decodePng(buf: ArrayBuffer): Promise<Png> {
  const b = new Uint8Array(buf), dv = new DataView(buf);
  SIGNATURE.forEach((v, i) => { if (b[i] !== v) throw new Error('not a PNG'); });
  let p = 8, w = 0, h = 0, depth = 0, ctype = 0, interlace = 0;
  const idat: Uint8Array<ArrayBuffer>[] = [];
  while (p < b.length) {
    const len = dv.getUint32(p), type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    if (type === 'IHDR') {
      w = dv.getUint32(p + 8); h = dv.getUint32(p + 12);
      depth = b[p + 16]; ctype = b[p + 17]; interlace = b[p + 20];
    } else if (type === 'IDAT') idat.push(b.subarray(p + 8, p + 8 + len));
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  const channels = CHANNELS[ctype];
  if (!channels || (depth !== 8 && depth !== 16) || interlace) {
    throw new Error(`unsupported PNG: colour type ${ctype}, depth ${depth}, interlace ${interlace}`);
  }
  const raw = await inflate(idat);
  const bpp = (channels * depth) / 8, stride = w * bpp;
  const out = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride, up = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[dst + x - bpp] : 0;
      const u = y > 0 ? out[up + x] : 0;
      const c = x >= bpp && y > 0 ? out[up + x - bpp] : 0;
      let v = raw[src + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += u;
      else if (filter === 3) v += (a + u) >> 1;
      else if (filter === 4) {
        const pp = a + u - c, pa = Math.abs(pp - a), pb = Math.abs(pp - u), pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? u : c;
      }
      out[dst + x] = v & 255;
    }
  }
  if (depth === 8) return { width: w, height: h, channels, depth, data: out };
  const d16 = new Uint16Array(w * h * channels);
  for (let i = 0; i < d16.length; i++) d16[i] = (out[2 * i] << 8) | out[2 * i + 1];
  return { width: w, height: h, channels, depth, data: d16 };
}

async function inflate(parts: Uint8Array<ArrayBuffer>[]): Promise<Uint8Array> {
  const stream = new Blob(parts).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
