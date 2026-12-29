// 按当前成片时钟只读审片，临时渲染和测量都在本轮工作目录内完成。
const fs = require('node:fs/promises');
const path = require('node:path');
const { framingSamples } = require('./framing.cjs');
const { summarize } = require('./movieQuality.cjs');
const { normalizeEditing } = require('./runtime/editing.js');
const { timelineProjection } = require('./timeline.cjs');
const { mediaSlots } = require('./sequenceGraph.cjs');
const { runTimeline } = require('./timeline-run.cjs');
const { measureMovie, cutEdgeFindings, mergeVisual } = require('./wholeReview.cjs');

function quietRanges(levels, frames, coverage, fps) {
  const quiet = [];
  let start = 0;
  // 和配乐复核使用相同的 0.2 秒低音量窗口。音频尾部编码填充不参与统计。
  for (let frame = 0; frame <= frames; frame++) {
    if (frame < frames && Number.isFinite(levels[frame]) && levels[frame] < 0.0015) continue;
    if (
      frame - start >= Math.ceil(fps * 0.2) &&
      coverage.some((span) => start < span.endFrame && frame > span.startFrame)
    ) {
      if (quiet.length === 200) return { quiet, quietTruncated: true };
      quiet.push({ startFrame: start, endFrame: frame });
    }
    start = frame + 1;
  }
  return { quiet, quietTruncated: false };
}

async function runTimelineReview(job, { signal, emit }) {
  signal.throwIfAborted();
  const { timeline, coverage } = job;
  if (
    job.schema_version !== 1 ||
    job.kind !== 'review-timeline' ||
    ['output', 'resume_from', 'template_id', 'preview_demo', 'verifyMovie'].some((key) =>
      Object.hasOwn(job, key)
    ) ||
    !Array.isArray(timeline?.clips) ||
    (!timeline.clips.length && !timeline.graphics?.length && !timeline.nested?.length) ||
    !job.assets ||
    !process.env.LIKEAI_WORK_DIR
  )
    throw Error('审片任务格式无效。');
  const editing = normalizeEditing({ automation: job.editing?.automation });
  // 嵌套任务交由渲染入口统一核对完整依赖，保留非嵌套审片原有的局部素材选择。
  const assets = timeline.nested?.length
    ? job.assets
    : Object.fromEntries(Array.from(mediaSlots(timeline), (slot) => [slot, { ...job.assets[slot] }]));
  const { total, map } = timelineProjection(timeline, assets, editing);
  if (
    !Array.isArray(coverage) ||
    !coverage.length ||
    coverage.length > 2000 ||
    coverage.some(
      (span, index) =>
        !Number.isSafeInteger(span?.startFrame) ||
        !Number.isSafeInteger(span.endFrame) ||
        span.startFrame < 0 ||
        span.startFrame >= span.endFrame ||
        span.endFrame > total ||
        (index && coverage[index - 1].endFrame > span.startFrame)
    )
  )
    throw Error('审片范围无效。');
  if (
    job.framing !== undefined &&
    (job.framing !== true ||
      coverage.length !== 1 ||
      !['x', 'y'].includes(job.axis) ||
      !Number.isFinite(job.visible) ||
      job.visible <= 0 ||
      job.visible >= 1)
  )
    throw Error('取景范围无效。');
  const full = coverage.length === 1 && coverage[0].startFrame === 0 && coverage[0].endFrame === total;
  const boundaries = new Set();
  let audio = timeline.nested?.some((item) => !item.muted && !item.disabled) ?? false;
  for (const clip of [...timeline.clips, ...(timeline.nested ?? []).filter((item) => !item.disabled)]) {
    if (clip.track !== undefined) {
      const track = timeline.tracks.find((item) => item.id === clip.track);
      const asset = assets[clip.asset];
      if (!track.muted && (asset.kind === 'audio' || (asset.kind === 'video' && asset.has_audio === true)))
        audio = true;
      if (track.kind !== 'video' || track.hidden) continue;
    }
    for (const edge of [clip.start, clip.start + clip.duration]) {
      const frame = Math.round(map.toOutput(edge / timeline.fps) * timeline.fps);
      if (
        frame > 0 &&
        frame < total &&
        coverage.some((span) => frame >= span.startFrame && frame < span.endFrame)
      )
        boundaries.add(frame);
    }
  }
  const scale = Math.min(1, 480 / Math.max(timeline.width, timeline.height));
  const draft = {
    ...timeline,
    width: Math.max(16, Math.round((timeline.width * scale) / 2) * 2),
    height: Math.max(16, Math.round((timeline.height * scale) / 2) * 2),
  };
  const root = process.env.LIKEAI_WORK_DIR;
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, 'review-timeline-'));
  try {
    const file = path.join(directory, 'review.mp4');
    const progress = (value) => emit('progress', value);
    progress({ stage: 'mlt-encode' });
    await runTimeline(
      { timeline: draft, assets, editing, subtitles: false, output: { path: file } },
      {
        preview: false,
        cacheBase: false,
        signal,
        workDir: directory,
        emit(type, value) {
          if (type === 'progress') progress(value);
        },
      }
    );
    signal.throwIfAborted();
    if (job.framing) {
      progress({ stage: 'framing' });
      const framing = await framingSamples(file, draft, job, signal);
      signal.throwIfAborted();
      emit('review-timeline', { frames: total, framing });
      return;
    }
    const measured = await measureMovie(file, draft, total, signal, progress, {
      audio,
      coverage,
      collectQuality: full,
    });
    const quality = measured.signals
      ? summarize({ ...measured.signals, frames: total, fps: timeline.fps, offset: 0 })
      : undefined;
    // 已在成片时钟上，检查接点时无需再扣除删减时长。
    const edges = [...boundaries].map((frame) => ({ cut: { start: frame, end: frame } }));
    const visual = mergeVisual(
      measured.visual,
      cutEdgeFindings(measured.deltas, edges, total),
      measured.visualTruncated
    );
    signal.throwIfAborted();
    emit('review-timeline', {
      frames: total,
      audioSamples: measured.samples,
      ...(quality && { quality }),
      ...visual,
      ...quietRanges(measured.levels, total, coverage, timeline.fps),
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
module.exports = { runTimelineReview };
