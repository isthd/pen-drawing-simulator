import { CONFIG, type Config } from '../config';
import type { Drawing } from './types';
import { bilateral, canny, removeSmallComponents, thin, toGray } from './extract';
import { joinPolys, simplify, traceSkeleton } from './trace';
import { buildDrawing } from './strokes';

/**
 * 画像（解析解像度のRGBA）→ ストロークデータ
 * @param designW/H 出力（設計空間）のサイズ
 */
export function imageToDrawing(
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
