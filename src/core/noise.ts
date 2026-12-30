const f = Math.fround;
const fract = (x: number) => f(x - Math.floor(x));

/** glsl.ts hash12 in single precision. */
export function hash12(x: number, y: number): number {
  x = f(x); y = f(y);
  let a = fract(f(x * f(0.1031))), b = fract(f(y * f(0.1031))), c = fract(f(x * f(0.1031)));
  const d = f(f(f(a * f(b + f(33.33))) + f(b * f(c + f(33.33)))) + f(c * f(a + f(33.33))));
  a = f(a + d); b = f(b + d); c = f(c + d);
  return fract(f(f(a + b) * c));
}

/** glsl.ts vnoise in single precision. */
export function vnoise(x: number, y: number): number {
  x = f(x); y = f(y);
  const i = Math.floor(x), j = Math.floor(y), fx = f(x - i), fy = f(y - j);
  const ux = f(f(fx * fx) * f(3 - f(2 * fx))), uy = f(f(fy * fy) * f(3 - f(2 * fy)));
  const a = hash12(i, j), b = hash12(i + 1, j), c = hash12(i, j + 1), d = hash12(i + 1, j + 1);
  const ab = f(a + f(f(b - a) * ux)), cd = f(c + f(f(d - c) * ux));
  return f(ab + f(f(cd - ab) * uy));
}

/** glsl.ts fbm in single precision. */
export function fbm(x: number, y: number): number {
  let s = 0, a = 0.5;
  x = f(x); y = f(y);
  for (let i = 0; i < 4; i++) {
    s = f(s + f(a * vnoise(x, y)));
    x = f(f(x * f(2.03)) + f(17.1)); y = f(f(y * f(2.03)) + f(3.7));
    a *= 0.5;
  }
  return f(s / f(0.9375));
}

/** glsl.ts pcg2d: two 32-bit words from a cell's integer index. */
export function pcg2d(x: number, y: number): [number, number] {
  x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
  y = (Math.imul(y, 1664525) + 1013904223) >>> 0;
  x = (x + Math.imul(y, 1664525)) >>> 0; y = (y + Math.imul(x, 1664525)) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0; y = (y ^ (y >>> 16)) >>> 0;
  x = (x + Math.imul(y, 1664525)) >>> 0; y = (y + Math.imul(x, 1664525)) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0; y = (y ^ (y >>> 16)) >>> 0;
  return [x, y];
}

/** glsl.ts ihash22: the jitter of cell (i, j), each 0..1. */
export function ihash22(i: number, j: number): [number, number] {
  const [x, y] = pcg2d(i, j);
  return [(x >>> 8) / 16777216, (y >>> 8) / 16777216];
}

/** glsl.ts ihash12: the id of cell (i, j), 0..1. */
export function ihash12(i: number, j: number): number {
  const [x, y] = pcg2d((i + 40503) >>> 0, (j + 31153) >>> 0);
  return ((x ^ y) >>> 8) / 16777216;
}

/** glsl.ts ivnoise. */
export function ivnoise(x: number, y: number): number {
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = ihash12(i, j), b = ihash12(i + 1, j), c = ihash12(i, j + 1), d = ihash12(i + 1, j + 1);
  const ab = a + (b - a) * ux, cd = c + (d - c) * ux;
  return ab + (cd - ab) * uy;
}

export function iworleyPoint(i: number, j: number, jitter: number): [number, number] {
  const [hx, hy] = ihash22(i, j);
  return [i + 0.5 + (hx - 0.5) * jitter, j + 0.5 + (hy - 0.5) * jitter];
}
