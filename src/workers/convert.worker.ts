/// <reference lib="webworker" />
import { CONFIG } from '../config';
import { imageToDrawing } from '../core/pipeline';
import { composite, drawAllInk, drawPaper } from '../core/render';
import type { Drawing } from '../core/types';

export interface ConvertRequest { id: number; file: Blob; seed: number }
export type ConvertResponse =
  | { id: number; ok: true; drawing: Drawing; png: Blob }
  | { id: number; ok: false; error: string };

function hashSeed(s: number) { return (Math.imul(s ^ 0x5bd1e995, 2654435761) >>> 0) || 1; }

self.onmessage = async (e: MessageEvent<ConvertRequest>) => {
  const { id, file, seed } = e.data;
  try {
    let bmp: ImageBitmap;
    try {
      bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    } catch {
      throw new Error('画像を読み込めませんでした（壊れているか未対応の形式です）');
    }
    const long = Math.max(bmp.width, bmp.height);
    const ds = Math.min(1, CONFIG.maxOutputLongSide / long);
    const W = Math.max(2, Math.round(bmp.width * ds)), H = Math.max(2, Math.round(bmp.height * ds));
    // 指定の長辺サイズに描き直して画素を取り出す（判定用の縮小・解析用で使い分ける）
    const sample = (longSide: number) => {
      const as = longSide / long;
      const aw = Math.max(8, Math.round(bmp.width * as)), ah = Math.max(8, Math.round(bmp.height * as));
      const ac = new OffscreenCanvas(aw, ah);
      const actx = ac.getContext('2d', { willReadFrequently: true })!;
      actx.fillStyle = '#fff';
      actx.fillRect(0, 0, aw, ah);
      actx.imageSmoothingQuality = 'high';
      actx.drawImage(bmp, 0, 0, aw, ah);
      return { rgba: actx.getImageData(0, 0, aw, ah).data, w: aw, h: ah };
    };

    let drawing: Drawing;
    try {
      drawing = imageToDrawing(sample, long, W, H, hashSeed(seed)).drawing;
    } finally {
      bmp.close();
    }

    // 完成画像（アニメーションの最後と同じストロークを全部描いたもの）
    const paper = new OffscreenCanvas(W, H);
    drawPaper(paper, drawing);
    const ink = new OffscreenCanvas(W, H);
    drawAllInk(ink, drawing);
    const out = new OffscreenCanvas(W, H);
    composite(out, paper, ink);
    const png = await out.convertToBlob({ type: 'image/png' });

    const transfer: Transferable[] = [];
    for (const s of drawing.strokes) transfer.push(s.pts.buffer, s.w.buffer);
    (self as unknown as Worker).postMessage({ id, ok: true, drawing, png } satisfies ConvertResponse, transfer);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies ConvertResponse);
  }
};
