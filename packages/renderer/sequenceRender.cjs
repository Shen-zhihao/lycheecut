// 在单次任务的私有目录内合成子序列，只向父时间线提供经核验的临时音画。
const fs = require('node:fs');
const path = require('node:path');
const { compositionGraph } = require('./clipRender.cjs');
const { reverseMedia } = require('./reverseMedia.cjs');
const { createTimeMap } = require('./runtime/automation.js');
const { hasVisibleCaptions } = require('./runtime/caption-layer.js');
const { deliveryVideoFilters } = require('./delivery.cjs');
const { hasSound } = require('./profileDelivery.cjs');
const { runMediaTool } = require('./media-process.cjs');
const { hashFile } = require('./media-cache.cjs');
const { mediaSlots } = require('./sequenceGraph.cjs');

// 所有标识均在当前时间线内分配，不用外部 id 拼文件名，也不覆盖已有槽位或独立音频关联。
function allocate(prefix, occupied) {
  let index = 0;
  return () => {
    while (occupied.has(prefix + index)) index++;
    return prefix + index++;
  };
}

function materialize(source, layers, media, assets, probes, alpha, audioOnly) {
  const { nested = [], sequenceSources, ...timeline } = source.timeline;
  const tracks = [...timeline.tracks];
  const clips = [...timeline.clips];
  const bound = Object.fromEntries(Array.from(mediaSlots(timeline), (slot) => [slot, assets[slot]]));
  const trackId = allocate('sequence_track_', new Set(tracks.map((track) => track.id)));
  const clipId = allocate('sequence_clip_', new Set(clips.flatMap((clip) => [clip.id, clip.detachedFrom])));
  const first = tracks.length;
  for (const [index, instance] of nested.entries()) {
    const { sourceId, start, in: from, duration, muted, disabled, volumeDb } = instance;
    if (disabled) continue;
    const { asset, slot, streams } = media.get(sourceId).get(!audioOnly && (instance.transparent ?? alpha));
    bound[slot] = asset;
    probes.set(slot, streams);
    const lane = first + layers[index];
    while (tracks.length <= lane) tracks.push({ id: trackId(), kind: 'video', muted: false, hidden: false });
    clips.push({
      id: clipId(),
      track: tracks[lane].id,
      asset: slot,
      start,
      in: from,
      duration,
      fade_in: 0,
      fade_out: 0,
      volume_db: volumeDb ?? 0,
      audioMuted: muted === true,
    });
  }
  return {
    timeline: { ...timeline, tracks, clips },
    assets: bound,
    editing: source.editing,
    subtitles: source.subtitles,
  };
}

async function inspectSequence(file, timeline, total, sound, signal, alpha) {
  const text = await runMediaTool(
    process.env.LIKEAI_FFPROBE || 'ffprobe',
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-show_entries',
      'stream=codec_type,codec_name,width,height,nb_frames,pix_fmt,avg_frame_rate,r_frame_rate,start_pts,duration_ts,time_base,sample_rate,channels',
      '-of',
      'json',
      file,
    ],
    { label: '核验子序列音画', signal, timeoutMs: 20000 }
  );
  const { streams } = JSON.parse(text);
  const [picture, audio] = streams;
  const samples = total * (48000 / timeline.fps);
  if (
    streams.length !== (sound ? 2 : 1) ||
    picture?.codec_type !== 'video' ||
    (alpha && (picture.codec_name !== 'png' || picture.pix_fmt !== 'rgba')) ||
    picture.width !== timeline.width ||
    picture.height !== timeline.height ||
    Number(picture.nb_frames) !== total ||
    picture.avg_frame_rate !== timeline.fps + '/1' ||
    streams.some(
      (stream) => stream.start_pts !== 0 || stream.time_base !== '1/48000' || stream.duration_ts !== samples
    ) ||
    (sound && (audio.codec_type !== 'audio' || Number(audio.sample_rate) !== 48000 || audio.channels !== 2))
  )
    throw Error('子序列音画规格或时长与工程不符。');
  return {
    streams,
    asset: {
      kind: 'video',
      path: file,
      duration: total / timeline.fps,
      has_audio: sound,
      sha256: await hashFile(file, signal),
    },
  };
}
async function renderSequence(job, { sourceTotal, total }, probes, work, signal, report, alpha) {
  const { timeline, editing } = job;
  const { width, height, fps } = timeline;
  const map = createTimeMap(editing.automation, sourceTotal / fps, fps);
  const sound = hasSound(timeline, probes, map, 0, total);
  const prepared = await reverseMedia(job, probes, work, signal);
  const { inputs, graph } = compositionGraph(job, probes, map, total, {
    work,
    prepared,
    video: { width, height, fps, losslessRgb: true, alpha },
    videoOnly: !sound,
  });
  const filters = deliveryVideoFilters(job, { work, sourceTotal, total, alpha });
  if (filters.length) graph.push('[video]' + filters.join(',') + '[captioned]');
  fs.writeFileSync(path.join(work, 'sequence.graph'), graph.join(';\n'), { flag: 'wx', mode: 0o600 });
  const file = path.join(work, 'sequence.mov');
  // 无损 RGB 保留图文边缘，浮点 PCM 避免逐层叠加编码器延迟。两条流使用整除所有工程帧率的时基。
  await runMediaTool(
    process.env.LIKEAI_FFMPEG || 'ffmpeg',
    [
      ...inputs,
      '-xerror',
      '-n',
      '-/filter_complex',
      'sequence.graph',
      '-map',
      filters.length ? '[captioned]' : '[video]',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      ...(alpha
        ? ['-c:v', 'png', '-compression_level', '1']
        : ['-c:v', 'libx264rgb', '-preset', 'ultrafast', '-crf', '0', '-g', String(fps), '-bf', '0']),
      '-threads:v',
      '2',
      '-pix_fmt',
      alpha ? 'rgba' : 'rgb24',
      '-video_track_timescale',
      '48000',
      '-movie_timescale',
      '48000',
      ...(sound ? ['-map', '[audio]', '-c:a', 'pcm_f32le', '-ar', '48000', '-ac', '2'] : ['-an']),
      '-stats_period',
      '10',
      '-progress',
      'pipe:1',
      '-nostats',
      file,
    ],
    {
      cwd: work,
      label: '合成子序列',
      signal,
      duration: total / fps,
      report: (percent) => report({ stage: 'prepare', percent }),
    }
  );
  return inspectSequence(file, timeline, total, sound, signal, alpha);
}

async function renderSequenceAudio(job, { sourceTotal, total }, probes, work, signal) {
  const fps = job.timeline.fps;
  const map = createTimeMap(job.editing.automation, sourceTotal / fps, fps);
  const sound = hasSound(job.timeline, probes, map, 0, total);
  const file = path.join(work, 'sequence.wav');
  if (sound) {
    const { inputs, graph } = compositionGraph(job, probes, map, total, { work });
    fs.writeFileSync(path.join(work, 'audio.graph'), graph.join(';'), { flag: 'wx', mode: 0o600 });
    await runMediaTool(
      process.env.LIKEAI_FFMPEG || 'ffmpeg',
      [
        ...inputs,
        '-xerror',
        '-n',
        '-/filter_complex',
        'audio.graph',
        '-map',
        '[audio]',
        '-c:a',
        'pcm_f32le',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-rf64',
        'auto',
        file,
      ],
      { signal, cwd: work, label: '子序列混音' }
    );
  }
  return {
    asset: { path: file, kind: 'video', has_audio: sound, duration: total / fps },
    streams: sound ? [{ codec_type: 'audio', duration: total / fps }] : [],
  };
}

async function prepareSequences(
  job,
  { order, layers },
  probes,
  { work, signal, report, requireCaptionRenderer, sequenceFiles, audioOnly = false, previewAlpha = false }
) {
  const media = new Map();
  const alpha = !audioOnly && (previewAlpha || job.delivery?.profile?.codec === 'prores4444');
  const slot = allocate('sequence_', new Set(Object.keys(job.assets)));
  // 禁用分支仍须通过引用、时长和素材校验。反向遍历拓扑序，只编码最终需要显示的节点。
  const needed = new Map();
  function includeChildren(timeline, parentAlpha) {
    for (const item of timeline.nested ?? []) {
      if (item.disabled) continue;
      const modes = needed.get(item.sourceId) ?? new Set();
      modes.add(!audioOnly && (item.transparent ?? parentAlpha));
      needed.set(item.sourceId, modes);
    }
  }
  includeChildren(job.timeline, alpha);
  for (const [id, source] of [...order].reverse())
    for (const mode of needed.get(id) ?? []) includeChildren(source.timeline, mode);
  const active = [...order].filter(([id]) => needed.has(id));
  if (!audioOnly && active.some(([, source]) => source.subtitles && hasVisibleCaptions(source.editing)))
    await requireCaptionRenderer(signal);
  for (const [id, source] of active) {
    const versions = new Map();
    media.set(id, versions);
    for (const mode of needed.get(id)) {
      signal.throwIfAborted();
      const child = materialize(source, source.layers, media, job.assets, probes, mode, audioOnly);
      const dir = fs.mkdtempSync(path.join(work, 'child-'));
      const encoded = audioOnly
        ? await renderSequenceAudio(child, source, probes, dir, signal)
        : await renderSequence(child, source, probes, dir, signal, report, mode);
      if (sequenceFiles) {
        const files = new Set();
        for (const asset of Object.values(child.assets)) {
          for (const file of sequenceFiles.get(asset.path) ?? [asset.path]) files.add(file);
        }
        sequenceFiles.set(encoded.asset.path, files);
      }
      versions.set(mode, { ...encoded, slot: slot() });
    }
  }
  return {
    ...job,
    ...materialize(job, layers, media, job.assets, probes, alpha, audioOnly),
    preferFfmpeg: true,
  };
}
module.exports = { prepareSequences };
