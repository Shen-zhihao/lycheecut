// 多轨导出在保留完整工程时钟的前提下选择直出、分段或单次合成。只有核验过的文件才能发布。
const fs = require('node:fs');
const path = require('node:path');
const { timelineProjection, sequenceLayout } = require('./timeline.cjs');
const { timelineFps } = require('./clipClock.cjs');
const { sliceTimeline } = require('./timelineSlice.cjs');
const { segmentPlan, renderSegments } = require('./timelineSegments.cjs');
const { deliveryFilters, deliveryVideoFilters, renderDelivery } = require('./delivery.cjs');
const { cachedMedia, readCachedMedia, hashFile } = require('./media-cache.cjs');
const { timelineCacheSpec } = require('./timeline-cache.cjs');
const { toolIdentity, encodeWithFallback } = require('./media-encoding.cjs');
const { makeRender } = require('./clipRender.cjs');
const { graphicIdentity } = require('./graphics.cjs');
const { joinSegments } = require('./segmentJoin.cjs');
const { hasAutomation } = require('./runtime/automation.js');
const { visibleCaptionTracks } = require('./runtime/caption-layer.js');
const { runMediaTool } = require('./media-process.cjs');
const { probeSource } = require('./analysis-video.cjs');
const { timelineProgress } = require('./timelineProgress.cjs');

function planRange(job, probes, total, report) {
  const delivery = job.delivery;
  if (!delivery) return job;
  deliveryFilters(delivery, total, 0, timelineFps(job.timeline));
  const { start, end, width, height, loudness } = delivery;
  if (start === 0 && end === total) return job;
  const part = sliceTimeline(job, start, end, probes);
  if (!part || timelineProjection(part.timeline, part.assets, part.editing).total !== end - start) return job;
  report({ stage: 'range-render' });
  const transform =
    width !== job.timeline.width ||
    height !== job.timeline.height ||
    loudness != null ||
    delivery.follow != null;
  return {
    ...part,
    output: job.output,
    delivery: transform ? { ...delivery, start: 0, end: end - start } : undefined,
  };
}

// 直出必须从文件首帧一直覆盖到末帧，并与原有顺序合成的音画条件一致。只映射音画流。
function originalMovie(job, probes, total) {
  const { timeline, editing } = job;
  const [clip] = timeline.clips;
  if (timeline.clips.length !== 1 || clip.in !== 0 || !sequenceLayout(timeline, editing, probes)) return null;
  const streams = probes.get(clip.asset);
  const video = streams.find((s) => s.codec_type === 'video');
  if (
    video.width !== timeline.width ||
    video.height !== timeline.height ||
    video.avg_frame_rate !== '30/1' ||
    Number(video.nb_frames) !== total ||
    streams.some((s) => Math.abs(Number(s.duration) * 30 - total) > 0.01)
  )
    return null;
  return job.assets[clip.asset].path;
}
// 仅改变音轨、音量或混音时保留主画面。所有可见片段必须恰好覆盖同一原片的全长。
function originalPicture(job, probes, total) {
  const { timeline, editing } = job;
  if (hasAutomation(editing.automation) || timeline.adjustments?.length || timeline.graphics?.length)
    return null;
  const clips = timeline.clips.filter(
    (c) => !c.disabled && timeline.tracks.some((t) => t.id === c.track && t.kind === 'video' && !t.hidden)
  );
  const first = clips[0];
  if (
    !first ||
    clips.some(
      (c) =>
        c.asset !== first.asset ||
        c.start !== c.in ||
        c.fade_in ||
        c.fade_out ||
        (c.sourceDuration ?? c.duration) !== c.duration ||
        (c.effects && !c.effects.disabled && Object.keys(c.effects).length)
    )
  )
    return null;
  const video = probes.get(first.asset)?.find((s) => s.codec_type === 'video');
  if (
    !video ||
    video.width !== timeline.width ||
    video.height !== timeline.height ||
    Number(video.nb_frames) !== total ||
    Number(video.duration) !== total / 30 ||
    Number(video.start_time) !== 0 ||
    video.avg_frame_rate !== '30/1' ||
    video.r_frame_rate !== '30/1' ||
    video.pix_fmt !== 'yuv420p' ||
    video.codec_name !== 'h264' ||
    video.field_order !== 'progressive' ||
    video.sample_aspect_ratio !== '1:1' ||
    video.tags?.rotate !== undefined ||
    video.side_data_list?.length ||
    video.color_range === 'pc' ||
    ['smpte2084', 'arib-std-b67'].includes(video.color_transfer)
  )
    return null;
  let cursor = 0;
  for (const c of clips.sort((a, b) => a.start - b.start)) {
    if (cursor !== c.start) return null;
    cursor += c.duration;
  }
  return cursor === total ? job.assets[first.asset].path : null;
}
function videoSpec(job, total, sourceTotal, work) {
  const { width, height } = job.delivery ?? job.timeline;
  return { width, height, filters: deliveryVideoFilters(job, { work, total, sourceTotal }) };
}
async function finalMedia(ctx, produceBase) {
  const { job, work, report, signal, probes, map, total, sourceTotal, runtime, sequence, prepared } = ctx;
  const { delivery, timeline, editing } = job;
  const fps = timelineFps(timeline);
  const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg';
  const base = await timelineCacheSpec(job, map, work, signal, report, runtime);
  // 禁用实例可能仅延长片尾。缓存保留原始长度，避免直出把裁掉的原片画面重新带进留白。
  if (ctx.nested) base.identity.nestedSourceTotal = sourceTotal;
  if (timeline.graphics?.length) base.identity.graphics = graphicIdentity(timeline.graphics);
  if (sequence) base.identity.purpose = 'timeline-sequence-base-v2';
  const captionTracks = job.subtitles === true ? visibleCaptionTracks(editing) : [];
  const burn = captionTracks.length > 0;
  const entire = !delivery || (delivery.start === 0 && delivery.end === total);
  const resizing = delivery && (delivery.width !== timeline.width || delivery.height !== timeline.height);
  const original =
    !ctx.nested && fps === 30 && entire && !resizing && !burn ? originalMovie(job, probes, total) : null;
  const passthrough =
    !ctx.nested && fps === 30 && !original && !delivery && !burn ? originalPicture(job, probes, total) : null;
  const parts = !original && !passthrough && entire ? segmentPlan(job, total, probes) : null;
  const fused = entire && (burn || resizing || parts);
  const frames = delivery ? delivery.end - delivery.start : total;
  const { width, height } = delivery ?? timeline;
  const tool = toolIdentity(ffmpeg);
  const spec = {
    ...base,
    identity: {
      ...base.identity,
      render: delivery?.follow ? 'timeline-follow-1' : 'timeline-output-2',
      tool,
      baseTool: base.identity.tool,
      delivery: delivery ?? null,
      mode: original ? 'stream' : passthrough ? 'mix' : parts ? 'segments' : fused ? 'filters' : 'base',
      ...(burn && {
        captionTracks,
        font: await hashFile(
          path.resolve(__dirname, '../templates/_shared/fonts/NotoSansSC-Variable.ttf'),
          signal
        ),
      }),
    },
    expectedBytes: Math.ceil(Math.max(64 * 1024 ** 2, (frames * width * height * 0.16) / 8)),
    validate: async (file) => {
      const info = await probeSource(file, signal);
      if (
        info.videoCodec !== 'h264' ||
        info.width !== width ||
        info.height !== height ||
        Math.abs(info.fps - fps) > 0.01 ||
        Math.abs(info.duration - frames / fps) > 0.1
      )
        throw Error('交付缓存与输出规格不一致。');
      return info;
    },
  };
  const plain = fps === 30 && !burn && !delivery && !parts && !original && !passthrough;
  if (plain) return cachedMedia({ ...base, produce: produceBase });
  return cachedMedia({
    ...spec,
    produce: async (target, dir) => {
      if (passthrough) {
        await joinSegments({ ...ctx, originalVideo: passthrough, target });
        return { diagnostics: { backend: 'copy', path: 'audio-mix' } };
      }
      if (original) {
        report({ stage: 'copy-base', backend: 'copy' });
        if (delivery?.loudness != null) await renderDelivery(job, { ...ctx, input: original, target });
        else
          await runMediaTool(
            ffmpeg,
            [
              '-v',
              'error',
              '-nostdin',
              '-protocol_whitelist',
              'file,pipe',
              '-i',
              original,
              '-map',
              '0:v:0',
              '-map',
              '0:a:0',
              '-map_metadata',
              '-1',
              '-map_chapters',
              '-1',
              '-c',
              'copy',
              '-movflags',
              '+faststart',
              target,
            ],
            { signal, label: '保留原始音画流' }
          );
        return { diagnostics: { backend: 'copy', path: 'stream-copy' } };
      }
      // 短片已经有完整母版时直接复用。仅修改响度的长片同样复用原画面。
      const loudOnly = entire && !burn && !resizing && delivery?.loudness != null;
      const reusable = loudOnly
        ? await finalMedia({ ...ctx, job: { ...job, delivery: undefined } }, produceBase)
        : !entire
          ? await cachedMedia({ ...base, produce: produceBase })
          : !parts && burn && !delivery
            ? await readCachedMedia(base)
            : null;
      if (reusable) {
        try {
          const deliver = delivery ?? { width, height, start: 0, end: total, x: 0.5, y: 0.5 };
          const result = await renderDelivery(
            { ...job, delivery: deliver },
            {
              ...ctx,
              report: (event) =>
                report(
                  !delivery && event.stage === 'delivery-encode'
                    ? { ...event, stage: 'caption-encode' }
                    : event
                ),
              input: reusable.file,
              target,
            }
          );
          return { diagnostics: { backend: result.plan.backend, path: 'cached-delivery' } };
        } finally {
          reusable.cleanup();
        }
      }
      const video = videoSpec(job, total, sourceTotal, work);
      const output = delivery?.loudness == null ? target : path.join(dir, 'mixed.mp4');
      const encoded = await encodeWithFallback(
        {
          tool: 'ffmpeg',
          purpose: 'final',
          width,
          height,
          fps,
          workDir: work,
          duration: total / fps,
          signal,
          report,
        },
        async (plan) => {
          if (fs.existsSync(output)) fs.unlinkSync(output);
          if (parts) return renderSegments(ctx, parts, video, plan, output, spec);
          const render = makeRender(job, probes, map, total, { work, prepared, outputVideo: video });
          const update = timelineProgress('ffmpeg-encode', total, fps, (event) =>
            report({ ...event, backend: plan.backend })
          );
          await runMediaTool(ffmpeg, render(0, output, plan), {
            signal,
            cwd: work,
            label: '合成画面和字幕',
            duration: total / fps,
            report: (percent) => update((total * percent) / 100),
          });
        }
      );
      if (output !== target)
        await renderDelivery(
          { ...job, timeline: { ...timeline, width, height }, subtitles: false },
          { ...ctx, input: output, target }
        );
      return {
        diagnostics: {
          backend: encoded.plan.backend,
          path: parts ? 'ffmpeg-segments' : 'ffmpeg-effects',
          ...encoded.value,
        },
      };
    },
  });
}
module.exports = { planRange, finalMedia };
