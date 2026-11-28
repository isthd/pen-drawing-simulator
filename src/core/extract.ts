import type { Config } from '../config';

/** RGBA → 輝度(0〜1)。1〜99パーセンタイルでコントラストを正規化 */
export function toGray(rgba: Uint8ClampedArray, w: number, h: number): Float32Array {
  const n = w * h;
  const g = new Float32Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const a = rgba[i * 4 + 3] / 255;
    // 透過部分は白とみなす
    const v = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) * a + 255 * (1 - a);
    g[i] = v;
    hist[Math.min(255, v | 0)]++;
  }
  let lo = 0, hi = 255, acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= n * 0.01) { lo = i; break; } }
  acc = 0;
  for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= n * 0.01) { hi = i; break; } }
  const range = Math.max(40, hi - lo);
  for (let i = 0; i < n; i++) g[i] = Math.min(1, Math.max(0, (g[i] - lo) / range));
  return g;
}

export function gaussianBlur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0.01) return src.slice();
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(r * 2 + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k[i + r] = v; sum += v; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) {
        let xx = x + i; if (xx < 0) xx = 0; else if (xx >= w) xx = w - 1;
        s += src[row + xx] * k[i + r];
      }
      tmp[row + x] = s;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) {
        let yy = y + i; if (yy < 0) yy = 0; else if (yy >= h) yy = h - 1;
        s += tmp[yy * w + x] * k[i + r];
      }
      out[y * w + x] = s;
    }
  }
  return out;
}

/** 小さな連結成分（ノイズ）を除去 */
export function removeSmallComponents(mask: Uint8Array, w: number, h: number, minArea: number): void {
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const members: number[] = [];
  let cur = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || label[i]) continue;
    cur++;
    let sp = 0;
    stack[sp++] = i; label[i] = cur;
    members.length = 0;
    while (sp > 0) {
      const p = stack[--sp];
      members.push(p);
      const x = p % w, y = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (mask[q] && !label[q]) { label[q] = cur; stack[sp++] = q; }
        }
      }
    }
    if (members.length < minArea) for (const p of members) mask[p] = 0;
  }
}

/** Zhang-Suen 細線化（mask を直接書き換える） */
export function thin(mask: Uint8Array, w: number, h: number): void {
  // 端は処理しやすいように消す
  for (let x = 0; x < w; x++) { mask[x] = 0; mask[(h - 1) * w + x] = 0; }
  for (let y = 0; y < h; y++) { mask[y * w] = 0; mask[y * w + w - 1] = 0; }
  let candidates: number[] = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) candidates.push(i);
  const del: number[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      del.length = 0;
      for (const i of candidates) {
        if (!mask[i]) continue;
        const p2 = mask[i - w], p3 = mask[i - w + 1], p4 = mask[i + 1], p5 = mask[i + w + 1];
        const p6 = mask[i + w], p7 = mask[i + w - 1], p8 = mask[i - 1], p9 = mask[i - w - 1];
        const b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (b < 2 || b > 6) continue;
        const a = (+(!p2 && p3)) + (+(!p3 && p4)) + (+(!p4 && p5)) + (+(!p5 && p6)) +
          (+(!p6 && p7)) + (+(!p7 && p8)) + (+(!p8 && p9)) + (+(!p9 && p2));
        if (a !== 1) continue;
        if (pass === 0) { if (p2 * p4 * p6 || p4 * p6 * p8) continue; }
        else { if (p2 * p4 * p8 || p2 * p6 * p8) continue; }
        del.push(i);
      }
      if (del.length) { changed = true; for (const i of del) mask[i] = 0; }
    }
    candidates = candidates.filter((i) => mask[i]);
  }
}

/** バイラテラルフィルタ（輪郭を残したまま細かい模様をならす） */
export function bilateral(src: Float32Array, w: number, h: number, sigmaS: number, sigmaR: number): Float32Array {
  const r = Math.max(1, Math.ceil(sigmaS * 1.5));
  const out = new Float32Array(w * h);
  const sw: number[] = [];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) sw.push(Math.exp(-(dx * dx + dy * dy) / (2 * sigmaS * sigmaS)));
  const LUT = 256;
  const rw = new Float32Array(LUT);
  for (let i = 0; i < LUT; i++) { const d = i / (LUT - 1); rw[i] = Math.exp(-(d * d) / (2 * sigmaR * sigmaR)); }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = src[y * w + x];
      let s = 0, ws = 0, k = 0;
      for (let dy = -r; dy <= r; dy++) {
        let yy = y + dy; if (yy < 0) yy = 0; else if (yy >= h) yy = h - 1;
        const row = yy * w;
        for (let dx = -r; dx <= r; dx++, k++) {
          let xx = x + dx; if (xx < 0) xx = 0; else if (xx >= w) xx = w - 1;
          const v = src[row + xx];
          const wt = sw[k] * rw[Math.min(LUT - 1, (Math.abs(v - c) * (LUT - 1)) | 0)];
          s += v * wt; ws += wt;
        }
      }
      out[y * w + x] = s / ws;
    }
  }
  return out;
}

/**
 * Canny 法で輪郭を抽出。返り値: 輪郭マスクと、輪郭の強さ（線の太さ＝筆圧に使う）
 * 閾値は画像ごとに自動決定（輪郭画素の割合が目標に近づくように）
 */
export function canny(gray: Float32Array, w: number, h: number, cfg: Config['extract']): { mask: Uint8Array; strength: Float32Array } {
  const g = gaussianBlur(gray, w, h, cfg.cannySigma);
  const n = w * h;
  const mag = new Float32Array(n);
  const dir = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = (g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1]) - (g[i - w - 1] + 2 * g[i - 1] + g[i + w - 1]);
    const gy = (g[i + w - 1] + 2 * g[i + w] + g[i + w + 1]) - (g[i - w - 1] + 2 * g[i - w] + g[i - w + 1]);
    mag[i] = Math.hypot(gx, gy);
    let a = Math.atan2(gy, gx) * 180 / Math.PI; if (a < 0) a += 180;
    dir[i] = a < 22.5 || a >= 157.5 ? 0 : a < 67.5 ? 1 : a < 112.5 ? 2 : 3;
  }
  const nms = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, m = mag[i];
    if (m === 0) continue;
    let a: number, b: number;
    switch (dir[i]) {
      case 0: a = mag[i - 1]; b = mag[i + 1]; break;
      case 1: a = mag[i - w - 1]; b = mag[i + w + 1]; break;
      case 2: a = mag[i - w]; b = mag[i + w]; break;
      default: a = mag[i - w + 1]; b = mag[i + w - 1];
    }
    if (m >= a && m > b) nms[i] = m;
  }
  // 自動閾値：強い順に targetEdgeRatio の画素が「強い輪郭」になる値
  const bins = 2048, maxV = 4;
  const hist = new Uint32Array(bins);
  for (let i = 0; i < n; i++) if (nms[i] > 0) hist[Math.min(bins - 1, ((nms[i] / maxV) * bins) | 0)]++;
  let acc = 0, high = cfg.minHigh;
  const target = n * cfg.targetEdgeRatio;
  for (let b = bins - 1; b >= 0; b--) { acc += hist[b]; if (acc >= target) { high = (b / bins) * maxV; break; } }
  high = Math.max(cfg.minHigh, high);
  const low = high * cfg.lowFactor;
  // ヒステリシス：強い輪郭から弱い輪郭をたどってつなげる
  const mask = new Uint8Array(n);
  const stack: number[] = [];
  for (let i = 0; i < n; i++) if (nms[i] >= high && !mask[i]) {
    mask[i] = 1; stack.push(i);
    while (stack.length) {
      const p = stack.pop()!;
      for (let dy = -w; dy <= w; dy += w) for (let dx = -1; dx <= 1; dx++) {
        const q = p + dy + dx;
        if (q > 0 && q < n && !mask[q] && nms[q] >= low) { mask[q] = 1; stack.push(q); }
      }
    }
  }
  const strength = new Float32Array(n);
  for (let i = 0; i < n; i++) if (mask[i]) strength[i] = Math.min(2, mag[i] / high);
  return { mask, strength };
}
