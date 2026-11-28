import type { Config } from '../config';

/** 解析解像度上のポリライン（x,y,幅 の配列） */
export interface Poly { x: number[]; y: number[]; w: number[]; /** ベタ塗りの線（幅は設計空間ではなく解析px固定） */ fill?: boolean }

const DX = [1, 0, -1, 0, 1, -1, -1, 1];
const DY = [0, 1, 0, -1, 1, 1, -1, -1];

/** 細線をたどってポリラインに分解する。分岐では直進に近い方向を優先 */
export function traceSkeleton(skel: Uint8Array, dist: Float32Array, w: number, h: number): Poly[] {
  const n = w * h;
  const owner = new Int32Array(n).fill(-1); // どのストロークが使ったか
  const off = DX.map((dx, i) => DY[i] * w + dx);
  const degree = (p: number) => {
    let c = 0;
    for (let k = 0; k < 8; k++) if (skel[p + off[k]]) c++;
    return c;
  };
  const polys: Poly[] = [];

  const walk = (start: number, id: number, initDir: [number, number] | null): number[] => {
    const path: number[] = [];
    let p = start;
    let dir = initDir;
    const hist: number[] = [start];
    for (;;) {
      let best = -1, bestScore = -Infinity;
      for (let k = 0; k < 8; k++) {
        const q = p + off[k];
        if (!skel[q] || owner[q] !== -1) continue;
        const len = k < 4 ? 1 : Math.SQRT2;
        let score = k < 4 ? 0.08 : 0;
        if (dir) score += (DX[k] * dir[0] + DY[k] * dir[1]) / len;
        if (score > bestScore) { bestScore = score; best = q; }
      }
      if (best < 0) break;
      // 急な折り返し（120度以上）では止める＝別のストロークにする
      if (dir && bestScore < -0.45) break;
      owner[best] = id;
      path.push(best);
      hist.push(best);
      p = best;
      const back = hist[Math.max(0, hist.length - 5)];
      const vx = (p % w) - (back % w), vy = ((p / w) | 0) - ((back / w) | 0);
      const vl = Math.hypot(vx, vy);
      if (vl > 0) dir = [vx / vl, vy / vl];
    }
    return path;
  };

  const attach = (p: number, id: number): number => {
    // 既に他のストロークが使った隣接点（分岐点）があればつなげて隙間をなくす
    for (let k = 0; k < 8; k++) {
      const q = p + off[k];
      if (skel[q] && owner[q] !== -1 && owner[q] !== id) return q;
    }
    return -1;
  };

  const traceFrom = (s: number) => {
    const id = polys.length;
    owner[s] = id;
    const fwd = walk(s, id, null);
    let bwd: number[] = [];
    if (fwd.length > 0) {
      const f = fwd[Math.min(fwd.length - 1, 3)];
      const vx = (s % w) - (f % w), vy = ((s / w) | 0) - ((f / w) | 0);
      const vl = Math.hypot(vx, vy) || 1;
      bwd = walk(s, id, [vx / vl, vy / vl]);
    }
    const seq = bwd.reverse().concat([s], fwd);
    const a = attach(seq[0], id);
    if (a >= 0) seq.unshift(a);
    const b = attach(seq[seq.length - 1], id);
    if (b >= 0 && b !== seq[0]) seq.push(b);
    const poly: Poly = { x: [], y: [], w: [] };
    for (const p of seq) {
      poly.x.push(p % w);
      poly.y.push((p / w) | 0);
      poly.w.push(Math.max(1, dist[p] * 2 - 0.5));
    }
    polys.push(poly);
  };

  // 端点から優先してたどる
  for (let p = w; p < n - w; p++) if (skel[p] && owner[p] === -1 && degree(p) === 1) traceFrom(p);
  // 残り（ループなど）
  for (let p = w; p < n - w; p++) if (skel[p] && owner[p] === -1) traceFrom(p);
  return polys;
}

export function polyLength(p: Poly): number {
  let L = 0;
  for (let i = 1; i < p.x.length; i++) L += Math.hypot(p.x[i] - p.x[i - 1], p.y[i] - p.y[i - 1]);
  return L;
}

/** Douglas-Peucker 間引き */
export function simplify(p: Poly, eps: number): Poly {
  const n = p.x.length;
  if (n < 3) return p;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = p.x[a], ay = p.y[a], bx = p.x[b], by = p.y[b];
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
    let md = -1, mi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = L > 0 ? Math.abs((p.x[i] - ax) * dy - (p.y[i] - ay) * dx) / L : Math.hypot(p.x[i] - ax, p.y[i] - ay);
      if (d > md) { md = d; mi = i; }
    }
    if (md > eps && mi > 0) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  const out: Poly = { x: [], y: [], w: [] };
  // 幅は区間の平均を使う
  let last = 0;
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue;
    let s = 0, c = 0;
    for (let j = Math.max(0, last); j <= i; j++) { s += p.w[j]; c++; }
    out.x.push(p.x[i]); out.y.push(p.y[i]); out.w.push(i === 0 ? p.w[0] : s / c);
    last = i;
  }
  return out;
}

function endDir(p: Poly, atEnd: boolean): [number, number] {
  const n = p.x.length;
  const k = Math.min(n - 1, 4);
  let vx: number, vy: number;
  if (atEnd) { vx = p.x[n - 1] - p.x[n - 1 - k]; vy = p.y[n - 1] - p.y[n - 1 - k]; }
  else { vx = p.x[0] - p.x[k]; vy = p.y[0] - p.y[k]; }
  const l = Math.hypot(vx, vy) || 1;
  return [vx / l, vy / l]; // 外向き
}

function reversePoly(p: Poly): void { p.x.reverse(); p.y.reverse(); p.w.reverse(); }

/** 端点が近く向きがそろっているストロークを連結 */
export function joinPolys(polys: Poly[], cfg: Config['trace']): Poly[] {
  const cosMax = Math.cos((cfg.joinMaxAngleDeg * Math.PI) / 180);
  const alive = polys.map(() => true);
  const R = cfg.joinDistance;
  for (let pass = 0; pass < 3; pass++) {
    const grid = new Map<string, { i: number; end: boolean }[]>();
    const key = (x: number, y: number) => `${Math.floor(x / R)},${Math.floor(y / R)}`;
    polys.forEach((p, i) => {
      if (!alive[i] || p.x.length < 2) return;
      for (const end of [false, true]) {
        const j = end ? p.x.length - 1 : 0;
        const k = key(p.x[j], p.y[j]);
        let arr = grid.get(k); if (!arr) grid.set(k, (arr = []));
        arr.push({ i, end });
      }
    });
    let merged = 0;
    for (let i = 0; i < polys.length; i++) {
      if (!alive[i]) continue;
      for (const sEnd of [true, false]) {
        const s = polys[i];
        if (s.x.length < 2) continue;
        const si = sEnd ? s.x.length - 1 : 0;
        const ex = s.x[si], ey = s.y[si];
        const out = endDir(s, sEnd);
        const cx = Math.floor(ex / R), cy = Math.floor(ey / R);
        let best: { i: number; end: boolean } | null = null, bestScore = -Infinity;
        for (let gy = cy - 1; gy <= cy + 1; gy++) for (let gx = cx - 1; gx <= cx + 1; gx++) {
          const arr = grid.get(`${gx},${gy}`); if (!arr) continue;
          for (const c of arr) {
            if (c.i === i || !alive[c.i]) continue;
            const t = polys[c.i];
            const ti = c.end ? t.x.length - 1 : 0;
            const tx = t.x[ti], ty = t.y[ti];
            const d = Math.hypot(tx - ex, ty - ey);
            if (d > R) continue;
            const tOut = endDir(t, c.end);
            const inward = [-tOut[0], -tOut[1]];
            const dot = out[0] * inward[0] + out[1] * inward[1];
            if (dot < cosMax) continue;
            const score = dot - d / R;
            if (score > bestScore) { bestScore = score; best = c; }
          }
        }
        if (!best) continue;
        const t = polys[best.i];
        // s の sEnd 側に t をつなげる
        if (!sEnd) reversePoly(s);
        if (best.end) reversePoly(t);
        s.x.push(...t.x); s.y.push(...t.y); s.w.push(...t.w);
        alive[best.i] = false;
        merged++;
        break;
      }
    }
    if (!merged) break;
  }
  return polys.filter((_, i) => alive[i]);
}
