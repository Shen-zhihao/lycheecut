// 模板运行时 v0.2：加载模板包，提供预览（播放器 + 参数表单）和导出（按帧渲染）两种模式。
//
// 预览：preview.html?t=<模板ID>
// 导出：preview.html?t=<模板ID>&mode=export&params=<参数JSON地址>&frames=<帧目录地址>&duration=<秒，可省略>
//   帧目录：<frames>/<槽位ID>/000001.jpg …（透明槽位为 .png），编号从 1 开始，对应素材第 0 帧；
//           同目录下 meta.json = {"count": 帧数, "fps": 30}。没有 meta.json 的槽位视为未提供素材。
//   Playwright：await page.evaluate(() => window.__lkReady)；读取 window.__lk.info；
//               每帧 await page.evaluate(n => window.__lk.renderFrame(n), n) 后截取左上角画幅区域。
//
// 槽位类型：video（画面）、media（图片或视频）、audio（声音，导出时由 FFmpeg 混音）。
// 槽位时间：模板可以导出 slotTime(id, t) 返回素材时间（秒），返回 null 表示此刻不用这个槽位；
//           不提供时，素材时间 = 成片时间。
// 时长：manifest.duration.mode = slot（取某个槽位的时长）| fixed（default_sec）| template（模板导出 duration(params)）。
// 主时钟：manifest.clock 指定的槽位；没有时，mode=slot 用该槽位，否则用内部时钟。

import * as kit from './kit.js';
import { coerce } from './params.js';
import { normalizeTemplateTimes, resolveTemplateCanvas } from './time-values.js';
import { demoTiming } from './demo-timing.js';
import { createTimeMap, hasAutomation } from './automation.js';
import { normalizeEditing, reanchorTemplate, remapCaptions, projectSubtitleEnabled } from './editing.js';
import { paintCaption } from './caption-layer.js';
import { paintEditGuides } from './edit-guides.js';
import { createFramePrefetch, applyDecodedImage } from './frame-prefetch.js';

const query = new URLSearchParams(location.search);
const TEMPLATE_ID = query.get('t') || 'pip-lineart';
const MODE = query.get('mode') === 'export' ? 'export' : 'preview';
if (!/^[a-z][a-z0-9-]{1,63}$/.test(TEMPLATE_ID)) throw new Error('模板标识无效');
const BASE = 'templates/' + TEMPLATE_ID + '/';
const RESOURCE_PREFIX = location.pathname.slice(0, location.pathname.lastIndexOf('/') + 1);
const HOST_CONTROLS = query.get('hostControls') === '1';
let hostOrigin = null, hostReady = false, displayedFrame = 0, seekTarget = null, seekSequence = 0, lastHostUpdate = 0;
let editGuides = false;
function updateEditGuides() {
  const slots = Object.entries(state.slots).filter(([id, slot]) => ['main', 'cam2', 'cam3', 'cutout'].includes(id) && slot.el && hasMedia(slot)).map(([, slot]) => slot.el);
  paintEditGuides({ document, slots, mode: MODE, hostControls: HOST_CONTROLS, enabled: editGuides });
}
function sendHost(error = '') {
  if (!hostOrigin || !hostReady) return;
  if (seekTarget === null && !Object.values(state.slots).some(s => s.media?.seeking)) displayedFrame = Math.min(Math.ceil(state.duration * state.fps) - 1, Math.max(0, Math.floor(state.t * state.fps + .001)));
  parent.postMessage({ type: 'likeai-preview-state', ready: true, frame: displayedFrame, source_time: state.timeMap?.toSource(displayedFrame / state.fps) ?? displayedFrame / state.fps, target: seekTarget, playing: state.playing, duration: state.duration, fps: state.fps, error }, hostOrigin);
}
async function hostSeek(frame) {
  if (!Number.isSafeInteger(frame)) return;
  const sequence = ++seekSequence;
  setPlaying(false);
  seekTarget = Math.max(0, Math.min(Math.ceil(state.duration * state.fps) - 1, frame));
  seek(seekTarget / state.fps); sendHost();
  const deadline = performance.now() + 10000;
  while (Object.values(state.slots).some(s => s.media?.seeking)) {
    if (sequence !== seekSequence) return;
    if (performance.now() > deadline) { seekTarget = null; sendHost('目标帧读取超时，请重新定位或更新预览。'); return; }
    await new Promise(resolve => setTimeout(resolve, 16));
  }
  if (sequence !== seekSequence) return;
  await raf(); if (sequence !== seekSequence) return;
  displayedFrame = seekTarget; seekTarget = null; sendHost();
}

const state = {
  manifest: null,
  module: null,
  params: {},
  paramDrafts: {},
  paramErrors: {},
  slots: {}, // id -> { def, el, media, empty, count, lastIdx }
  instance: null,
  duration: 0,
  fps: 30,
  t: 0,
  playing: false,
  clockStart: 0,
  clockOffset: 0,
};

// 页面在后台时 requestAnimationFrame 不触发，加超时兜底，避免导出卡住。
const raf = () =>
  new Promise((r) => {
    requestAnimationFrame(() => r());
    setTimeout(r, 100);
  });
const pad6 = (n) => String(n).padStart(6, '0');
const isVisual = (s) => s.def.kind !== 'audio';
const hasMedia = (s) => (MODE === 'export' ? Boolean(s.count) : !!(s.media && s.media.getAttribute('src')));
// 视频和音频才参与时钟同步；图片素材没有播放、暂停和时间。
const isTimedMediaEl = (s) => !!(s.media && ['VIDEO', 'AUDIO'].includes(s.media.tagName));

function loadCss(href) {
  return new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.onload = resolve;
    link.onerror = reject;
    document.head.appendChild(link);
  });
}

function defaultParams(manifest) {
  const p = {};
  for (const def of manifest.params) p[def.key] = def.default;
  return p;
}

function computeDuration() {
  const d = state.manifest.duration || {};
  const fallback = d.default_sec || 15;
  const max = d.max_sec || 60;
  if (MODE === 'export' && Number(query.get('duration')) > 0) return Math.min(max, Number(query.get('duration')));
  if (d.mode === 'template' && typeof state.module.duration === 'function') {
    return Math.min(max, state.module.duration(state.params, kit));
  }
  if (d.mode === 'slot') {
    const s = state.slots[d.slot];
    if (MODE === 'export' && s && s.count) return Math.min(max, s.count / state.fps);
    // HTMLMediaElement.duration 包含音频尾巴。只把探测结果用于原任务绑定的主视频。
    if (MODE === 'preview' && d.slot === 'main' && s && hasMedia(s) && state.previewMainSeconds &&
      query.get('media') && s.media.src === localMaterialUrl(query.get('media'))) {
      return Math.min(max, state.previewMainSeconds);
    }
    if (s && hasMedia(s) && Number.isFinite(s.media.duration) && s.media.duration > 0) return Math.min(max, s.media.duration);
  }
  return Math.min(max, fallback);
}

function buildSlots() {
  for (const def of state.manifest.slots) {
    if (def.kind === 'audio') {
      const media = MODE === 'export' ? null : new Audio();
      if (media) media.preload = 'auto';
      state.slots[def.id] = { def, el: null, media, empty: null };
      continue;
    }
    const el = document.createElement('div');
    el.className = 'lk-slot';
    el.dataset.slot = def.id;
    let media;
    let still = null;
    if (MODE === 'export') {
      media = document.createElement('img');
      media.alt = '';
    } else if (def.kind === 'media') {
      // 素材位：图片或视频都可以。预览时两个元素都建好，选文件后决定用哪个
      media = document.createElement('video');
      media.playsInline = true;
      media.preload = 'auto';
      media.muted = true;
      still = document.createElement('img');
      still.alt = '';
      still.className = 'lk-slot-media';
      still.style.objectFit = def.fit === 'contain' ? 'contain' : 'cover';
      if (def.position) still.style.objectPosition = def.position;
      still.style.display = 'none';
    } else {
      media = document.createElement('video');
      media.playsInline = true;
      media.preload = 'auto';
      media.muted = def.id !== state.manifest.audio?.source;
    }
    media.className = 'lk-slot-media';
    media.style.objectFit = def.fit === 'contain' ? 'contain' : 'cover';
    if (def.position) media.style.objectPosition = def.position;
    el.appendChild(media);
    if (still) el.appendChild(still);
    const empty = document.createElement('div');
    empty.className = 'lk-slot-empty';
    empty.textContent = def.label || def.id;
    el.appendChild(empty);
    state.slots[def.id] = { def, el, media, video: media, img: still, empty, lastIdx: -1, still: false };
  }
}

async function mount() {
  state.params = normalizeTemplateTimes(state.manifest, state.params);
  state.editing = normalizeEditing(state.editing);
  const root = document.querySelector('.lk-root');
  root.innerHTML = '';
  const sourceDuration = state.preparedSourceDuration || computeDuration();
  const identity = createTimeMap(undefined, sourceDuration, state.fps);
  state.timeMap = createTimeMap(state.manifest.duration.mode === 'slot' ? state.editing.automation : undefined, sourceDuration, state.fps);
  const contentDuration = state.timeMap.duration;
  if (contentDuration > (state.manifest.duration.max_sec || 3600) + .05) throw Error('调速后超过模板允许时长，请调整速度或缩短素材');
  const renderParams = reanchorTemplate(state.manifest, state.params, identity, state.timeMap);
  const captions = remapCaptions(state.editing.captions, identity, state.timeMap);
  if (captions.length) renderParams.subtitles_enabled = false;
  const demo = demoTiming(contentDuration, MODE === 'preview' && query.get('demo') === '1', TEMPLATE_ID);
  state.duration = demo.duration;
  // FontFaceSet.ready 不会主动加载尚未被 DOM 使用的字体；模板的排版和 Archivo 检测必须先等所有打包字体。
  await Promise.all([...document.fonts].map((font) => font.load()));
  await document.fonts.ready;
  const slots = {};
  for (const [id, s] of Object.entries(state.slots)) {
    if (!isVisual(s)) continue;
    s.empty.style.display = hasMedia(s) ? 'none' : 'flex';
    slots[id] = { el: s.el, def: s.def, media: s.media, present: hasMedia(s), still: !!s.still };
  }
  const activeCanvas = resolveTemplateCanvas(state.manifest, renderParams);
  state.activeCanvas = activeCanvas;
  const stageEl = document.querySelector('.lk-stage');
  if (stageEl) {
    stageEl.style.width = activeCanvas.width + 'px';
    stageEl.style.height = activeCanvas.height + 'px';
  }
  state.instance = state.module.create({
    root,
    params: renderParams,
    slots,
    canvas: { ...activeCanvas },
    duration: demo.contentDuration,
    fps: state.fps,
    kit,
    mode: MODE,
    assetUrl: (p) => BASE + 'assets/' + p,
  });
  if (MODE === 'preview' && query.get('demo') === '1') {
    const render = state.instance.renderFrame.bind(state.instance);
    state.instance.renderFrame = t => render(demo.contentTime(t));
  }
  const captionLayer = state.captionLayer || document.createElement('div'); state.captionLayer = captionLayer;
  document.querySelector('.lk-stage').appendChild(captionLayer);
  const renderWithCaptions = state.instance.renderFrame.bind(state.instance);
  state.instance.renderFrame = t => { renderWithCaptions(t); paintCaption(captionLayer, captions, t, state.editing.caption_style, state.params.subtitles_enabled === true); };
  // 参数中的 Logo / 贴纸必须完成解码后才可宣布页面就绪。
  await Promise.all(
    [...root.querySelectorAll('img:not(.lk-slot-media)')]
      .filter((img) => img.getAttribute('src'))
      .map(async (img) => {
        try {
          await img.decode();
        } catch {
          throw new Error('模板图片加载失败');
        }
      }),
  );
  state.instance.renderFrame(state.t);
  if (MODE === 'preview') {
    fitStage();
    syncSlots(state.t, true);
    updateTransport();
  }
}

function slotTime(id, t) {
  const fn = state.instance && state.instance.slotTime;
  const native = fn ? fn(id, t) : t;
  if (!state.timeMap || !hasAutomation(state.editing?.automation) || state.manifest.duration.mode !== 'slot' || state.slots[id]?.def.kind === 'audio') return native;
  const clock = state.manifest.clock || state.manifest.duration.slot;
  if (id === clock) return state.preparedSourceDuration ? t : state.timeMap.toSource(t);
  if (state.manifest.id === 'pip-lineart') {
    const scenes = Array.isArray(state.params.scenes) ? state.params.scenes : [];
    const scene = scenes.findLast(s => s.media === id && t >= state.timeMap.toOutput(s.start) && t < state.timeMap.toOutput(s.start) + s.end - s.start);
    if (scene) return Math.max(0, Number(scene.media_start || 0) + state.timeMap.toSource(t) - scene.start);
  }
  return state.timeMap.toSource(native);
}

// ---------------- 导出模式 ----------------

async function setupExport() {
  document.body.classList.add('lk-export');
  const paramsUrl = query.get('params');
  if (paramsUrl) {
    const json = await (await fetch(paramsUrl)).json();
    const given = json.params || json;
    for (const def of state.manifest.params) {
      if (given[def.key] !== undefined) state.params[def.key] = coerce(def, given[def.key]);
    }
  }
  const framesBase = query.get('frames');
  if (framesBase) {
    for (const s of Object.values(state.slots)) {
      if (!isVisual(s)) continue;
      const res = await fetch(`${framesBase}/${s.def.id}/meta.json`);
      if (res.status === 404) continue; // 未提供的可选槽位显示占位；损坏或请求失败不能视为缺省。
      if (!res.ok) throw new Error(`素材帧信息读取失败：${s.def.id}（HTTP ${res.status}）`);
      const meta = await res.json();
      if (
        !Number.isInteger(meta.count) ||
        meta.count <= 0 ||
        meta.fps !== state.fps ||
        (meta.still === true && meta.count !== 1)
      ) {
        throw new Error(`素材帧信息无效：${s.def.id}`);
      }
      s.count = meta.count;
      s.still = meta.still === true || meta.count === 1;
      s.frameBytes = Number.isInteger(meta.width) && Number.isInteger(meta.height)
        ? meta.width * meta.height * 4 + 65536 : 0;
    }
  }
  await mount();
  let frameCache;
  function frameUrl(s, n) {
    if (!isVisual(s) || !s.count) return null;
    const st = slotTime(s.def.id, n / state.fps);
    if (st === null || st === undefined) return null;
    const idx = s.still ? 0 : kit.clamp(Math.floor(st * state.fps + 1e-6), 0, s.count - 1);
    return { idx, url: `${framesBase}/${s.def.id}/${pad6(idx + 1)}.${s.def.alpha ? 'png' : 'jpg'}` };
  }
  window.addEventListener('pagehide', () => frameCache?.dispose(), { once: true });
  window.__lk = {
    info: {
      template: TEMPLATE_ID,
      version: state.manifest.version,
      width: (state.activeCanvas || state.manifest.canvas).width,
      height: (state.activeCanvas || state.manifest.canvas).height,
      fps: state.fps,
      duration: state.duration,
      frames: Math.round(state.duration * state.fps),
      audio: state.manifest.audio || null,
      // 音频从素材的第几秒开始（可能为负：表示成片开头先留空白）。由模板的 slotTime(音频槽位, 0) 决定。
      audio_start: state.manifest.audio ? (slotTime(state.manifest.audio.source, 0) ?? 0) : 0,
    },
    prefetchStats: () => frameCache?.stats() || null,
    async renderFrame(n, externalCommit = false, { prefetchBytes = 0, nextFrame } = {}) {
      if (!Number.isInteger(n) || n < 0 || n >= window.__lk.info.frames) throw new Error(`导出帧号越界：${n}`);
      const t = n / state.fps;
      if (!frameCache && Number.isSafeInteger(prefetchBytes) && prefetchBytes > 0) {
        frameCache = createFramePrefetch({
          maxBytes: Math.min(64 * 1024 ** 2, prefetchBytes), load(url) {
            const image = new Image(), abort = new AbortController();
            let blobUrl, disposed = false;
            image.decoding = 'async';
            const promise = (async () => {
              const response = await fetch(url, { signal: abort.signal });
              if (!response.ok) throw new Error(`素材帧读取失败（HTTP ${response.status}）`);
              const blob = await response.blob();
              if (disposed) throw new Error('素材预取已释放');
              blobUrl = URL.createObjectURL(blob); image.src = blobUrl;
              await image.decode(); return image;
            })();
            return { promise, dispose() { disposed = true; abort.abort(); image.src = ''; if (blobUrl) URL.revokeObjectURL(blobUrl); } };
          }
        });
      }
      const targets = Object.values(state.slots).map(s => ({ s, current: frameUrl(s, n), next: Number.isInteger(nextFrame) && nextFrame < window.__lk.info.frames ? frameUrl(s, nextFrame) : null }));
      frameCache?.retain(targets.flatMap(({ current, next }) => [current?.url, next?.url].filter(Boolean)));
      // 优先预留当前帧，再为每个槽位预取至多下一帧；预取不会改变DOM或模板时间。
      const currentLoads = new Map(targets.filter(v => v.current).map(({ s, current }) => [s, frameCache?.get(current.url, s.frameBytes)]));
      for (const { s, next } of targets) if (next) frameCache?.get(next.url, s.frameBytes);
      await Promise.all(
        targets.map(async ({ s, current }) => {
          if (!current) return;
          const { idx, url } = current;
          if (idx === s.lastIdx) return;
          try {
            const loaded = await currentLoads.get(s);
            if (loaded) await applyDecodedImage(s.media, loaded);
            else { s.media.src = url; await s.media.decode(); }
            s.lastIdx = idx;
          } catch {
            throw new Error(`缺少帧：槽位 ${s.def.id} 素材第 ${idx} 帧`);
          }
        }),
      );
      state.t = t;
      state.instance.renderFrame(t);
      // 直接截图宿主负责提交绘制；兼容路径仍等浏览器刷新，普通预览不受影响。
      if (externalCommit !== true) {
        await raf();
        await raf();
      }
      return true;
    },
  };
}

// ---------------- 预览模式 ----------------

function clockSlot() {
  const m = state.manifest;
  const id = m.clock || (m.duration?.mode === 'slot' ? m.duration.slot : null);
  const s = id && state.slots[id];
  return s && hasMedia(s) ? s : null;
}

function applyEditingAudio(start) {
  if (MODE !== 'preview') return;
  const clock = clockSlot(); if (!clock || !isTimedMediaEl(clock) || !state.timeMap) return;
  const media = clock.media, value = state.timeMap.at(media.currentTime); media.preservesPitch = true; media.playbackRate = value.speed;
  if (start && !state.audioGain) {
    try {
      const context = new AudioContext(), source = context.createMediaElementSource(media), gain = context.createGain(); source.connect(gain); gain.connect(context.destination); state.audioContext = context; state.audioGain = gain; media.volume = 1;
      window.addEventListener('pagehide', () => void context.close(), { once: true });
      document.addEventListener('pointerdown', () => void context.resume().catch(() => { }));
    } catch { showPreviewNotice('原片音量增强未能启用，请检查系统音频组件。'); }
  }
  if (state.audioGain) { state.audioGain.gain.value = value.gain; media.volume = 1; if (start) void state.audioContext.resume().catch(() => { }); }
  else media.volume = Math.min(1, value.gain);
}
function clockTime() {
  const c = clockSlot();
  if (c && isTimedMediaEl(c)) return state.timeMap ? state.timeMap.toOutput(c.media.currentTime) : c.media.currentTime;
  if (!state.playing) return state.clockOffset;
  return state.clockOffset + (performance.now() - state.clockStart) / 1000;
}

/** 让非主时钟的素材跟上模板要求的时间。scrub=true 表示拖动或暂停时的精确定位。 */
function syncSlots(t, scrub) {
  applyEditingAudio(false);
  const c = clockSlot();
  for (const s of Object.values(state.slots)) {
    if (!hasMedia(s) || s === c || !isTimedMediaEl(s)) continue;
    const st = slotTime(s.def.id, t);
    const m = s.media;
    if (state.timeMap && s.def.kind !== 'audio') { m.preservesPitch = true; m.playbackRate = state.timeMap.at(state.timeMap.toSource(t)).speed; }
    if (st === null || st === undefined) {
      if (!m.paused) m.pause();
      continue;
    }
    const target = Math.min(st, Math.max(0, (m.duration || st) - 0.05));
    if (scrub || !state.playing) {
      if (!m.paused) m.pause();
      if (Math.abs(m.currentTime - target) > 0.02) m.currentTime = target;
    } else if (m.paused) {
      m.currentTime = target;
      m.play().catch(() => { });
    } else if (Math.abs(m.currentTime - target) > 0.3) {
      m.currentTime = target;
    }
  }
}

function seek(t) {
  t = kit.clamp(t, 0, state.duration);
  const c = clockSlot();
  if (c && isTimedMediaEl(c)) c.media.currentTime = state.timeMap ? state.timeMap.toSource(t) : t;
  state.clockOffset = t;
  state.clockStart = performance.now();
  state.t = t;
  state.instance?.renderFrame(t);
  syncSlots(t, true);
  updateTransport();
}

function setPlaying(on) {
  const c = clockSlot();
  state.playing = on;
  if (on) {
    applyEditingAudio(true);
    if (state.t >= state.duration - 0.05) seek(0);
    state.clockOffset = state.t;
    state.clockStart = performance.now();
    if (c && isTimedMediaEl(c)) c.media.play().catch(() => { setPlaying(false); sendHost('播放未能开始，请再次点击播放。'); });
    syncSlots(state.t, false);
  } else {
    for (const s of Object.values(state.slots)) if (hasMedia(s) && s.media.pause) s.media.pause();
    if (!c) state.clockOffset = state.t;
  }
  document.getElementById('play').textContent = on ? '暂停' : '播放';
  sendHost();
}

function updateTransport() {
  if (performance.now() - lastHostUpdate > 60) { lastHostUpdate = performance.now(); sendHost(); }
  const slider = document.getElementById('seek');
  slider.max = state.duration;
  slider.value = state.t;
  document.getElementById('time').textContent = `${state.t.toFixed(2)} / ${state.duration.toFixed(2)} 秒 · 第 ${Math.round(
    state.t * state.fps,
  )} 帧`;
}

function loop() {
  if (state.playing) {
    state.t = clockTime();
    if (state.t >= state.duration) {
      if (query.get('demo') === '1' && !matchMedia('(prefers-reduced-motion: reduce)').matches) { seek(0); setPlaying(true); } else { state.t = state.duration; setPlaying(false); }
    }
    state.instance?.renderFrame(state.t);
    syncSlots(state.t, false);
    updateTransport();
  }
  requestAnimationFrame(loop);
}

function fitStage() {
  const vp = document.getElementById('viewport');
  const stage = document.querySelector('.lk-stage');
  const { width, height } = state.activeCanvas || state.manifest.canvas;
  const s = Math.max(.01, Math.min((vp.clientWidth - 24) / width, (vp.clientHeight - (HOST_CONTROLS ? 24 : 72)) / height));
  stage.style.transform = `scale(${s})`;
  stage.parentElement.style.width = width * s + 'px';
  stage.parentElement.style.height = height * s + 'px';
}

let remountTimer = 0;
function scheduleRemount() {
  clearTimeout(remountTimer);
  remountTimer = setTimeout(async () => {
    const wasPlaying = state.playing;
    if (wasPlaying) setPlaying(false);
    await mount();
    if (state.t > state.duration) seek(state.duration);
    if (wasPlaying) setPlaying(true);
  }, 150);
}

function buildInput(def) {
  let input;
  if (def.type === 'boolean') {
    input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = coerce(def, state.params[def.key]);
    input.style.alignSelf = 'flex-start';
  } else if (
    def.type === 'cues' ||
    def.type === 'ranges' ||
    def.type === 'textarea' ||
    def.type === 'segments' ||
    def.type === 'scenes'
  ) {
    input = document.createElement('textarea');
    input.rows = def.rows || (def.type === 'ranges' ? 3 : 7);
    if (def.hint) input.placeholder = def.hint;
    input.value = Object.hasOwn(state.paramDrafts, def.key)
      ? state.paramDrafts[def.key]
      : def.type === 'scenes' && Array.isArray(state.params[def.key])
        ? JSON.stringify(state.params[def.key], null, 2)
        : state.params[def.key];
  } else if (def.type === 'select') {
    input = document.createElement('select');
    for (const opt of def.options) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      input.appendChild(o);
    }
    input.value = state.params[def.key];
  } else if (def.type === 'image') {
    const box = document.createElement('div');
    box.className = 'lk-image';
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = 'image/*';
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.textContent = '清除';
    file.addEventListener('change', () => {
      const f = file.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        state.params[def.key] = reader.result; // data URL，可以随参数 JSON 一起导出
        scheduleRemount();
      };
      reader.readAsDataURL(f);
    });
    clear.onclick = () => {
      state.params[def.key] = '';
      file.value = '';
      scheduleRemount();
    };
    box.append(file, clear);
    return box;
  } else {
    input = document.createElement('input');
    input.type = def.type === 'color' ? 'color' : def.type === 'number' || def.type === 'time' ? 'number' : 'text';
    if (def.type === 'time') input.step = '0.1';
    if (def.step !== undefined) input.step = def.step;
    if (def.min !== undefined) input.min = def.min;
    if (def.max !== undefined) input.max = def.max;
    if (def.max_length) input.maxLength = def.max_length * 2; // 原生 maxlength 按 UTF-16，实际约束在输入时按 Unicode 码点执行。
    input.value = state.params[def.key];
  }
  input.dataset.key = def.key;
  input.addEventListener('input', () => {
    if (def.max_length && input.type === 'text') input.value = Array.from(input.value).slice(0, def.max_length).join('');
    try {
      const value = coerce(def, def.type === 'boolean' ? input.checked : input.value);
      delete state.paramDrafts[def.key];
      delete state.paramErrors[def.key];
      showParamError(def.key);
      if (def.type === 'scenes') showPreviewNotice();
      state.params[def.key] = value;
    } catch (error) {
      state.paramDrafts[def.key] = input.value;
      state.paramErrors[def.key] = error.message;
      showParamError(def.key);
      return;
    }
    scheduleRemount();
  });
  return input;
}

function showParamError(key) {
  const input = document.querySelector(`[data-key="${key}"]`);
  const message = document.getElementById(`param-error-${key}`);
  const error = state.paramErrors[key] || '';
  input?.setAttribute('aria-invalid', error ? 'true' : 'false');
  if (message) {
    message.textContent = error;
    message.hidden = !error;
  }
}

function showPreviewNotice(message = '') {
  let notice = document.getElementById('preview-notice');
  if (!notice) {
    notice = document.createElement('p');
    notice.id = 'preview-notice';
    notice.className = 'lk-preview-notice';
    notice.setAttribute('role', 'status');
    document.getElementById('viewport').prepend(notice);
  }
  notice.textContent = message;
  notice.hidden = !message;
}

function buildForm() {
  const form = document.getElementById('params');
  form.innerHTML = '';
  const groups = new Map();
  for (const def of state.manifest.params) {
    const g = def.group || '参数';
    if (!groups.has(g)) {
      const fs = document.createElement('fieldset');
      const lg = document.createElement('legend');
      lg.textContent = g;
      fs.appendChild(lg);
      form.appendChild(fs);
      groups.set(g, fs);
    }
    const row = document.createElement('label');
    row.className = 'lk-field';
    const name = document.createElement('span');
    name.textContent = def.label + (def.max_length ? `（最多 ${def.max_length} 字）` : '');
    row.appendChild(name);
    const input = buildInput(def);
    row.appendChild(input);
    if (def.type === 'scenes') {
      const error = document.createElement('small');
      error.id = `param-error-${def.key}`;
      error.className = 'lk-param-error';
      error.setAttribute('role', 'status');
      error.textContent = state.paramErrors[def.key] || '';
      error.hidden = !error.textContent;
      input.setAttribute('aria-describedby', error.id);
      input.setAttribute('aria-invalid', error.textContent ? 'true' : 'false');
      row.appendChild(error);
    }
    if (def.hint && !['cues', 'ranges', 'segments', 'scenes', 'textarea'].includes(def.type)) {
      const hint = document.createElement('small');
      hint.textContent = def.hint;
      row.appendChild(hint);
    } else if (def.help) {
      const hint = document.createElement('small');
      hint.textContent = def.help;
      row.appendChild(hint);
    }
    groups.get(g).appendChild(row);
  }
}

function buildSlotPickers() {
  const box = document.getElementById('slots');
  box.innerHTML = '';
  for (const s of Object.values(state.slots)) {
    const row = document.createElement('label');
    row.className = 'lk-field';
    const audio = s.def.kind === 'audio';
    const label = document.createElement('span');
    label.textContent = (s.def.label || s.def.id) + (s.def.alpha ? '（透明背景）' : '') + (s.def.optional ? '（可选）' : '');
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = audio ? 'audio/*' : s.def.kind === 'media' ? 'image/*,video/*' : 'video/*';
    const error = document.createElement('small');
    error.className = 'lk-param-error';
    error.setAttribute('role', 'status');
    error.hidden = true;
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file) return;
      const url = URL.createObjectURL(file);
      error.hidden = true;
      try {
        const kind =
          s.def.kind === 'media' && (file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(file.name))
            ? 'image'
            : 'video';
        await loadSlotSource(s, url, kind);
        await mount();
        seek(s.def.id === 'main' ? 0 : Math.min(state.t, state.duration));
        fitStage();
      } catch (failure) {
        error.textContent = failure.message;
        error.hidden = false;
        await mount();
      } finally {
        // 视频还会继续读取 blob；替换/清除时由 clearSlot 释放。
        if (s.sourceUrl === url) s.ownedSourceUrl = url;
        else URL.revokeObjectURL(url);
      }
    });
    row.append(label, input, error);
    box.appendChild(row);
  }
}

function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function buildTemplatePicker() {
  const sel = document.getElementById('tpl-select');
  if (!sel) return;
  sel.value = TEMPLATE_ID;
  sel.onchange = () => {
    location.search = `?t=${sel.value}`;
  };
}

async function applyPreviewParams(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('参数文件格式不正确');
  if (payload.template && payload.template !== TEMPLATE_ID) throw new Error('参数属于另一个模板，请先切换模板');
  const given = payload.params || payload;
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw new Error('参数文件格式不正确');
  const next = { ...state.params };
  const scenesDef = state.manifest.params.find((def) => def.type === 'scenes');
  const legacy = !!scenesDef && Object.hasOwn(given, 'segments') && !Object.hasOwn(given, scenesDef.key);
  for (const def of state.manifest.params) {
    try {
      if (legacy && def === scenesDef) next[def.key] = coerce(def, def.default);
      else if (Object.hasOwn(given, def.key)) next[def.key] = coerce(def, given[def.key]);
      else if (def.type === 'boolean') next[def.key] = coerce(def, def.default);
    } catch (error) {
      state.paramDrafts[def.key] = typeof given[def.key] === 'string' ? given[def.key] : JSON.stringify(given[def.key], null, 2);
      state.paramErrors[def.key] = error.message;
      buildForm();
      showPreviewNotice(error.message);
      return false;
    }
  }
  next.subtitles_enabled = projectSubtitleEnabled(state.params.subtitles_enabled, given);
  const normalized = normalizeTemplateTimes(state.manifest, next);
  const editing = normalizeEditing(payload.editing ?? state.editing), sourceAt = state.timeMap?.toSource(state.t) ?? state.t;
  setPlaying(false);
  state.params = normalized; state.editing = editing;
  state.paramDrafts = {};
  state.paramErrors = {};
  showPreviewNotice(legacy ? '参数版本较旧：原 segments 已改用默认场景，请检查后再导出。' : '');
  buildForm();
  await mount();
  seek(Math.min(state.timeMap.toOutput(sourceAt), state.duration));
  fitStage();
  return true;
}

function clearSlot(slot) {
  const elements = new Set([slot.media, slot.video, slot.img]);
  for (const element of elements) {
    if (!element) continue;
    if (typeof element.pause === 'function') element.pause();
    element.removeAttribute('src');
    if (typeof element.load === 'function') element.load();
  }
  if (slot.ownedSourceUrl) URL.revokeObjectURL(slot.ownedSourceUrl);
  if (slot.stillUrl) URL.revokeObjectURL(slot.stillUrl);
  slot.ownedSourceUrl = slot.stillUrl = slot.sourceUrl = null;
  if (slot.video) slot.media = slot.video;
  if (slot.img) slot.img.style.display = 'none';
  if (slot.video) slot.video.style.display = '';
  slot.still = false;
}

async function loadStillImage(slot, sourceUrl) {
  // Blob -> ImageBitmap 明确取动画图片首帧，避免 GIF/WebP 在预览中自行播放。
  const response = await fetch(sourceUrl);
  if (!response.ok) throw new Error('无法读取图片，请检查格式');
  const bitmap = await createImageBitmap(await response.blob());
  try {
    const scale = Math.min(
      1,
      Math.max(state.manifest.canvas.width, state.manifest.canvas.height) / Math.max(bitmap.width, bitmap.height),
    );
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw new Error('无法读取图片，请检查格式');
    slot.stillUrl = URL.createObjectURL(png);
    slot.media.src = slot.stillUrl;
    await slot.media.decode();
  } finally {
    bitmap.close();
  }
}

async function loadSlotSource(slot, sourceUrl, kind = 'video') {
  if (kind === 'image' && slot.def.kind !== 'media') throw new Error('这个位置需要视频素材');
  setPlaying(false);
  clearSlot(slot);
  slot.sourceUrl = sourceUrl;
  if (slot.def.kind === 'media') {
    slot.still = kind === 'image';
    slot.media = slot.still ? slot.img : slot.video;
    slot.img.style.display = slot.still ? '' : 'none';
    slot.video.style.display = slot.still ? 'none' : '';
  }
  try {
    if (slot.still) await loadStillImage(slot, sourceUrl);
    else
      await new Promise((resolve, reject) => {
        const media = slot.media;
        const timeout = setTimeout(() => finish(new Error('素材加载超时')), 30000);
        const loaded = () => finish();
        const failed = () => finish(new Error('无法读取素材，请检查格式'));
        function finish(error) {
          clearTimeout(timeout);
          media.removeEventListener('loadedmetadata', loaded);
          media.removeEventListener('error', failed);
          if (error) reject(error);
          else resolve();
        }
        media.addEventListener('loadedmetadata', loaded, { once: true });
        media.addEventListener('error', failed, { once: true });
        media.src = sourceUrl;
        media.load();
      });
  } catch (error) {
    clearSlot(slot);
    throw error;
  }
}

function localMaterialUrl(value, binding = false) {
  const address = new URL(value, location.href);
  const prefixes = binding
    ? [RESOURCE_PREFIX + 'assets/', RESOURCE_PREFIX + 'materials.json']
    : [RESOURCE_PREFIX + 'assets/'];
  if (address.origin !== location.origin || !prefixes.some((prefix) => address.pathname.startsWith(prefix)))
    throw new Error('请使用当前任务内的素材');
  return address.href;
}

async function loadPreviewMedia(sourceUrl, slotId = 'main', options = {}) {
  const address = localMaterialUrl(sourceUrl);
  const slot = state.slots[slotId];
  if (!slot?.media) throw new Error('模板没有对应素材位置');
  await loadSlotSource(slot, address, options.kind || 'video');
  await mount();
  seek(slotId === 'main' ? 0 : Math.min(state.t, state.duration));
  fitStage();
}

async function loadMaterials(source) {
  if (!Object.values(state.slots).length) return;
  let payload = source;
  if (typeof source === 'string') {
    const response = await fetch(localMaterialUrl(source, true));
    if (!response.ok) throw new Error('附加素材读取失败');
    payload = await response.json();
  }
  const materials = Array.isArray(payload) ? payload : payload?.materials;
  if (!Array.isArray(materials) || materials.length > 16) throw new Error('附加素材最多 16 项');
  const ids = new Set();
  const bindings = materials.map((material) => {
    if (!material || typeof material !== 'object') throw new Error('附加素材绑定无效');
    const slotId = material.slotId || material.id;
    const slot = state.slots[slotId];
    if (
      !/^[a-z][a-z0-9_]{0,31}$/.test(slotId) ||
      !slot ||
      ids.has(slotId) ||
      !(slot.def.kind === 'media' ? ['image', 'video'] : [slot.def.kind]).includes(material.kind)
    )
      throw new Error('附加素材绑定无效');
    ids.add(slotId);
    return { slot, kind: material.kind, address: localMaterialUrl(material.contentUrl) };
  });
  setPlaying(false);
  for (const slot of Object.values(state.slots)) if (slot.def.id !== 'main') clearSlot(slot);
  for (const binding of bindings) await loadSlotSource(binding.slot, binding.address, binding.kind);
  await mount();
  seek(Math.min(state.t, state.duration));
  fitStage();
}

function initialPreviewTime() {
  const main = state.slots.main;
  return main && hasMedia(main) ? 0 : state.duration * 0.35;
}

async function setupPreview() {
  if (query.get('embedded') === '1') document.body.classList.add('lk-embedded');
  if (HOST_CONTROLS) document.body.classList.add('lk-host-controls');
  const subtitleOverride = query.get('subtitles');
  if (
    !query.get('params') &&
    ['1', '0'].includes(subtitleOverride) &&
    state.manifest.params.some((def) => def.key === 'subtitles_enabled' && def.type === 'boolean')
  ) {
    state.params.subtitles_enabled = subtitleOverride === '1';
  }
  document.getElementById('tpl-name').textContent = `${state.manifest.name} · v${state.manifest.version}`;
  document.getElementById('tpl-desc').textContent = state.manifest.description || '';
  buildTemplatePicker();
  buildSlotPickers();
  buildForm();
  document.getElementById('play').onclick = () => setPlaying(!state.playing);
  const slider = document.getElementById('seek');
  slider.step = 1 / state.fps;
  slider.addEventListener('input', () => {
    if (state.playing) setPlaying(false);
    seek(Number(slider.value));
  });
  document.getElementById('export-params').onclick = () =>
    download(
      `${TEMPLATE_ID}-params.json`,
      JSON.stringify({ template: TEMPLATE_ID, version: state.manifest.version, params: state.params }, null, 2),
    );
  document.getElementById('import-params').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const json = JSON.parse(await f.text());
      await applyPreviewParams(json);
    } catch {
      showPreviewNotice('参数文件无法读取，预览保留上一次有效结果。请检查 JSON 格式和模板。');
    }
  });
  document.getElementById('reset-params').onclick = async () => {
    state.params = defaultParams(state.manifest);
    state.paramDrafts = {};
    state.paramErrors = {};
    showPreviewNotice();
    buildForm();
    await mount();
    seek(initialPreviewTime());
  };
  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea, select')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      setPlaying(!state.playing);
    } else if (e.code === 'ArrowRight') seek(state.t + (e.shiftKey ? 1 : 1 / state.fps));
    else if (e.code === 'ArrowLeft') seek(state.t - (e.shiftKey ? 1 : 1 / state.fps));
  });
  window.addEventListener('resize', fitStage);
  // 调试用：控制台 __lkPreview.seek(秒)
  window.__lkPreview = { seek, state, setPlaying, applyParams: applyPreviewParams, loadMedia: loadPreviewMedia, loadMaterials };
  let pendingParams = null, updating = false, lastParams = '';
  window.addEventListener('message', async (event) => {
    if (event.source !== parent || (hostOrigin && event.origin !== hostOrigin)) return;
    if (event.data?.type === 'likeai-preview-command') {
      if (event.data.action === 'connect') { hostOrigin = event.origin; sendHost(); return; }
      if (!hostOrigin || !hostReady) return;
      if (event.data.action === 'guides') { editGuides = event.data.enabled === true; updateEditGuides(); return; }
      if (event.data.action === 'seek') void hostSeek(event.data.frame);
      else if (event.data.action === 'step' && [-1, 1].includes(event.data.frame)) void hostSeek((seekTarget ?? displayedFrame) + event.data.frame);
      else if (event.data.action === 'pause') setPlaying(false);
      else if (event.data.action === 'play') { ++seekSequence; seekTarget = null; setPlaying(true); }
      return;
    }
    if (event.data?.type !== 'likeai-template-params' || event.data.templateId !== TEMPLATE_ID || !hostReady) return;
    const fingerprint = JSON.stringify(event.data.params); if (fingerprint === lastParams) return; lastParams = fingerprint;
    pendingParams = event.data.params;
    if (updating) return;
    updating = true;
    try {
      while (pendingParams) { const next = pendingParams; pendingParams = null; try { await applyPreviewParams(next); showPreviewNotice(); } catch { showPreviewNotice('参数暂不完整，保留上次有效画面。'); } }
    } finally { updating = false; updateEditGuides(); }
  });
  await mount();
  if (query.get('media')) await loadPreviewMedia(query.get('media'));
  if (Object.values(state.slots).some((slot) => slot.def.id !== 'main')) {
    if (query.get('materials')) await loadMaterials(query.get('materials'));

  }
  if (query.get('params')) {
    const address = new URL(query.get('params'), location.href);
    if (address.origin !== location.origin || !address.pathname.startsWith(RESOURCE_PREFIX))
      throw new Error('参数地址须属于当前任务');
    const response = await fetch(address);
    if (!response.ok) throw new Error('参数读取失败');
    try {
      await applyPreviewParams(await response.json());
    } catch {
      showPreviewNotice('参数文件无法读取，已保留默认预览。请检查 JSON 格式和模板。');
    }
  }
  seek(query.get('demo') === '1' || HOST_CONTROLS ? 0 : initialPreviewTime());
  fitStage();
  requestAnimationFrame(loop);
  hostReady = true; sendHost();
  if (query.get('demo') === '1' && !matchMedia('(prefers-reduced-motion: reduce)').matches) setPlaying(true);
  if (parent !== window) parent.postMessage({ type: 'likeai-template-ready' }, '*');
}

async function main() {
  state.manifest = await (await fetch(BASE + 'manifest.json')).json();
  state.fps = state.manifest.canvas.fps || 30;
  state.params = defaultParams(state.manifest);
  if (query.get('params')) {
    const address = new URL(query.get('params'), location.href);
    if (address.origin !== location.origin || !address.pathname.startsWith(RESOURCE_PREFIX)) throw new Error('参数地址须属于当前任务');
    const response = await fetch(address);
    if (!response.ok) throw new Error('参数读取失败');
    const input = await response.json();
    state.editing = normalizeEditing(input.editing);
    if (MODE === 'preview' && Number.isFinite(input.preview_main_seconds) && input.preview_main_seconds > 0) {
      state.previewMainSeconds = input.preview_main_seconds;
    }
    if (MODE === 'export' && Number.isFinite(input.source_duration) && input.source_duration > 0) state.preparedSourceDuration = input.source_duration;
    for (const def of state.manifest.params) if (Object.hasOwn(input.params || input, def.key)) state.params[def.key] = coerce(def, (input.params || input)[def.key]);
    state.params.subtitles_enabled = projectSubtitleEnabled(state.params.subtitles_enabled, input.params || input);
  }
  if (state.manifest.styles) await Promise.all(state.manifest.styles.map((s) => loadCss(BASE + s)));
  state.module = await import('../' + BASE + (state.manifest.entry || 'template.js'));
  const stage = document.querySelector('.lk-stage');
  const initialCanvas = resolveTemplateCanvas(state.manifest, state.params);
  state.activeCanvas = initialCanvas;
  stage.style.width = initialCanvas.width + 'px';
  stage.style.height = initialCanvas.height + 'px';
  buildSlots();
  if (MODE === 'export') await setupExport();
  else await setupPreview();
}

const ready = main().catch((err) => {
  console.error(err);
  if (MODE === 'preview' && parent !== window) parent.postMessage({ type: 'likeai-preview-error' }, '*');
  document.body.dataset.error = String(err && err.message ? err.message : err);
  throw err;
});
window.__lkReady = ready;
