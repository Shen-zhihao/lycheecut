// 需要逐片段合成时，预览、分析和成片复用同一份 FFmpeg 滤镜图。
const fs = require('node:fs');
const path = require('node:path');
const { clipClock, retimeAudio, number } = require('./clipClock.cjs');
const { mixOutputs } = require('./audioMixGraph.cjs');
const { keyframeExpressions, transformFilters } = require('./clipMotion.cjs');
const { gradeFilters } = require('./clipGrade.cjs');
const { mltRuntime, videoArgs } = require('./media-encoding.cjs');
const { analysisProfile } = require('./analysis-profile.cjs');

function requiresEffects(timeline) {
  if (timeline.adjustments !== undefined && !Array.isArray(timeline.adjustments))
    throw Error('调整图层列表无效。');
  return (
    timeline.adjustments?.some((layer) => !layer?.disabled && !layer?.effects?.disabled) ||
    timeline.master !== undefined ||
    timeline.tracks.some(
      (track) =>
        track.solo === true ||
        track.gainDb ||
        track.duckUnder ||
        track.duckDb ||
        track.pan !== undefined ||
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
function timelineBackend(timeline) {
  const mlt = !requiresEffects(timeline) && mltRuntime({ optional: true });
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
function motionFilters(fx, clip, clock, width, height, keys) {
  const scale = value(fx.scale, 10, 300, 100) / 100;
  const rotation = value(fx.rotation, -360, 360, 0);
  const transform = Boolean(keys.x || keys.y || keys.scale || keys.rotation || rotation);
  const x = (value(fx.x, -100, 100, 0) + 100) / 200,
    y = (value(fx.y, -100, 100, 0) + 100) / 200;
  const cover = fx.fit === 'cover';
  const fit = cover ? 'increase' : 'decrease';
  const filters = [
    `scale=${width}:${height}:force_original_aspect_ratio=${fit}:force_divisible_by=2`,
    'setsar=1',
  ];
  if (cover) filters.push(`crop=${width}:${height}:(iw-ow)*${keys.x ? 0.5 : x}:(ih-oh)*${keys.y ? 0.5 : y}`);
  else filters.push(`pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`);
  const movement = ['in', 'out', 'pulse'].includes(fx.motion);
  let zoom = scale;
  if (scale > 1 && !keys.scale) {
    const offset = value(fx.motionOffset, 0, 108000, 0),
      length = value(fx.motionLength, 1, 108000, clip.duration);
    const u = `clip((${offset}+${transform ? '(on-1)' : 'on'}*${clip.duration}/${clock.frames})/${Math.max(1, length - 1)},0,1)`;
    const f = fx.motion === 'pulse' ? `min(1,3*min(${u},1-(${u})))` : fx.motion === 'out' ? `1-(${u})` : u;
    zoom = movement ? `1+${number(scale - 1)}*(${smooth(f, 'smooth')})` : scale;
  }
  if (!transform && scale > 1) {
    filters.push(
      `zoompan=z='${zoom}':x='(iw-iw/zoom)*${x}':y='(ih-ih/zoom)*${y}':d=1:s=${width}x${height}:fps=${Math.round(clock.frames / clock.duration)}`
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
const gradeKeys = [
  'look',
  'lut',
  'exposure',
  'contrast',
  'saturation',
  'temperature',
  'tint',
  'shadows',
  'midtones',
  'highlights',
  'chroma',
  'grain',
  'mask',
  'feather',
];
function videoLayer(graph, background, ref, clip, fx, clock, options) {
  const { width, height, fps, work, index, inFrames, outFrames, black, keys } = options;
  const frames = clock.frames;
  const sourceFrames = clip.sourceDuration ?? clip.duration;
  const motion = motionFilters(fx, clip, clock, width, height, keys);
  const filters = ['setpts=PTS-STARTPTS', 'fps=30', 'trim=end_frame=' + sourceFrames];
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
  if (gradeKeys.some((key) => fx[key] !== undefined))
    filters.push(...gradeFilters(fx, { work, index, width, height }));
  filters.push('format=rgba', ...videoFade(fx, inFrames, outFrames, frames, black), 'format=rgba');
  const opacity = value(fx.opacity, 0, 100, 100) / 100;
  if (keys.opacity) {
    // sendcmd 在每帧更新一次 Alpha 系数，保留已有蒙版和转场透明度。
    const target = 'colorchannelmixer@opacity' + index;
    const amount = keys.opacity.replaceAll(',', '\\\\,');
    filters.push(`sendcmd=c='0 [expr] ${target} aa (${amount})/100'`, `${target}=aa=1`);
  } else if (opacity !== 1) filters.push('colorchannelmixer=aa=' + opacity);
  if (motion.transform.length) filters.push(...motion.transform);
  else if (fx.scale < 100) {
    const w = 2 * Math.max(1, Math.round((width * fx.scale) / 200)),
      h = 2 * Math.max(1, Math.round((height * fx.scale) / 200));
    const x = Math.round(((width - w) * ((fx.x ?? 0) + 100)) / 200),
      y = Math.round(((height - h) * ((fx.y ?? 0) + 100)) / 200);
    filters.push(`scale=${w}:${h},format=rgba,pad=${width}:${height}:${x}:${y}:color=black@0`);
  }
  const delay = clock.first + (fx.transition === 'black' ? Math.floor(inFrames / 2) : 0);
  if (delay > clock.first) filters.push(`trim=start_frame=${delay - clock.first}`);
  filters.push(`setpts=PTS-STARTPTS+${delay}/${fps}/TB`);
  let foreground = `[layer${index}]`;
  graph.push(ref + filters.join(',') + foreground);
  const gate = `:eof_action=pass:repeatlast=0:enable='between(n,${delay},${clock.first + frames - 1})'`;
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
  if (['multiply', 'screen', 'overlay'].includes(fx.blend)) {
    graph.push(`${background}split[under${index}][copy${index}]`);
    graph.push(`${foreground}split[fg${index}][alpha${index}]`);
    graph.push(`[alpha${index}]alphaextract[mask${index}]`);
    graph.push(
      `[copy${index}][fg${index}]blend=all_mode=${fx.blend}:shortest=1,format=rgb24,trim=start_frame=${delay}[blend${index}]`
    );
    graph.push(`[blend${index}][mask${index}]alphamerge[merged${index}]`);
    background = `[under${index}]`;
    foreground = `[merged${index}]`;
  }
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
      (clip.sourceDuration ?? clip.duration) * 1600 +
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
    // 每 1/10 个工程帧更新增益，避免解码包大小改变音量切点。
    filters.push(
      'asetnsamples=n=160:p=0',
      'asetpts=N/SR/TB',
      `volume='pow(10,(${keys.volume})/20)':eval=frame`
    );
  } else filters.push('volume=' + clip.volume_db + 'dB');
  if ((track.kind === 'video' || clip.detachedFrom) && clock.gain !== '1')
    filters.push(`volume='max(0,${clock.gain})':eval=frame`);
  const curves = { linear: 'tri', in: 'qua', out: 'qsin', smooth: 'hsin' };
  const curve = Object.hasOwn(curves, fx.audioCurve) ? curves[fx.audioCurve] : 'tri';
  const head = Math.min(clip.duration, value(fx.audioIn, 0, 108000, clip.fade_in));
  const tail = Math.min(clip.duration, value(fx.audioOut, 0, 108000, Math.max(clip.fade_out, overlap)));
  if (head)
    filters.push(
      `afade=t=in:ss=0:ns=${Math.max(1, Math.round(clock.clock(head / 30) * 48000))}:curve=${curve}`
    );
  if (tail)
    filters.push(
      `afade=t=out:ss=${Math.max(0, count - Math.round((clock.duration - clock.clock((clip.duration - tail) / 30)) * 48000))}:ns=${Math.max(1, Math.round((clock.duration - clock.clock((clip.duration - tail) / 30)) * 48000))}:curve=${curve}`
    );
  const delay = Math.round(((clock.first * clock.duration) / clock.frames) * 48000);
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
function adjustmentFilters(layers = [], map, fps, total) {
  const filters = [];
  // 片尾与时间线共用同一出点，极短时间线经变速取整后仍保留一帧。
  const frame = (source) =>
    source / 30 >= map.sourceDuration ? total : Math.round(map.toOutput(source / 30) * fps);
  for (const layer of layers) {
    if (layer?.disabled === true || layer?.effects?.disabled === true) continue;
    if (
      !Number.isSafeInteger(layer?.start) ||
      layer.start < 0 ||
      !Number.isSafeInteger(layer.duration) ||
      layer.duration < 1 ||
      layer.start + layer.duration > 108000 ||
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

function appendInput(inputs, asset, clip, reversed, inputOffset) {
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
      ...(image ? ['-loop', '1', '-framerate', '30'] : ['-ss', String(inputOffset + clip.in / 30)]),
      '-t',
      String((clip.sourceDuration ?? clip.duration) / 30),
      '-i',
      path.resolve(asset.path)
    );
}

// 独立音频任务只省略画面支路，源入点、时钟、音效、闪避与成片共用同一张图。
function compositionGraph(job, probes, map, total, { work, prepared, video, trackId, meters }) {
  const timeline = job.timeline;
  const { width, height, fps = 30 } = video ?? {};
  const graph = [];
  if (video)
    graph.push(`color=black:s=${width}x${height}:r=${fps},trim=end_frame=${total},format=rgb24[canvas]`);
  const inputs = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-filter_complex_threads', '2'];
  const sounds = [];
  const solo = timeline.tracks.some((t) => t.solo === true);
  let background = '[canvas]',
    index = 0;
  for (const track of timeline.tracks) {
    const lane = timeline.clips
      .filter((c) => c.track === track.id && !c.disabled)
      .sort((a, b) => a.start - b.start);
    for (const [pos, clip] of lane.entries()) {
      const asset = job.assets[clip.asset],
        image = asset.kind === 'image';
      const visible = video && track.kind === 'video' && !track.hidden;
      const audible =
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
          clip.sourceDuration > 108000)
      )
        throw Error('素材使用时长无效，请核对变速设置。');
      const clock = clipClock(clip, fx, map, fps);
      const keys = keyframeExpressions(clip, fx, clock, map, fps);
      const next = lane[pos + 1];
      const overlap = next ? Math.max(0, clip.start + clip.duration - next.start) : 0;
      const inputOffset =
        probes.get(clip.asset)?.find((stream) => stream.codec_type === 'video')?.inputOffset ?? 0;
      appendInput(inputs, asset, clip, reversed, inputOffset);
      if (visible) {
        const prev = lane[pos - 1];
        const incoming = prev && prev.start + prev.duration > clip.start;
        const frames = (n) => Math.max(0, Math.round(clock.clock(n / 30) * fps));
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
          { width, height, fps, work, index, inFrames, outFrames, black, keys }
        );
      }
      if (audible) {
        if (reversed && clip.stem) {
          appendInput(inputs, asset, clip, undefined, inputOffset);
          index++;
        }
        sounds.push(
          audioLayer(
            graph,
            `[${index}:a:0]`,
            clip,
            clip.stem ? effects : fx,
            clock,
            index,
            overlap,
            track,
            keys
          )
        );
      }
      index++;
    }
  }
  if (video) {
    const adjustments = adjustmentFilters(timeline.adjustments, map, fps, total);
    if (adjustments.length) adjustments.push('format=rgb24');
    graph.push(background + [...adjustments, 'format=yuv420p[video]'].join(','));
  }
  const outputs = mixOutputs(graph, sounds, timeline, Math.round((total * 48000) / fps), { trackId, meters });
  return { inputs, graph, outputs };
}

function buildAudioGraph(job, probes, map, total, { work, trackId = null, meters = false, prepared } = {}) {
  return compositionGraph(job, probes, map, total, { work, trackId, meters, prepared });
}

function makeRender(job, probes, map, total, { work, preview, analysis, prepared }) {
  const timeline = job.timeline;
  const scale = preview ? Math.min(1, 720 / Math.max(timeline.width, timeline.height)) : 1;
  const size = analysis
    ? analysisProfile({ ...timeline, duration: map.duration })
    : {
        width: 2 * Math.round((timeline.width * scale) / 2),
        height: 2 * Math.round((timeline.height * scale) / 2),
        fps: 30,
      };
  const { fps } = size;
  const { inputs, graph } = compositionGraph(job, probes, map, total, { work, prepared, video: size });
  const filename = path.join(work, 'clip-effects.graph');
  const filters = graph.join(';\n');
  const longCommand = filters.length + inputs.join(' ').length > 24000;
  if (longCommand) fs.writeFileSync(filename, filters);
  return (frame, target, plan = { backend: 'cpu', threads: 3 }) => [
    ...inputs,
    ...(longCommand ? ['-/filter_complex', filename] : ['-filter_complex', filters]),
    '-map',
    '[video]',
    '-map',
    '[audio]',
    ...(frame ? ['-ss', String(frame / fps)] : []),
    ...videoArgs(plan.backend, {
      ...size,
      purpose: analysis ? 'analysis' : preview ? 'preview' : 'final',
      threads: plan.threads,
    }),
    '-c:a',
    'aac',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-b:a',
    analysis ? '64k' : '192k',
    '-f',
    'mp4',
    ...(preview
      ? ['-g', '6', '-bf', '0', '-movflags', 'frag_keyframe+delay_moov+default_base_moof']
      : ['-movflags', '+faststart', '-progress', 'pipe:2', '-nostats']),
    target,
  ];
}
module.exports = { makeRender, requiresEffects, buildAudioGraph, timelineBackend };
