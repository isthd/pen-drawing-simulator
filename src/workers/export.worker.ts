/// <reference lib="webworker" />
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import { CONFIG } from '../config';
import { Animator, composite, ctx2d, drawAllInk, drawPaper, drawPen, fitSize } from '../core/render';
import type { Drawing } from '../core/types';

export interface ExportRequest { drawing: Drawing; format: 'mp4' | 'gif' }
export type ExportResponse =
  | { type: 'progress'; value: number }
  | { type: 'done'; data: ArrayBuffer; mime: string; ext: string }
  | { type: 'unsupported' }
  | { type: 'error'; error: string };

const post = (m: ExportResponse, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);
const tick = () => new Promise((r) => setTimeout(r, 0));

/** 1コマずつ描いてフレームを生成 */
function makeFrameSource(d: Drawing, w: number, h: number, grain: boolean) {
  const paper = new OffscreenCanvas(w, h);
  drawPaper(paper, d, { grain });
  const ink = new OffscreenCanvas(w, h);
  const overlay = new OffscreenCanvas(w, h);
  const frame = new OffscreenCanvas(w, h);
  const anim = new Animator(d, ink, overlay);
  const V = CONFIG.video;
  const total = V.leadInSec + anim.duration + V.holdSec;
  const at = (t: number) => {
    const a = t - V.leadInSec;
    if (a < 0) {
      ctx2d(frame).drawImage(paper, 0, 0);
    } else {
      anim.render(a);
      composite(frame, paper, ink, overlay);
    }
    return frame;
  };
  return { at, total, anim, paper, ink, frame };
}

async function pickCodec(w: number, h: number, fps: number): Promise<string | null> {
  for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028', 'avc1.42e01f']) {
    try {
      const r = await VideoEncoder.isConfigSupported({ codec, width: w, height: h, bitrate: CONFIG.video.mp4Bitrate, framerate: fps });
      if (r.supported) return codec;
    } catch { /* 次へ */ }
  }
  return null;
}

async function exportMp4(d: Drawing) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') { post({ type: 'unsupported' }); return; }
  const fps = CONFIG.video.mp4Fps;
  const { w, h } = fitSize(d, CONFIG.video.mp4LongSide, true);
  const codec = await pickCodec(w, h, fps);
  if (!codec) { post({ type: 'unsupported' }); return; }
  const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: 'avc', width: w, height: h, frameRate: fps }, fastStart: 'in-memory' });
  let failure: unknown = null;
  const enc = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => { failure = e; },
  });
  enc.configure({ codec, width: w, height: h, bitrate: CONFIG.video.mp4Bitrate, framerate: fps, avc: { format: 'avc' } } as VideoEncoderConfig);
  const src = makeFrameSource(d, w, h, true);
  const n = Math.ceil(src.total * fps);
  const dur = 1e6 / fps;
  for (let i = 0; i < n; i++) {
    if (failure) throw failure;
    const canvas = src.at(i / fps);
    const vf = new VideoFrame(canvas, { timestamp: Math.round(i * dur), duration: Math.round(dur) });
    enc.encode(vf, { keyFrame: i % (fps * 2) === 0 });
    vf.close();
    while (enc.encodeQueueSize > 8) await tick();
    if (i % 10 === 0) post({ type: 'progress', value: i / n });
  }
  await enc.flush();
  if (failure) throw failure;
  enc.close();
  muxer.finalize();
  const buf = muxer.target.buffer;
  post({ type: 'done', data: buf, mime: 'video/mp4', ext: 'mp4' }, [buf]);
}

async function exportGif(d: Drawing) {
  const V = CONFIG.video;
  const fps = V.gifFps;
  const { w, h } = fitSize(d, V.gifLongSide);
  const src = makeFrameSource(d, w, h, false);

  // 全フレーム共通のパレット：完成画像＋ペン先の色から作る
  const sample = new OffscreenCanvas(w, h);
  const sink = new OffscreenCanvas(w, h);
  drawAllInk(sink, d);
  composite(sample, src.paper, sink);
  const sctx = ctx2d(sample);
  const unit = Math.max(w, h);
  drawPen(sctx, w * 0.3, h * 0.6, 0, Math.max(28, unit * 0.2));
  drawPen(sctx, w * 0.7, h * 0.4, 1, Math.max(28, unit * 0.2));
  const palette = quantize(sctx.getImageData(0, 0, w, h).data, V.gifColors - 1);
  const transparentIndex = palette.length;
  palette.push([255, 0, 255]);

  const gif = GIFEncoder();
  const fctx = ctx2d(src.frame);
  let prev: Uint8Array | null = null;
  const writeFrame = (delayMs: number) => {
    const idx = applyPalette(fctx.getImageData(0, 0, w, h).data, palette);
    let out = idx;
    if (prev) {
      // 前のコマと同じ画素は透明にしてファイルサイズを削減
      out = new Uint8Array(idx);
      for (let i = 0; i < idx.length; i++) if (idx[i] === prev[i]) out[i] = transparentIndex;
    }
    gif.writeFrame(out, w, h, {
      palette: prev ? undefined : palette, delay: delayMs,
      transparent: !!prev, transparentIndex, dispose: 1, repeat: 0,
    });
    prev = idx;
  };
  // 白紙
  src.at(0);
  writeFrame(V.leadInSec * 1000);
  const animDur = src.anim.duration;
  const n = Math.ceil(animDur * fps);
  for (let i = 1; i <= n; i++) {
    src.at(V.leadInSec + Math.min(animDur, i / fps));
    writeFrame(1000 / fps);
    if (i % 5 === 0) { post({ type: 'progress', value: i / n }); await tick(); }
  }
  // 完成画像で静止
  src.at(V.leadInSec + animDur + 1);
  writeFrame(V.holdSec * 1000);
  gif.finish();
  const bytes = gif.bytes();
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  post({ type: 'done', data: buf, mime: 'image/gif', ext: 'gif' }, [buf]);
}

self.onmessage = async (e: MessageEvent<ExportRequest>) => {
  try {
    if (e.data.format === 'mp4') await exportMp4(e.data.drawing);
    else await exportGif(e.data.drawing);
  } catch (err) {
    post({ type: 'error', error: err instanceof Error ? err.message : String(err) });
  }
};
