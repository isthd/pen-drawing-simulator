/** 再現性のある乱数（mulberry32） */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 整数座標のハッシュ → [0,1) */
export function hash2(x: number, y: number, seed: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 1次元の滑らかなノイズ（-1〜1）。gradient noise */
export function noise1(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const g0 = hash2(i, 17, seed) * 2 - 1;
  const g1 = hash2(i + 1, 17, seed) * 2 - 1;
  const u = f * f * (3 - 2 * f);
  const v0 = g0 * f;
  const v1 = g1 * (f - 1);
  return (v0 + (v1 - v0) * u) * 2;
}

/** 2次元の値ノイズ（0〜1） */
export function valueNoise2(x: number, y: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, seed), b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed), d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
