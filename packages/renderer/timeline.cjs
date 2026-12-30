// 校验多轨工程并投影到输出帧，源帧区间左闭右开，MLT 的出点包含末帧。
const fs = require('node:fs');
const path = require('node:path');
const { createTimeMap, hasAutomation } = require('./runtime/automation.js');
const { analysisProfile, FPS } = require('./analysis-profile.cjs');
const { compactVolumeKeys } = require('./volume-envelope.cjs');
const { validMixChannel, validRouting, validStem } = require('./runtime/mixerBounds.js');
const { validCompositing, validLayerBindings } = require('./runtime/compositing.js');
const { validClipOverlaps } = require('./runtime/timelineBounds.js');
const { validateColorGrade } = require('./runtime/colorGrade.js');
const { validateRegionMask } = require('./runtime/regionMask.js');
const { validateFraming } = require('./runtime/autoReframe.js');
const { validateSubjectMask } = require('./runtime/subjectMask.js');
const { validateSpeedRamp } = require('./runtime/speedRamp.js');
const { validateGraphics, graphicEnd } = require('./runtime/graphics.js');
const { timelineFps, MAX_TIMELINE_SECONDS } = require('./clipClock.cjs');
const { planSequences } = require('./sequenceGraph.cjs');
const ID = /^[a-zA-Z0-9_-]{1,80}$/;
const identifier = (id) => typeof id === 'string' && ID.test(id);
const integer = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
function validateBase(t, assets, instances = 0) {
  if (!t || t.version !== 1 || ![t.width, t.height].every((v) => integer(v, 16, 4096) && v % 2 === 0))
    throw Error('多轨工程画幅或时间基准不支持');
  const fps = timelineFps(t);
  const graphics = validateGraphics(t.graphics, fps);
  if (!validLayerBindings(t)) throw Error('图文父级或调整层合成参数无效。');
  if (t.adjustments?.some((layer) => layer.effects?.reframe !== undefined))
    throw Error('调整图层不能使用智能构图。');
  if (t.adjustments?.some((layer) => layer.effects?.subjectMask !== undefined))
    throw Error('调整图层不能使用主体蒙版。');
  const maxFrames = MAX_TIMELINE_SECONDS * fps;
  if (
    !Array.isArray(t.tracks) ||
    t.tracks.length > 24 ||
    !Array.isArray(t.clips) ||
    (t.clips.length ? !t.tracks.length : !graphics.length && !instances) ||
    t.clips.length + instances > 1000
  )
    throw Error('多轨工程最多支持 24 轨、1000 个片段，至少需要一个片段、图文或嵌套实例。');
  if (!assets || typeof assets !== 'object' || Array.isArray(assets) || Object.keys(assets).length > 1024)
    throw Error('工程素材表无效或超过 1024 项。');
  for (const graphic of graphics) {
    if (
      graphic.kind === 'image' &&
      (!Object.hasOwn(assets, graphic.asset) || assets[graphic.asset]?.kind !== 'image')
    )
      throw Error('图文引用的图片素材不存在或类型不符，请重新选择。');
  }
  if (!validRouting(t)) throw Error('混音总线或自动化无效。');
  if (t.master !== undefined && !validMixChannel(t.master)) throw Error('主输出混音参数无效。');
  const tracks = new Map();
  for (const track of t.tracks) {
    if (!identifier(track?.id) || tracks.has(track.id) || !['video', 'audio'].includes(track.kind))
      throw Error('轨道定义无效');
    if (
      !validMixChannel(track) ||
      (track.duckDb !== undefined &&
        (!Number.isFinite(track.duckDb) || track.duckDb < 0 || track.duckDb > 24))
    )
      throw Error('轨道增益、压低量或混音参数超出范围。');
    tracks.set(track.id, track);
  }
  for (const track of tracks.values()) {
    if (track.duckUnder !== undefined && (track.duckUnder === track.id || !tracks.has(track.duckUnder)))
      throw Error('请选择其他轨道作为配乐压低来源。');
  }
  const ids = new Set();
  for (const c of t.clips) {
    const a = typeof c?.asset === 'string' && Object.hasOwn(assets, c.asset) && assets[c.asset];
    if (
      !identifier(c?.id) ||
      ids.has(c.id) ||
      !tracks.has(c.track) ||
      !a ||
      !['video', 'image', 'audio'].includes(a.kind)
    )
      throw Error('片段关联无效');
    ids.add(c.id);
    if (
      [c.audioMuted, c.audioDetached, c.disabled].some(
        (flag) => flag !== undefined && typeof flag !== 'boolean'
      )
    )
      throw Error('片段启用或原声状态无效。');
    if (!validStem(c) || (c.stem && (a.kind === 'image' || a.has_audio === false || c.audioDetached)))
      throw Error('分离声部或音频来源无效。');
    const audioTrack = tracks.get(c.track).kind === 'audio';
    if (c.detachedFrom !== undefined) {
      // 删除原画面后仍可独立播放，只有明确标记的原声才能在音轨引用视频。
      const source = t.clips.find((item) => item?.id === c.detachedFrom);
      if (
        !identifier(c.detachedFrom) ||
        c.detachedFrom === c.id ||
        !audioTrack ||
        c.audioDetached ||
        a.kind !== 'video' ||
        a.has_audio === false ||
        (source &&
          (source.asset !== c.asset || !source.audioDetached || tracks.get(source.track)?.kind !== 'video'))
      )
        throw Error('分离音频与原视频关联无效，请核对素材和轨道。');
    } else if (
      audioTrack
        ? a.kind !== 'audio' || c.audioDetached
        : a.kind === 'audio' || (c.audioDetached && a.kind !== 'video')
    )
      throw Error('请将音频放入音频轨道');
    if (
      !integer(c.start, 0, maxFrames) ||
      !integer(c.in, 0, 3600 * fps) ||
      !integer(c.duration, 1, maxFrames) ||
      c.start + c.duration > maxFrames ||
      !integer(c.fade_in, 0, c.duration) ||
      !integer(c.fade_out, 0, c.duration) ||
      c.fade_in + c.fade_out > c.duration ||
      !Number.isFinite(c.volume_db) ||
      c.volume_db < -60 ||
      c.volume_db > 12
    )
      throw Error('片段时间或音量无效');
    if (!validCompositing(c.effects)) throw Error('抠像、混合模式或透明通道参数无效。');
    if (c.effects?.colorGrade !== undefined) validateColorGrade(c.effects.colorGrade);
    if (c.effects?.speedRamp !== undefined) {
      validateSpeedRamp(c.effects.speedRamp);
      if (c.effects.freeze !== undefined || a.kind === 'image') throw Error('自由变速不能用于定格或静图。');
    }
    if (c.effects?.regionMask !== undefined) {
      const mask = validateRegionMask(c.effects.regionMask);
      if (mask.keyframes?.some((key) => key.frame >= c.duration)) throw Error('蒙版关键帧超出当前片段。');
    }
    if (c.effects?.reframe !== undefined) {
      if (audioTrack || !['video', 'image'].includes(a.kind)) throw Error('智能构图只能用于视频轨上的画面。');
      validateFraming(c.effects.reframe, fps);
    }
    if (c.effects?.subjectMask !== undefined) {
      if (audioTrack || a.kind !== 'video') throw Error('主体蒙版只能用于视频轨道上的视频片段。');
      validateSubjectMask(c.effects.subjectMask, c, fps);
    }
    const sourceDuration = c.sourceDuration === undefined ? c.duration : c.sourceDuration;
    if (
      !integer(sourceDuration, 1, maxFrames) ||
      sourceDuration * 10 < c.duration ||
      sourceDuration > 100 * c.duration
    )
      throw Error('片段变速须在 0.1 至 100 倍之间，素材用量须为正整数帧。');
    if (c.keepPitch !== undefined && typeof c.keepPitch !== 'boolean') throw Error('保持音调开关无效。');
    if (a.kind === 'image' && sourceDuration !== c.duration)
      throw Error('图片不支持素材变速，请调整显示时长。');
    if (
      a.kind !== 'image' &&
      (!Number.isFinite(a.duration) ||
        a.duration > 3600 ||
        c.in + sourceDuration > Math.floor(a.duration * fps + 0.01))
    )
      throw Error('裁剪范围超过素材时长');
  }
  if (!validClipOverlaps(t.clips)) throw Error('同轨重叠必须等于后片段的淡入帧数，且不能重叠三个片段');
  return Math.max(graphicEnd(graphics), ...t.clips.map((c) => c.start + c.duration));
}
function timelinePlan(t, assets) {
  if (
    t?.sequenceSources !== undefined ||
    (t?.nested !== undefined && (!Array.isArray(t.nested) || t.nested.length))
  )
    return planSequences(t, assets, validateBase);
  return { sourceTotal: validateBase(t, assets) };
}
function validateTimeline(t, assets) {
  return timelinePlan(t, assets).sourceTotal;
}
const xml = (s) =>
  String(s).replace(
    /[<>&"']/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]
  );
const props = (object) =>
  Object.entries(object)
    .map(([k, v]) => `<property name="${xml(k)}">${xml(v)}</property>`)
    .join('');
// 只移除共线关键点，不近似平滑曲线；恒速/恒音量区间无需逐帧重复定义。
function compactLinearKeys(keys) {
  const stack = [];
  for (const text of keys) {
    const [left, right] = text.split('=');
    if (right === undefined) return keys;
    const point = { text, x: Number(left), y: Number(right.replace(/dB$/, '')) };
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return keys;
    stack.push(point);
    while (stack.length >= 3) {
      const [a, b, c] = stack.slice(-3);
      if (c.x <= a.x || Math.abs(a.y + ((c.y - a.y) * (b.x - a.x)) / (c.x - a.x) - b.y) > 1e-10) break;
      stack.splice(-2, 1);
    }
  }
  return stack.map((p) => p.text);
}
function timelineProjection(t, assets, editing, { analysis = false } = {}) {
  const plan = timelinePlan(t, assets),
    { fps: projectFps = 30 } = t,
    map = createTimeMap(editing?.automation, plan.sourceTotal / projectFps, projectFps),
    fps = analysis ? FPS : projectFps;
  return { ...plan, map, fps, total: Math.max(1, Math.round(map.duration * fps)) };
}
// 仅正式导出传入本次探测的流信息。空轨不参与合成，画幅允许短边取整相差一个输出像素。
function sequenceLayout(timeline, editing, probes) {
  const fps = timelineFps(timeline);
  if (fps !== 30) return null;
  if (require('./clipRender.cjs').requiresEffects(timeline)) return null;
  if (!timeline.clips.length || hasAutomation(editing?.automation)) return null;
  const track = timeline.tracks.find((item) => item.id === timeline.clips[0].track);
  if (track?.kind !== 'video' || track.hidden || track.muted) return null;
  const aspectRatios = new Map();
  let end = 0;
  for (const clip of [...timeline.clips].sort((left, right) => left.start - right.start)) {
    if (
      clip.track !== track.id ||
      (clip.sourceDuration ?? clip.duration) !== clip.duration ||
      clip.start !== end ||
      clip.fade_in ||
      clip.fade_out ||
      clip.volume_db !== 0
    )
      return null;
    const streams = probes.get(clip.asset);
    if (streams?.length !== 2) return null;
    const video = streams.find((stream) => stream.codec_type === 'video');
    const audio = streams.find((stream) => stream.codec_type === 'audio');
    if (
      video?.codec_name !== 'h264' ||
      video.field_order !== 'progressive' ||
      video.pix_fmt !== 'yuv420p' ||
      video.color_space !== 'bt709' ||
      video.color_primaries !== 'bt709' ||
      video.color_range !== 'tv' ||
      !['bt709', 'iec61966-2-1'].includes(video.color_transfer) ||
      video.sample_aspect_ratio !== '1:1' ||
      video.side_data_list?.length ||
      video.tags?.rotate !== undefined ||
      Number(video.start_time) !== 0 ||
      video.avg_frame_rate !== video.r_frame_rate ||
      !['24/1', '25/1', '30/1'].includes(video.avg_frame_rate)
    )
      return null;
    if (
      audio?.codec_name !== 'aac' ||
      audio.channels !== 2 ||
      audio.sample_rate !== '48000' ||
      Number(audio.start_time) !== 0 ||
      !(Math.abs(Number(video.duration) - Number(audio.duration)) <= 1 / fps)
    )
      return null;
    // 某些 MP4 的音轨时长按毫秒取整。裁剪终点不能落到没有音频覆盖的下一帧。
    const endUs = Math.round(((clip.in + clip.duration) * 1e6) / fps);
    if (endUs > Math.round(Number(audio.duration) * 1e6) + 1000) return null;
    const { width, height } = timeline;
    if (!(video.width > 0 && video.height > 0)) return null;
    const difference = video.width * height - video.height * width;
    if (Math.abs(difference) > (difference < 0 ? video.height : video.width)) return null;
    // affine 把等比缩放的内框向下取偶数。按同样的内框给 MLT 换算像素比，
    // 避免短边缺两列时全留在一侧。等比例素材不改像素比。
    if (difference < 0) aspectRatios.set(clip.asset, ((width - 2) * video.height) / (height * video.width));
    if (difference > 0) aspectRatios.set(clip.asset, (width * video.height) / ((height - 2) * video.width));
    end += clip.duration;
  }
  return { aspectRatios };
}
function renderSize({ width, height }, preview, maxSide = 720) {
  if (!preview) return { width, height };
  if (!Number.isSafeInteger(maxSide) || maxSide < 2) throw Error('预览长边尺寸无效。');
  const scale = Math.min(1, (maxSide - (maxSide % 2)) / Math.max(width, height));
  const even = (side) => Math.max(2, Math.round((side * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}
function timelineXML(t, assets, { preview = false, maxSide, editing, analysis = false, sequence } = {}) {
  const { total, map, fps } = timelineProjection(t, assets, editing, { analysis }),
    { fps: projectFps = 30 } = t,
    warped = hasAutomation(editing?.automation) || fps !== projectFps;
  if (
    t.clips.some((clip) => (clip.sourceDuration ?? clip.duration) !== clip.duration) ||
    require('./clipRender.cjs').requiresEffects(t)
  )
    throw Error('此时间线需要逐片段合成。');
  const size = analysis ? analysisProfile({ ...t, duration: map.duration }) : renderSize(t, preview, maxSide);
  const { width, height } = size;
  const frame = (time) => Math.round(map.toOutput(time / projectFps) * fps);
  const clips = t.tracks.flatMap((track) =>
    t.clips
      .filter((c) => c.track === track.id)
      .sort((a, b) => a.start - b.start)
      .map((c) => ({
        ...c,
        source: c,
        ...(warped
          ? {
              start: frame(c.start),
              in: 0,
              duration: Math.max(1, frame(c.start + c.duration) - frame(c.start)),
              fade_in: frame(c.start + c.fade_in) - frame(c.start),
              fade_out: frame(c.start + c.duration) - frame(c.start + c.duration - c.fade_out),
            }
          : {}),
        trackKind: track.kind,
        muted: track.muted,
        hidden: track.hidden,
      }))
  );
  const producers = [],
    playlists = [],
    transitions = [];
  clips.forEach((c, i) => {
    const a = assets[c.asset],
      file = path.resolve(a.path);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw Error('本地素材缺失');
    // A dedicated producer preserves per-clip volume and trim while reusing the source file.
    let fadeOut = c.fade_out;
    const next = clips.find(
      (n) => n.track === c.track && n.start > c.start && n.start < c.start + c.duration
    );
    if (next) fadeOut = Math.max(fadeOut, c.start + c.duration - next.start);
    const level = c.muted ? -90 : c.volume_db,
      levels = new Map([
        [0, c.fade_in ? -90 : level],
        [Math.max(0, c.duration - 1), fadeOut ? -90 : level],
      ]);
    if (c.fade_in) levels.set(c.fade_in - 1, level);
    if (fadeOut) levels.set(c.duration - fadeOut, level);
    let volume = [...levels]
        .sort((a, b) => a[0] - b[0])
        .map(([f, v]) => `${f}=${v}dB`)
        .join(';'),
      link = '';
    if (warped) {
      const times = [],
        gains = [],
        old = c.source;
      const rawFadeOut = Math.max(old.fade_out, next ? old.start + old.duration - next.source.start : 0);
      for (let f = 0; f <= c.duration; f++) {
        const source = map.toSource((c.start + f) / fps),
          local = Math.max(0, Math.min(old.duration, source * projectFps - old.start));
        times.push(`${f}=${(old.in + local) / projectFps}`);
        const fade = Math.min(
          1,
          old.fade_in ? local / old.fade_in : 1,
          rawFadeOut ? (old.duration - local) / rawFadeOut : 1
        );
        const gain = c.trackKind === 'video' ? map.at(source).gain : 1;
        const db = c.muted ? -90 : Math.max(-90, c.volume_db + 20 * Math.log10(Math.max(1e-5, fade * gain)));
        gains.push(`${f}=${db.toFixed(6)}dB`);
      }
      const pinnedFrames = [];
      // 控制点/淡变连接处保留相邻输出帧的原值；每个片段独立精简，不跨轨混合。
      for (const sourceTime of [
        ...map.points.map((p) => p.at),
        old.start / projectFps,
        (old.start + old.fade_in) / projectFps,
        (old.start + old.duration - rawFadeOut) / projectFps,
        (old.start + old.duration) / projectFps,
      ]) {
        const f = map.toOutput(sourceTime) * fps - c.start;
        if (f >= 0 && f <= c.duration) pinnedFrames.push(Math.floor(f), Math.ceil(f));
      }
      volume = compactVolumeKeys(gains, { pinnedFrames }).join(';');
      if (a.kind !== 'image')
        link = `<link in="0" out="${c.duration - 1}">${props({ mlt_service: 'timeremap', time_map: (analysis ? compactLinearKeys(times) : times).join(';'), pitch: 1, image_mode: 'nearest' })}</link>`;
    }
    const ratio = sequence?.aspectRatios.get(c.asset);
    producers.push(
      `<chain id="p${i}" out="${warped ? c.duration - 1 : c.in + c.duration - 1}">${props({ mlt_service: 'avformat', resource: file, eof: 'pause', ...(ratio ? { force_aspect_ratio: ratio } : {}), ...(a.kind === 'image' ? { ttl: total, length: total } : {}), ...(c.trackKind === 'audio' ? { video_index: -1 } : {}) })}${link}<filter in="${c.in}" out="${c.in + c.duration - 1}">${props({ mlt_service: 'volume', level: volume })}</filter></chain>`
    );
    const entry = `<entry producer="p${i}" in="${c.in}" out="${c.in + c.duration - 1}"/>`;
    if (sequence) {
      playlists.push(entry);
      return;
    }
    playlists.push(
      `<playlist id="l${i}">${c.start ? `<blank length="${c.start}"/>` : ''}${entry}</playlist>`
    );
    transitions.push(
      `<transition in="${c.start}" out="${c.start + c.duration - 1}">${props({ mlt_service: 'mix', a_track: 0, b_track: i + 1, always_active: 1, sum: 1 })}</transition>`
    );
    if (c.trackKind === 'video' && !c.hidden) {
      const keys = new Map([
        [0, c.fade_in ? 0 : 100],
        [Math.max(0, c.duration - 1), c.fade_out ? 0 : 100],
      ]);
      if (c.fade_in) keys.set(c.fade_in - 1, 100);
      if (c.fade_out) keys.set(c.duration - c.fade_out, 100);
      const rect = [...keys]
        .sort((a, b) => a[0] - b[0])
        .map(([f, opacity]) => `${f}=0%/0%:100%x100%:${opacity}%`)
        .join(';');
      // timeremap 帧在取图前不带 meta.media.width/height；当前原生包的 affine
      // 会据此算出无效宽高而输出黑画面。仅此路径使用 core/composite，保持
      // 相同比例、居中及逐帧透明度；不移除轨道合成或把平滑曲线降为分段恒速。
      const composition = warped
        ? { mlt_service: 'composite', geometry: rect, progressive: 1, halign: 'centre', sliced_composite: 1 }
        : { mlt_service: 'affine', rect, halign: 'center', threads: 2 };
      transitions.push(
        `<transition in="${c.start}" out="${c.start + c.duration - 1}">${props({ ...composition, a_track: 0, b_track: i + 1, distort: 0, fill: 1, valign: 'middle' })}</transition>`
      );
    }
  });
  const header = `<?xml version="1.0" encoding="utf-8"?><mlt producer="timeline"><profile description="LycheeCut" width="${width}" height="${height}" frame_rate_num="${fps}" frame_rate_den="1" progressive="1" sample_aspect_num="1" sample_aspect_den="1" display_aspect_num="${t.width}" display_aspect_den="${t.height}" colorspace="709"/>`;
  if (sequence)
    return `${header}${producers.join('')}<playlist id="timeline">${playlists.join('')}</playlist></mlt>`;
  return `${header}<producer id="black">${props({ mlt_service: 'color', resource: '0x000000ff', length: total })}</producer>${producers.join('')}<playlist id="background"><entry producer="black" in="0" out="${total - 1}"/></playlist>${playlists.join('')}<tractor id="timeline" in="0" out="${total - 1}"><track producer="background"/>${clips.map((c, i) => `<track producer="l${i}" hide="${c.trackKind === 'audio' || c.hidden ? 'video' : 'none'}"/>`).join('')}${transitions.join('')}</tractor></mlt>`;
}
module.exports = {
  validateTimeline,
  timelineXML,
  timelineProjection,
  compactLinearKeys,
  sequenceLayout,
  renderSize,
};
