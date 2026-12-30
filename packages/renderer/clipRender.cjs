// 需要逐片段合成时，预览、分析和成片复用同一份 FFmpeg 滤镜图。
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { clipClock, retimeAudio, number, timelineFps, MAX_TIMELINE_SECONDS } = require('./clipClock.cjs');
const { renderSize } = require('./timeline.cjs');
const { mixOutputs } = require('./audioMixGraph.cjs');
const { keyframeExpressions, transformFilters } = require('./clipMotion.cjs');
const { gradeFilters, sourceAlphaFilters } = require('./clipGrade.cjs');
const { appendRegionMask } = require('./regionMask.cjs');
const { appendSubjectMask, appendSubjectMaskInput } = require('./subjectMask.cjs');
const { appendGraphics } = require('./graphics.cjs');
const { mltRuntime, videoArgs } = require('./media-encoding.cjs');
const { analysisProfile } = require('./analysis-profile.cjs');

function requiresEffects(timeline) {
  if (timeline.adjustments !== undefined && !Array.isArray(timeline.adjustments))
    throw Error('调整图层列表无效。');
  return (
    !!timeline.nested?.length ||
    !!timeline.graphics?.length ||
    timeline.adjustments?.some((layer) => !layer?.disabled && !layer?.effects?.disabled) ||
    timeline.master !== undefined ||
    timeline.tracks.some(
      (track) =>
        track.solo === true ||
        track.gainDb ||
        track.duckUnder ||
        track.duckDb ||
        track.pan !== undefined ||
        track.noiseReduction ||
        track.dereverb ||
        track.equalizer ||
        track.busId ||
        track.mixAutomation?.length ||
        track.compressor !== undefined ||
        track.deEss !== undefined ||
        track.reverb !== undefined ||
        track.limiterDb !== undefined ||
        track.bypass
    ) ||
    timeline.clips.some(
      (c) =>
        c.disabled ||
        c.audioMuted ||
        c.audioDetached ||
        c.detachedFrom ||
        c.stem !== undefined ||
        c.sourceDuration !== undefined ||
        c.keepPitch === false ||
        (c.effects && !c.effects.disabled && Object.keys(c.effects).length > 0)
    )
  );
}
// 时间线的编码、缓存与核验共用同一次后端选择。已启动的 MLT 失败时仍按原错误返回。
function timelineBackend(timeline, { preferFfmpeg = false } = {}) {
  // MLT 的顺序合成只覆盖旧的 30 fps 小工程。长时间线由 FFmpeg 合并连续输入。
  const mlt =
    timelineFps(timeline) === 30 &&
    !preferFfmpeg &&
    timeline.clips.length <= 100 &&
    !requiresEffects(timeline) &&
    mltRuntime({ optional: true });
  if (mlt) return { tool: 'mlt', ...mlt };
  return { tool: 'ffmpeg', exe: process.env.LIKEAI_FFMPEG || 'ffmpeg', args: [], env: process.env };
}

function value(raw, min, max, fallback) {
  if (raw === undefined) return fallback;
  if (!Number.isFinite(raw) || raw < min || raw > max) throw Error('片段效果参数越界，请重置该效果。');
  return raw;
}
function smooth(x, curve) {
  if (curve === 'in') return `pow(${x},2)`;
  if (curve === 'out') return `1-pow(1-(${x}),2)`;
  if (curve === 'smooth') return `pow(${x},2)*(3-2*(${x}))`;
  return x;
}
// 在改变播放速度前按素材时钟移动取景窗，硬切只在切镜帧换机位。平衡分支限制表达式深度。
function framingCrop(track, clip, width, height, preparedReverse) {
  const { points } = track;
  const time = preparedReverse
    ? '(' + (clip.in + (clip.sourceDuration ?? clip.duration) - 1) + '-n)'
    : '(' + clip.in + '+n)';
  function axis(key, start = 0, end = points.length) {
    if (end - start === 1) {
      const left = points[start],
        right = points[start + 1];
      if (!right || right.cut || right[key] === left[key]) return number(left[key]);
      return (
        '(' +
        number(left[key]) +
        '+(' +
        number(right[key] - left[key]) +
        ')*clip((' +
        time +
        '-' +
        left.frame +
        ')/' +
        (right.frame - left.frame) +
        ',0,1))'
      );
    }
    const cut = (start + end) >> 1;
    return (
      'if(lt(' +
      time +
      ',' +
      points[cut].frame +
      '),' +
      axis(key, start, cut) +
      ',' +
      axis(key, cut, end) +
      ')'
    );
  }
  const ratio = width + '/' + height;
  return (
    "crop=w='min(iw,ih*" +
    ratio +
    ")':h='min(ih,iw/ (" +
    ratio +
    "))':x='clip(iw*" +
    axis('x') +
    "-ow/2,0,iw-ow)':y='clip(ih*" +
    axis('y') +
    "-oh/2,0,ih-oh)':exact=1"
  );
}

function motionFilters(fx, clip, clock, { width, height, keys, index }) {
  const scale = value(fx.scale, 10, 300, 100) / 100;
  const rotation = value(fx.rotation, -360, 360, 0);
  const transform = Boolean(keys.x || keys.y || keys.scale || keys.rotation || rotation);
  const x = (value(fx.x, -100, 100, 0) + 100) / 200,
    y = (value(fx.y, -100, 100, 0) + 100) / 200;
  const cover = !!fx.reframe || fx.fit === 'cover';
  const fit = cover ? 'increase' : 'decrease';
  const filters = [
    `scale=${width}:${height}:force_original_aspect_ratio=${fit}:force_divisible_by=2`,
    'setsar=1',
    ...sourceAlphaFilters(fx.alphaMode, index),
    'format=rgba',
  ];
  if (cover) filters.push(`crop=${width}:${height}:(iw-ow)*${keys.x ? 0.5 : x}:(ih-oh)*${keys.y ? 0.5 : y}`);
  else filters.push(`pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black@0`);
  const movement = ['in', 'out', 'pulse'].includes(fx.motion);
  let zoom = scale;
  if (scale > 1 && !keys.scale) {
    const maxFrames = MAX_TIMELINE_SECONDS * clock.projectFps;
    const offset = value(fx.motionOffset, 0, maxFrames, 0),
      length = value(fx.motionLength, 1, maxFrames, clip.duration);
    const u = `clip((${offset}+${transform ? '(on-1)' : 'on'}*${clip.duration}/${clock.frames})/${Math.max(1, length - 1)},0,1)`;
    const f = fx.motion === 'pulse' ? `min(1,3*min(${u},1-(${u})))` : fx.motion === 'out' ? `1-(${u})` : u;
    zoom = movement ? `1+${number(scale - 1)}*(${smooth(f, 'smooth')})` : scale;
  }
  if (!transform && scale > 1) {
    filters.push(
      `zoompan=z='${zoom}':x='(iw-iw/zoom)*${x}':y='(ih-ih/zoom)*${y}':d=1:s=${width}x${height}:fps=${clock.fps}`
    );
  }
  filters.push('format=rgba');
  return { filters, transform: transform ? transformFilters(keys, fx, zoom, width, height) : [] };
}
function videoFade(fx, inFrames, outFrames, frames, previousBlack) {
  const list = [];
  const fade = (direction, length) => {
    if (!length) return;
    const start = direction === 'in' ? 0 : Math.max(0, frames - length);
    const fraction = `clip((N-${start})/${Math.max(1, length - 1)},0,1)`;
    const amount = smooth(direction === 'in' ? fraction : `1-(${fraction})`, fx.curve);
    if (direction === 'in' && fx.transition === 'wipe') {
      list.push(
        `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*lte(X/W,${amount})':interpolation=nearest`
      );
    } else if (direction === 'in' && fx.transition === 'black') {
      list.push(
        `fade=in:s=${Math.floor(length / 2)}:n=${Math.max(1, length - Math.floor(length / 2))}:color=black`
      );
    } else if (fx.curve && fx.curve !== 'linear') {
      list.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${amount})':interpolation=nearest`);
    } else list.push(`fade=${direction}:s=${start}:n=${Math.max(1, length - 1)}:alpha=1`);
  };
  fade('in', inFrames);
  fade('out', outFrames);
  if (previousBlack)
    list.push(
      `fade=out:s=${Math.max(0, frames - previousBlack)}:n=${Math.max(1, Math.floor(previousBlack / 2))}:color=black`
    );
  return list;
}
// 先在平面 RGB 中计算混合色，再以底图的覆盖率插值，最后由 overlay 做一次直通 Alpha 合成。
function blendLayer(graph, background, foreground, mode, delay, { index, alpha }) {
  const under = `[under${index}]`;
  const copy = `[copy${index}]`;
  const merged = `[merged${index}]`;
  graph.push(`${background}split${under}${copy}`);
  if (alpha) {
    // Cs' = (1 - Ab) * Cs + Ab * B(Cb, Cs)。底图透明处保留源色，第四平面始终取前景。
    graph.push(
      `${copy}format=gbrap,split[back${index}][coverage${index}]`,
      `[coverage${index}]alphaextract,format=gbrap[weight${index}]`,
      `${foreground}format=gbrap,split[original${index}][front${index}]`,
      `[back${index}][front${index}]blend=all_mode=${mode}:shortest=1[mixed${index}]`
    );
    // maskedmerge 等待第一路起帧时会积压整段底图。入点前只引用首帧，实际叠加仍受外层区间限制。
    let original = `[original${index}]`;
    if (delay) {
      graph.push(`${original}tpad=start_mode=clone:start=${delay},setpts=N[aligned${index}]`);
      original = `[aligned${index}]`;
    }
    graph.push(
      `${original}[mixed${index}][weight${index}]maskedmerge=planes=7:enable='gte(n,${delay})',format=rgba${merged}`
    );
  } else {
    // 不透明底图无需插值。仅混合前三个平面，第四平面以零权重取第二路的源 Alpha。
    graph.push(
      `${copy}format=gbrap[back${index}]`,
      `${foreground}format=gbrap[front${index}]`,
      `[back${index}][front${index}]blend=c0_mode=${mode}:c1_mode=${mode}:c2_mode=${mode}:c3_opacity=0:shortest=1,format=rgba${merged}`
    );
  }
  return { background: under, foreground: merged };
}

function videoLayer(graph, background, ref, clip, fx, clock, options) {
  const { width, height, fps, work, index, inFrames, outFrames, black, keys, subject } = options;
  const frames = clock.frames;
  const sourceFrames = clip.sourceDuration ?? clip.duration;
  const filters = ['setpts=PTS-STARTPTS', 'fps=' + clock.projectFps, 'trim=end_frame=' + sourceFrames];
  if (subject) {
    // 在主体蒙版前解释源 Alpha，后续画幅适配保留计算好的透明区。
    const input = `[subjectSource${index}]`;
    filters.push(...sourceAlphaFilters(fx.alphaMode, index), 'format=gbrap');
    graph.push(ref + filters.join(',') + input);
    ref = appendSubjectMask(graph, input, subject, index);
    filters.length = 0;
  }
  if (fx.reframe) filters.push(framingCrop(fx.reframe, clip, width, height, options.preparedReverse));
  const motion = motionFilters(subject ? { ...fx, alphaMode: undefined } : fx, clip, clock, options);
  if (fx.freeze !== undefined) {
    if (!Number.isSafeInteger(fx.freeze)) throw Error('定格位置必须是片段内的整数帧。');
    const local = value(fx.freeze, 0, clip.duration - 1, 0);
    const frame = Math.floor((local * sourceFrames) / clip.duration);
    filters.push(
      `trim=start_frame=${frame}:end_frame=${frame + 1}`,
      'setpts=PTS-STARTPTS',
      'tpad=stop_mode=clone:stop=' + (sourceFrames - 1)
    );
  } else if (fx.reverse) filters.push('reverse', 'setpts=PTS-STARTPTS');
  filters.push(
    'settb=AVTB',
    `setpts='(${clock.videoPTS})/TB'`,
    'fps=' + fps,
    'tpad=stop_mode=clone:stop=' + frames,
    'trim=end_frame=' + frames,
    'setpts=PTS-STARTPTS',
    ...motion.filters
  );
  // 源 Alpha 只解释一次，后续仅叠加键、蒙版和调色。
  filters.push(...gradeFilters({ ...fx, alphaMode: undefined }, { work, index, width, height }));
  filters.push('format=rgba', ...videoFade(fx, inFrames, outFrames, frames, black), 'format=rgba');
  const opacity = value(fx.opacity, 0, 100, 100) / 100;
  if (keys.opacity) {
    // sendcmd 在每帧更新一次 Alpha 系数，保留已有蒙版和转场透明度。
    const target = 'colorchannelmixer@opacity' + index;
    const amount = keys.opacity.replaceAll(',', '\\\\,');
    filters.push(`sendcmd=c='0 [expr] ${target} aa (${amount})/100'`, `${target}=aa=1`);
  } else if (opacity !== 1) filters.push('colorchannelmixer=aa=' + opacity);
  // 抠掉的幕色仍留在透明像素的 RGB 中。几何插值前预乘，插值后还原直通色，避免轮廓染色。
  if (motion.transform.length) {
    filters.push(
      'format=gbrap',
      'premultiply=inplace=1',
      ...motion.transform,
      'format=gbrap',
      'unpremultiply=inplace=1',
      'format=rgba'
    );
  } else if (fx.scale < 100) {
    const w = 2 * Math.max(1, Math.round((width * fx.scale) / 200)),
      h = 2 * Math.max(1, Math.round((height * fx.scale) / 200));
    const x = Math.round(((width - w) * ((fx.x ?? 0) + 100)) / 200),
      y = Math.round(((height - h) * ((fx.y ?? 0) + 100)) / 200);
    filters.push(
      'format=gbrap16le',
      'premultiply=inplace=1',
      `scale=${w}:${h}:flags=area`,
      'format=gbrap16le',
      'unpremultiply=inplace=1',
      'format=rgba',
      `pad=${width}:${height}:${x}:${y}:color=black@0`
    );
  }
  if (fx.regionMask) {
    const input = `[maskSource${index}]`;
    graph.push(ref + filters.join(',') + input);
    ref = appendRegionMask({
      graph,
      input,
      mask: fx.regionMask,
      width,
      height,
      index,
      clock,
      map: options.map,
      clip,
      fps,
      work,
    });
    filters.length = 0;
  }
  const delay = clock.first + (fx.transition === 'black' ? Math.floor(inFrames / 2) : 0);
  if (delay > clock.first) filters.push(`trim=start_frame=${delay - clock.first}`);
  filters.push(`settb=1/${fps}`, `setpts=PTS-STARTPTS+${delay}`);
  let foreground = `[layer${index}]`;
  graph.push(ref + filters.join(',') + foreground);
  const gate = `:alpha=straight:eof_action=pass:repeatlast=0:enable='between(n,${delay},${clock.first + frames - 1})'`;
  const shadow = value(fx.shadow, 0, 100, 0);
  if (shadow) {
    graph.push(`${foreground}split[orig${index}][shade${index}]`);
    graph.push(
      `[shade${index}]colorchannelmixer=rr=0:gg=0:bb=0:aa=${shadow / 125},gblur=sigma=${Math.max(1, Math.round(height / 65))}[blur${index}]`
    );
    graph.push(
      `${background}[blur${index}]overlay=0:${Math.ceil(height / 50)}:format=rgb${gate}[shadow${index}]`
    );
    background = `[shadow${index}]`;
    foreground = `[orig${index}]`;
  }
  if (fx.blend && fx.blend !== 'normal')
    ({ background, foreground } = blendLayer(graph, background, foreground, fx.blend, delay, options));
  const result = `[base${index}]`;
  const blackout =
    fx.transition === 'black' && inFrames
      ? `,drawbox=x=0:y=0:w=iw:h=ih:c=black:t=fill:enable='eq(n,${delay})'`
      : '';
  graph.push(`${background}${foreground}overlay=0:0:format=rgb${gate}${blackout}${result}`);
  return result;
}

function audioLayer(graph, ref, clip, fx, clock, index, overlap, track, keys) {
  const raw = `[raw${index}]`;
  graph.push(
    ref +
      'aresample=48000:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS,apad,atrim=end_sample=' +
      (clip.sourceDuration ?? clip.duration) * (48000 / clock.projectFps) +
      raw
  );
  let source =
    clip.stem === undefined ? raw : require('./voiceIsolation.cjs').voiceInput(graph, raw, index, clip.stem);
  if (fx.reverse) {
    const reversed = `[reverseAudio${index}]`;
    graph.push(source + 'areverse,asetpts=PTS-STARTPTS' + reversed);
    source = reversed;
  }
  const [input, filters] = retimeAudio(graph, source, clock, index);
  const count = Math.round(clock.duration * 48000);
  filters.push('apad', 'atrim=end_sample=' + count, 'asetpts=PTS-STARTPTS');
  if (fx.voice)
    filters.push('highpass=f=90', 'acompressor=threshold=0.125:ratio=2.5:attack=10:release=100:makeup=1.5');
  if (fx.denoise)
    filters.push('afftdn=nr=' + Math.max(0.01, value(fx.denoise, 0, 100, 0) * 0.35) + ':nf=-40');
  for (const [key, freq] of [
    ['bass', 120],
    ['mid', 1200],
    ['treble', 7500],
  ]) {
    if (fx[key]) filters.push(`equalizer=f=${freq}:width_type=o:width=1.6:g=${value(fx[key], -12, 12, 0)}`);
  }
  if (keys.volume) {
    // 增益分块与关键帧表达式共用采样时钟，避免随解码包大小漂移。
    filters.push(
      `asetnsamples=n=${48000 / clock.volumeRate}:p=0`,
      'asetpts=N/SR/TB',
      `volume='pow(10,(${keys.volume})/20)':eval=frame`
    );
  } else filters.push('volume=' + clip.volume_db + 'dB');
  if ((track.kind === 'video' || clip.detachedFrom) && clock.gain !== '1')
    filters.push(`volume='max(0,${clock.gain})':eval=frame`);
  const curves = { linear: 'tri', in: 'qua', out: 'qsin', smooth: 'hsin' };
  const curve = Object.hasOwn(curves, fx.audioCurve) ? curves[fx.audioCurve] : 'tri';
  const maxFrames = MAX_TIMELINE_SECONDS * clock.projectFps;
  const head = Math.min(clip.duration, value(fx.audioIn, 0, maxFrames, clip.fade_in));
  const tail = Math.min(clip.duration, value(fx.audioOut, 0, maxFrames, Math.max(clip.fade_out, overlap)));
  if (head)
    filters.push(
      `afade=t=in:ss=0:ns=${Math.max(1, Math.round(clock.clock(head / clock.projectFps) * 48000))}:curve=${curve}`
    );
  if (tail) {
    const length = Math.round(
      (clock.duration - clock.clock((clip.duration - tail) / clock.projectFps)) * 48000
    );
    filters.push(`afade=t=out:ss=${Math.max(0, count - length)}:ns=${Math.max(1, length)}:curve=${curve}`);
  }
  const delay = clock.first * (48000 / clock.fps);
  filters.push(`adelay=${delay}S:all=1`);
  const label = `[sound${index}]`;
  graph.push(input + filters.join(',') + label);
  return {
    index,
    label,
    track,
    endSample: delay + count,
    duck: track.duckUnder ? 0 : value(fx.duck, 0, 24, 0),
  };
}

// 调整图层只处理已完成叠加的画面。调色器保持 RGB 通道，在原始数组顺序中逐层应用。
function adjustmentFilters(layers = [], map, fps, total, projectFps) {
  const filters = [];
  // 片尾与时间线共用同一出点，极短时间线经变速取整后仍保留一帧。
  const frame = (source) =>
    source / projectFps >= map.sourceDuration ? total : Math.round(map.toOutput(source / projectFps) * fps);
  for (const layer of layers) {
    if (layer?.disabled === true || layer?.effects?.disabled === true) continue;
    if (
      !Number.isSafeInteger(layer?.start) ||
      layer.start < 0 ||
      !Number.isSafeInteger(layer.duration) ||
      layer.duration < 1 ||
      layer.start + layer.duration > MAX_TIMELINE_SECONDS * projectFps ||
      !layer.effects ||
      typeof layer.effects !== 'object' ||
      Array.isArray(layer.effects)
    )
      throw Error('调整图层区间或参数无效。');
    const start = frame(layer.start),
      end = frame(layer.start + layer.duration);
    if (end <= start) continue;
    const { look, intensity, exposure, contrast, saturation, temperature, tint, grain } = layer.effects;
    if (look !== undefined && !['neutral', 'cinema', 'warm', 'cool', 'mono'].includes(look))
      throw Error('调整图层的调色预设无效。');
    const grade = gradeFilters({ look, intensity, exposure, contrast, saturation, temperature, tint, grain });
    const gate = `:enable='between(n,${start},${end - 1})'`;
    for (const filter of grade) filters.push(filter.startsWith('format=') ? filter : filter + gate);
  }
  return filters;
}

function appendInput(inputs, asset, clip, reversed, inputOffset, projectFps) {
  const image = asset.kind === 'image';
  if (reversed)
    inputs.push(
      '-protocol_whitelist',
      'file,pipe',
      '-threads',
      '1',
      '-f',
      'concat',
      '-safe',
      '1',
      '-i',
      reversed
    );
  else
    inputs.push(
      '-protocol_whitelist',
      'file,pipe',
      '-threads',
      '1',
      ...(image
        ? ['-f', 'image2', '-pattern_type', 'none', '-loop', '1', '-framerate', String(projectFps)]
        : ['-ss', String(inputOffset + clip.in / projectFps)]),
      '-t',
      String((clip.sourceDuration ?? clip.duration) / projectFps),
      '-i',
      path.resolve(asset.path)
    );
}

// 只合并同轨、源和工程时钟都连续的无效果直切。保留工程原片段及每个有意义的边界。
function mergeStraightCuts(clips) {
  const merged = [];
  const plain = (clip) =>
    !clip.fade_in &&
    !clip.fade_out &&
    !clip.stem &&
    (clip.sourceDuration === undefined || clip.sourceDuration === clip.duration) &&
    (!clip.effects ||
      clip.effects.disabled ||
      Object.entries(clip.effects).every(
        ([key, value]) => (key === 'audioIn' || key === 'audioOut') && value === 0
      ));
  for (const clip of clips) {
    const previous = merged.at(-1);
    if (
      previous &&
      previous.track === clip.track &&
      previous.asset === clip.asset &&
      previous.start + previous.duration === clip.start &&
      previous.in + previous.duration === clip.in &&
      previous.volume_db === clip.volume_db &&
      previous.audioMuted === clip.audioMuted &&
      previous.audioDetached === clip.audioDetached &&
      previous.detachedFrom === clip.detachedFrom &&
      plain(previous) &&
      plain(clip)
    ) {
      // 尾段显式关闭的音频淡出要保留，后一个重叠片段可能触发自动淡出。
      const joined = { ...previous, duration: previous.duration + clip.duration, effects: clip.effects };
      delete joined.sourceDuration;
      merged[merged.length - 1] = joined;
    } else merged.push(clip);
  }
  return merged;
}

// 纯画面分段和独立混音分别省略另一条支路，源入点与片段时钟仍共用。
function compositionGraph(job, probes, map, total, { work, prepared, video, videoOnly, trackId, meters }) {
  const timeline = job.timeline;
  if (timeline.nested?.length || timeline.sequenceSources !== undefined)
    throw Error('嵌套时间线需要先合成子序列。');
  const projectFps = timelineFps(timeline);
  const { width, height, fps = projectFps } = video ?? {};
  const alpha = video?.alpha === true || !!video?.alphaView;
  const canvasFormat = alpha ? 'rgba' : 'rgb24';
  const canMerge = map.points.every((point) => point.speed === 1 && point.gain === 1);
  const graph = [];
  if (video)
    graph.push(
      `color=${alpha ? 'black@0' : 'black'}:s=${width}x${height}:r=${fps},format=${canvasFormat},trim=end_frame=${total}[canvas]`
    );
  const inputs = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-filter_complex_threads', '2'];
  const sounds = [];
  const solo = timeline.tracks.some((t) => t.solo === true);
  let background = '[canvas]',
    inputIndex = 0;
  for (const track of timeline.tracks) {
    if (videoOnly && (track.kind !== 'video' || track.hidden)) continue;
    const clips = timeline.clips
      .filter((c) => c.track === track.id && !c.disabled)
      .sort((a, b) => a.start - b.start);
    const lane = canMerge ? mergeStraightCuts(clips) : clips;
    for (const [pos, clip] of lane.entries()) {
      const asset = job.assets[clip.asset],
        image = asset.kind === 'image';
      const visible = video && track.kind === 'video' && !track.hidden;
      const audible =
        !videoOnly &&
        !track.muted &&
        !clip.audioMuted &&
        !clip.audioDetached &&
        (!solo || track.solo) &&
        !image &&
        probes.get(clip.asset)?.some((s) => s.codec_type === 'audio');
      if (!visible && !audible) continue;
      // 声部分离必须作用于正序的原声。若画面已有倒放分块，单独读取这一路素材声音。
      const reversed = visible || !clip.stem ? prepared?.get(clip.id) : undefined;
      const effects = clip.effects?.disabled ? {} : (clip.effects ?? {});
      const fx = reversed ? { ...effects, reverse: false } : effects;
      if (
        clip.sourceDuration !== undefined &&
        (!Number.isSafeInteger(clip.sourceDuration) ||
          clip.sourceDuration < 1 ||
          clip.sourceDuration > MAX_TIMELINE_SECONDS * projectFps)
      )
        throw Error('素材使用时长无效，请核对变速设置。');
      const clock = clipClock(clip, fx, map, fps, projectFps);
      const keys = keyframeExpressions(clip, fx, clock, map, fps);
      const next = lane[pos + 1];
      const overlap = next ? Math.max(0, clip.start + clip.duration - next.start) : 0;
      const inputOffset =
        probes.get(clip.asset)?.find((stream) => stream.codec_type === 'video')?.inputOffset ?? 0;
      appendInput(inputs, asset, clip, reversed, inputOffset, projectFps);
      const index = inputIndex++;
      if (visible) {
        const subject =
          fx.subjectMask === undefined
            ? undefined
            : appendSubjectMaskInput(inputs, fx.subjectMask, {
                work,
                index: inputIndex++,
                clip,
                projectFps,
                preparedReverse: Boolean(reversed),
              });
        const prev = lane[pos - 1];
        const incoming = prev && prev.start + prev.duration > clip.start;
        const frames = (n) => Math.max(0, Math.round(clock.clock(n / projectFps) * fps));
        const inFrames = frames(clip.fade_in);
        const outFrames = clock.frames - frames(clip.duration - clip.fade_out);
        const black =
          next?.effects?.transition === 'black' && !next.effects.disabled
            ? clock.frames - frames(clip.duration - overlap)
            : 0;
        background = videoLayer(
          graph,
          background,
          `[${index}:v:0]`,
          clip,
          incoming ? fx : { ...fx, transition: undefined },
          clock,
          {
            width,
            height,
            fps,
            work,
            index,
            inFrames,
            outFrames,
            black,
            keys,
            map,
            alpha,
            subject,
            preparedReverse: Boolean(reversed),
          }
        );
      }
      if (audible) {
        let audioIndex = index;
        if (reversed && clip.stem) {
          appendInput(inputs, asset, clip, undefined, inputOffset, projectFps);
          audioIndex = inputIndex++;
        }
        sounds.push(
          audioLayer(
            graph,
            `[${audioIndex}:a:0]`,
            clip,
            clip.stem ? effects : fx,
            clock,
            audioIndex,
            overlap,
            track,
            keys
          )
        );
      }
    }
  }
  if (video) {
    const adjustments = adjustmentFilters(timeline.adjustments, map, fps, total, projectFps);
    if (adjustments.length) {
      graph.push(background + [...adjustments, `format=${canvasFormat}[graded]`].join(','));
      background = '[graded]';
    }
    if (timeline.graphics?.length)
      background = appendGraphics(job, {
        graph,
        inputs,
        inputIndex,
        background,
        alpha,
        width,
        height,
        fps,
        projectFps,
        map,
        total,
        work,
      });
    const format = alpha ? 'rgba' : video.losslessRgb ? 'rgb24' : video.prores ? 'yuv422p10le' : 'yuv420p';
    if (video.alphaView === 'matte')
      graph.push(background + 'format=rgba,alphaextract,format=gray,format=yuv420p[video]');
    else if (video.alphaView === 'grid') {
      // 只把网格合到预览流，导出画面和缓存母版保留原来的 RGBA。
      const cell = Math.max(8, Math.round(Math.min(width, height) / 36));
      graph.push(
        `nullsrc=s=${width}x${height}:r=${fps},format=gray,trim=end_frame=1,geq=lum='64+40*mod(floor(X/${cell})+floor(Y/${cell}),2)',format=rgb24,tpad=stop_mode=clone:stop=${total - 1},settb=1/${fps},setpts=N[checker]`
      );
      graph.push(
        `[checker]${background}overlay=0:0:format=rgb:alpha=straight:shortest=1,format=yuv420p[video]`
      );
    } else {
      // 全范围的源片可能把范围标签带到 RGB 合成结果。显式转换亮度范围，避免普通导出成为 yuvj420p。
      const conversion = format === 'yuv420p' ? 'scale=iw:ih:out_range=tv,' : '';
      graph.push(background + conversion + 'format=' + format + '[video]');
    }
  }
  const outputs = videoOnly
    ? []
    : mixOutputs(graph, sounds, timeline, Math.round((total * 48000) / fps), { trackId, meters, map });
  return { inputs, graph, outputs };
}

function buildAudioGraph(job, probes, map, total, { work, trackId = null, meters = false, prepared } = {}) {
  return compositionGraph(job, probes, map, total, { work, trackId, meters, prepared });
}

function makeRender(
  job,
  probes,
  map,
  total,
  { work, preview, maxSide, analysis, prepared, outputVideo, videoOnly = false }
) {
  const timeline = job.timeline;
  const size = analysis
    ? analysisProfile({ ...timeline, duration: map.duration })
    : { ...renderSize(timeline, preview, maxSide), fps: timelineFps(timeline) };
  const { fps } = size;
  const { inputs, graph } = compositionGraph(job, probes, map, total, {
    work,
    prepared,
    video: preview === true ? { ...size, alphaView: job.previewSettings?.alphaView } : size,
    videoOnly,
  });
  const videoLabel = outputVideo?.filters.length ? '[outputVideo]' : '[video]';
  if (outputVideo?.filters.length) graph.push('[video]' + outputVideo.filters.join(',') + videoLabel);
  const filters = graph.join(';\n');
  const longCommand = filters.length + inputs.join(' ').length > 24000;
  // 全片和分段可能先后预备在同一目录，后一个合成图不能覆盖前一个待执行的命令。
  const filename = longCommand ? path.join(work, `clip-effects-${randomUUID()}.graph`) : undefined;
  if (filename) fs.writeFileSync(filename, filters, { flag: 'wx', mode: 0o600 });
  return (frame, target, plan = { backend: 'cpu', threads: 3 }) => [
    ...inputs,
    ...(filename ? ['-/filter_complex', filename] : ['-filter_complex', filters]),
    '-map',
    videoLabel,
    ...(videoOnly ? ['-an'] : ['-map', '[audio]']),
    ...(frame ? ['-ss', String(frame / fps)] : []),
    ...videoArgs(plan.backend, {
      ...size,
      width: outputVideo?.width ?? size.width,
      height: outputVideo?.height ?? size.height,
      purpose: analysis ? 'analysis' : preview ? 'preview' : 'final',
      threads: plan.threads,
    }),
    // 分段各自从关键帧开始。封装时基也整除帧率，防止 concat 累加毫秒舍入误差。
    ...(videoOnly
      ? [
          '-flags:v',
          '+cgop',
          '-bf',
          '0',
          '-video_track_timescale',
          String(fps * 1000),
          '-movie_timescale',
          '48000',
        ]
      : ['-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', analysis ? '64k' : '192k']),
    '-f',
    'mp4',
    ...(preview
      ? ['-g', '6', '-bf', '0', '-movflags', 'frag_keyframe+delay_moov+default_base_moof']
      : ['-movflags', '+faststart', '-progress', 'pipe:2', '-nostats']),
    target,
  ];
}
module.exports = {
  makeRender,
  requiresEffects,
  buildAudioGraph,
  timelineBackend,
  compositionGraph,
  mergeStraightCuts,
};
