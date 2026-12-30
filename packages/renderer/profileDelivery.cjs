// 本机自定义格式导出。直接从工程合成图写入目标编码，音频和字幕可单独生成。
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { compositionGraph } = require('./clipRender.cjs');
const { hasVisibleCaptions } = require('./runtime/caption-layer.js');
const { deliveryFilters, deliveryVideoFilters } = require('./delivery.cjs');
const { timelineProjection } = require('./timeline.cjs');
const { sliceTimeline } = require('./timelineSlice.cjs');
const { reverseMedia } = require('./reverseMedia.cjs');
const { runMediaTool } = require('./media-process.cjs');
const { hashFile } = require('./media-cache.cjs');
const { budget, encodeWithFallback, backendFailure } = require('./media-encoding.cjs');
const { timelineProgress } = require('./timelineProgress.cjs');
const { validateProfile, videoCodecArgs, audioCodecArgs } = require('./exportProfile.cjs');
const { verifyEncodedFile } = require('./exportVerify.cjs');
const { subtitleText } = require('./exportCaptions.cjs');

function selectRange(job, probes, projection, report) {
  const { delivery } = job;
  const { start, end } = delivery;
  if (start === 0 && end === projection.total) return { job, projection };
  const slice = sliceTimeline(job, start, end, probes);
  if (!slice) return { job, projection };
  const part = timelineProjection(slice.timeline, slice.assets, slice.editing);
  if (part.total !== end - start) return { job, projection };
  report({ stage: 'range-render' });
  return { job: { ...slice, delivery: { ...delivery, start: 0, end: end - start } }, projection: part };
}

function hasSound(timeline, probes, map, start, end) {
  if (timeline.master?.muted) return false;
  const solo = timeline.tracks.some((t) => t.solo);
  const enabled = new Set(
    timeline.tracks
      .filter(
        (t) =>
          !t.muted &&
          (!solo || t.solo) &&
          !timeline.master?.buses?.some((bus) => bus.id === t.busId && bus.muted)
      )
      .map((t) => t.id)
  );
  return timeline.clips.some(
    (clip) =>
      enabled.has(clip.track) &&
      !clip.disabled &&
      !clip.audioMuted &&
      !clip.audioDetached &&
      Math.round(map.toOutput(clip.start / timeline.fps) * timeline.fps) < end &&
      Math.round(map.toOutput((clip.start + clip.duration) / timeline.fps) * timeline.fps) > start &&
      probes.get(clip.asset)?.some((stream) => stream.codec_type === 'audio')
  );
}

async function encodeProfile(profile, spec, encode) {
  const cpu = { backend: 'cpu', threads: budget(spec).threads };
  if (profile.kind !== 'video' || profile.encoder === 'cpu' || process.env.LIKEAI_MEDIA_HARDWARE === 'off') {
    await encode(cpu);
    return cpu.backend;
  }
  if (profile.codec === 'h264') return (await encodeWithFallback(spec, encode)).plan.backend;
  // 自动 HEVC 仅在 macOS 尝试系统硬件。软件回退保持 HEVC 和用户的码率设置。
  if (process.platform === 'darwin' && profile.codec === 'hevc') {
    try {
      await encode({ ...cpu, backend: 'videotoolbox' });
      return 'videotoolbox';
    } catch (error) {
      spec.signal.throwIfAborted();
      if (
        !backendFailure(error) &&
        !/hevc_videotoolbox.*(?:not supported|cannot|failed)/i.test(error.diagnostic?.stderr ?? '')
      )
        throw error;
      spec.report({ stage: 'encoder-fallback' });
    }
  }
  await encode(cpu);
  return 'cpu';
}

async function encodeMedia({ job, projection, probes, work, target, signal, report }) {
  const { total, sourceTotal, map } = projection;
  const { delivery, timeline } = job;
  const { profile, width, height, start, end } = delivery;
  const video = profile.kind === 'video',
    sound = !video || profile.audio !== 'none';
  if (!video && !hasSound(timeline, probes, map, start, end))
    throw Error('选定范围内没有可导出的声音，请检查音轨和静音设置。');
  const sourceFrames = end - start;
  const sourceFps = timeline.fps;
  const duration = sourceFrames / sourceFps;
  const fps = video ? profile.fps : sourceFps;
  const frames = video ? Math.max(1, Math.round((sourceFrames * fps) / sourceFps)) : 0;
  const prepared = await reverseMedia(job, probes, work, signal);
  const alpha = profile.codec === 'prores4444';
  const { inputs, graph } = compositionGraph(job, probes, map, total, {
    work,
    prepared,
    video: video
      ? {
          width: timeline.width,
          height: timeline.height,
          fps: sourceFps,
          prores: alpha || profile.codec === 'prores',
          alpha,
        }
      : undefined,
    videoOnly: !sound,
  });
  const maps = [];
  if (video) {
    // 先按原工程时钟定位字幕，裁切后再在片尾补齐不足一帧的舍入误差。
    const filters = deliveryVideoFilters(job, { work, sourceTotal, total });
    if (start !== 0 || end !== total) filters.push(`trim=start_frame=${start}:end_frame=${end}`);
    filters.push('settb=1/' + sourceFps, 'setpts=N');
    if (fps !== sourceFps)
      filters.push(
        'tpad=stop_mode=clone:stop=2',
        'fps=' + fps,
        'trim=end_frame=' + frames,
        'settb=1/' + fps,
        'setpts=N'
      );
    graph.push('[video]' + filters.join(',') + '[picture]');
    maps.push('-map', '[picture]');
  }
  if (sound) {
    graph.push('[audio]' + deliveryFilters(delivery, total, 0, sourceFps).audio.join(',') + '[mix]');
    maps.push('-map', '[mix]');
  }
  const filterFile = path.join(work, 'delivery.graph');
  fs.writeFileSync(filterFile, graph.join(';\n'));
  const spec = {
    width,
    height,
    fps,
    duration,
    tool: 'ffmpeg',
    purpose: 'final',
    workDir: work,
    signal,
    report,
  };
  const backend = await encodeProfile(profile, spec, async (plan) => {
    signal.throwIfAborted();
    const update = timelineProgress(
      video ? 'delivery-encode' : 'audio-encode',
      sourceFrames,
      sourceFps,
      (event) => report({ ...event, backend: plan.backend })
    );
    const args = [
      ...inputs,
      '-y',
      '-/filter_complex',
      filterFile,
      ...maps,
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      ...(video ? videoCodecArgs(profile, plan.backend, { width, height, threads: plan.threads }) : ['-vn']),
      ...audioCodecArgs(profile),
      ...(video || profile.codec === 'aac' ? ['-movflags', '+faststart', '-movie_timescale', '48000'] : []),
      '-progress',
      'pipe:1',
      '-nostats',
      target,
    ];
    try {
      await runMediaTool(process.env.LIKEAI_FFMPEG || 'ffmpeg', args, {
        signal,
        cwd: work,
        label: video ? '视频编码' : '音频编码',
        duration,
        report: (percent) => update((sourceFrames * percent) / 100),
      });
    } catch (error) {
      if (
        plan.backend === 'cpu' &&
        /unknown encoder|encoder .*not found/i.test(error.diagnostic?.stderr ?? '')
      )
        throw Error('本机缺少所选编码器，请切换格式或检查运行组件。');
      throw error;
    }
  });
  const evidence = await verifyEncodedFile(target, {
    profile,
    width,
    height,
    frames,
    sourceFrames,
    sourceFps,
    signal,
    report,
    collectQuality: video,
  });
  return { backend, ...evidence };
}

async function exportProfile(job, { probes, projection, signal, emit, report }) {
  const { delivery } = job;
  const { profile } = delivery;
  const extension = validateProfile(profile);
  deliveryFilters(delivery, projection.total);
  if (delivery.loudness != null && (profile.kind === 'subtitles' || profile.audio === 'none'))
    throw Error('当前导出类型不包含音轨，请关闭响度调整。');
  const out = job.output?.path;
  if (
    typeof out !== 'string' ||
    !path.isAbsolute(out) ||
    path.extname(out).toLowerCase() !== '.' + extension ||
    fs.lstatSync(out, { throwIfNoEntry: false })
  )
    throw Error('请选择匹配导出格式且未被使用的文件名。');
  signal.throwIfAborted();
  const work = fs.mkdtempSync(path.join(path.dirname(out), '.lycheecut-export-'));
  const target = path.join(work, randomUUID() + '.' + extension);
  try {
    let evidence;
    if (profile.kind === 'subtitles') {
      report({ stage: 'subtitle-write' });
      const text = subtitleText(job, projection.sourceTotal);
      if (!text?.trim()) throw Error('所选范围没有可导出的字幕。');
      fs.writeFileSync(target, text, { flag: 'wx', mode: 0o600 });
      if (fs.readFileSync(target, 'utf8') !== text) throw Error('字幕文件核验失败。');
      evidence = { verifiedFrames: 0, audioSamples: null };
    } else {
      const selected = selectRange(job, probes, projection, report);
      const { signals, ...verified } = await encodeMedia({
        ...selected,
        probes,
        work,
        target,
        signal,
        report,
      });
      evidence = signals
        ? {
            ...verified,
            quality: require('./movieQuality.cjs').movieQuality(
              selected.job,
              selected.projection.sourceTotal,
              signals,
              verified.verifiedFrames,
              profile.fps,
              delivery.start
            ),
          }
        : verified;
    }
    signal.throwIfAborted();
    report({ stage: 'verify-hash' });
    const bytes = fs.statSync(target).size;
    const verifiedSha256 = await hashFile(target, signal);
    report({ stage: 'publishing' });
    signal.throwIfAborted();
    fs.linkSync(target, out);
    const result = {
      ...evidence,
      verifiedSha256,
      bytes,
      output_path: out,
      execution: 'local',
      path: 'custom-' + profile.kind,
      format: extension,
      subtitle_pass: profile.kind === 'video' && job.subtitles === true && hasVisibleCaptions(job.editing),
    };
    emit('result', result);
    return result;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
module.exports = { exportProfile, hasSound };
