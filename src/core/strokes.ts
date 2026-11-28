import type { Config } from '../config';
import type { Drawing, Stroke } from './types';
import type { Poly } from './trace';
import { polyLength } from './trace';
import { noise1, rng } from './random';

/** Catmull-Rom で滑らかにし、ほぼ等間隔に再サンプリング */
function smoothResample(xs: number[], ys: number[], ws: number[], spacing: number) {
  const n = xs.length;
  const ox: number[] = [], oy: number[] = [], ow: number[] = [];
  if (n === 1) return { x: xs, y: ys, w: ws };
  const P = (i: number) => Math.max(0, Math.min(n - 1, i));
  let carry = 0;
  ox.push(xs[0]); oy.push(ys[0]); ow.push(ws[0]);
  for (let i = 0; i < n - 1; i++) {
    const i0 = P(i - 1), i1 = i, i2 = i + 1, i3 = P(i + 2);
    const segLen = Math.hypot(xs[i2] - xs[i1], ys[i2] - ys[i1]);
    const steps = Math.max(1, Math.ceil(segLen / (spacing * 0.25)));
    let px = xs[i1], py = ys[i1];
    for (let s = 1; s <= steps; s++) {
      const t = s / steps, t2 = t * t, t3 = t2 * t;
      const cr = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      const x = cr(xs[i0], xs[i1], xs[i2], xs[i3]);
      const y = cr(ys[i0], ys[i1], ys[i2], ys[i3]);
      carry += Math.hypot(x - px, y - py);
      px = x; py = y;
      if (carry >= spacing || (i === n - 2 && s === steps)) {
        ox.push(x); oy.push(y); ow.push(ws[i1] + (ws[i2] - ws[i1]) * t);
        carry = 0;
      }
    }
  }
  return { x: ox, y: oy, w: ow };
}

function movingAverage(a: number[], r: number): number[] {
  const out = new Array(a.length);
  for (let i = 0; i < a.length; i++) {
    let s = 0, c = 0;
    for (let j = Math.max(0, i - r); j <= Math.min(a.length - 1, i + r); j++) { s += a[j]; c++; }
    out[i] = s / c;
  }
  return out;
}

/** ポリライン群（解析解像度）→ 手描き風のストロークを作り、描く順番に並べる */
export interface BuildOptions {
  /** 筆圧の基準にする元の線幅（解析px）。省略時は全ストロークの中央値 */
  refWidth?: number;
  /** ベタ塗りの線（主線を描き終えてから最後に塗る） */
  fills?: Poly[];
  /** ベタ塗りの線の揺れ（通常の揺れに対する倍率） */
  fillWobble?: number;
}

export function buildDrawing(
  polys: Poly[], scale: number, width: number, height: number, seed: number, cfg: Config, opts: BuildOptions = {},
): Drawing {
  const unit = Math.max(width, height) / 1000; // 出力長辺1000pxあたりの単位
  const pen = cfg.pen;
  const baseW = pen.baseWidthPer1000 * unit;
  const rand = rng(seed);

  // 筆圧の基準：元の線幅の中央値
  const allW: number[] = [];
  for (const p of polys) for (const w of p.w) allW.push(w);
  allW.sort((a, b) => a - b);
  const medW = opts.refWidth ?? (allW.length ? allW[allW.length >> 1] : 2);

  const strokes: Stroke[] = [];
  const minLen = cfg.trace.minStrokeLength;
  for (const p of polys) {
    if (p.x.length < 2 || polyLength(p) < minLen) continue;
    const xs = p.x.map((v) => (v + 0.5) * scale);
    const ys = p.y.map((v) => (v + 0.5) * scale);
    const ws = movingAverage(p.w, 2);
    const r = smoothResample(xs, ys, ws, Math.max(1, 1.2 * unit));
    const n = r.x.length;
    if (n < 2) continue;

    // 弧長
    const s = new Float32Array(n);
    for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(r.x[i] - r.x[i - 1], r.y[i] - r.y[i - 1]);
    const L = s[n - 1];
    if (L < 1) continue;

    const sseed = (rand() * 1e9) | 0;
    const amp = pen.wobbleAmpPer1000 * unit;
    const wl = pen.wobbleWavelengthPer1000 * unit;
    const blobLen = pen.startBlobLengthPer1000 * unit;
    const pts = new Float32Array(n * 2);
    const w = new Float32Array(n);
    const inkDensity = rand();
    for (let i = 0; i < n; i++) {
      // 低周波の揺れ（線全体がゆっくりうねる）
      const u = s[i] / wl;
      pts[i * 2] = r.x[i] + noise1(u, sseed) * amp;
      pts[i * 2 + 1] = r.y[i] + noise1(u, sseed + 7) * amp;

      // 筆圧：元の線の太さを反映
      const rel = r.w[i] / medW;
      let ww = baseW * (1 - pen.pressureInfluence + pen.pressureInfluence * rel);
      ww = Math.min(baseW * pen.maxWidthRatio, Math.max(baseW * pen.minWidthRatio, ww));
      // ムラ
      ww *= 1 + noise1(s[i] / (wl * 0.6), sseed + 13) * pen.widthNoise;
      // 書き始めのインクだまり
      if (s[i] < blobLen) {
        const t = s[i] / blobLen;
        ww *= 1 + (pen.startBlob - 1) * (1 - t) * (1 - t);
      }
      // 書き終わりの抜け
      const tailStart = L * (1 - pen.endTaper);
      if (s[i] > tailStart && L > 6 * unit) {
        const t = (s[i] - tailStart) / (L - tailStart);
        ww *= 1 - (1 - pen.endTaperMin) * t * t;
      }
      // 長く速い線の中ほどはやや細く（速く引いた感じ）
      if (L > 80 * unit) {
        const mid = Math.sin(Math.PI * (s[i] / L));
        ww *= 1 - 0.12 * mid;
      }
      w[i] = Math.max(0.35 * unit, ww);
    }
    const c0 = pen.inkColorDark, c1 = pen.inkColorLight;
    const color: [number, number, number] = [
      Math.round(c0[0] + (c1[0] - c0[0]) * inkDensity),
      Math.round(c0[1] + (c1[1] - c0[1]) * inkDensity),
      Math.round(c0[2] + (c1[2] - c0[2]) * inkDensity),
    ];
    strokes.push({ pts, w, color, length: L });
  }

  const ordered = orderStrokes(strokes, width, height);

  // ベタ塗り：太さは一定、揺れは小さく、インクだまりや抜けは付けない（塗りムラを防ぐ）
  const fillStrokes: Stroke[] = [];
  const famp = pen.wobbleAmpPer1000 * unit * (opts.fillWobble ?? 0.35);
  const fwl = pen.wobbleWavelengthPer1000 * unit;
  for (const p of opts.fills ?? []) {
    const n = p.x.length;
    if (n < 2) continue;
    const sseed = (rand() * 1e9) | 0;
    const pts = new Float32Array(n * 2);
    const w = new Float32Array(n);
    let L = 0;
    for (let i = 0; i < n; i++) {
      if (i > 0) L += Math.hypot(p.x[i] - p.x[i - 1], p.y[i] - p.y[i - 1]) * scale;
      const u = L / fwl;
      pts[i * 2] = (p.x[i] + 0.5) * scale + noise1(u, sseed) * famp;
      pts[i * 2 + 1] = (p.y[i] + 0.5) * scale + noise1(u, sseed + 7) * famp;
      w[i] = Math.max(0.5 * unit, p.w[i] * scale * (1 + noise1(L / (fwl * 0.6), sseed + 13) * 0.06));
    }
    if (L < 0.05) pts[(n - 1) * 2] += 0.3 * unit; // 点だけの短い線も描かれるように
    fillStrokes.push({ pts, w, color: pen.inkColorDark, length: Math.max(L, 0.3 * unit), fill: true });
  }
  const last = ordered[ordered.length - 1];
  const start = last ? { x: last.pts[last.pts.length - 2], y: last.pts[last.pts.length - 1] } : undefined;
  const orderedFills = orderStrokes(fillStrokes, width, height, start, true);

  return { width, height, strokes: ordered.concat(orderedFills), seed };
}

function reverseStroke(s: Stroke): Stroke {
  // 書き始め/終わりの太さ表現を保つため、点列のみ反転し太さのプロファイルはそのまま
  const n = s.w.length;
  const pts = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { pts[i * 2] = s.pts[(n - 1 - i) * 2]; pts[i * 2 + 1] = s.pts[(n - 1 - i) * 2 + 1]; }
  return { ...s, pts };
}

/** 人が描く順番：長い輪郭 → 中くらい → 細部。各段階はペン移動が短くなる順 */
export function orderStrokes(
  strokes: Stroke[], width: number, height: number,
  start?: { x: number; y: number }, singleTier = false,
): Stroke[] {
  const diag = Math.hypot(width, height);
  const tiers: Stroke[][] = singleTier ? [strokes.slice()] : [[], [], []];
  if (!singleTier) for (const s of strokes) {
    if (s.length >= diag * 0.06) tiers[0].push(s);
    else if (s.length >= diag * 0.02) tiers[1].push(s);
    else tiers[2].push(s);
  }
  const out: Stroke[] = [];
  // 主役付近（中央やや上）から描き始める
  let px = start?.x ?? width * 0.5, py = start?.y ?? height * 0.35;
  for (const tier of tiers) {
    const used = new Uint8Array(tier.length);
    // 空間グリッドで近傍探索を高速化
    const cell = Math.max(16, diag / 40);
    const gw = Math.ceil(width / cell) + 1, gh = Math.ceil(height / cell) + 1;
    const grid: number[][] = Array.from({ length: gw * gh }, () => []);
    const gi = (x: number, y: number) =>
      Math.min(gh - 1, Math.max(0, Math.floor(y / cell))) * gw + Math.min(gw - 1, Math.max(0, Math.floor(x / cell)));
    tier.forEach((s, i) => {
      const n = s.w.length;
      grid[gi(s.pts[0], s.pts[1])].push(i);
      grid[gi(s.pts[(n - 1) * 2], s.pts[(n - 1) * 2 + 1])].push(i);
    });
    for (let count = 0; count < tier.length; count++) {
      let best = -1, bestRev = false, bestD = Infinity;
      const cx = Math.floor(px / cell), cy = Math.floor(py / cell);
      let foundRing = -1;
      for (let r = 0; r < Math.max(gw, gh); r++) {
        // 見つかったリングの次のリングまで調べたら終了（より近い候補の取りこぼし防止）
        if (foundRing >= 0 && r > foundRing + 1) break;
        for (let gy = cy - r; gy <= cy + r; gy++) for (let gx = cx - r; gx <= cx + r; gx++) {
          if (Math.max(Math.abs(gx - cx), Math.abs(gy - cy)) !== r) continue;
          if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) continue;
          for (const i of grid[gy * gw + gx]) {
            if (used[i]) continue;
            const s = tier[i], n = s.w.length;
            // 上から下へ向かう方がわずかに好ましい
            const d0 = Math.hypot(s.pts[0] - px, s.pts[1] - py) + Math.max(0, py - s.pts[1]) * 0.15;
            const d1 = Math.hypot(s.pts[(n - 1) * 2] - px, s.pts[(n - 1) * 2 + 1] - py) + Math.max(0, py - s.pts[(n - 1) * 2 + 1]) * 0.15;
            if (d0 < bestD) { bestD = d0; best = i; bestRev = false; }
            if (d1 < bestD) { bestD = d1; best = i; bestRev = true; }
          }
        }
        if (best >= 0 && foundRing < 0) foundRing = r;
      }
      if (best < 0) {
        // フォールバック（全探索）
        for (let i = 0; i < tier.length; i++) {
          if (used[i]) continue;
          const s = tier[i], n = s.w.length;
          const d0 = Math.hypot(s.pts[0] - px, s.pts[1] - py);
          const d1 = Math.hypot(s.pts[(n - 1) * 2] - px, s.pts[(n - 1) * 2 + 1] - py);
          if (d0 < bestD) { bestD = d0; best = i; bestRev = false; }
          if (d1 < bestD) { bestD = d1; best = i; bestRev = true; }
        }
      }
      used[best] = 1;
      const s = bestRev ? reverseStroke(tier[best]) : tier[best];
      out.push(s);
      const n = s.w.length;
      px = s.pts[(n - 1) * 2]; py = s.pts[(n - 1) * 2 + 1];
    }
  }
  return out;
}
