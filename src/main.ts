import './style.css';
import JSZip from 'jszip';
import { CONFIG } from './config';
import { Animator, drawPaper } from './core/render';
import type { Drawing } from './core/types';
import type { ConvertResponse } from './workers/convert.worker';
import ConvertWorker from './workers/convert.worker?worker';
import { CancelledError, exportVideo, type VideoFormat } from './ui/exporter';

type Status = 'waiting' | 'converting' | 'done' | 'error';
interface Item {
  id: number;
  file: File;
  base: string;      // 出力ファイル名のベース（例: photo_pen）
  url: string;       // 元画像の表示用URL
  status: Status;
  error?: string;
  drawing?: Drawing;
  png?: Blob;
  el: HTMLElement;
  thumbPlayer?: Player | null;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const ACCEPT = ['image/jpeg', 'image/png', 'image/webp'];
const ACCEPT_EXT = /\.(jpe?g|png|webp)$/i;

const items: Item[] = [];
let nextId = 1;
const usedBases = new Map<string, number>();

// ---------- ユーティリティ ----------
function toast(msg: string, ms = 3800) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout((toast as unknown as { h: number }).h);
  (toast as unknown as { h: number }).h = window.setTimeout(() => (t.hidden = true), ms);
}

function uniqueBase(name: string): string {
  const stem = name.replace(/\.[^.]+$/, '') || 'image';
  const b = `${stem}_pen`;
  const n = (usedBases.get(b) ?? 0) + 1;
  usedBases.set(b, n);
  return n === 1 ? b : `${b}_${n}`;
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function canShareFile(f: File): boolean {
  try { return !!navigator.canShare && navigator.canShare({ files: [f] }); } catch { return false; }
}
async function shareFile(f: File) {
  try { await navigator.share({ files: [f], title: f.name }); }
  catch (e) { if ((e as Error).name !== 'AbortError') toast('共有できませんでした'); }
}
const isTouch = () => window.matchMedia('(pointer: coarse)').matches;

// ---------- アニメーション再生 ----------
class Player {
  anim: Animator;
  t0 = performance.now();
  finished = false;
  constructor(d: Drawing, readonly layers: HTMLElement, w: number, h: number, speed: number, readonly onDone?: () => void) {
    layers.innerHTML = '';
    const mk = (cls: string) => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h; c.className = cls;
      layers.appendChild(c);
      return c;
    };
    const paper = mk('paper');
    drawPaper(paper, d);
    const ink = mk('ink');
    const overlay = mk('overlay');
    this.anim = new Animator(d, ink, overlay, speed);
    players.add(this);
    ensureLoop();
  }
  restart() { this.t0 = performance.now(); this.anim.reset(); if (this.finished) { this.finished = false; players.add(this); ensureLoop(); } }
  skip() { this.anim.finish(); this.end(); }
  stop() { players.delete(this); }
  tick(now: number) {
    if (this.anim.render((now - this.t0) / 1000)) this.end();
  }
  private end() {
    if (this.finished) return;
    this.finished = true;
    players.delete(this);
    this.onDone?.();
  }
}
const players = new Set<Player>();
let loopOn = false;
function ensureLoop() {
  if (loopOn) return;
  loopOn = true;
  const frame = (now: number) => {
    for (const p of [...players]) p.tick(now);
    if (players.size) requestAnimationFrame(frame);
    else loopOn = false;
  };
  requestAnimationFrame(frame);
}

function fitLayers(el: HTMLElement, d: Drawing) {
  if (d.width >= d.height) { el.style.width = '100%'; el.style.height = `${(d.height / d.width) * 100}%`; }
  else { el.style.height = '100%'; el.style.width = `${(d.width / d.height) * 100}%`; }
}

// サムネイルは順番に描き始める（同時に描く数を制限）
const thumbQueue: Item[] = [];
let activeThumbs = 0;
function pumpThumbs() {
  while (activeThumbs < CONFIG.animation.thumbConcurrent && thumbQueue.length) {
    const it = thumbQueue.shift()!;
    if (!items.includes(it) || !it.drawing) continue;
    const layers = it.el.querySelector<HTMLElement>('.layers')!;
    const box = it.el.querySelector<HTMLElement>('.thumb')!.clientWidth || 300;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const s = Math.min(1, (box * dpr) / Math.max(it.drawing.width, it.drawing.height));
    activeThumbs++;
    let released = false;
    const release = () => { if (!released) { released = true; activeThumbs--; pumpThumbs(); } };
    it.thumbPlayer = new Player(it.drawing, layers, Math.round(it.drawing.width * s), Math.round(it.drawing.height * s), CONFIG.animation.thumbSpeed, release);
    (it.thumbPlayer as Player & { release?: () => void }).release = release;
  }
}

// ---------- 変換キュー（1枚ずつ） ----------
const worker = new ConvertWorker();
let busy = false;
const pending = new Map<number, Item>();
worker.onmessage = (e: MessageEvent<ConvertResponse>) => {
  const m = e.data;
  const it = pending.get(m.id);
  pending.delete(m.id);
  busy = false;
  if (it && items.includes(it)) {
    if (m.ok) {
      it.status = 'done'; it.drawing = m.drawing; it.png = m.png;
      fitLayers(it.el.querySelector<HTMLElement>('.layers')!, m.drawing);
      thumbQueue.push(it);
      pumpThumbs();
    } else {
      it.status = 'error'; it.error = m.error;
    }
    renderCard(it);
  }
  updateToolbar();
  processNext();
};
worker.onerror = () => {
  // ワーカーが落ちた場合（メモリ不足など）：その画像をエラーにして続行
  for (const [, it] of pending) { it.status = 'error'; it.error = '処理中にエラーが発生しました（画像が大きすぎる可能性があります）'; renderCard(it); }
  pending.clear();
  busy = false;
  updateToolbar();
  processNext();
};

function processNext() {
  if (busy) return;
  const it = items.find((i) => i.status === 'waiting');
  if (!it) return;
  busy = true;
  it.status = 'converting';
  renderCard(it);
  pending.set(it.id, it);
  worker.postMessage({ id: it.id, file: it.file, seed: it.id * 7919 + it.file.size });
  updateToolbar();
}

// ---------- 追加 ----------
function addFiles(list: FileList | File[]) {
  const files = Array.from(list);
  const bad: string[] = [];
  for (const f of files) {
    if (!(ACCEPT.includes(f.type) || (!f.type && ACCEPT_EXT.test(f.name)))) { bad.push(f.name); continue; }
    const it: Item = {
      id: nextId++, file: f, base: uniqueBase(f.name), url: URL.createObjectURL(f),
      status: 'waiting', el: document.createElement('article'),
    };
    it.el.className = 'card';
    items.push(it);
    renderCard(it, true);
    $('grid').appendChild(it.el);
  }
  if (bad.length) toast(`対応していない形式のため追加できませんでした：${bad.slice(0, 3).join('、')}${bad.length > 3 ? ` ほか${bad.length - 3}件` : ''}（JPEG / PNG / WebP に対応）`, 6000);
  updateToolbar();
  processNext();
}

const LABEL: Record<Status, string> = { waiting: '待機中', converting: '変換中…', done: '完了', error: 'エラー' };

function renderCard(it: Item, first = false) {
  const el = it.el;
  if (first) {
    el.innerHTML = `
      <div class="thumb" role="button" tabindex="0" aria-label="拡大表示">
        <img class="src" alt="" />
        <div class="layers"></div>
        <span class="badge"></span>
      </div>
      <div class="card-body">
        <div class="card-name"></div>
        <div class="card-error" hidden></div>
        <div class="card-actions">
          <button class="btn small" data-act="png" disabled>PNG</button>
          <button class="btn small" data-act="mp4" disabled>動画で保存（MP4）</button>
          <button class="btn small" data-act="gif" disabled>GIFで保存</button>
          <button class="btn small subtle del" data-act="del" aria-label="削除">削除</button>
        </div>
      </div>`;
    el.querySelector<HTMLImageElement>('img.src')!.src = it.url;
    el.querySelector('.card-name')!.textContent = it.file.name;
    const thumb = el.querySelector<HTMLElement>('.thumb')!;
    const open = () => { if (it.status === 'done') openModal(it); };
    thumb.addEventListener('click', open);
    thumb.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    el.querySelector('.card-actions')!.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest('button')?.dataset.act;
      if (act === 'png') downloadPng(it);
      else if (act === 'mp4' || act === 'gif') exportOne(it, act);
      else if (act === 'del') removeItem(it);
    });
  }
  const badge = el.querySelector<HTMLElement>('.badge')!;
  badge.textContent = LABEL[it.status];
  badge.className = `badge ${it.status}`;
  const thumb = el.querySelector<HTMLElement>('.thumb')!;
  let sp = thumb.querySelector('.spinner');
  if (it.status === 'converting' && !sp) { sp = document.createElement('div'); sp.className = 'spinner'; thumb.appendChild(sp); }
  if (it.status !== 'converting' && sp) sp.remove();
  const img = el.querySelector<HTMLImageElement>('img.src')!;
  img.hidden = it.status === 'done';
  const err = el.querySelector<HTMLElement>('.card-error')!;
  err.hidden = it.status !== 'error';
  err.textContent = it.error ?? '';
  el.querySelectorAll<HTMLButtonElement>('[data-act="png"],[data-act="mp4"],[data-act="gif"]').forEach((b) => (b.disabled = it.status !== 'done'));
}

function removeItem(it: Item) {
  const i = items.indexOf(it);
  if (i < 0) return;
  items.splice(i, 1);
  if (it.thumbPlayer) {
    it.thumbPlayer.stop();
    (it.thumbPlayer as Player & { release?: () => void }).release?.();
  }
  it.el.remove();
  URL.revokeObjectURL(it.url);
  if (modalItem === it) closeModal();
  updateToolbar();
}

function updateToolbar() {
  const has = items.length > 0;
  $('toolbar').hidden = !has;
  $('drop').classList.toggle('compact', has);
  const done = items.filter((i) => i.status === 'done').length;
  const fin = items.filter((i) => i.status === 'done' || i.status === 'error').length;
  const errs = items.filter((i) => i.status === 'error').length;
  const working = fin < items.length;
  $('progress-text').textContent = working
    ? `変換中… ${fin} / ${items.length} 枚`
    : `${done} 枚 変換完了${errs ? `（エラー ${errs} 枚）` : ''}`;
  $('progress-bar').style.width = `${items.length ? (fin / items.length) * 100 : 0}%`;
  $<HTMLButtonElement>('zip-png').disabled = done === 0;
  $<HTMLButtonElement>('zip-video').disabled = done === 0;
}

// ---------- 保存 ----------
function downloadPng(it: Item) {
  if (it.png) saveBlob(it.png, `${it.base}.png`);
}

/** 書き出しダイアログ */
async function runJob(title: string, work: (progress: (v: number, text?: string) => void, signal: AbortSignal) => Promise<File>) {
  const dlg = $('job');
  const bar = $('job-bar'), text = $('job-text');
  const cancel = $<HTMLButtonElement>('job-cancel'), save = $<HTMLButtonElement>('job-save');
  const share = $<HTMLButtonElement>('job-share'), close = $<HTMLButtonElement>('job-close');
  $('job-title').textContent = title;
  text.textContent = '準備中…';
  bar.style.width = '0%';
  cancel.hidden = false; save.hidden = true; share.hidden = true; close.hidden = true;
  dlg.hidden = false;
  const ac = new AbortController();
  cancel.onclick = () => ac.abort();
  close.onclick = () => (dlg.hidden = true);
  try {
    const file = await work((v, t) => {
      bar.style.width = `${Math.round(v * 100)}%`;
      text.textContent = t ?? `${Math.round(v * 100)}%`;
    }, ac.signal);
    bar.style.width = '100%';
    $('job-title').textContent = '書き出し完了';
    text.textContent = `${file.name}（${(file.size / 1024 / 1024).toFixed(1)} MB）`;
    cancel.hidden = true; close.hidden = false; save.hidden = false;
    save.onclick = () => saveBlob(file, file.name);
    if (canShareFile(file)) { share.hidden = false; share.onclick = () => shareFile(file); }
    // PCでは自動で保存。スマホは操作をきっかけに保存する必要があるのでボタンを押してもらう
    if (!isTouch()) saveBlob(file, file.name);
  } catch (e) {
    if (e instanceof CancelledError) { dlg.hidden = true; toast('書き出しをキャンセルしました'); return; }
    $('job-title').textContent = '書き出しに失敗しました';
    text.textContent = (e as Error).message;
    cancel.hidden = true; close.hidden = false;
  }
}

function exportOne(it: Item, format: VideoFormat) {
  if (!it.drawing) return;
  const d = it.drawing;
  runJob(format === 'mp4' ? '動画を書き出し中…' : 'GIFを書き出し中…', async (progress, signal) => {
    const r = await exportVideo(d, format, (v) => progress(v), signal);
    return new File([r.blob], `${it.base}.${r.ext}`, { type: r.mime });
  });
}

async function zipPngs() {
  const done = items.filter((i) => i.status === 'done' && i.png);
  if (!done.length) return;
  runJob('ZIPを作成中…', async (progress, signal) => {
    const zip = new JSZip();
    for (const it of done) zip.file(`${it.base}.png`, it.png!);
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' }, (m: { percent: number }) => {
      if (signal.aborted) throw new CancelledError();
      progress(m.percent / 100);
    });
    if (signal.aborted) throw new CancelledError();
    return new File([blob], `pen_drawings_${done.length}.zip`, { type: 'application/zip' });
  });
}

async function zipVideos() {
  const format = $<HTMLSelectElement>('zip-video-format').value as VideoFormat;
  const done = items.filter((i) => i.status === 'done' && i.drawing);
  if (!done.length) return;
  runJob(`すべての${format === 'mp4' ? '動画' : 'GIF'}を書き出し中…`, async (progress, signal) => {
    const zip = new JSZip();
    for (let i = 0; i < done.length; i++) {
      const it = done[i];
      const r = await exportVideo(it.drawing!, format, (v) => progress((i + v) / done.length, `${i + 1} / ${done.length} 本目　${Math.round(((i + v) / done.length) * 100)}%`), signal);
      zip.file(`${it.base}.${r.ext}`, r.blob);
    }
    progress(1, 'ZIPにまとめています…');
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    if (signal.aborted) throw new CancelledError();
    return new File([blob], `pen_${format}_${done.length}.zip`, { type: 'application/zip' });
  });
}

// ---------- 拡大表示（比較スライダー） ----------
let modalItem: Item | null = null;
let modalPlayer: Player | null = null;
let comparePos = 0;

function setCompare(p: number) {
  comparePos = Math.min(1, Math.max(0, p));
  $('stage-after').style.clipPath = `inset(0 0 0 ${comparePos * 100}%)`;
  const h = $('stage-handle');
  h.style.left = `${comparePos * 100}%`;
  h.querySelector('span')!.style.transform = `translate(${-comparePos * 100}%, -50%)`;
}

function layoutStage(d: Drawing) {
  const stage = $('stage');
  const panel = stage.parentElement!;
  const maxW = panel.clientWidth - 28;
  const maxH = Math.max(200, window.innerHeight - 230);
  const s = Math.min(maxW / d.width, maxH / d.height);
  const w = Math.floor(d.width * s), h = Math.floor(d.height * s);
  stage.style.width = `${w}px`;
  stage.style.height = `${h}px`;
  return { w, h };
}

function openModal(it: Item) {
  if (!it.drawing) return;
  modalItem = it;
  const d = it.drawing;
  $('modal-title').textContent = it.file.name;
  $('modal').hidden = false;
  document.body.style.overflow = 'hidden';
  $<HTMLImageElement>('stage-before').src = it.url;
  const { w } = layoutStage(d);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const sc = Math.min(1, (w * dpr) / d.width);
  modalPlayer?.stop();
  modalPlayer = new Player(d, $('stage-after'), Math.round(d.width * sc), Math.round(d.height * sc), 1);
  setCompare(0);
  const share = $<HTMLButtonElement>('m-share');
  const f = it.png ? new File([it.png], `${it.base}.png`, { type: 'image/png' }) : null;
  share.hidden = !(f && canShareFile(f));
  share.onclick = () => f && shareFile(f);
}

function closeModal() {
  modalPlayer?.stop();
  modalPlayer = null;
  modalItem = null;
  $('modal').hidden = true;
  document.body.style.overflow = '';
}

function setupModal() {
  $('modal').addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-close]')) closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('modal').hidden && $('job').hidden) closeModal(); });
  $('m-skip').onclick = () => modalPlayer?.skip();
  $('m-replay').onclick = () => modalPlayer?.restart();
  $('m-png').onclick = () => modalItem && downloadPng(modalItem);
  $('m-mp4').onclick = () => modalItem && exportOne(modalItem, 'mp4');
  $('m-gif').onclick = () => modalItem && exportOne(modalItem, 'gif');
  const stage = $('stage');
  let dragging = false;
  const pos = (e: PointerEvent) => { const r = stage.getBoundingClientRect(); setCompare((e.clientX - r.left) / r.width); };
  stage.addEventListener('pointerdown', (e) => { dragging = true; stage.setPointerCapture(e.pointerId); pos(e); });
  stage.addEventListener('pointermove', (e) => { if (dragging) pos(e); });
  const up = () => (dragging = false);
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);
  window.addEventListener('resize', () => { if (modalItem?.drawing) layoutStage(modalItem.drawing); });
}

// ---------- 初期化 ----------
function setup() {
  const drop = $('drop'), input = $<HTMLInputElement>('file');
  const pick = () => input.click();
  drop.addEventListener('click', pick);
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
  $('add-more').addEventListener('click', pick);
  input.addEventListener('change', () => { if (input.files?.length) addFiles(input.files); input.value = ''; });
  // ページ全体でドロップを受け付ける
  let depth = 0;
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); depth++; drop.classList.add('dragover'); } });
  window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) drop.classList.remove('dragover'); });
  window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    e.preventDefault(); depth = 0; drop.classList.remove('dragover');
    if (e.dataTransfer?.files.length) addFiles(e.dataTransfer.files);
  });
  $('zip-png').addEventListener('click', zipPngs);
  $('zip-video').addEventListener('click', zipVideos);
  $('clear-all').addEventListener('click', () => {
    if (!confirm('すべての画像を一覧から削除しますか？')) return;
    for (const it of [...items]) removeItem(it);
    usedBases.clear();
  });
  setupModal();
  updateToolbar();

  if (import.meta.env.DEV) {
    // 開発用：URL から画像を追加（動作確認用）
    (window as unknown as { __addUrls: (u: string[]) => Promise<void> }).__addUrls = async (urls: string[]) => {
      const files = await Promise.all(urls.map(async (u) => {
        const b = await (await fetch(u)).blob();
        return new File([b], u.split('/').pop()!, { type: b.type });
      }));
      addFiles(files);
    };
    (window as unknown as { __items: Item[] }).__items = items;
  }
}

setup();
