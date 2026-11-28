import { CONFIG } from '../config';
import type { Drawing, Stroke } from './types';
import { buildTimeline, penAt, type Timeline } from './timeline';
import { hash2, valueNoise2 } from './random';

export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function ctx2d(c: AnyCanvas): Ctx2D {
  return c.getContext('2d') as Ctx2D;
}

/** 設計空間 → 指定サイズ に合わせた出力サイズ */
export function fitSize(d: Drawing, longSide: number, even = false): { w: number; h: number } {
  const s = Math.min(1, longSide / Math.max(d.width, d.height));
  let w = Math.max(2, Math.round(d.width * s)), h = Math.max(2, Math.round(d.height * s));
  if (even) { w -= w % 2; h -= h % 2; }
  return { w, h };
}

/** 紙の背景（クリーム色＋粒状ノイズ＋うっすらした繊維ムラ） */
export function drawPaper(c: AnyCanvas, d: Drawing, opts: { grain?: boolean } = {}): void {
  const ctx = ctx2d(c);
  const W = c.width, H = c.height;
  const [r, g, b] = CONFIG.paper.color;
  const img = ctx.createImageData(W, H);
  const data = img.data;
  const sc = d.width / W; // 出力px → 設計px
  const grain = opts.grain === false ? 0 : CONFIG.paper.grain;
  const fiber = CONFIG.paper.fiber;
  const seed = d.seed | 0;
  let i = 0;
  for (let y = 0; y < H; y++) {
    const dy = y * sc;
    for (let x = 0; x < W; x++, i += 4) {
      const dx = x * sc;
      const f = (valueNoise2(dx / 90, dy / 90, seed) - 0.5) * fiber * 1.4 +
        (valueNoise2(dx / 14, dy / 3.5, seed + 3) - 0.5) * fiber * 0.6;
      const n = grain ? (hash2(x, y, seed + 11) - 0.5) * grain : 0;
      const v = f + n;
      data[i] = r + v; data[i + 1] = g + v; data[i + 2] = b + v * 1.1; data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** ストロークの区間 [from, to) を描く（to は点インデックス、区間 j は点 j → j+1） */
export function drawSegments(ctx: Ctx2D, s: Stroke, from: number, to: number, scale: number): void {
  if (to <= from) return;
  ctx.strokeStyle = `rgb(${s.color[0]},${s.color[1]},${s.color[2]})`;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const p = s.pts, w = s.w;
  for (let j = from; j < to; j++) {
    ctx.lineWidth = Math.max(0.5, ((w[j] + w[j + 1]) * 0.5) * scale);
    ctx.beginPath();
    ctx.moveTo(p[j * 2] * scale, p[j * 2 + 1] * scale);
    ctx.lineTo(p[j * 2 + 2] * scale, p[j * 2 + 3] * scale);
    ctx.stroke();
  }
}

/** インク層（透明背景）に全ストロークを描く */
export function drawAllInk(c: AnyCanvas, d: Drawing): void {
  const ctx = ctx2d(c);
  const scale = c.width / d.width;
  for (const s of d.strokes) drawSegments(ctx, s, 0, s.w.length - 1, scale);
}

/** 紙＋インク（乗算）を合成 */
export function composite(dst: AnyCanvas, paper: AnyCanvas, ink: AnyCanvas, overlay?: AnyCanvas | null): void {
  const ctx = ctx2d(dst);
  ctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(paper as CanvasImageSource, 0, 0, dst.width, dst.height);
  ctx.globalCompositeOperation = 'multiply';
  ctx.drawImage(ink as CanvasImageSource, 0, 0, dst.width, dst.height);
  ctx.globalCompositeOperation = 'source-over';
  if (overlay) ctx.drawImage(overlay as CanvasImageSource, 0, 0, dst.width, dst.height);
}

/** ペン（ファインライナー）のイラスト。tip が線の先端 */
export function drawPen(ctx: Ctx2D, x: number, y: number, lift: number, size: number): void {
  const ang = -0.95; // ペンの軸の向き（右上へ）
  const L = size, Wd = size * 0.11;
  const up = lift * size * 0.07;
  // 影：浮くほど離れて薄くなる
  ctx.save();
  ctx.translate(x + size * 0.04 + up * 1.4, y + size * 0.05 + up * 1.2);
  ctx.rotate(ang + 0.12);
  ctx.fillStyle = `rgba(40,30,20,${0.16 - lift * 0.09})`;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(L * 0.18, -Wd * 0.5);
  ctx.lineTo(L, -Wd * 0.55);
  ctx.lineTo(L, Wd * 0.55);
  ctx.lineTo(L * 0.18, Wd * 0.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.translate(x, y - up);
  ctx.rotate(ang);
  // 先端の金属パーツ
  const g1 = ctx.createLinearGradient(0, -Wd * 0.4, 0, Wd * 0.4);
  g1.addColorStop(0, '#d8d8d8'); g1.addColorStop(0.45, '#9a9a9a'); g1.addColorStop(1, '#555');
  ctx.fillStyle = g1;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(L * 0.06, -Wd * 0.12);
  ctx.lineTo(L * 0.16, -Wd * 0.36);
  ctx.lineTo(L * 0.16, Wd * 0.36);
  ctx.lineTo(L * 0.06, Wd * 0.12);
  ctx.closePath();
  ctx.fill();
  // 軸
  const g2 = ctx.createLinearGradient(0, -Wd * 0.5, 0, Wd * 0.5);
  g2.addColorStop(0, '#5a5f6b'); g2.addColorStop(0.35, '#2b2f38'); g2.addColorStop(1, '#14161b');
  ctx.fillStyle = g2;
  ctx.beginPath();
  ctx.moveTo(L * 0.16, -Wd * 0.42);
  ctx.lineTo(L * 0.26, -Wd * 0.5);
  ctx.lineTo(L, -Wd * 0.5);
  ctx.arc(L, 0, Wd * 0.5, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(L * 0.26, Wd * 0.5);
  ctx.lineTo(L * 0.16, Wd * 0.42);
  ctx.closePath();
  ctx.fill();
  // つや
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fillRect(L * 0.3, -Wd * 0.32, L * 0.62, Wd * 0.12);
  // キャップのリング
  ctx.fillStyle = '#8a7a5a';
  ctx.fillRect(L * 0.6, -Wd * 0.5, L * 0.025, Wd);
  // 最先端（ペン先）
  ctx.fillStyle = '#111';
  ctx.beginPath();
  ctx.arc(0, 0, Math.max(0.8, Wd * 0.06), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * 描画アニメーター。
 * 描き終わった区間はインク層に確定させ、毎フレーム描き直すのは描画中の区間・インクのつや・ペン先だけ。
 * 画面表示と動画書き出しの両方で同じものを使う。
 */
export class Animator {
  readonly tl: Timeline;
  private doneStroke = 0;   // 確定済みのストローク数
  private doneSeg = 0;      // 描画中ストロークの確定済み区間数
  private scale: number;
  private lastT = -1;

  constructor(
    readonly d: Drawing,
    readonly ink: AnyCanvas,
    readonly overlay: AnyCanvas,
    speed = 1,
  ) {
    this.tl = buildTimeline(d, CONFIG.animation, speed);
    this.scale = ink.width / d.width;
  }

  get duration(): number { return this.tl.total; }

  reset(): void {
    ctx2d(this.ink).clearRect(0, 0, this.ink.width, this.ink.height);
    ctx2d(this.overlay).clearRect(0, 0, this.overlay.width, this.overlay.height);
    this.doneStroke = 0; this.doneSeg = 0; this.lastT = -1;
  }

  /** 時刻 t の状態まで進める（戻る場合は最初から） */
  render(t: number, showPen = true): boolean {
    if (t < this.lastT) this.reset();
    this.lastT = t;
    const d = this.d, ictx = ctx2d(this.ink), octx = ctx2d(this.overlay);
    const st = penAt(d, this.tl, t);
    const sc = this.scale;
    // 完了したストロークを確定
    while (this.doneStroke < st.done) {
      const s = d.strokes[this.doneStroke];
      drawSegments(ictx, s, this.doneSeg, s.w.length - 1, sc);
      this.doneStroke++; this.doneSeg = 0;
    }
    octx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    if (st.finished) return true;
    const unit = Math.max(this.overlay.width, this.overlay.height);
    if (st.current >= 0) {
      const s = d.strokes[st.current];
      const whole = Math.floor(st.frac);
      if (whole > this.doneSeg) { drawSegments(ictx, s, this.doneSeg, whole, sc); this.doneSeg = whole; }
      // 描きかけの区間（オーバーレイに描くので完成画像に影響しない）
      const j = whole, r = st.frac - whole;
      if (j < s.w.length - 1 && r > 0.01) {
        octx.strokeStyle = `rgb(${s.color[0]},${s.color[1]},${s.color[2]})`;
        octx.lineCap = 'round';
        octx.lineWidth = Math.max(0.5, s.w[j] * sc);
        octx.beginPath();
        octx.moveTo(s.pts[j * 2] * sc, s.pts[j * 2 + 1] * sc);
        octx.lineTo(st.x * sc, st.y * sc);
        octx.stroke();
      }
    }
    this.drawWetInk(octx, t, st.current, st.frac);
    if (showPen) drawPen(octx, st.x * sc, st.y * sc, st.lift, Math.max(28, unit * 0.2));
    return false;
  }

  /** 描いた直後の線をわずかに濃く・つやっぽく見せる */
  private drawWetInk(ctx: Ctx2D, t: number, current: number, frac: number): void {
    const wet = CONFIG.animation.wetInkSec;
    const sc = this.scale;
    let i = current >= 0 ? current : this.doneStroke - 1;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (; i >= 0; i--) {
      const isCur = i === current;
      const age = isCur ? 0 : t - this.tl.end[i];
      if (age > wet) break;
      const s = this.d.strokes[i];
      const last = isCur ? Math.floor(frac) : s.w.length - 1;
      if (last < 1) continue;
      const a = 1 - age / wet;
      ctx.strokeStyle = `rgba(0,0,8,${0.35 * a})`;
      ctx.lineWidth = Math.max(0.4, s.w[last >> 1] * sc * 0.75);
      ctx.beginPath();
      ctx.moveTo(s.pts[0] * sc, s.pts[1] * sc);
      for (let j = 1; j <= last; j++) ctx.lineTo(s.pts[j * 2] * sc, s.pts[j * 2 + 1] * sc);
      ctx.stroke();
      // つやのハイライト
      ctx.strokeStyle = `rgba(255,255,255,${0.12 * a})`;
      ctx.lineWidth = Math.max(0.3, s.w[last >> 1] * sc * 0.22);
      ctx.stroke();
    }
  }

  /** すぐ完成させる */
  finish(): void { this.render(this.tl.total + 1, false); }
}
