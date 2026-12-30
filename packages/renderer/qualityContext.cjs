// 只用工程时码、实际字幕排版、混音设置和成片电平定位需复核的区间。
const { createTimeMap } = require('./runtime/automation.js');
const {
  captionDisplayEnd,
  captionLayout,
  visibleCaptionTracks,
  captionRows,
} = require('./runtime/caption-layer.js');
const { sampleKeyframes } = require('./runtime/clipKeyframes.js');
const { resolveGraphic, motionAt } = require('./runtime/graphics.js');

// 先按合成时的 工程时基 取帧，选区归零后再转换至成片时钟。字幕与 ASS 一样向上对齐。
function outputClock({ editing, delivery, timeline }, sourceTotal, fps, frames, offset) {
  const rate = timeline.fps ?? 30;
  const map = createTimeMap(editing.automation, sourceTotal / rate);
  const frame = (tick) => Math.max(0, Math.min(frames, Math.round(((tick - offset) * fps) / rate)));
  const total = Math.max(1, Math.round(map.duration * rate));
  // 24/25 fps 下相邻的两个原帧出点可能对应相同的成片长度，优先保留实际出点。
  const end =
    delivery?.start === offset && Number.isSafeInteger(delivery.end)
      ? delivery.end
      : Math.min(total, offset + Math.round((frames * rate) / fps));
  return {
    map,
    rate,
    frame,
    end,
    total,
    clipFrame: (tick) => frame(Math.round(map.toOutput(tick / rate) * rate)),
    captionFrame: (seconds) => frame(Math.ceil(map.toOutput(seconds) * rate - 1e-6)),
    source: (index) => map.toSource(offset / rate + index / fps) * rate,
  };
}

function checkCaptions(context, row) {
  const { job, clock, levels, fps, checks, add } = context;
  const { captions, style, height } = row;
  const { width } = job.delivery ?? job.timeline;
  for (const [index, caption] of captions.entries()) {
    const next = captions[index + 1];
    const end = clock.captionFrame(captionDisplayEnd(captions, index));
    const firstWord = style.word_mode === 'reveal' && caption.word_timing?.words[0];
    const start = clock.captionFrame(firstWord ? firstWord.start : caption.start);
    // ASS 会截短前句。只把两句原时码的冲突提示为复核，不解释为两个字层同时可见。
    if (next && next.start < caption.end) {
      const from = clock.captionFrame(next.start);
      const to = clock.captionFrame(Math.min(next.end, caption.end));
      if (to > from) {
        checks.add('captions');
        add('caption_overlap', from, to);
      }
    }
    if (start >= end) continue;
    checks.add('captions');
    const layout = captionLayout(caption.text, style, width, height);
    const rows = layout.text.split('\n').length;
    const edge = Math.max(style.outline_width, style.background ? 14 : 0);
    const overflow = layout.size * rows * 0.7 + edge > Math.min(layout.y, height - layout.y) + 1;
    const reduced = layout.size < style.font_size * 0.5 && layout.size < 16;
    const clipped =
      caption.end > clock.map.sourceDuration + 1e-6 && end === context.frames && clock.end === clock.total;
    if (overflow || reduced || clipped)
      add('caption_bounds', start, end, overflow || clipped ? 'warning' : 'review');
    // 逐帧确认整段近乎无声，短提示、缺失电平和主动移除音轨不作为静音证据。
    if (levels && end - start >= Math.ceil(fps * 0.6)) {
      let index = start;
      while (index < end && levels[index] >= 0 && levels[index] <= 0.001) index++;
      if (index === end) add('caption_silence', start, end);
    }
  }
}

function key(clip, property, at, fallback) {
  const effects = clip.effects;
  if (!effects || effects.disabled) return fallback;
  const frame = at - clip.start + (effects.keyframeOffset ?? 0);
  return sampleKeyframes(effects.keyframes?.[property], Math.round(frame * 1e7) / 1e7, fallback);
}

// 对长片按约 10 Hz 采样构图与增益。持续风险才进入报告，不扩展到片段或选区之外。
function scan(context, start, end, kind, test) {
  const { fps, clock, add } = context;
  const step = Math.max(1, Math.floor(fps / 10));
  let first;
  for (let index = start; index < end; index += step) {
    if (test(clock.source(index), index)) first ??= index;
    else if (first !== undefined) {
      if (index - first >= fps * 0.4) add(kind, first, index);
      first = undefined;
    }
  }
  if (first !== undefined && end - first >= fps * 0.4) add(kind, first, end);
}

function checkCrop(context, clips) {
  const { job, clock, checks } = context;
  const { delivery, timeline } = job;
  if (!delivery) return;
  const ratio = (delivery.width * timeline.height) / (delivery.height * timeline.width);
  const axis = ratio < 1 ? 'x' : 'y';
  const kept = Math.min(ratio, 1 / ratio);
  if (!(kept > 0 && kept < 1)) return;
  const points =
    delivery.follow?.axis === axis
      ? delivery.follow.points.map(({ frame, offset }) => ({ frame, value: offset }))
      : undefined;
  for (const original of timeline.graphics ?? []) {
    const layer = resolveGraphic(timeline.graphics, original);
    if (layer.disabled || layer.opacity === 0) continue;
    const start = clock.clipFrame(layer.start);
    const end = clock.clipFrame(layer.start + layer.duration);
    if (end <= start) continue;
    const radius = layer[axis === 'x' ? 'width' : 'height'] / 200;
    checks.add('crop');
    scan(context, start, end, 'crop_risk', (_, index) => {
      const center =
        (layer[axis] + motionAt(layer.motionPath, clock.source(index) - layer.start)[axis]) / 100;
      const frame = Math.ceil(((index + 0.5) * clock.rate) / context.fps) - 1;
      const edge = (1 - kept) * sampleKeyframes(points, frame, delivery[axis] ?? 0.5);
      return center - radius < edge - 1e-6 || center + radius > edge + kept + 1e-6;
    });
  }
  for (const clip of clips) {
    const start = clock.clipFrame(clip.start);
    const end = clock.clipFrame(clip.start + clip.duration);
    const fx = clip.effects?.disabled ? {} : (clip.effects ?? {});
    if (end <= start || (!fx.keyframes?.opacity?.length && fx.opacity === 0)) continue;
    // 位置关键帧以画幅中心为零，静态 x/y 仅在铺满或缩放时充当取景焦点。
    const focus = fx.fit === 'cover' || fx.scale > 100 ? (fx[axis] ?? 0) : 0;
    // 跟随轨迹只描述裁框，未指定片段焦点时不能把固定画面中心当成主体。
    const positions = fx.keyframes?.[axis];
    if (points && (positions?.length ? positions.every((point) => point.value === 0) : focus === 0)) continue;
    checks.add('crop');
    scan(context, start, end, 'crop_risk', (at, index) => {
      if (key(clip, 'opacity', at, fx.opacity ?? 100) < 10) return false;
      // fps 滤镜把 工程时基 帧的时间戳四舍五入，取落在本成片帧或之前的最后一帧。
      const frame = Math.ceil(((index + 0.5) * clock.rate) / context.fps) - 1;
      const left = (1 - kept) * sampleKeyframes(points, frame, delivery[axis] ?? 0.5);
      const right = left + kept;
      const center = 0.5 + key(clip, axis, at, focus) / 200;
      return center < left + kept * 0.08 || center > right - kept * 0.08;
    });
  }
}

function checkCuts(context, voices) {
  const { job, clock, checks, levels, frames, offset, fps, add } = context;
  const timed = job.editing.captions.filter((line) => line.word_timing?.words.length);
  if (!timed.length) return;
  const edges = new Set();
  const end = clock.end;
  const ordered = [...voices].sort((a, b) => a.start - b.start);
  for (const [index, clip] of ordered.entries()) {
    const stop = clip.start + clip.duration;
    const first = Math.round(clock.map.toOutput(clip.start / clock.rate) * clock.rate);
    const last = Math.round(clock.map.toOutput(stop / clock.rate) * clock.rate);
    if (first < offset && offset < last) edges.add(offset);
    if (first < end && end < last) edges.add(end);
    const next = ordered[index + 1];
    // 叠化的台词窗口在重叠中点切换，不是硬剪。相同素材连续分割也不会丢音。
    if (!next || stop !== next.start || last < offset || last > end) continue;
    if (clip.asset === next.asset && clip.in + (clip.sourceDuration ?? clip.duration) === next.in) continue;
    edges.add(last);
  }
  if (!edges.size) return;
  for (const tick of edges) {
    const at = clock.map.toSource(tick / clock.rate);
    const crossing = timed.some((line) => {
      if (line.start >= at || line.end <= at) return false;
      checks.add('cuts');
      return line.word_timing.words.some(
        (word) => word.level === 'token' && word.start + 1 / clock.rate < at && at < word.end - 1 / clock.rate
      );
    });
    if (!crossing || clock.map.at(at).gain === 0) continue;
    const position = clock.frame(tick);
    const pad = Math.ceil(fps * 0.1);
    const start = Math.max(0, position - pad);
    const finish = Math.min(frames, position + pad);
    if (levels) {
      const audible = (from, to) => {
        for (let i = from; i < to; i++) if (levels[i] > 0.003 && levels[i] <= 1) return true;
        return false;
      };
      if (
        (start < position && !audible(start, position)) ||
        (finish > position && !audible(position, finish))
      )
        continue;
    }
    add('cut_speech', start, finish);
  }
}

function checkMix(context, voices, beds, tracks) {
  const { job, clock, levels, checks, frames } = context;
  if (!beds.length || !job.editing.captions.length) return;
  // 仅比较有台词时码、可听原声与独立音轨相交的区间。成片 RMS 只用于排除静音。
  const speech = new Uint8Array(frames);
  for (const line of job.editing.captions) {
    speech.fill(1, clock.captionFrame(line.start), clock.captionFrame(line.end));
  }
  const gain = (clip, at) =>
    key(clip, 'volume', at, clip.volume_db ?? 0) + (tracks.get(clip.track).gainDb ?? 0);
  for (const bed of beds) {
    const track = tracks.get(bed.track);
    const fx = bed.effects?.disabled ? {} : (bed.effects ?? {});
    for (const voice of voices) {
      const start = clock.clipFrame(Math.max(voice.start, bed.start + (fx.audioIn ?? bed.fade_in ?? 0)));
      const end = clock.clipFrame(
        Math.min(voice.start + voice.duration, bed.start + bed.duration - (fx.audioOut ?? bed.fade_out ?? 0))
      );
      if (end <= start) continue;
      if (!speech.subarray(start, end).includes(1)) continue;
      checks.add('mix');
      const duck = track.duckUnder
        ? track.duckUnder === voice.track
          ? (track.duckDb ?? 0)
          : 0
        : (fx.duck ?? 0);
      scan(context, start, end, 'music_mask', (at, frame) => {
        if (!speech[frame] || (levels && !(levels[frame] > 0.003 && levels[frame] <= 1))) return false;
        const voiceDb = gain(voice, at) + 20 * Math.log10(clock.map.at(at / clock.rate).gain);
        const bedDb = gain(bed, at) - duck;
        return voiceDb > -45 && bedDb >= -12 && bedDb >= voiceDb - 6;
      });
    }
  }
}

function contextSignals({ job, sourceTotal, levels, fps, frames, offset = 0 }) {
  const checks = new Set();
  const issues = [];
  let truncated = false;
  if (
    !job?.timeline ||
    !job.editing ||
    ![24, 25, 30, 50, 60].includes(fps) ||
    !Number.isSafeInteger(frames) ||
    frames < 1 ||
    frames > 864000 ||
    !Number.isSafeInteger(sourceTotal) ||
    sourceTotal < 1 ||
    sourceTotal > 7200 * (job.timeline.fps ?? 30) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > 432000 ||
    (job.delivery?.profile && job.delivery.profile.kind !== 'video')
  ) {
    const result = { checks: [], issues };
    Object.defineProperty(result, 'truncated', { value: false, enumerable: false });
    return result;
  }
  const clock = outputClock(job, sourceTotal, fps, frames, offset);
  const add = (kind, startFrame, endFrame, severity = 'review') => {
    if (startFrame >= endFrame) return;
    if (issues.length >= 40) {
      truncated = true;
      return;
    }
    if (
      issues.some(
        (issue) => issue.kind === kind && issue.startFrame === startFrame && issue.endFrame === endFrame
      )
    )
      return;
    issues.push({ kind, startFrame, endFrame, severity });
  };
  const sound = job.delivery?.profile?.audio !== 'none' && !job.timeline.master?.muted;
  const context = {
    job,
    clock,
    fps,
    frames,
    offset,
    checks,
    add,
    levels: sound && levels?.length === frames ? levels : null,
  };
  if (job.subtitles === true) {
    const { width, height } = job.delivery ?? job.timeline;
    for (const row of captionRows(visibleCaptionTracks(job.editing), width, height))
      checkCaptions(context, row);
  }
  const { tracks, clips } = job.timeline;
  const lanes = new Map(tracks.map((track) => [track.id, track]));
  const enabled = clips.filter((clip) => !clip.disabled && lanes.has(clip.track));
  checkCrop(
    context,
    enabled.filter((clip) => {
      const track = lanes.get(clip.track);
      return track.kind === 'video' && !track.hidden;
    })
  );
  if (sound) {
    const main = tracks.find((track) => track.kind === 'video')?.id;
    const solo = tracks.some((track) => track.solo);
    const audible = enabled.filter((clip) => {
      const track = lanes.get(clip.track);
      const asset = job.assets?.[clip.asset];
      const volume = clip.effects?.disabled ? undefined : clip.effects?.keyframes?.volume;
      const peak = volume?.length ? Math.max(...volume.map((point) => point.value)) : (clip.volume_db ?? 0);
      return (
        !track.muted &&
        !job.timeline.master?.buses?.some((bus) => bus.id === track.busId && bus.muted) &&
        peak + (track.gainDb ?? 0) > -45 &&
        (!solo || track.solo) &&
        !clip.audioDetached &&
        !clip.audioMuted &&
        asset &&
        asset.kind !== 'image' &&
        asset.has_audio !== false
      );
    });
    const voices = audible.filter(
      (clip) =>
        clip.stem !== 'background' &&
        (clip.track === main ||
          enabled.some(
            (video) =>
              video.track === main &&
              video.audioDetached &&
              video.id === clip.detachedFrom &&
              video.asset === clip.asset
          ))
    );
    if (voices.length) {
      checkCuts(context, voices);
      const beds = audible.filter(
        (clip) =>
          clip.stem === 'background' ||
          (lanes.get(clip.track).kind === 'audio' && !clip.detachedFrom && clip.stem !== 'voice')
      );
      checkMix(context, voices, beds, lanes);
    }
  }
  const result = { checks: [...checks], issues: issues.sort((a, b) => a.startFrame - b.startFrame) };
  Object.defineProperty(result, 'truncated', { value: truncated, enumerable: false });
  return result;
}

module.exports = { contextSignals };
