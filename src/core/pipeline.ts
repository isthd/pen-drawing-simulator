import { CONFIG, type Config } from '../config';
import type { Drawing } from './types';
import { bilateral, canny, removeSmallComponents, thin, toGray } from './extract';
import { classifyImage, extractIllustration, type ImageKind } from './illust';
import { joinPolys, simplify, traceSkeleton } from './trace';
import { buildDrawing } from './strokes';

/** 指定した長辺サイズに縮小（拡大）した RGBA を返す関数 */
export type Sampler = (longSide: number) => { rgba: Uint8ClampedArray; w: number; h: number };

export interface ConvertResult {
  drawing: Drawing;
  /** 判定結果（イラスト判定が無効なら null） */
  kind: ImageKind | null;
  /** 開発用の統計情報 */
  info: Record<string, number | string>;
}

/**
 * 画像 → ストロークデータ。写真かイラスト（アニメ絵など）かを判定して抽出方法を切り替える
 * @param srcLong 元画像の長辺（px）
 * @param designW/H 出力（設計空間）のサイズ
 */
export function imageToDrawing(
  sample: Sampler, srcLong: number,
  designW: number, designH: number, seed: number, cfg: Config = CONFIG,
): ConvertResult {
  const ic = cfg.illustration;
  let kind: ImageKind | null = null;
  if (ic.enabled) {
    const s = sample(Math.min(srcLong, ic.detect.sampleLongSide));
    kind = classifyImage(s.rgba, s.w, s.h, ic.detect);
  }
  if (kind?.illustration) {
    const a = sample(Math.min(ic.analysisLongSide, Math.round(srcLong * ic.maxUpscale)));
    return { ...illustrationToDrawing(a.rgba, a.w, a.h, designW, designH, seed, cfg), kind };
  }
  const a = sample(Math.min(cfg.analysisLongSide, srcLong));
  return { drawing: photoToDrawing(a.rgba, a.w, a.h, designW, designH, seed, cfg), kind, info: {} };
}

/** 写真用：バイラテラル → Canny → 細線化 */
export function photoToDrawing(
  rgba: Uint8ClampedArray, aw: number, ah: number,
  designW: number, designH: number, seed: number, cfg: Config = CONFIG,
): Drawing {
  const e = cfg.extract;
  let gray = toGray(rgba, aw, ah);
  for (let i = 0; i < e.smoothIterations; i++) gray = bilateral(gray, aw, ah, e.smoothSigmaS, e.smoothSigmaR);
  const { mask, strength } = canny(gray, aw, ah, e);
  removeSmallComponents(mask, aw, ah, e.minComponentArea);
  thin(mask, aw, ah);
  // 輪郭の強さ → 線の太さ（traceSkeleton は「中心からの距離」として受け取る）
  const pseudoDist = new Float32Array(strength.length);
  for (let i = 0; i < strength.length; i++) pseudoDist[i] = 0.75 + 0.5 * strength[i];
  let polys = traceSkeleton(mask, pseudoDist, aw, ah);
  polys = joinPolys(polys, cfg.trace);
  polys = polys.map((p) => simplify(p, cfg.trace.simplifyEpsilon));
  return buildDrawing(polys, designW / aw, designW, designH, seed, cfg);
}

/** イラスト用：主線の中心線＋ベタ塗り＋色の境目（src/core/illust.ts） */
export function illustrationToDrawing(
  rgba: Uint8ClampedArray, aw: number, ah: number,
  designW: number, designH: number, seed: number, cfg: Config = CONFIG,
): { drawing: Drawing; info: Record<string, number | string> } {
  const ic = cfg.illustration;
  const icfg: Config = {
    ...cfg,
    trace: { ...cfg.trace, ...ic.trace },
    pen: { ...cfg.pen, ...ic.pen },
  };
  const scale = designW / aw;
  // ペンの基本線幅（解析px）
  const penWidth = (icfg.pen.baseWidthPer1000 * Math.max(designW, designH) / 1000) / scale;
  const ex = extractIllustration(rgba, aw, ah, ic, penWidth);
  let polys = traceSkeleton(ex.skel, ex.dist, aw, ah);
  polys = joinPolys(polys, icfg.trace);
  polys = polys.map((p) => simplify(p, icfg.trace.simplifyEpsilon));
  const drawing = buildDrawing(polys, scale, designW, designH, seed, icfg, {
    refWidth: ex.refWidth || undefined,
    fills: ex.fills,
    fillWobble: ic.pen.fillWobble,
  });
  return { drawing, info: ex.info };
}
