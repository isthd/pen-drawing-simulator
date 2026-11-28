import type { Config } from '../config';
import { removeSmallComponents, thin } from './extract';
import type { Poly } from './trace';

/**
 * アニメ・イラスト向けの線抽出。
 *
 * 写真用の Canny（輝度の輪郭）をイラストに使うと、
 *  - 主線（黒い線）の両側を輪郭として拾い、線が二重になる
 *  - 明るさが近い色の境目（髪と肌、服の色分けなど）を取りこぼす
 *  - 瞳やまつ毛などのベタ塗りが中抜きの輪郭になる
 * という問題が出るため、イラストでは次のように抽出する:
 *  1. 主線: 周囲より暗く細い部分（ブラックハット）＋十分に暗い部分をインクとみなし、
 *     細線化した中心線を、実際の線の太さ付きでたどる → 一本線・元の強弱を再現
 *  2. ベタ: インクのうち太い塊（瞳・まつ毛・黒髪など）はペンで塗りつぶす（ハッチング）
 *  3. 色の境目: OKLab 色空間での色差で輪郭を取り、主線のすぐ横の輪郭は捨てる（二重線防止）
 */

export interface ImageKind {
  illustration: boolean;
  /** 平坦な（色がほぼ変化しない）画素の割合 */
  flat: number;
  /** 細かい質感（写真のノイズ・テクスチャ）の画素の割合 */
  texture: number;
}

/** 写真かイラストかを判定する（縮小画像で十分） */
export function classifyImage(rgba: Uint8ClampedArray, w: number, h: number, cfg: Config['illustration']['detect']): ImageKind {
  const n = w * h;
  const m = new Uint8Array(n);
  const diff = (i: number, j: number) => Math.max(
    Math.abs(rgba[i * 4] - rgba[j * 4]),
    Math.abs(rgba[i * 4 + 1] - rgba[j * 4 + 1]),
    Math.abs(rgba[i * 4 + 2] - rgba[j * 4 + 2]),
  );
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (x + 1 < w) { const d = diff(i, i + 1); if (d > m[i]) m[i] = d; if (d > m[i + 1]) m[i + 1] = d; }
    if (y + 1 < h) { const d = diff(i, i + w); if (d > m[i]) m[i] = d; if (d > m[i + w]) m[i + w] = d; }
  }
  let flat = 0, tex = 0;
  for (let i = 0; i < n; i++) {
    if (m[i] <= cfg.flatDiff) flat++;
    else if (m[i] <= cfg.textureDiff) tex++;
  }
  const f = flat / n, t = tex / n;
  return { illustration: f >= cfg.minFlat && t <= cfg.maxTexture, flat: f, texture: t };
}

// ---------------------------------------------------------------------------
// 基本処理

function srgbToLinear(c: number): number {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** RGBA → OKLab（L: 0〜1, a/b: およそ ±0.3）。透過部分は白とみなす */
function toOklab(rgba: Uint8ClampedArray, n: number): [Float32Array, Float32Array, Float32Array] {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) lut[i] = srgbToLinear(i);
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const al = rgba[i * 4 + 3] / 255;
    const r = lut[rgba[i * 4]] * al + (1 - al);
    const g = lut[rgba[i * 4 + 1]] * al + (1 - al);
    const b = lut[rgba[i * 4 + 2]] * al + (1 - al);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    L[i] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    A[i] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    B[i] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  }
  return [L, A, B];
}

/** 3チャンネル共通の重みを使うバイラテラルフィルタ（JPEGノイズをならし、色の境目は保つ） */
function bilateralLab(ch: Float32Array[], w: number, h: number, sigmaS: number, sigmaR: number): [Float32Array, Float32Array, Float32Array] {
  const r = Math.max(1, Math.ceil(sigmaS * 1.5));
  const sw: number[] = [];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) sw.push(Math.exp(-(dx * dx + dy * dy) / (2 * sigmaS * sigmaS)));
  // 色差の二乗 → 重み の表
  const LUT = 1024, maxD2 = (sigmaR * 4) ** 2;
  const rw = new Float32Array(LUT);
  for (let i = 0; i < LUT; i++) rw[i] = Math.exp(-((i / (LUT - 1)) * maxD2) / (2 * sigmaR * sigmaR));
  const [L, A, B] = ch;
  const oL = new Float32Array(w * h), oA = new Float32Array(w * h), oB = new Float32Array(w * h);
  const k2 = (LUT - 1) / maxD2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = y * w + x;
      const cl = L[c], ca = A[c], cb = B[c];
      let sl = 0, sa = 0, sb = 0, ws = 0, k = 0;
      for (let dy = -r; dy <= r; dy++) {
        let yy = y + dy; if (yy < 0) yy = 0; else if (yy >= h) yy = h - 1;
        const row = yy * w;
        for (let dx = -r; dx <= r; dx++, k++) {
          let xx = x + dx; if (xx < 0) xx = 0; else if (xx >= w) xx = w - 1;
          const q = row + xx;
          const dl = L[q] - cl, da = A[q] - ca, db = B[q] - cb;
          const d2 = dl * dl + da * da + db * db;
          if (d2 >= maxD2) continue;
          const wt = sw[k] * rw[(d2 * k2) | 0];
          sl += L[q] * wt; sa += A[q] * wt; sb += B[q] * wt; ws += wt;
        }
      }
      oL[c] = sl / ws; oA[c] = sa / ws; oB[c] = sb / ws;
    }
  }
  return [oL, oA, oB];
}

/** 正方形の最大値／最小値フィルタ（分離可能、van Herk / Gil-Werman 法で半径によらず一定の計算量） */
function rankFilter(src: Float32Array, w: number, h: number, r: number, max: boolean): Float32Array {
  const out = new Float32Array(w * h);
  const m = Math.max(w, h), k = 2 * r + 1;
  const buf = new Float32Array(m + 2 * r), g = new Float32Array(m + 2 * r), hh = new Float32Array(m + 2 * r);
  const pad = max ? -Infinity : Infinity;
  const pass = (n: number, get: (i: number) => number, set: (i: number, v: number) => void) => {
    const N = n + 2 * r;
    for (let i = 0; i < N; i++) buf[i] = i < r || i >= n + r ? pad : get(i - r);
    for (let i = 0; i < N; i++) {
      const v = buf[i];
      g[i] = i % k === 0 ? v : (max ? Math.max(g[i - 1], v) : Math.min(g[i - 1], v));
    }
    for (let i = N - 1; i >= 0; i--) {
      const v = buf[i];
      hh[i] = i === N - 1 || (i + 1) % k === 0 ? v : (max ? Math.max(hh[i + 1], v) : Math.min(hh[i + 1], v));
    }
    for (let i = 0; i < n; i++) {
      const a = g[i + 2 * r], b = hh[i];
      set(i, max ? (a > b ? a : b) : (a < b ? a : b));
    }
  };
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    pass(w, (i) => src[row + i], (i, v) => { tmp[row + i] = v; });
  }
  for (let x = 0; x < w; x++) pass(h, (i) => tmp[i * w + x], (i, v) => { out[i * w + x] = v; });
  return out;
}

/** 1次元の二乗距離変換（Felzenszwalb） */
function edt1d(f: Float32Array, n: number, d: Float32Array, v: Int32Array, z: Float32Array): void {
  let k = 0;
  v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s: number;
    for (;;) {
      const p = v[k];
      s = ((f[q] + q * q) - (f[p] + p * p)) / (2 * q - 2 * p);
      if (s <= z[k] && k > 0) k--; else break;
    }
    if (s <= z[k]) { v[0] = q; z[0] = -Infinity; z[1] = Infinity; k = 0; continue; }
    k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const p = v[k];
    d[q] = (q - p) * (q - p) + f[p];
  }
}

/** ユークリッド距離変換：各画素から「target が立っている最も近い画素」までの距離 */
export function distanceTo(target: Uint8Array, w: number, h: number): Float32Array {
  const INF = 1e12;
  const n = w * h, m = Math.max(w, h);
  const g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = target[i] ? 0 : INF;
  const f = new Float32Array(m), d = new Float32Array(m), z = new Float32Array(m + 1);
  const v = new Int32Array(m);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = g[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) g[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = g[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) g[y * w + x] = Math.sqrt(d[x]);
  }
  return g;
}

function gauss(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(r * 2 + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k[i + r] = v; sum += v; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += src[y * w + Math.min(w - 1, Math.max(0, x + i))] * k[i + r];
    tmp[y * w + x] = s;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x] * k[i + r];
    out[y * w + x] = s;
  }
  return out;
}

function bilinear(a: Float32Array, w: number, h: number, x: number, y: number): number {
  if (x < 0) x = 0; else if (x > w - 1) x = w - 1;
  if (y < 0) y = 0; else if (y > h - 1) y = h - 1;
  const x0 = Math.min(w - 2, x | 0), y0 = Math.min(h - 2, y | 0);
  const fx = x - x0, fy = y - y0, i = y0 * w + x0;
  return (a[i] * (1 - fx) + a[i + 1] * fx) * (1 - fy) + (a[i + w] * (1 - fx) + a[i + w + 1] * fx) * fy;
}

/** 連結成分のラベル付け（8近傍）。返り値: ラベル（0=背景）と各成分の画素数 */
function label(mask: Uint8Array, w: number, h: number): { lab: Int32Array; area: number[] } {
  const lab = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const area: number[] = [0];
  let cur = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || lab[i]) continue;
    cur++;
    let sp = 0, cnt = 0;
    stack[sp++] = i; lab[i] = cur;
    while (sp > 0) {
      const p = stack[--sp]; cnt++;
      const x = p % w, y = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (mask[q] && !lab[q]) { lab[q] = cur; stack[sp++] = q; }
        }
      }
    }
    area.push(cnt);
  }
  return { lab, area };
}

// ---------------------------------------------------------------------------

/** 色の境目（OKLab の色差）を Canny と同じ要領で抽出。強さ＝境目をまたいだ色差 */
function colorEdges(
  ch: Float32Array[], w: number, h: number, sigma: number, high: number, low: number, chroma: number,
): { mask: Uint8Array; contrast: Float32Array; nx: Float32Array; ny: Float32Array } {
  const n = w * h;
  const g = ch.map((c) => gauss(c, w, h, sigma));
  const wts = [1, chroma, chroma];
  const mag = new Float32Array(n);
  const nx = new Float32Array(n), ny = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    // 構造テンソル（Di Zenzo）で多チャンネルの勾配をまとめる
    let gxx = 0, gyy = 0, gxy = 0;
    for (let c = 0; c < 3; c++) {
      const a = g[c], k = wts[c];
      const gx = ((a[i - w + 1] + 2 * a[i + 1] + a[i + w + 1]) - (a[i - w - 1] + 2 * a[i - 1] + a[i + w - 1])) * 0.125 * k;
      const gy = ((a[i + w - 1] + 2 * a[i + w] + a[i + w + 1]) - (a[i - w - 1] + 2 * a[i - w] + a[i - w + 1])) * 0.125 * k;
      gxx += gx * gx; gyy += gy * gy; gxy += gx * gy;
    }
    const tr = gxx + gyy, det = Math.sqrt((gxx - gyy) * (gxx - gyy) + 4 * gxy * gxy);
    mag[i] = Math.sqrt(Math.max(0, (tr + det) * 0.5));
    const ang = 0.5 * Math.atan2(2 * gxy, gxx - gyy);
    nx[i] = Math.cos(ang); ny[i] = Math.sin(ang);
  }
  // 非最大値抑制 ＋ 境目をまたいだ実際の色差を測る
  const contrast = new Float32Array(n);
  const R = 2 + sigma;
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x, m = mag[i];
    if (m < 1e-4) continue;
    const ux = nx[i], uy = ny[i];
    const a = bilinear(mag, w, h, x + ux, y + uy), b = bilinear(mag, w, h, x - ux, y - uy);
    if (!(m >= a && m > b)) continue;
    let d2 = 0;
    for (let c = 0; c < 3; c++) {
      const d = (bilinear(g[c], w, h, x + ux * R, y + uy * R) - bilinear(g[c], w, h, x - ux * R, y - uy * R)) * wts[c];
      d2 += d * d;
    }
    contrast[i] = Math.sqrt(d2);
  }
  // ヒステリシス
  const mask = new Uint8Array(n);
  const stack: number[] = [];
  for (let i = 0; i < n; i++) if (contrast[i] >= high && !mask[i]) {
    mask[i] = 1; stack.push(i);
    while (stack.length) {
      const p = stack.pop()!;
      for (let dy = -w; dy <= w; dy += w) for (let dx = -1; dx <= 1; dx++) {
        const q = p + dy + dx;
        if (q > 0 && q < n && !mask[q] && contrast[q] >= low) { mask[q] = 1; stack.push(q); }
      }
    }
  }
  return { mask, contrast, nx, ny };
}

/**
 * 細い色の線（主線として取れなかった色付きの線など）は、両側に平行な境目が2本できる。
 * 境目と直交する方向の近く（maxGap 以内）に、より強い境目があれば弱い方を捨てて1本にする
 */
function suppressDoubleEdges(
  mask: Uint8Array, contrast: Float32Array, nx: Float32Array, ny: Float32Array, w: number, h: number, maxGap: number,
): void {
  const drop: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!mask[i]) continue;
    const c = contrast[i], ux = nx[i], uy = ny[i];
    let found = false;
    for (let t = 1.5; t <= maxGap && !found; t += 0.75) {
      for (const sgn of [1, -1]) {
        const xx = Math.round(x + ux * t * sgn), yy = Math.round(y + uy * t * sgn);
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx;
        if (!mask[q]) continue;
        // ほぼ平行な境目だけを対象にする
        if (Math.abs(nx[q] * ux + ny[q] * uy) < 0.8) continue;
        if (contrast[q] > c * 1.15 || (contrast[q] >= c && q < i)) { found = true; break; }
      }
    }
    if (found) drop.push(i);
  }
  for (const i of drop) mask[i] = 0;
}

export interface IllustExtract {
  /** 細線化済みの線のマスク */
  skel: Uint8Array;
  /** traceSkeleton に渡す「線の半径」 */
  dist: Float32Array;
  /** ベタ塗り（ハッチング）の線。幅は fillWidth 固定 */
  fills: Poly[];
  /** 主線の太さの代表値（解析px）。無ければ 0 */
  refWidth: number;
  info: Record<string, number | string>;
}

/**
 * イラストから線を抽出する
 * @param penWidth ペンの基本線幅（解析px）。ベタ塗りの線の間隔に使う
 */
export function extractIllustration(
  rgba: Uint8ClampedArray, w: number, h: number, cfg: Config['illustration'], penWidth: number,
): IllustExtract {
  const n = w * h;
  const u = Math.max(w, h) / 1000;
  const ic = cfg.ink, fc = cfg.fill, cc = cfg.color;

  let lab = toOklab(rgba, n);
  for (let i = 0; i < cfg.smoothIterations; i++) lab = bilateralLab(lab, w, h, cfg.smoothSigmaS, cfg.smoothSigmaR);
  const L = lab[0];

  // --- 1. 主線（インク）の検出 ------------------------------------------
  // ブラックハット：クロージング（最大→最小フィルタ）で細い暗部を消し、元との差を見る
  const R = Math.max(2, Math.round(ic.closeRadiusPer1000 * u));
  const closed = rankFilter(rankFilter(L, w, h, R, true), w, h, R, false);
  const buildInk = (thr: number) => {
    const m = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (L[i] < thr || (closed[i] - L[i] > ic.contrast && L[i] < ic.maxLightness)) m[i] = 1;
    }
    return m;
  };
  // ベタとして塗りつぶすのは瞳・まつ毛くらいの大きさまで。
  // 黒髪・黒い服など大きな暗い面が主線とつながっていると全体が太い塊になるので、
  // 「暗い」の基準を少しずつ下げ、髪や服より暗い主線とベタだけが残るところを探す
  const rCore = Math.max(2.5, fc.minRadiusPer1000 * u);
  const maxCore = n * fc.maxSolidAreaRatio;
  /** マスクの中で「太い芯」が大きすぎる連結成分の画素を返す */
  const tooThick = (m: Uint8Array): Uint8Array | null => {
    const inv = new Uint8Array(n);
    for (let i = 0; i < n; i++) inv[i] = m[i] ? 0 : 1;
    const r = distanceTo(inv, w, h);
    const core = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (r[i] >= rCore) core[i] = 1;
    const cl = label(core, w, h);
    const ml = label(m, w, h);
    const bad = new Uint8Array(ml.area.length);
    let any = false;
    for (let i = 0; i < n; i++) if (cl.lab[i] && cl.area[cl.lab[i]] > maxCore) { bad[ml.lab[i]] = 1; any = true; }
    if (!any) return null;
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (ml.lab[i] && bad[ml.lab[i]]) out[i] = 1;
    return out;
  };
  // 暗い塊ごとに判定し、大きすぎるものだけ「暗い」の基準を下げて調べ直す
  // （まつ毛など別の塊は元の基準のまま残る）
  let darkThr = ic.absDark;
  const ink = new Uint8Array(n);
  let pending: Uint8Array | null = buildInk(darkThr);
  for (;;) {
    const bad = tooThick(pending);
    for (let i = 0; i < n; i++) if (pending[i] && !(bad && bad[i])) ink[i] = 1;
    if (!bad) { pending = null; break; }
    if (darkThr <= ic.minAbsDark) { pending = bad; break; }
    darkThr = Math.max(ic.minAbsDark, darkThr - 0.03);
    const next = buildInk(darkThr);
    for (let i = 0; i < n; i++) next[i] &= bad[i];
    pending = next;
  }
  // それでも残る大きな暗い面（真っ黒な服・夜空など）はベタにせず、細い線の部分だけ残す
  if (pending) {
    for (let i = 0; i < n; i++) if (pending[i] && closed[i] - L[i] > ic.contrast && L[i] < ic.maxLightness) ink[i] = 1;
  }
  removeSmallComponents(ink, w, h, Math.max(4, Math.round(ic.minAreaPer1000 * u * u)));

  // インク内部の半径（中心線上で ≒ 線の太さの半分）と、主線の骨格
  const notInk = new Uint8Array(n);
  let inkR: Float32Array = new Float32Array(0), toInk: Float32Array = new Float32Array(0), inkSkel = new Uint8Array(0);
  const updateInk = () => {
    for (let i = 0; i < n; i++) notInk[i] = ink[i] ? 0 : 1;
    inkR = distanceTo(notInk, w, h);
    toInk = distanceTo(ink, w, h);
    inkSkel = ink.slice();
    thin(inkSkel, w, h);
  };
  updateInk();
  const skelR: number[] = [];
  for (let i = 0; i < n; i++) if (inkSkel[i]) skelR.push(inkR[i]);
  skelR.sort((a, b) => a - b);
  const lineR = skelR.length ? skelR[skelR.length >> 1] : 1;

  // --- 2. ベタ塗り領域（太い塊）--------------------------------------------
  // 線が交わる所や鋭い角も局所的には太くなるので、普通の線より十分太く、
  // ある程度の広がりを持つ部分だけをベタとみなす
  const rFill = Math.max(rCore, lineR * fc.lineRatio);
  const centers = new Uint8Array(n);
  let nCenters = 0;
  for (let i = 0; i < n; i++) if (inkR[i] >= rFill) { centers[i] = 1; nCenters++; }
  if (nCenters) {
    removeSmallComponents(centers, w, h, Math.max(3, Math.round(fc.minCoreAreaPer1000 * u * u)));
    nCenters = 0;
    for (let i = 0; i < n; i++) nCenters += centers[i];
  }
  const region = new Uint8Array(n);
  if (nCenters) {
    const toC = distanceTo(centers, w, h);
    for (let i = 0; i < n; i++) if (ink[i] && toC[i] <= rFill + 0.5) region[i] = 1;
    // 周りとの明暗差が小さい塊（黒髪のグラデーションの暗い部分など）はベタではない。
    // 瞳やまつ毛は周り（白目・肌）よりずっと暗い
    const rejected = rejectLowContrastFills(region, ink, L, w, h, Math.max(3, Math.round(3 * u)), fc.minContrast, fc.contrastQuantile, fc.maxLightness, inkR, rFill * fc.minPeakRatio);
    if (rejected) {
      const removeMask = new Uint8Array(n);
      for (let i = 0; i < n; i++) removeMask[i] = rejected[i] === 1 || rejected[i] === 2 ? 1 : 0;
      const toRej = distanceTo(removeMask, w, h);
      for (let i = 0; i < n; i++) {
        if (rejected[i]) region[i] = 0;
        if (rejected[i] === 3) continue;
        if (!ink[i] || toRej[i] > rFill + 1) continue;
        // 色の付いた塊は丸ごと外して色の境目で輪郭を描く。
        // 暗い面の一部だった塊は、まわりの細い部分も一緒に外す（はっきりした細い線は残す）
        if (rejected[i] === 2 || !(closed[i] - L[i] > ic.contrast)) ink[i] = 0;
      }
      updateInk();
    }
  }

  // 主線にならなかった暗い面（黒髪など）：粗いハッチングで暗さを表す
  const tone = new Uint8Array(n);
  let darkCount = 0;
  for (let i = 0; i < n; i++) {
    if (L[i] >= ic.absDark) continue;
    darkCount++;
    if (!ink[i] && toInk[i] > 1) tone[i] = 1;
  }
  if (darkCount > n * fc.toneMaxAreaRatio) tone.fill(0);
  else {
    // グラデーションの境目でちぎれた形にならないよう、形をならす（クロージング→オープニング）
    const rr = Math.max(1, Math.round(1.5 * u));
    let t: Float32Array = new Float32Array(n);
    for (let i = 0; i < n; i++) t[i] = tone[i];
    t = rankFilter(rankFilter(t, w, h, rr, true), w, h, rr, false);
    t = rankFilter(rankFilter(t, w, h, rr, false), w, h, rr, true);
    for (let i = 0; i < n; i++) tone[i] = t[i] > 0.5 && !ink[i] && toInk[i] > 1 ? 1 : 0;
    removeSmallComponents(tone, w, h, Math.max(8, Math.round(fc.toneMinAreaPer1000 * u * u)));
  }

  // --- 3. 線の骨格 -----------------------------------------------------------
  const skel = new Uint8Array(n);
  const dist = new Float32Array(n);
  const widths: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!inkSkel[i] || region[i]) continue;
    skel[i] = 1; dist[i] = inkR[i];
    widths.push(inkR[i]);
  }
  // ベタの縁取り（白い部分に面した境界だけ。線との接続部は除く）
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (!region[i]) continue;
    if (notInk[i - 1] || notInk[i + 1] || notInk[i - w] || notInk[i + w]) { skel[i] = 1; dist[i] = fc.outlineRadius; }
  }

  // --- 4. 色の境目 -----------------------------------------------------------
  // 主線のある絵では、塗りの境目（影など）は控えめにする
  const skelLen = widths.length;
  const lined = skelLen > (w + h) * cc.linedMinSkelRatio;
  const high = lined ? cc.highLined : cc.high;
  const low = high * cc.lowFactor;
  const ce = colorEdges(lab, w, h, cc.sigma, high, low, cc.chromaWeight);
  const gap = Math.max(1.5, cc.inkGapPer1000 * u);
  let colorPx = 0;
  for (let i = 0; i < n; i++) {
    if (!ce.mask[i] || toInk[i] <= gap || ink[i]) ce.mask[i] = 0;
  }
  suppressDoubleEdges(ce.mask, ce.contrast, ce.nx, ce.ny, w, h, Math.max(2, cc.doubleGapPer1000 * u));
  removeSmallComponents(ce.mask, w, h, Math.max(4, Math.round(cc.minAreaPer1000 * u)));
  const ref = high * cc.strongFactor;
  for (let i = 0; i < n; i++) {
    if (!ce.mask[i] || skel[i]) continue;
    skel[i] = 1; colorPx++;
    const t = Math.min(1, ce.contrast[i] / ref);
    dist[i] = cc.minRadius + (cc.maxRadius - cc.minRadius) * t;
  }

  // 線どうしをつなげた状態で、もう一度細線化
  thin(skel, w, h);
  // 細線化で 1px ずれた点の太さを近傍から補う
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (!skel[i] || dist[i] > 0) continue;
    let best = 0;
    for (let dy = -w; dy <= w; dy += w) for (let dx = -1; dx <= 1; dx++) best = Math.max(best, dist[i + dy + dx]);
    dist[i] = best || cc.minRadius;
  }

  // --- 5. ベタ塗りをハッチングに ---------------------------------------------
  const fills = nCenters ? hatchRegions(region, w, h, penWidth, fc, fc.solidSpacing, fc.hatchSpacing) : [];
  if (fc.toneSpacing > 0) for (const p of hatchRegions(tone, w, h, penWidth, fc, fc.toneSpacing, fc.toneSpacing)) fills.push(p);

  widths.sort((a, b) => a - b);
  // 主線のある絵では主線の太さを筆圧の基準に（色の境目の線は細めになる）
  const refWidth = lined && widths.length > 50 ? Math.max(1, widths[widths.length >> 1] * 2 - 0.5) : 0;
  return {
    skel, dist, fills, refWidth,
    info: {
      lined: lined ? 1 : 0, inkSkel: skelLen, colorPx, fillLines: fills.length,
      darkRatio: +(darkCount / n).toFixed(3), darkThr: +darkThr.toFixed(2), refWidth: +refWidth.toFixed(2), rFill: +rFill.toFixed(2),
    },
  };
}

/**
 * ベタ候補の塊ごとに、すぐ外側（インク以外の画素）との明るさの差を測り、
 * 外側の暗い方から quantile の位置の明るさとの差が minContrast 未満の塊（値1）と、
 * 平均の明るさが maxL を超える塊（値2）、最も太い所でも minPeakR に届かない塊（値3）を返す（無ければ null）
 */
function rejectLowContrastFills(
  region: Uint8Array, ink: Uint8Array, L: Float32Array, w: number, h: number, ringW: number,
  minContrast: number, quantile: number, maxL: number, inkR: Float32Array, minPeakR: number,
): Uint8Array | null {
  const n = w * h;
  const { lab, area } = label(region, w, h);
  const nc = area.length - 1;
  if (!nc) return null;
  // 塊の中の平均の明るさと、外側の明るさの分布（64段階）
  const inSum = new Float64Array(nc + 1), ringCnt = new Float64Array(nc + 1);
  const BINS = 64;
  const ringHist = new Uint32Array((nc + 1) * BINS);
  // 外側へ ringW 画素ぶん、インク以外の画素をたどる（多始点の幅優先探索）
  const owner = new Int32Array(n), depth = new Uint8Array(n);
  const queue = new Int32Array(n);
  let qh = 0, qt = 0;
  const peak = new Float32Array(nc + 1);
  for (let i = 0; i < n; i++) if (lab[i]) {
    owner[i] = lab[i]; inSum[lab[i]] += L[i]; queue[qt++] = i;
    if (inkR[i] > peak[lab[i]]) peak[lab[i]] = inkR[i];
  }
  while (qh < qt) {
    const p = queue[qh++];
    if (depth[p] >= ringW) continue;
    const x = p % w, y = (p / w) | 0;
    for (let k = 0; k < 4; k++) {
      const xx = x + (k === 0 ? 1 : k === 1 ? -1 : 0), yy = y + (k === 2 ? 1 : k === 3 ? -1 : 0);
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const q = yy * w + xx;
      if (owner[q] || ink[q]) continue;
      owner[q] = owner[p]; depth[q] = depth[p] + 1;
      ringHist[owner[q] * BINS + Math.min(BINS - 1, Math.max(0, (L[q] * BINS) | 0))]++; ringCnt[owner[q]]++;
      queue[qt++] = q;
    }
  }
  const bad = new Uint8Array(nc + 1);
  let any = false;
  for (let c = 1; c <= nc; c++) {
    // 色の付いた細い形（口・リボンなど）が太く見えているだけ：黒ベタにはしない
    if (inSum[c] / area[c] > maxL) { bad[c] = 2; any = true; continue; }
    // 2本の線が寄り添って合流しているだけ（ベタの芯ほど太くない）：線のまま描く
    if (peak[c] < minPeakR) { bad[c] = 3; any = true; continue; }
    if (!ringCnt[c]) continue; // 周りが全部インク：判断できないので残す
    // 外側の暗い方から quantile の明るさと比べる（片側だけ肌に接している黒髪の陰などを見逃さない）
    let acc = 0, b = 0;
    const target = ringCnt[c] * quantile;
    for (; b < BINS - 1; b++) { acc += ringHist[c * BINS + b]; if (acc >= target) break; }
    const contrast = (b + 0.5) / BINS - inSum[c] / area[c];
    if (contrast < minContrast) { bad[c] = 1; any = true; }
  }
  if (!any) return null;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (lab[i] && bad[lab[i]]) out[i] = bad[lab[i]];
  return out;
}

/** ベタ塗り領域を斜線で埋める。小さい塊（瞳など）は隙間なく、大きい面は粗めのハッチングに */
function hatchRegions(
  region: Uint8Array, w: number, h: number, penWidth: number, fc: Config['illustration']['fill'],
  solidSpacing: number, hatchSpacing: number,
): Poly[] {
  const { lab, area } = label(region, w, h);
  const nc = area.length - 1;
  const minX = new Int32Array(nc + 1).fill(w), minY = new Int32Array(nc + 1).fill(h);
  const maxX = new Int32Array(nc + 1).fill(-1), maxY = new Int32Array(nc + 1).fill(-1);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = lab[y * w + x]; if (!c) continue;
    if (x < minX[c]) minX[c] = x; if (x > maxX[c]) maxX[c] = x;
    if (y < minY[c]) minY[c] = y; if (y > maxY[c]) maxY[c] = y;
  }
  const ang = (fc.angleDeg * Math.PI) / 180;
  const dx = Math.cos(ang), dy = Math.sin(ang); // 線の向き
  const nx = -dy, ny = dx;                      // 線と直交する向き
  const lw = penWidth * fc.widthRatio;
  const solidArea = fc.solidMaxAreaPer1000 * (Math.max(w, h) / 1000) ** 2;
  const out: Poly[] = [];
  const inside = (x: number, y: number, c: number) => {
    const xi = Math.round(x), yi = Math.round(y);
    return xi >= 0 && yi >= 0 && xi < w && yi < h && lab[yi * w + xi] === c;
  };
  for (let c = 1; c <= nc; c++) {
    if (area[c] < 3) continue;
    const spacing = lw * (area[c] <= solidArea ? solidSpacing : hatchSpacing);
    // 領域の外接矩形の四隅を、法線方向と線方向に射影して範囲を求める
    const xs = [minX[c], maxX[c]], ys = [minY[c], maxY[c]];
    let n0 = Infinity, n1 = -Infinity, t0 = Infinity, t1 = -Infinity;
    for (const x of xs) for (const y of ys) {
      const pn = x * nx + y * ny, pt = x * dx + y * dy;
      n0 = Math.min(n0, pn); n1 = Math.max(n1, pn); t0 = Math.min(t0, pt); t1 = Math.max(t1, pt);
    }
    let flip = false;
    for (let off = n0 + spacing * 0.5; off <= n1; off += spacing) {
      const runs: [number, number][] = [];
      let runStart = NaN;
      const step = 0.5;
      for (let t = t0 - 1; t <= t1 + 1; t += step) {
        const x = off * nx + t * dx, y = off * ny + t * dy;
        const ins = inside(x, y, c);
        if (ins && isNaN(runStart)) runStart = t;
        else if (!ins && !isNaN(runStart)) { runs.push([runStart, t - step]); runStart = NaN; }
      }
      if (!isNaN(runStart)) runs.push([runStart, t1 + 1]);
      for (const [a0, b0] of runs) {
        // ペン先の丸みの分だけ内側に縮める
        const shrink = Math.min(lw * 0.45, (b0 - a0) * 0.5);
        const a = a0 + shrink, b = b0 - shrink;
        const len = Math.max(0.01, b - a);
        const segs = Math.max(1, Math.ceil(len / 3));
        const p: Poly = { x: [], y: [], w: [], fill: true };
        for (let k = 0; k <= segs; k++) {
          const t = a + (len * k) / segs;
          p.x.push(off * nx + t * dx); p.y.push(off * ny + t * dy); p.w.push(lw);
        }
        if (flip) { p.x.reverse(); p.y.reverse(); }
        out.push(p);
      }
      flip = !flip; // 往復するように描く
    }
  }
  return out;
}
