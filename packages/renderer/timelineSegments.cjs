// 只缓存独立起始的画面。声音始终用工程的完整时钟混音，避免每个切点重复插入 AAC 延迟。
const fs = require('node:fs');
const path = require('node:path');
const { makeRender, mergeStraightCuts } = require('./clipRender.cjs');
const { graphicIdentity } = require('./graphics.cjs');
const { timelineFps } = require('./clipClock.cjs');
const { deliveryFilters } = require('./delivery.cjs');
const { joinSegments } = require('./segmentJoin.cjs');
const { sliceTimeline } = require('./timelineSlice.cjs');
const { timelineProjection } = require('./timeline.cjs');
const { cachedMedia } = require('./media-cache.cjs');
const { runMediaTool } = require('./media-process.cjs');
const { videoArgs } = require('./media-encoding.cjs');
const { hasAutomation } = require('./runtime/automation.js');
const { hasVisibleCaptions } = require('./runtime/caption-layer.js');
const { probeSource } = require('./analysis-video.cjs');

// 分段只依赖实际画面，轨道的静音、推子和母带处理不会改变它。对依赖前文的特效保留全片路线。
function segmentPlan(job, total, probes) {
  const chunkFrames = 10 * timelineFps(job.timeline);
  if (total < chunkFrames * 2 || hasAutomation(job.editing.automation)) return null;
  const tracks = job.timeline.tracks
    .filter((t) => t.kind === 'video' && !t.hidden)
    .map(({ id, kind }) => ({ id, kind }));
  const clips = job.timeline.clips
    .filter((c) => !c.disabled && tracks.some((t) => t.id === c.track))
    .map((clip) => {
      const copy = { ...clip, volume_db: 0 };
      delete copy.audioDetached;
      delete copy.audioMuted;
      delete copy.stem;
      return copy;
    });
  if ((!clips.length && !job.timeline.graphics?.length) || clips.some((c) => c.effects?.reverse)) return null;
  const picture = {
    timeline: { ...job.timeline, tracks, clips, master: undefined },
    assets: job.assets,
    editing: { captions: [], automation: job.editing.automation },
  };
  const parts = [];
  for (let start = 0; start < total;) {
    let end = Math.min(start + chunkFrames, total);
    // 画面中的转场和关键帧需要完整上下文。向后合并到可保真剪切的位置。
    let part = sliceTimeline(picture, start, end, probes);
    while (!part && end < total) {
      end = Math.min(total, end + chunkFrames);
      part = sliceTimeline(picture, start, end, probes);
    }
    if (!part) return null;
    const projection = timelineProjection(part.timeline, part.assets, part.editing);
    if (projection.total !== end - start) return null;
    parts.push({ job: part, start, end, map: projection.map });
    start = end;
  }
  return parts.length > 1 ? parts : null;
}

// ASS 用绝对时间，参与某一区间的全部对话行和样式才会影响该区间的缓存。
function subtitleWindow(script, start, end, fps) {
  if (!script) return null;
  return script.filter((line) => {
    if (!line.startsWith('Dialogue:')) return true;
    const [, from, to] = line.split(',', 3);
    const frame = (stamp) => Math.round(stamp.split(':').reduce((t, n) => t * 60 + Number(n), 0) * fps);
    return frame(from) < end && frame(to) > start;
  });
}

// 同尺寸恒帧率的直切素材可以直接处理 YUV，不必逐帧对每个片段叠加一层透明画布。
function directPicture(part, probes, outputVideo, plan, target) {
  const { timeline, assets } = part.job;
  const fps = timelineFps(timeline);
  const clips = mergeStraightCuts([...timeline.clips].sort((a, b) => a.start - b.start));
  let cursor = 0;
  const inputs = [],
    graph = [];
  if (timeline.adjustments?.length || timeline.graphics?.length) return null;
  for (const [index, clip] of clips.entries()) {
    const video = probes.get(clip.asset)?.find((v) => v.codec_type === 'video');
    if (
      !video ||
      clip.start !== cursor ||
      clip.fade_in ||
      clip.fade_out ||
      clip.sourceDuration !== undefined ||
      (clip.effects && !clip.effects.disabled && Object.keys(clip.effects).length) ||
      video.width !== timeline.width ||
      video.height !== timeline.height ||
      video.pix_fmt !== 'yuv420p' ||
      video.field_order !== 'progressive' ||
      video.sample_aspect_ratio !== '1:1' ||
      video.side_data_list?.length ||
      video.tags?.rotate !== undefined ||
      Number(video.start_time) !== 0 ||
      video.inputOffset ||
      video.avg_frame_rate !== `${fps}/1` ||
      video.r_frame_rate !== `${fps}/1` ||
      video.color_range === 'pc' ||
      ['smpte2084', 'arib-std-b67'].includes(video.color_transfer)
    )
      return null;
    inputs.push(
      '-protocol_whitelist',
      'file,pipe',
      '-threads',
      '2',
      '-ss',
      String(clip.in / fps),
      '-t',
      String(clip.duration / fps),
      '-i',
      path.resolve(assets[clip.asset].path)
    );
    graph.push(`[${index}:v:0]trim=end_frame=${clip.duration},settb=1/${fps},setpts=N[v${index}]`);
    cursor += clip.duration;
  }
  if (cursor !== part.end - part.start) return null;
  const labels = clips.map((_, index) => `[v${index}]`).join('');
  graph.push(
    labels +
      [`concat=n=${clips.length}:v=1:a=0`, `settb=1/${fps}`, 'setpts=N', ...outputVideo.filters].join(',') +
      '[out]'
  );
  if (graph.join(';').length + inputs.join(' ').length > 23000) return null;
  return [
    '-nostdin',
    '-v',
    'error',
    '-filter_complex_threads',
    '2',
    ...inputs,
    '-filter_complex',
    graph.join(';'),
    '-map',
    '[out]',
    '-an',
    '-r',
    String(fps),
    ...videoArgs(plan.backend, { ...outputVideo, fps, threads: plan.threads }),
    '-flags:v',
    '+cgop',
    '-bf',
    '0',
    '-video_track_timescale',
    String(fps * 1000),
    '-movie_timescale',
    '48000',
    '-progress',
    'pipe:1',
    '-nostats',
    target,
  ];
}

async function renderSegments(context, parts, outputVideo, plan, target, spec) {
  const { work, signal, report, probes } = context;
  const fps = timelineFps(context.job.timeline);
  const script =
    context.job.subtitles && hasVisibleCaptions(context.job.editing)
      ? fs.readFileSync(path.join(work, 'captions.ass'), 'utf8').split('\n')
      : null;
  const leased = [];
  let reused = 0;
  const counts = () => ({
    total_chunks: parts.length,
    completed_chunks: leased.length,
    reused_chunks: reused,
  });
  const progress = (stage, done) =>
    report({
      stage,
      ...counts(),
      backend: plan.backend,
      percent: Math.min(99.9, (done * 100) / context.total),
    });
  try {
    for (const part of parts) {
      signal.throwIfAborted();
      const frames = part.end - part.start;
      const { delivery } = context.job;
      let pictureFilters = outputVideo.filters;
      // 每个分段的 n 从零开始。只替换裁切滤镜，保留全片字幕时钟和实际分段的缓存标识。
      if (delivery?.follow && part.start) {
        const moving = deliveryFilters(delivery, context.total, part.start, fps).video;
        pictureFilters = [...moving, ...pictureFilters.slice(moving.length)];
      }
      const filters =
        script && part.start
          ? [`settb=1/${fps}`, 'setpts=PTS+' + part.start, ...pictureFilters, 'setpts=PTS-STARTPTS']
          : pictureFilters;
      const video = { ...outputVideo, filters };
      const identity = {
        policy: spec.identity.policy,
        purpose: 'video-segment-2',
        tool: spec.identity.tool,
        backend: plan.backend,
        timeline: part.job.timeline,
        graphics: graphicIdentity(part.job.timeline.graphics),
        assets: spec.identity.assets.filter(([id]) => Object.hasOwn(part.job.assets, id)),
        video,
        subtitles: subtitleWindow(script, part.start, part.end, fps),
        font: spec.identity.font,
      };
      const entry = await cachedMedia({
        identity,
        workDir: work,
        signal,
        expectedBytes: Math.ceil((spec.expectedBytes * frames) / context.total),
        validate: async (file) => {
          const info = await probeSource(file, signal);
          if (
            info.hasAudio ||
            info.videoCodec !== 'h264' ||
            info.width !== video.width ||
            info.height !== video.height ||
            Math.abs(info.fps - fps) > 0.001 ||
            Math.abs(info.duration * fps - frames) > 0.05
          )
            throw Error('分段画面与工程规格不符。');
          return info;
        },
        produce: async (file) => {
          progress('segment-render', part.start);
          const args =
            directPicture(part, probes, video, plan, file) ??
            makeRender(part.job, probes, part.map, frames, { work, videoOnly: true, outputVideo: video })(
              0,
              file,
              plan
            );
          await runMediaTool(process.env.LIKEAI_FFMPEG || 'ffmpeg', args, {
            label: '合成视频分段',
            cwd: work,
            signal,
            duration: frames / fps,
            report: (p) => progress('segment-render', part.start + (frames * p) / 100),
          });
          return { diagnostics: { segment: true, backend: plan.backend } };
        },
      });
      leased.push(entry);
      if (entry.cacheHit) reused++;
      progress(entry.cacheHit ? 'segment-reuse' : 'segment-render', part.end);
    }
    signal.throwIfAborted();
    await joinSegments({
      ...context,
      target,
      files: leased.map((x) => x.file),
      report: (event) => report({ ...event, ...counts() }),
    });
    return counts();
  } finally {
    for (const item of leased) item.cleanup();
  }
}
module.exports = { segmentPlan, renderSegments };
