// 预览配置只在交互预览入口解析，代理路径和分段缓存均不回填到工程。
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { compositionGraph } = require('./clipRender.cjs');
const { graphicIdentity, imagePath, requireGraphicText } = require('./graphics.cjs');
const { validateGraphics, graphicMotionFrames } = require('./runtime/graphics.js');
const { timelineFps } = require('./clipClock.cjs');
const { renderSize, timelineProjection } = require('./timeline.cjs');
const { sliceTimeline } = require('./timelineSlice.cjs');
const { runMediaTool } = require('./media-process.cjs');
const { videoArgs, toolIdentity } = require('./media-encoding.cjs');
const { hashFile, keyFor, cachedMedia, readCachedMedia, hasPreviewWindow } = require('./media-cache.cjs');
const { preparePreviewProxy } = require('./prepared-media.cjs');

function previewSettings(value) {
  if (value === undefined) return { proxy: false, maxSide: 720 };
  if (
    !value ||
    typeof value.proxy !== 'boolean' ||
    ![360, 540, 720, 1080].includes(value.maxSide) ||
    (value.alphaView !== undefined && !['grid', 'matte'].includes(value.alphaView)) ||
    Object.keys(value).some((key) => !['proxy', 'maxSide', 'alphaView'].includes(key))
  )
    throw Error('预览设置无效，请重新选择预览清晰度。');
  return {
    proxy: value.proxy,
    maxSide: value.maxSide,
    ...(value.alphaView && { alphaView: value.alphaView }),
  };
}

// 预览按短窗口合成，密集切点时收至第 25 个输入之前。只有可无损切片的工程才分块。
// 字幕由页面按全片时间绘制，跨窗词时码不影响画面缓存。
function planWindows(job, probes, fps, total, describe) {
  const { timeline, assets, editing } = job;
  const maxInputs = 24;
  const unit = 3 * fps;
  const { version, width, height, tracks, clips, master, adjustments, graphics } = timeline;
  const source = {
    timeline: { version, width, height, fps, tracks, clips, master, adjustments, graphics },
    assets,
    editing: { automation: editing.automation, captions: [] },
    subtitles: false,
  };
  const images = graphics?.filter((graphic) => graphic.kind === 'image' && !graphic.disabled) ?? [];
  const ordered = [...clips, ...images].sort((left, right) => left.start - right.start);
  const graphicCuts =
    graphics?.flatMap((graphic) => {
      const motion = graphicMotionFrames(graphic);
      const end = graphic.start + graphic.duration;
      return [
        graphic.start,
        graphic.start + (graphic.entrance ? motion : 0),
        end - (graphic.exit ? motion : 0),
        end,
      ];
    }) ?? [];
  const slice = (start, end) => sliceTimeline(source, start, end, probes);
  const windows = [];
  for (let start = 0; start < total;) {
    const active = ordered.filter((clip) => clip.start + clip.duration > start);
    const limit = Math.min(total, active[maxInputs]?.start ?? total);
    if (limit <= start) return;
    // 回到工程帧网格，局部避开转场等切点时不挪动后面的窗口。
    let end = Math.min(limit, (Math.floor(start / unit) + 1) * unit);
    let part = slice(start, end);
    if (!part) {
      const cuts = active
        .slice(0, maxInputs)
        .map((clip) => clip.start + clip.duration)
        .concat(graphicCuts)
        .filter((frame) => frame > start && frame <= limit && frame <= start + 2 * unit)
        .sort((a, b) => Math.abs(a - end) - Math.abs(b - end));
      for (const cut of cuts) {
        part = slice(start, cut);
        if (part) {
          end = cut;
          break;
        }
      }
    }
    if (!part) return;
    // 长工程只记边界，不在每个窗口常驻一份轨道、调色表及工程元数据。
    windows.push({ start, end, ...describe(part) });
    start = end;
  }
  return { windows, slice };
}

function sourceStamp(file) {
  const stat = fs.statSync(file, { bigint: true });
  if (!stat.isFile()) throw Error('原素材不是普通文件。');
  return JSON.stringify([
    fs.realpathSync(file),
    ...[stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String),
  ]);
}

function snapshotPreviewSources(job) {
  const files = new Set(job.timeline.clips.map(({ asset }) => job.assets[asset].path));
  for (const graphic of validateGraphics(job.timeline.graphics, timelineFps(job.timeline))) {
    if (graphic.kind === 'image') files.add(imagePath(job.assets, graphic.asset));
  }
  return new Map(Array.from(files, (file) => [file, sourceStamp(file)]));
}

// 每个窗口从关键帧起独立编码画面，只在首次定位时丢弃窗内前缀。声音保留精确数量的 PCM 采样。
async function encodeWindow(inputs, graph, total, skip, video, directory, signal, picture, sound) {
  const { fps } = video;
  if (skip) {
    graph.push(`${picture}trim=start_frame=${skip},setpts=PTS-STARTPTS[picture]`);
    graph.push(`${sound}atrim=start_sample=${skip * (48000 / fps)},asetpts=PTS-STARTPTS[sound]`);
  }
  fs.writeFileSync(path.join(directory, 'preview.graph'), graph.join(';\n'));
  const progress = await runMediaTool(
    process.env.LIKEAI_FFMPEG || 'ffmpeg',
    [
      ...inputs,
      '-xerror',
      '-/filter_complex',
      'preview.graph',
      '-progress',
      'pipe:1',
      '-nostats',
      '-map',
      skip ? '[picture]' : picture,
      ...videoArgs('cpu', { ...video, purpose: 'preview', threads: 3 }),
      '-g',
      '6',
      '-bf',
      '0',
      '-map',
      skip ? '[sound]' : sound,
      '-ar',
      '48000',
      '-ac',
      '2',
      '-c:a',
      's302m',
      '-strict',
      'experimental',
      '-sample_fmt',
      's16',
      '-mpegts_flags',
      '+initial_discontinuity',
      '-muxdelay',
      '0',
      '-f',
      'mpegts',
      'segment.ts',
    ],
    { signal, cwd: directory, label: '合成预览分段' }
  );
  const frames = total - skip;
  const encoded = Number([...progress.matchAll(/^frame=(\d+)/gm)].at(-1)?.[1]);
  const bytes = fs.readFileSync(path.join(directory, 'segment.ts'));
  if (encoded !== frames || !bytes.length || bytes.length % 188) throw Error('预览分段音画长度不符。');
  return bytes;
}

async function renderWindow(job, probes, skip, video, work, signal) {
  const { map, total } = timelineProjection(job.timeline, job.assets, job.editing);
  const directory = fs.mkdtempSync(path.join(work, 'window-'));
  try {
    const prepared = await require('./reverseMedia.cjs').reverseMedia(job, probes, directory, signal);
    const { inputs, graph } = compositionGraph(job, probes, map, total, { work: directory, video, prepared });
    return await encodeWindow(inputs, graph, total, skip, video, directory, signal, '[video]', '[audio]');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function seekCachedWindow(segment, frames, skip, video, work, signal) {
  const directory = fs.mkdtempSync(path.join(work, 'seek-'));
  try {
    const file = Buffer.isBuffer(segment) ? path.join(directory, 'cached.ts') : segment;
    if (Buffer.isBuffer(segment)) fs.writeFileSync(file, segment);
    const inputs = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-filter_complex_threads',
      '2',
      '-protocol_whitelist',
      'file',
      '-f',
      'mpegts',
      '-threads',
      '1',
      '-i',
      file,
    ];
    return await encodeWindow(inputs, [], frames, skip, video, directory, signal, '[0:v:0]', '[0:a:0]');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

// 同一请求只启动一个封装进程，按工程帧号重建连续的时间戳，整个流只产生一次 AAC 编码延迟。
async function playWindows(response, fps, windows, load, signal, cancel) {
  signal.throwIfAborted();
  const mux = spawn(
    process.env.LIKEAI_FFMPEG || 'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-xerror',
      '-probesize',
      '262144',
      '-analyzeduration',
      '100000',
      '-f',
      'mpegts',
      '-i',
      'pipe:0',
      '-map',
      '0:v:0',
      '-map',
      '0:a:0',
      '-c:v',
      'copy',
      '-bsf:v',
      `setts=pts=N/${fps}/TB:dts=N/${fps}/TB:duration=1/${fps}/TB`,
      '-video_track_timescale',
      String(fps * 1000),
      '-movie_timescale',
      '48000',
      '-af',
      'asetpts=N/SR/TB',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-f',
      'mp4',
      '-movflags',
      'frag_keyframe+delay_moov+default_base_moof',
      'pipe:1',
    ],
    {
      signal,
      killSignal: 'SIGKILL',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    }
  );
  const closed = new Promise((resolve) => mux.once('close', resolve));
  mux.on('error', cancel);
  mux.stdin.on('error', cancel);
  mux.stdout.on('error', cancel);
  mux.stdout.pipe(response, { end: false });
  const send = (stream, data) =>
    new Promise((resolve, reject) => stream.write(data, (error) => (error ? reject(error) : resolve())));
  try {
    for (const window of windows) {
      signal.throwIfAborted();
      const bytes = await load(window);
      signal.throwIfAborted();
      await send(mux.stdin, bytes);
    }
    mux.stdin.end();
    if ((await closed) !== 0 || signal.aborted) throw Error('预览流已中断。');
    response.end();
  } finally {
    if (mux.exitCode === null && mux.signalCode === null && !mux.killed) mux.kill('SIGKILL');
    await closed;
  }
}

function createPreviewSession(
  job,
  probes,
  { settings, total, work, signal, report, originals, sequenceFiles }
) {
  const fps = timelineFps(job.timeline);
  requireGraphicText(job.timeline.graphics);
  const video = { ...renderSize(job.timeline, true, settings.maxSide), fps, alphaView: settings.alphaView };
  // 代理没有 Alpha，且会将片段入点改写为代理局部帧。主体遮罩必须对齐原素材时钟。
  const originalOnly = new Set(
    job.timeline.clips
      .filter((clip) => {
        const effects = clip.effects;
        return effects?.subjectMask || (!effects?.disabled && (effects?.chroma || effects?.alphaMode));
      })
      .map((clip) => clip.asset)
  );
  for (const [id, streams] of probes) {
    if (
      streams.some(
        (item) =>
          item.codec_type === 'video' &&
          /^(?:yuva|gbrap|rgba|bgra|argb|abgr|ya|pal8|ayuv|vuya)/.test(item.pix_fmt ?? '')
      )
    )
      originalOnly.add(id);
  }
  // 切片检查的是合成输入的采样相位。代理已按工程帧率转成恒帧率，原片仍使用实测帧率。
  const sampling = settings.proxy
    ? new Map(
        [...probes].map(([id, streams]) => [
          id,
          streams.map((stream) =>
            stream.codec_type === 'video' && !originalOnly.has(id)
              ? { ...stream, avg_frame_rate: fps + '/1', r_frame_rate: fps + '/1' }
              : stream
          ),
        ])
      )
    : probes;
  const tool = toolIdentity(process.env.LIKEAI_FFMPEG || 'ffmpeg');
  const plan = planWindows(job, sampling, fps, total, (part) => {
    // 子序列临时文件每轮重新生成。窗口按其内容摘要复用，播放期间仍要检查传递依赖。
    const sources = [
      ...new Set(
        Object.values(part.assets).flatMap(({ path }) => [path, ...(sequenceFiles?.get(path) ?? [])])
      ),
    ];
    const assets = Object.entries(part.assets)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([id, asset]) => [
        id,
        asset.kind,
        asset.duration,
        asset.sha256,
        sequenceFiles?.has(asset.path) ? 'sequence' : originals.get(asset.path),
      ]);
    // 只纳入实际合成窗口。字幕和窗口之外的片段不会使它失效。
    const tracks = part.timeline.tracks.map(({ syncLocked, locked, name, color, height, ...mix }) => mix);
    const composition = JSON.stringify({ ...part.timeline, tracks }, (_name, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]])
          )
        : value
    );
    const identity = ['preview-window-2', tool, settings, composition, assets];
    if (part.timeline.graphics?.length) identity.push(graphicIdentity(part.timeline.graphics));
    return { sources, identity: keyFor(identity) };
  });
  const leases = [];
  const digests = new Map();
  function sourceIsCurrent(file) {
    try {
      return originals.get(file) === sourceStamp(file);
    } catch {
      return false;
    }
  }
  function checkSource(file) {
    if (!sourceIsCurrent(file))
      throw Object.assign(Error('原素材已变化，请重新打开预览。'), { code: 'source_changed' });
  }
  function checkSources(files = originals.keys()) {
    for (const file of files) checkSource(file);
  }
  function releaseProxies() {
    for (const release of leases) release();
    leases.length = 0;
  }
  async function prepare(part = job, activeSignal = signal) {
    activeSignal.throwIfAborted();
    if (!settings.proxy) return { job: part, probes };
    const clips = part.timeline.clips.map((clip) => ({ ...clip }));
    const media = new Map(probes);
    const assets = { ...part.assets };
    // 拆出的原声与画面必须共用同一个代理区间。其余片段按源帧对齐，远距离剪点不连带转码中间空档。
    const ranges = new Map();
    for (const clip of clips) {
      if (
        assets[clip.asset].kind !== 'video' ||
        originalOnly.has(clip.asset) ||
        sequenceFiles?.has(assets[clip.asset].path)
      )
        continue;
      const key = JSON.stringify([clip.asset, clip.detachedFrom ?? clip.id]);
      const range = ranges.get(key) ?? { start: clip.in, end: 0, clips: [] };
      range.start = Math.min(range.start, clip.in);
      range.end = Math.max(range.end, clip.in + (clip.sourceDuration ?? clip.duration));
      range.clips.push(clip);
      ranges.set(key, range);
    }
    let nextSlot = 0;
    const slots = new Map();
    for (const range of ranges.values()) {
      activeSignal.throwIfAborted();
      if (range.clips.every((clip) => clip.disabled)) continue;
      const id = range.clips[0].asset;
      const asset = part.assets[id];
      const unit = 3 * fps;
      const start = Math.floor(range.start / unit) * unit;
      const end = Math.min(Math.ceil(range.end / unit) * unit, Math.floor(asset.duration * fps + 0.01));
      const key = JSON.stringify([asset.path, start, end]);
      let slot = slots.get(key);
      if (!slot) {
        checkSource(asset.path);
        // inspectAssets 已验证工程声明的摘要，无摘要时按文件内容计算一次。
        const sourceDigest =
          asset.sha256 || digests.get(asset.path) || (await hashFile(asset.path, activeSignal));
        digests.set(asset.path, sourceDigest);
        const proxy = await preparePreviewProxy(asset, {
          streams: probes.get(id),
          sourceDigest,
          checkSource,
          start,
          end,
          fps,
          maxSide: settings.maxSide,
          workDir: work,
          signal: activeSignal,
          report,
        });
        leases.push(proxy.cleanup);
        checkSource(asset.path);
        do {
          slot = 'proxy_' + nextSlot++;
        } while (Object.hasOwn(assets, slot));
        slots.set(key, slot);
        assets[slot] = {
          kind: 'video',
          path: proxy.file,
          duration: (end - start) / fps,
          has_audio: proxy.hasAudio,
        };
        media.set(slot, proxy.streams);
      }
      for (const clip of range.clips) {
        clip.asset = slot;
        clip.in -= start;
      }
    }
    activeSignal.throwIfAborted();
    const images = part.timeline.graphics?.filter((graphic) => graphic.kind === 'image') ?? [];
    const bound = Object.fromEntries([...clips, ...images].map(({ asset }) => [asset, assets[asset]]));
    return { job: { ...part, timeline: { ...part.timeline, clips }, assets: bound }, probes: media };
  }
  // 普通播放仍受原有内存限额约束。只有显式预热才占用跨会话的磁盘窗口缓存。
  const segments = new Map();
  let retained = 0;
  let current;
  let loading = false;
  let warming;
  const summary = { supported: !!plan, fps, total };

  function cacheStatus(start, end) {
    const ranges = [];
    const checked = new Map();
    for (const window of plan?.windows ?? []) {
      if (window.end <= start) continue;
      if (window.start >= end) break;
      if (!segments.has(window.start) && !hasPreviewWindow(work, window.identity)) continue;
      if (
        !window.sources.every((file) => {
          if (!checked.has(file)) checked.set(file, sourceIsCurrent(file));
          return checked.get(file);
        })
      )
        continue;
      ranges.push({ start: window.start, end: window.end });
    }
    return { ...summary, ranges };
  }

  function cacheOptions(window, active) {
    return {
      identity: window.identity,
      workDir: work,
      signal: active,
      previewWindow: true,
      validate(file) {
        checkSources(window.sources);
        const bytes = fs.statSync(file).size;
        if (!bytes || bytes % 188) throw Error('预览分段音画长度不符。');
        return { frames: window.end - window.start };
      },
    };
  }

  async function compose(window, skip, directory, active) {
    checkSources(window.sources);
    try {
      const part = plan.slice(window.start, window.end);
      const prepared = await prepare(part, active);
      const bytes = await renderWindow(prepared.job, prepared.probes, skip, video, directory, active);
      checkSources(window.sources);
      return bytes;
    } finally {
      releaseProxies();
    }
  }

  const busy = () => Object.assign(Error('预览正在处理其他区间。'), { code: 'busy' });
  async function prerender(frame, directory, requestSignal) {
    if (!plan) return summary;
    if (warming || loading) throw busy();
    const window = plan.windows.find(({ start, end }) => start <= frame && frame < end);
    const { start, end } = window;
    checkSources(window.sources);
    const controller = new AbortController();
    const active = AbortSignal.any([signal, requestSignal, controller.signal]);
    active.throwIfAborted();
    const inMemory = segments.get(start);
    const result = cachedMedia({
      ...cacheOptions(window, active),
      expectedBytes: 0,
      produce: async (file) => {
        const bytes = inMemory ?? (await compose(window, 0, directory, active));
        active.throwIfAborted();
        fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
      },
    });
    warming = { controller, done: result.catch(() => {}) };
    try {
      const cached = await result;
      try {
        active.throwIfAborted();
        checkSources(window.sources);
        return { ...summary, start, end, reused: cached.cacheHit || !!inMemory };
      } finally {
        cached.cleanup();
      }
    } catch (error) {
      if (controller.signal.aborted && !requestSignal.aborted) throw busy();
      throw error;
    } finally {
      warming = undefined;
    }
  }

  async function stopWarming() {
    const task = warming;
    if (!task) return;
    task.controller.abort();
    await task.done;
  }

  function stream(frame, response, directory) {
    const controller = new AbortController();
    const active = AbortSignal.any([signal, controller.signal]);
    const cancel = () => controller.abort();
    response.once('close', cancel);
    const pending = plan.windows.filter((window) => window.end > frame);
    let completed = 0,
      reused = 0;
    async function load(window) {
      loading = true;
      try {
        await stopWarming();
        return await loadWindow(window);
      } finally {
        loading = false;
      }
    }
    async function loadWindow(window) {
      const { start, end, sources } = window;
      const first = Math.max(frame, start);
      const skip = first - start;
      const key = skip ? first + ':' + end : start;
      checkSources(sources);
      active.throwIfAborted();
      let segment = segments.get(key);
      if (segment) {
        segments.delete(key);
        segments.set(key, segment);
      }
      if (!segment) {
        // 磁盘故障或其他会话正在回收缓存时，仍可按原素材播放。
        let disk;
        try {
          const complete = segments.get(start);
          if (!complete) disk = await readCachedMedia(cacheOptions(window, active));
          const cached = complete ?? disk?.file;
          if (cached)
            segment = skip
              ? await seekCachedWindow(cached, end - start, skip, video, directory, active)
              : await fs.promises.readFile(cached, { signal: active });
        } catch {
          active.throwIfAborted();
        } finally {
          disk?.cleanup();
        }
      }
      const hit = !!segment;
      if (hit) reused++;
      else {
        segment = await compose(window, skip, directory, active);
        active.throwIfAborted();
        segments.set(key, segment);
        retained += segment.length;
        while (retained > 32 * 1024 * 1024) {
          const oldest = segments.keys().next().value;
          retained -= segments.get(oldest).length;
          segments.delete(oldest);
        }
      }
      checkSources(sources);
      completed++;
      report({
        stage: hit ? 'segment-reuse' : 'segment-render',
        total_chunks: pending.length,
        completed_chunks: completed,
        reused_chunks: reused,
        percent: (completed / pending.length) * 100,
      });
      return segment;
    }
    const done = playWindows(response, fps, pending, load, active, cancel).catch(() => response.destroy());
    current = { cancel, done };
  }
  async function stop() {
    current?.cancel();
    await Promise.all([current?.done, stopWarming()]);
  }
  function cleanup() {
    releaseProxies();
    segments.clear();
  }
  return { prepare, checkSources, cleanup, windowed: !!plan, stream, stop, cacheStatus, prerender };
}
module.exports = { previewSettings, createPreviewSession, snapshotPreviewSources, sourceStamp };
