// 从已校验的多轨工程截取半开输出帧区间，无法保留原合成语义时回退。
const { hasAutomation, normalizeAutomation } = require('./runtime/automation.js');
const { captionDisplayEnd } = require('./runtime/caption-layer.js');
const { validClipOverlaps } = require('./runtime/timelineBounds.js');
const { bindGraphic, graphicEnd, graphicMotionFrames, sliceMotion } = require('./runtime/graphics.js');
const { timelineFps, MAX_TIMELINE_SECONDS } = require('./clipClock.cjs');

// 每次打开素材都会按工程帧率重新采样。切点须保持采样相位，不能把变帧率当恒帧率。
function alignedVideo(streams, left, right, duration, fps) {
  const video = streams?.find((stream) => stream.codec_type === 'video');
  if (!video || video.avg_frame_rate !== video.r_frame_rate) return false;
  const [numerator, denominator] = (video.avg_frame_rate ?? '').split('/').map(Number);
  const unit = fps * denominator;
  return (
    numerator > 0 &&
    unit > 0 &&
    (left * numerator) % unit === 0 &&
    (!right || (duration * numerator) % unit === 0)
  );
}

function statefulMix(channel) {
  return (
    channel.mixAutomation?.length ||
    channel.buses?.some(statefulMix) ||
    (channel.duckUnder && channel.duckDb) ||
    (!channel.bypass &&
      (channel.reverb ||
        channel.deEss ||
        channel.noiseReduction ||
        channel.dereverb ||
        channel.equalizer ||
        channel.compressor ||
        channel.limiterDb !== undefined))
  );
}

function trimClip(clip, asset, track, streams, left, right, fps) {
  const fx = clip.effects?.disabled ? undefined : clip.effects;
  if (
    (clip.sourceDuration ?? clip.duration) !== clip.duration ||
    clip.stem ||
    fx?.reverse ||
    fx?.freeze !== undefined ||
    fx?.keyframes ||
    fx?.speedRamp ||
    fx?.regionMask?.keyframes?.length ||
    fx?.grain ||
    (fx?.motion && fx.motion !== 'still') ||
    (fx?.ramp && fx.ramp !== 'normal') ||
    fx?.voice ||
    fx?.denoise ||
    fx?.bass ||
    fx?.mid ||
    fx?.treble
  )
    return null;
  const duration = clip.duration - left - right;
  if (
    track.kind === 'video' &&
    !track.hidden &&
    !clip.disabled &&
    asset.kind === 'video' &&
    !alignedVideo(streams, left, right, duration, fps)
  )
    return null;

  // 只能保留完整淡变或整段移除，否则渲染器会把剩余的斜坡重新从零开始。
  const head = Math.max(clip.fade_in, Math.min(clip.duration, fx?.audioIn ?? 0));
  const tail = Math.max(clip.fade_out, Math.min(clip.duration, fx?.audioOut ?? 0));
  if (
    (left && left < head) ||
    (right && right < tail) ||
    clip.duration - right < head ||
    clip.duration - left < tail
  )
    return null;
  const result = {
    ...clip,
    duration,
    in: asset.kind === 'image' ? 0 : clip.in + left,
    fade_in: left ? 0 : clip.fade_in,
    fade_out: right ? 0 : clip.fade_out,
  };
  if (clip.sourceDuration !== undefined) result.sourceDuration = duration;
  if (fx) {
    result.effects = { ...fx };
    if (left && fx.audioIn !== undefined) result.effects.audioIn = 0;
    if (right && fx.audioOut !== undefined) result.effects.audioOut = 0;
    if (left) delete result.effects.transition;
  }
  return result;
}

function sliceCaptions(captions, from, to) {
  const result = [];
  const local = (time) => Math.min(to, Math.max(from, time)) - from;
  for (const [index, caption] of captions.entries()) {
    // 先按原顺序判断可见性。移除前一句的截断依据后，不能让已结束显示的字幕复活。
    if (caption.start >= to || captionDisplayEnd(captions, index) <= from) continue;
    const start = local(caption.start);
    const end = local(caption.end);
    const line = { ...caption, start, end };
    if (caption.word_timing) {
      const words = caption.word_timing.words.map((word) => ({
        ...word,
        start: local(word.start),
        end: local(word.end),
      }));
      // 删词会改变整句排版，零长词又会让 normalizeEditing 静默丢弃整个词表。
      if (words.some((word) => word.end <= word.start)) return null;
      line.word_timing = { start, end, words };
    }
    result.push(line);
  }
  return result;
}

function sliceTimeline(job, start, end, probes) {
  const { timeline, editing } = job;
  const fps = timelineFps(timeline);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    hasAutomation(editing.automation)
  )
    return null;
  if (start && (timeline.tracks.some(statefulMix) || (timeline.master && statefulMix(timeline.master))))
    return null;
  const tracks = new Map(timeline.tracks.map((track) => [track.id, track]));
  const clips = [];
  for (const clip of timeline.clips) {
    const finish = clip.start + clip.duration;
    if (finish <= start || clip.start >= end) continue;
    if (start && !clip.effects?.disabled && clip.effects?.duck) return null;
    const left = Math.max(0, start - clip.start);
    const right = Math.max(0, finish - end);
    const part =
      left || right
        ? trimClip(
            clip,
            job.assets[clip.asset],
            tracks.get(clip.track),
            probes.get(clip.asset),
            left,
            right,
            fps
          )
        : clip;
    if (!part) return null;
    clips.push({ ...part, start: Math.max(0, clip.start - start) });
  }
  const sliced = { ...timeline, clips };
  if (timeline.graphics !== undefined) {
    sliced.graphics = [];
    for (const source of timeline.graphics) {
      const finish = source.start + source.duration;
      if (finish <= start || source.start >= end) continue;
      // 父级可处于选区之外。先将依赖转换为当前层自身的位移，无法无损保存的路径交回全片合成。
      let graphic = source;
      if (source.parentId) {
        try {
          graphic = bindGraphic(timeline.graphics, source, undefined, source.start);
        } catch {
          return null;
        }
      }
      const first = Math.max(start, graphic.start);
      const last = Math.min(end, finish);
      const part = { ...graphic, start: first - start, duration: last - first };
      if (graphic.motionPath) {
        part.motionPath = sliceMotion(graphic.motionPath, first - graphic.start, part.duration);
        if (part.motionPath.length > 32) return null;
      }
      if (first !== graphic.start || last !== finish) {
        // 切掉整段动画后不能在新边界重放。切进斜坡时交给完整工程按原时钟渲染。
        const motion = graphicMotionFrames(graphic);
        const head = graphic.start + (graphic.entrance ? motion : 0);
        const tail = finish - (graphic.exit ? motion : 0);
        if (
          !graphic.disabled &&
          ((first > graphic.start && first < head) ||
            last < head ||
            (last < finish && last > tail) ||
            first > tail)
        )
          return null;
        if (first > graphic.start || graphic.disabled) delete part.entrance;
        if (last < finish || graphic.disabled) delete part.exit;
        if (part.entrance || part.exit) part.motionFrames = motion;
        else delete part.motionFrames;
      }
      sliced.graphics.push(part);
    }
    if (!sliced.graphics.length) delete sliced.graphics;
  }
  // 片段和图文共同定长，二者都未覆盖的尾部留白仍须由全片渲染保留。
  if (
    (!clips.some((clip) => clip.start + clip.duration === end - start) &&
      graphicEnd(sliced.graphics) !== end - start) ||
    !validClipOverlaps(clips)
  )
    return null;
  delete sliced.inFrame;
  delete sliced.outFrame;
  if (timeline.markers !== undefined) {
    if (
      !Array.isArray(timeline.markers) ||
      timeline.markers.some((marker) => !Number.isSafeInteger(marker?.frame))
    )
      return null;
    sliced.markers = timeline.markers
      .filter((marker) => marker.frame >= start && marker.frame < end)
      .map((marker) => ({ ...marker, frame: marker.frame - start }));
  }
  if (timeline.adjustments !== undefined) {
    if (!Array.isArray(timeline.adjustments)) return null;
    sliced.adjustments = [];
    for (const layer of timeline.adjustments) {
      if (
        !Number.isSafeInteger(layer?.start) ||
        !Number.isSafeInteger(layer.duration) ||
        layer.start < 0 ||
        layer.duration < 1 ||
        layer.start + layer.duration > MAX_TIMELINE_SECONDS * fps
      )
        return null;
      const first = Math.max(start, layer.start);
      const last = Math.min(end, layer.start + layer.duration);
      if (last <= first) continue;
      if (start && !layer.disabled && !layer.effects?.disabled && layer.effects?.grain) return null;
      sliced.adjustments.push({ ...layer, start: first - start, duration: last - first });
    }
  }
  const from = start / fps;
  const to = end / fps;
  const captions = job.subtitles === false ? [] : sliceCaptions(editing.captions, from, to);
  if (!captions) return null;
  const extra = [];
  for (const track of editing.caption_tracks ?? []) {
    const rows = job.subtitles === false ? [] : sliceCaptions(track.captions, from, to);
    if (!rows) return null;
    extra.push({ ...track, captions: rows });
  }
  const automation = normalizeAutomation();
  for (const point of editing.automation.points) {
    if (point.at > from && point.at < to) automation.points.push({ ...point, at: point.at - from });
  }
  const images = sliced.graphics?.filter((graphic) => graphic.kind === 'image') ?? [];
  const assets = Object.fromEntries([...clips, ...images].map(({ asset }) => [asset, job.assets[asset]]));
  // 已核验的子序列可长于一小时，也可额外占用内部槽位。保留整片时钟裁切，不把中间片当作原素材重新入库校验。
  if (
    Object.keys(assets).length > 1024 ||
    Object.values(assets).some((asset) => asset?.kind === 'video' && asset.duration > 3600)
  )
    return null;
  const result = {
    ...job,
    timeline: sliced,
    editing: { ...editing, automation, captions, ...(editing.caption_tracks && { caption_tracks: extra }) },
    assets,
  };
  delete result.delivery;
  delete result.output;
  return structuredClone(result);
}

module.exports = { sliceTimeline };
