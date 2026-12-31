// 本地画面分析只解码授权素材，输出时间范围、语义特征、透明度或取景轨迹，不写入源文件。
'use strict';
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { probeSource } = require('./analysis-video.cjs');
const { openVision } = require('./visionInference.cjs');
const { snapshotSceneSource, reuseSceneIndex } = require('./sceneIndexCache.cjs');
const { trackSubject } = require('./runtime/subjectTracking.js');
const { validateSubjectMask, decodeSubjectFrame, encodeSubjectFrame } = require('./runtime/subjectMask.js');
const { planFraming } = require('./runtime/autoReframe.js');

function validRegion(region) {
  if (!region || Object.keys(region).length !== 4) return false;
  const { x, y, width, height } = region;
  return (
    [x, y, width, height].every(Number.isFinite) &&
    width >= 1 &&
    height >= 1 &&
    x >= width / 2 - 1e-6 &&
    x <= 100 - width / 2 + 1e-6 &&
    y >= height / 2 - 1e-6 &&
    y <= 100 - height / 2 + 1e-6
  );
}
function validateRequest(asset, request) {
  const { type, fps, detector, start, frames, anchor, region, pace } = request;
  const allowed = {
    dimensions: [],
    scenes: ['ranges'],
    search: ['query', 'queries'],
    subject: ['start', 'frames', 'anchor', 'detector', 'region'],
    reframe: ['start', 'frames', 'pace', 'detector', 'mask'],
  };
  if (
    typeof type !== 'string' ||
    !Object.hasOwn(allowed, type) ||
    Object.keys(request).some((key) => !['type', 'fps', ...allowed[type]].includes(key)) ||
    ![24, 25, 30, 50, 60].includes(fps)
  )
    throw Error('invalid_input');
  if (type === 'search') {
    const single = Object.hasOwn(request, 'query');
    if (single === Object.hasOwn(request, 'queries')) throw Error('invalid_input');
    const queries = single ? [request.query] : request.queries;
    if (!Array.isArray(queries) || !queries.length || queries.length > 20) throw Error('invalid_input');
    for (const query of queries) {
      if (typeof query !== 'string' || !query.trim() || [...query].length > 120 || /\p{Cc}/u.test(query))
        throw Error('invalid_input');
    }
    return queries;
  }
  if (!asset || !['video', 'image'].includes(asset.kind) || typeof asset.path !== 'string' || !asset.path)
    throw Error('invalid_input');
  if (type === 'dimensions' && asset.kind === 'video') return;
  if (type === 'scenes') {
    if (request.ranges !== undefined) {
      if (!Array.isArray(request.ranges) || !request.ranges.length || request.ranges.length > 480)
        throw Error('invalid_input');
      let end = 0;
      for (const range of request.ranges) {
        if (
          !range ||
          Object.keys(range).length !== 2 ||
          !Number.isSafeInteger(range.start) ||
          !Number.isSafeInteger(range.end) ||
          range.start < end ||
          range.end <= range.start ||
          range.end > fps * 3600
        )
          throw Error('invalid_input');
        end = range.end;
      }
    }
    return;
  }
  if (
    ![start, frames].every(Number.isSafeInteger) ||
    start < 0 ||
    frames < 1 ||
    start + frames > fps * 3600 ||
    !['portrait', 'object'].includes(detector)
  )
    throw Error('invalid_input');
  if (
    type === 'subject' &&
    (asset.kind !== 'video' ||
      frames < 2 ||
      frames > 12 * fps ||
      !Number.isSafeInteger(anchor) ||
      anchor < 0 ||
      anchor >= frames ||
      ((detector === 'object' || region !== undefined) && !validRegion(region)))
  )
    throw Error('invalid_input');
  if (type === 'reframe' && !['steady', 'normal', 'fast'].includes(pace)) throw Error('invalid_input');
  if (request.mask !== undefined) validateSubjectMask(request.mask, { in: start, duration: frames }, fps);
}

// 单路顺序读帧，流式背压限制内存。反向只缓冲锚点之前、已缩小且至多 12 秒的范围。
async function* readFrames(asset, range, signal) {
  const { width, height, fps, start, count, step = 1, backward = false } = range;
  const still = asset.kind === 'image';
  const filters = still ? [] : ['setpts=PTS-STARTPTS', 'fps=' + fps, 'trim=end_frame=' + count];
  if (step > 1) filters.push("select='not(mod(n," + step + "))'");
  filters.push('scale=' + width + ':' + height + ':flags=bicubic', 'format=rgb24');
  if (backward) filters.push('reverse');
  const expected = still ? 1 : Math.ceil(count / step);
  const args = [
    '-nostdin',
    '-loglevel',
    'error',
    '-xerror',
    '-threads',
    '2',
    '-protocol_whitelist',
    'file,pipe',
    '-format_whitelist',
    still
      ? 'image2,png_pipe,jpeg_pipe,webp_pipe,bmp_pipe,gif,tiff_pipe,avif,mov'
      : 'mov,matroska,webm,avi,mpeg,mpegts',
    ...(!still ? ['-ss', String((range.inputOffset ?? 0) + start / fps), '-t', String(count / fps)] : []),
    '-i',
    asset.path,
    '-map',
    '0:v:0',
    '-vf',
    filters.join(','),
    '-fps_mode',
    'passthrough',
    '-frames:v',
    String(expected),
    '-f',
    'rawvideo',
    'pipe:1',
  ];
  signal.throwIfAborted();
  const processFrame = spawn(process.env.LIKEAI_FFMPEG || 'ffmpeg', args, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const stop = () => {
    if (processFrame.exitCode === null) processFrame.kill();
  };
  signal.addEventListener('abort', stop, { once: true });
  const finished = once(processFrame, 'close').then(
    ([code]) => code,
    () => -1
  );
  const size = width * height * 3;
  let buffer = Buffer.allocUnsafe(size),
    used = 0,
    index = 0;
  try {
    for await (const chunk of processFrame.stdout) {
      signal.throwIfAborted();
      for (let pos = 0; pos < chunk.length;) {
        const bytes = Math.min(size - used, chunk.length - pos);
        chunk.copy(buffer, used, pos, pos + bytes);
        used += bytes;
        pos += bytes;
        if (used === size) {
          yield { rgb: buffer, frame: start + (backward ? count - 1 - index : index * step) };
          index++;
          used = 0;
          buffer = Buffer.allocUnsafe(size);
        }
      }
    }
    signal.throwIfAborted();
    if ((await finished) !== 0 || index !== expected || used) throw Error('not_ready');
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    await finished;
  }
}

function pictureChange(previous, rgb) {
  if (!previous) return false;
  let difference = 0,
    changed = 0,
    count = 0;
  for (let i = 0; i < rgb.length; i += 51) {
    const distance =
      (Math.abs(previous[i] - rgb[i]) +
        Math.abs(previous[i + 1] - rgb[i + 1]) +
        Math.abs(previous[i + 2] - rgb[i + 2])) /
      3;
    difference += distance;
    changed += Number(distance > 42);
    count++;
  }
  return difference / count > 42 && changed / count > 0.36;
}
async function sceneIndex({ path, kind, sha256 }, request, { root, signal, progress, session, download }) {
  // 异步读取前固定本次已校验的素材和授权范围，避免调用方切换选区后混用。
  const asset = { path, kind, sha256 };
  const { fps } = request;
  const requestedRanges = request.ranges?.map(({ start, end }) => ({ start, end }));
  const snapshot = await snapshotSceneSource(asset, signal);
  const info =
    kind === 'image'
      ? { duration: 5, inputOffset: 0 }
      : await probeSource(path, signal, { editingSource: true });
  snapshot.assertCurrent();
  const { duration, inputOffset = 0 } = info;
  const count = Math.floor(duration * fps + 0.01);
  if (!Number.isSafeInteger(count) || count < 1 || count > 3600 * fps) throw Error('invalid_input');
  const ranges = requestedRanges ?? [{ start: 0, end: count }];
  if (ranges.at(-1).end > count) throw Error('snapshot_stale');
  const scope = { fps, frames: count, ranges, inputOffset, snapshot };
  return reuseSceneIndex(asset, scope, signal, progress, async () => {
    const model = session ?? (await openVision(root, 'vision-scenes', signal, download));
    try {
      return await describeScenes(asset, fps, ranges, inputOffset, model, signal, progress);
    } finally {
      if (!session) await model.close();
    }
  });
}
async function describeScenes(asset, fps, ranges, inputOffset, model, signal, progress) {
  const total = ranges.reduce((sum, range) => sum + range.end - range.start, 0);
  const step = Math.max(1, Math.round(fps / 4), Math.ceil(total / 480));
  const scenes = [];
  let previous,
    group = [],
    startFrame = 0;
  async function record(endFrame) {
    if (!group.length) return;
    const middle = group[Math.floor(group.length / 2)];
    const frames =
      group.length < 3
        ? [middle]
        : [group[Math.floor(group.length * 0.15)], middle, group[Math.floor(group.length * 0.85)]];
    const description = await model.describe(frames.map((sample) => sample.rgb));
    signal.throwIfAborted();
    scenes.push({ startFrame, endFrame, posterFrame: middle.frame, ...description });
    group = [];
    startFrame = endFrame;
  }
  let completed = 0;
  for (const { start, end } of ranges) {
    startFrame = start;
    previous = undefined;
    for await (const sample of readFrames(
      asset,
      { fps, start, count: end - start, step, width: 224, height: 224, inputOffset },
      signal
    )) {
      if (pictureChange(previous, sample.rgb) || sample.frame - startFrame >= Math.max(fps * 6, step * 4))
        await record(sample.frame);
      group.push(sample);
      previous = sample.rgb;
      progress((completed + sample.frame - start) / total);
    }
    await record(end);
    completed += end - start;
  }
  return { scenes };
}
function dimensions(info, detector, small) {
  const max = detector === 'object' ? 320 : small ? 224 : 448;
  const unit = detector === 'object' ? 1 : 32;
  const scale = max / Math.max(info.width, info.height);
  const side = (value) => Math.max(32, Math.round((value * scale) / unit) * unit);
  return { width: side(info.width), height: side(info.height) };
}
async function subjectTrack(asset, request, model, signal, progress) {
  const { fps, start, frames, anchor, detector, region } = request;
  const info = await probeSource(asset.path, signal, { editingSource: true });
  const { width, height } = dimensions(info, detector, false);
  const encoded = new Array(frames),
    uncertainFrames = [];
  let first,
    budget = 8 * 1024 * 1024,
    done = 0;
  const ranges = [
    { start: start + anchor, count: frames - anchor },
    { start, count: anchor, backward: true },
  ];
  for (const range of ranges) {
    if (!range.count) continue;
    let previous = first;
    for await (const { rgb, frame } of readFrames(
      asset,
      { ...range, width, height, fps, inputOffset: info.inputOffset },
      signal
    )) {
      const local = frame - start;
      const alpha = await model.segment(
        rgb,
        width,
        height,
        region ? (previous?.region ?? region) : undefined
      );
      const match = trackSubject(alpha, width, height, local, previous);
      first ??= match;
      previous = match;
      encoded[local] = encodeSubjectFrame(match.alpha);
      budget -= encoded[local].length;
      if (budget < 0) throw Error('mask_too_large');
      if (match.confidence < 0.65) uncertainFrames.push(local);
      progress(++done / frames);
    }
  }
  return {
    mask: { version: 1, start, width, height, frames: encoded, mode: 'cutout', feather: 0, inverted: false },
    uncertainFrames: uncertainFrames.sort((a, b) => a - b),
    width: Math.round(info.width),
    height: Math.round(info.height),
  };
}
function focus(alpha, width, height, portrait) {
  let count = 0,
    x = 0,
    y = 0,
    top = height,
    bottom = 0;
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] < 128) continue;
    const row = Math.floor(i / width);
    x += (i % width) + 0.5;
    y += row + 0.5;
    count++;
    top = Math.min(top, row);
    bottom = Math.max(bottom, row + 1);
  }
  if (
    count < Math.max(12, alpha.length * (portrait ? 0.018 : 0.004)) ||
    count > alpha.length * 0.975 ||
    (portrait && bottom - top < height * 0.13)
  )
    return { x: 0.5, y: 0.5, confidence: 0 };
  // 人像取景优先照顾头肩。纵向主体较小时仍围绕实际质心，避免画面上方留白过多。
  const center = y / count;
  return {
    x: x / count / width,
    y: (portrait ? Math.min(center, top + 0.32 * (bottom - top)) : center) / height,
    confidence: Math.min(1, 0.35 + (count / alpha.length) * 5),
  };
}
async function reframe(asset, request, model, signal, progress) {
  const { fps, start, frames, pace, mask, detector } = request;
  const samples = [];
  const step = Math.max(1, Math.round(fps / 5), Math.ceil(frames / 300));
  if (mask) {
    for (let local = 0; local < frames; local += step) {
      signal.throwIfAborted();
      const frame = start + local;
      const alpha = decodeSubjectFrame(mask.frames[frame - mask.start], mask.width, mask.height);
      samples.push({ frame, ...focus(alpha, mask.width, mask.height, false) });
    }
  } else {
    const info =
      asset.kind === 'image'
        ? { width: 1, height: 1 }
        : await probeSource(asset.path, signal, { editingSource: true });
    const { width, height } = dimensions(info, detector, true);
    let previous;
    for await (const { rgb, frame } of readFrames(
      asset,
      { fps, start, count: frames, step, width, height, inputOffset: info.inputOffset },
      signal
    )) {
      const alpha = await model.segment(rgb, width, height);
      samples.push({
        frame,
        cut: pictureChange(previous, rgb),
        ...focus(alpha, width, height, detector === 'portrait'),
      });
      previous = rgb;
      progress((frame - start) / frames);
    }
  }
  progress(1);
  return {
    track: planFraming(samples, pace, fps),
    samples: samples.length,
    uncertain: samples.filter((row) => row.confidence < 0.18).length,
  };
}
async function analyzeVisual(
  asset,
  request,
  { signal, root = process.env.LYCHEECUT_VISION_DIR, progress = () => {}, session, download }
) {
  signal.throwIfAborted();
  const queries = validateRequest(asset, request);
  if (request.type === 'dimensions') {
    const info = await probeSource(asset.path, signal, { editingSource: true });
    return { width: Math.round(info.width), height: Math.round(info.height) };
  }
  if (request.mask) return reframe(asset, request, undefined, signal, progress);
  if (request.type === 'scenes')
    return sceneIndex(asset, request, { root, signal, progress, session, download });
  const id = request.detector ? 'vision-' + request.detector : 'vision-scenes';
  const model = session ?? (await openVision(root, id, signal, download));
  try {
    if (request.type === 'search') {
      const features = [];
      for (let start = 0; start < queries.length; start += 8) {
        signal.throwIfAborted();
        const batch = queries.slice(start, start + 8);
        const result = await model.embedText(batch);
        signal.throwIfAborted();
        if (!Array.isArray(result) || result.length !== batch.length) throw Error('not_ready');
        for (const feature of result) {
          if (typeof feature !== 'string' || !feature) throw Error('not_ready');
          features.push(feature);
        }
      }
      return Object.hasOwn(request, 'query') ? { feature: features[0] } : { features };
    }
    if (request.type === 'subject') return await subjectTrack(asset, request, model, signal, progress);
    return await reframe(asset, request, model, signal, progress);
  } finally {
    if (!session) await model.close();
  }
}
async function runVisualJob(job, { root = process.env.LYCHEECUT_VISION_DIR, signal, emit = () => {} }) {
  const { request, assets, allowDownload } = job;
  if (
    !request ||
    !assets ||
    typeof allowDownload !== 'boolean' ||
    Object.keys(assets).length !== (request.type === 'search' ? 0 : 1)
  )
    throw Error('invalid_input');
  const asset = assets.source;
  const progress = (fraction) =>
    emit('progress', { stage: 'visual-analysis', percent: Math.round(100 * fraction) });
  const download = allowDownload
    ? ({ percent }) => emit('progress', { stage: 'download-model', percent })
    : undefined;
  const data = await analyzeVisual(asset, request, { root, signal, progress, download });
  signal.throwIfAborted();
  emit('visual-analysis', { data });
}
module.exports = { analyzeVisual, validRegion, runVisualJob };
