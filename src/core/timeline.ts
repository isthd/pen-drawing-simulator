import type { Config } from '../config';
import type { Drawing } from './types';
import { rng } from './random';

export interface Timeline {
  /** 各ストロークの描き始め・描き終わり（秒） */
  start: Float32Array;
  end: Float32Array;
  /** 各ストロークの、点ごとの累積「描く手間」（0〜1に正規化） */
  cum: Float32Array[];
  total: number;
}

export interface PenState {
  /** 完全に描き終わったストロークの数 */
  done: number;
  /** 描画中のストローク（無ければ -1）と、その中の小数点インデックス */
  current: number;
  frac: number;
  x: number;
  y: number;
  /** 0=紙に接している, 1=最も浮いている */
  lift: number;
  /** 全部描き終わった */
  finished: boolean;
}

/** 書き始めと終わりで減速するイージング（端の速度は0にしない） */
function ease(t: number): number {
  const s = t * t * (3 - 2 * t);
  return 0.35 * t + 0.65 * s;
}

export function buildTimeline(d: Drawing, cfg: Config['animation'], speed = 1): Timeline {
  const unit = Math.max(d.width, d.height) / 1000;
  const v = cfg.nominalSpeedPer1000 * unit;
  const rand = rng(d.seed ^ 0x9e3779b9);
  const n = d.strokes.length;
  const start = new Float32Array(n), end = new Float32Array(n);
  const cum: Float32Array[] = [];
  const draw: number[] = [], gap: number[] = [];
  let natural = 0;
  let px = d.width * 0.5, py = d.height * 0.35;
  for (let i = 0; i < n; i++) {
    const s = d.strokes[i];
    const m = s.w.length;
    const c = new Float32Array(m);
    let prevAng = NaN;
    for (let j = 1; j < m; j++) {
      const dx = s.pts[j * 2] - s.pts[(j - 1) * 2], dy = s.pts[j * 2 + 1] - s.pts[(j - 1) * 2 + 1];
      const len = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);
      let turn = 0;
      if (!isNaN(prevAng)) {
        turn = Math.abs(ang - prevAng);
        if (turn > Math.PI) turn = 2 * Math.PI - turn;
      }
      prevAng = ang;
      // 曲がり角では手間（時間）を増やす＝減速
      c[j] = c[j - 1] + len + cfg.curveSlowdown * turn * 2 * unit;
    }
    const totalCost = c[m - 1] || 1;
    for (let j = 0; j < m; j++) c[j] /= totalCost;
    cum.push(c);
    const dt = totalCost / (v * (s.fill ? cfg.fillSpeed : 1)) + (s.fill ? 0.015 : 0.05);
    const travel = Math.hypot(s.pts[0] - px, s.pts[1] - py);
    let g = (cfg.penLiftMinMs + rand() * (cfg.penLiftMaxMs - cfg.penLiftMinMs)) / 1000;
    // すぐ近くの線へ移るときは間を短く、塗りの往復はほとんど止まらない
    const near = Math.min(1, travel / (Math.hypot(d.width, d.height) * cfg.nearTravelRatio));
    g *= (s.fill ? cfg.fillLiftScale : 1) * (0.45 + 0.55 * near);
    g += Math.min(0.15, travel / (v * 6));
    draw.push(dt); gap.push(i === 0 ? 0.15 : g);
    natural += dt + gap[i];
    px = s.pts[(m - 1) * 2]; py = s.pts[(m - 1) * 2 + 1];
  }
  const target = Math.min(cfg.maxDurationSec, Math.max(cfg.minDurationSec, natural));
  const f = natural > 0 ? target / natural / speed : 1;
  let t = 0;
  for (let i = 0; i < n; i++) {
    t += gap[i] * f;
    start[i] = t;
    t += draw[i] * f;
    end[i] = t;
  }
  return { start, end, cum, total: t };
}

/** 時刻 t でのペンの状態 */
export function penAt(d: Drawing, tl: Timeline, t: number): PenState {
  const n = d.strokes.length;
  if (n === 0 || t >= tl.total) {
    return { done: n, current: -1, frac: 0, x: 0, y: 0, lift: 1, finished: true };
  }
  // t 以前に始まった最後のストローク
  let lo = 0, hi = n - 1, k = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (tl.start[mid] <= t) { k = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (k >= 0 && t < tl.end[k]) {
    const s = d.strokes[k];
    const tau = (t - tl.start[k]) / (tl.end[k] - tl.start[k]);
    const e = ease(tau);
    const c = tl.cum[k];
    let a = 0, b = c.length - 1;
    while (a < b) { const mid = (a + b) >> 1; if (c[mid] < e) a = mid + 1; else b = mid; }
    let frac = a;
    if (a > 0) {
      const span = c[a] - c[a - 1];
      frac = a - 1 + (span > 0 ? (e - c[a - 1]) / span : 1);
    }
    const j = Math.floor(frac), r = frac - j;
    const j2 = Math.min(j + 1, s.w.length - 1);
    const x = s.pts[j * 2] + (s.pts[j2 * 2] - s.pts[j * 2]) * r;
    const y = s.pts[j * 2 + 1] + (s.pts[j2 * 2 + 1] - s.pts[j * 2 + 1]) * r;
    return { done: k, current: k, frac, x, y, lift: 0, finished: false };
  }
  // ペンを持ち上げて次の線へ移動中
  const next = k + 1;
  const s1 = next < n ? d.strokes[next] : null;
  const from = k >= 0 ? d.strokes[k] : null;
  const fx = from ? from.pts[(from.w.length - 1) * 2] : d.width * 0.62;
  const fy = from ? from.pts[(from.w.length - 1) * 2 + 1] : d.height * 0.55;
  const tx = s1 ? s1.pts[0] : fx, ty = s1 ? s1.pts[1] : fy;
  const t0 = k >= 0 ? tl.end[k] : 0, t1 = next < n ? tl.start[next] : t0 + 1;
  const u = Math.min(1, Math.max(0, (t - t0) / Math.max(1e-6, t1 - t0)));
  const e = u * u * (3 - 2 * u);
  return {
    done: k + 1, current: -1, frac: 0,
    x: fx + (tx - fx) * e, y: fy + (ty - fy) * e,
    lift: k >= 0 ? Math.sin(Math.PI * u) : 1 - e,
    finished: false,
  };
}
