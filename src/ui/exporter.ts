import { CONFIG } from '../config';
import { Animator, composite, ctx2d, drawPaper, fitSize } from '../core/render';
import type { Drawing } from '../core/types';
import type { ExportResponse } from '../workers/export.worker';
import ExportWorker from '../workers/export.worker?worker';

export type VideoFormat = 'mp4' | 'gif';
export interface ExportResult { blob: Blob; ext: string; mime: string }

export class CancelledError extends Error { constructor() { super('キャンセルしました'); } }

/** 描いている様子を動画/GIFに書き出す（Web Worker で1コマずつ） */
export function exportVideo(d: Drawing, format: VideoFormat, onProgress: (v: number) => void, signal: AbortSignal): Promise<ExportResult> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new CancelledError());
    const worker = new ExportWorker();
    const cleanup = () => { worker.terminate(); signal.removeEventListener('abort', onAbort); };
    const onAbort = () => { cleanup(); reject(new CancelledError()); };
    signal.addEventListener('abort', onAbort);
    worker.onmessage = (e: MessageEvent<ExportResponse>) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m.value);
      else if (m.type === 'done') { cleanup(); resolve({ blob: new Blob([m.data], { type: m.mime }), ext: m.ext, mime: m.mime }); }
      else if (m.type === 'error') { cleanup(); reject(new Error(m.error)); }
      else if (m.type === 'unsupported') {
        cleanup();
        // WebCodecs が使えない環境：MediaRecorder で録画（リアルタイム）
        recordFallback(d, onProgress, signal).then(resolve, reject);
      }
    };
    worker.onerror = (e) => { cleanup(); reject(new Error(e.message || '書き出しに失敗しました')); };
    worker.postMessage({ drawing: d, format });
  });
}

function pickRecorderMime(): { mime: string; ext: string } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const list: [string, string][] = [
    ['video/mp4;codecs=avc1', 'mp4'], ['video/mp4', 'mp4'],
    ['video/webm;codecs=vp9', 'webm'], ['video/webm;codecs=vp8', 'webm'], ['video/webm', 'webm'],
  ];
  for (const [mime, ext] of list) if (MediaRecorder.isTypeSupported(mime)) return { mime, ext };
  return null;
}

function recordFallback(d: Drawing, onProgress: (v: number) => void, signal: AbortSignal): Promise<ExportResult> {
  return new Promise((resolve, reject) => {
    const pick = pickRecorderMime();
    const { w, h } = fitSize(d, CONFIG.video.mp4LongSide, true);
    const frame = document.createElement('canvas');
    frame.width = w; frame.height = h;
    if (!pick || !('captureStream' in frame)) { reject(new Error('この端末では動画の書き出しに対応していません。GIFをお試しください。')); return; }
    const paper = document.createElement('canvas'); paper.width = w; paper.height = h;
    drawPaper(paper, d);
    const ink = document.createElement('canvas'); ink.width = w; ink.height = h;
    const overlay = document.createElement('canvas'); overlay.width = w; overlay.height = h;
    const anim = new Animator(d, ink, overlay);
    const V = CONFIG.video;
    const total = V.leadInSec + anim.duration + V.holdSec;
    const stream = frame.captureStream(V.mp4Fps);
    const rec = new MediaRecorder(stream, { mimeType: pick.mime, videoBitsPerSecond: V.mp4Bitrate });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    let raf = 0;
    const onAbort = () => { cancelAnimationFrame(raf); try { rec.stop(); } catch { /* */ } reject(new CancelledError()); };
    signal.addEventListener('abort', onAbort);
    rec.onstop = () => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) return;
      const type = pick.mime.split(';')[0];
      resolve({ blob: new Blob(chunks, { type }), ext: pick.ext, mime: type });
    };
    ctx2d(frame).drawImage(paper, 0, 0);
    rec.start(500);
    const t0 = performance.now();
    const loop = () => {
      const t = (performance.now() - t0) / 1000;
      const a = t - V.leadInSec;
      if (a < 0) ctx2d(frame).drawImage(paper, 0, 0);
      else { anim.render(a); composite(frame, paper, ink, overlay); }
      onProgress(Math.min(1, t / total));
      if (t >= total) { rec.stop(); return; }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
  });
}
