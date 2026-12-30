// 桌面调音台的本地工作进程。只消费原生层已经解析的素材，在独占工作目录内生成临时结果。
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { runMediaTool } = require('./media-process.cjs');
const { inspectAssets } = require('./timeline-run.cjs');
const { timelineProjection } = require('./timeline.cjs');

const codes = new Set([
  'invalid',
  'offline',
  'silent',
  'mismatch',
  'ambiguous',
  'short',
  'unsupported',
  'failed',
  'busy',
  'cancelled',
]);
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (code) => {
  throw Error(code);
};

function validateRequest(request) {
  if (!record(request)) fail('invalid');
  const { mode, work, output, assets, timeline, clipIds, trackId } = request;
  if (
    !['meters', 'export', 'loudness', 'sync'].includes(mode) ||
    !Array.isArray(clipIds) ||
    typeof work !== 'string' ||
    !path.isAbsolute(work) ||
    !record(assets) ||
    !record(timeline) ||
    (timeline.fps !== undefined && ![24, 25, 30, 50, 60].includes(timeline.fps)) ||
    !record(timeline.mediaKinds) ||
    !Array.isArray(timeline.clips) ||
    !Array.isArray(timeline.tracks) ||
    (!timeline.clips.length && !timeline.nested?.length) ||
    timeline.clips.length > 1000 ||
    !timeline.tracks.length ||
    timeline.tracks.length > 24
  )
    fail('invalid');
  const selected = mode === 'loudness' || mode === 'sync';
  const nested = !!timeline.nested?.length;
  if (nested && (selected || !record(timeline.sequenceSources))) fail('invalid');
  if (!nested && timeline.sequenceSources !== undefined) fail('invalid');
  if (
    (mode === 'sync' && clipIds.length !== 2) ||
    (selected ? clipIds.length !== timeline.clips.length : clipIds.length > 0) ||
    new Set(clipIds).size !== clipIds.length
  )
    fail('invalid');
  if (mode === 'export') {
    if (
      typeof output !== 'string' ||
      !path.isAbsolute(output) ||
      path.dirname(output) !== path.resolve(work) ||
      path.extname(output).toLowerCase() !== '.wav' ||
      fs.existsSync(output)
    )
      fail('invalid');
    if (
      trackId != null &&
      !timeline.tracks.some((track) => track?.id === trackId) &&
      !timeline.master?.buses?.some((bus) => bus?.id === trackId)
    )
      fail('invalid');
  } else if (output != null || trackId != null) fail('invalid');
  const slots = new Set();
  const children = Object.values(timeline.sequenceSources ?? {});
  if (children.some((child) => !Array.isArray(child?.timeline?.clips))) fail('invalid');
  for (const clip of [...timeline.clips, ...children.flatMap((child) => child.timeline.clips)]) {
    if (
      !record(clip) ||
      typeof clip.asset !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(clip.asset) ||
      !Object.hasOwn(assets, clip.asset) ||
      !Object.hasOwn(timeline.mediaKinds, clip.asset) ||
      (selected && !clipIds.includes(clip.id))
    )
      fail('invalid');
    slots.add(clip.asset);
  }
  if (slots.size !== Object.keys(assets).length) fail('invalid');
  return Object.fromEntries(
    [...slots].map((slot) => {
      const source = assets[slot];
      const kind = timeline.mediaKinds[slot];
      if (
        !record(source) ||
        !['video', 'audio', 'image'].includes(kind) ||
        typeof source.path !== 'string' ||
        !path.isAbsolute(source.path) ||
        typeof source.asset_id !== 'string' ||
        !source.asset_id
      )
        fail('invalid');
      if (!fs.existsSync(source.path) || !fs.statSync(source.path).isFile()) fail('offline');
      return [slot, { path: source.path, kind, asset_id: source.asset_id }];
    })
  );
}

// 各输出同时在 FFmpeg 内分窗测量，进程间只传每窗左右峰值，避免长片 PCM 占用内存。
function meterRate(frames, fps = 30, channels = 1) {
  // 每通道至多 72000 窗，所有通道合计至多一百万个双声道窗口，给 32 MiB 回执留出空间。
  const limit = Math.min(72000, Math.floor(1000000 / channels));
  return [20, 10, 5, 4, 3, 2, 1].find((rate) => Math.ceil((frames * rate) / fps) <= limit) ?? 1;
}
function appendMeters(graph, outputs, rate) {
  return outputs.flatMap((output, index) => {
    const label = '[meter' + index + ']';
    if (output.id === null) {
      graph.push(output.label + 'asplit[masterMeter][masterR128]');
      graph.push('[masterR128]ebur128=metadata=1:peak=true,ametadata=mode=print:file=loudness.txt,anullsink');
    }
    graph.push(
      (output.id === null ? '[masterMeter]' : output.label) +
        'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,' +
        'asetnsamples=n=' +
        48000 / rate +
        ':p=1,astats=metadata=1:reset=1:measure_perchannel=Peak_level:measure_overall=none,' +
        'ametadata=mode=print:file=levels-' +
        index +
        '.txt' +
        label
    );
    return ['-map', label];
  });
}

// EBU R128 每 100 ms 给出一组数据。静音和不足测量窗的部分没有有效读数。
async function readProgramLoudness(file, signal) {
  const stream = fs.createReadStream(file, { encoding: 'utf8', signal });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  const momentary = [],
    shortTerm = [];
  let integrated = null,
    range = null,
    peak = 0;
  try {
    for await (const line of lines) {
      const data = /^lavfi\.r128\.(M|S|I|LRA|true_peak)=(.+)$/.exec(line);
      if (!data) continue;
      // 浮点静音窗归零时 ebur128 有时会报告 nan，不能将其当作 0 LUFS。
      if (
        (['M', 'S'].includes(data[1]) && /^-?(?:inf|nan)$/i.test(data[2])) ||
        (data[1] === 'I' && data[2] === '-inf')
      ) {
        if (data[1] === 'M') momentary.push(null);
        if (data[1] === 'S') shortTerm.push(null);
        if (data[1] === 'I') integrated = null;
        continue;
      }
      const n = Number(data[2]);
      if (!Number.isFinite(n)) fail('failed');
      const value = n <= -70 ? null : Number(n.toFixed(1));
      if (data[1] === 'M') momentary.push(momentary.length < 3 ? null : value);
      if (data[1] === 'S') shortTerm.push(shortTerm.length < 29 ? null : value);
      if (data[1] === 'I') integrated = value;
      if (data[1] === 'LRA') range = Number(n.toFixed(1));
      if (data[1] === 'true_peak') peak = Math.max(peak, n);
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  if (momentary.length !== shortTerm.length) fail('failed');
  return {
    integrated,
    range: integrated === null || shortTerm.length < 30 ? null : range,
    truePeak: peak > 0 ? Number((20 * Math.log10(peak)).toFixed(2)) : null,
    momentary,
    shortTerm,
  };
}

async function readPeaks(file, ticks, signal) {
  const stream = fs.createReadStream(file, { encoding: 'utf8', signal });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  const peaks = [];
  let index = -1;
  try {
    for await (const line of lines) {
      if (line.startsWith('frame:')) {
        const frame = /^frame:(\d+)/.exec(line);
        if (!frame || Number(frame[1]) !== index + 1 || peaks.length !== (index + 1) * 2) fail('failed');
        index++;
        if (index >= ticks) fail('failed');
        continue;
      }
      const match = /^lavfi\.astats\.([12])\.Peak_level=(.+)$/.exec(line);
      if (!match || index < 0 || peaks.length !== index * 2 + Number(match[1]) - 1) fail('failed');
      const db = match[2] === '-inf' ? -Infinity : Number(match[2]);
      const linear = Math.pow(10, db / 20);
      if (!Number.isFinite(linear)) fail('failed');
      peaks.push(Number(linear.toFixed(6)));
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  if (peaks.length !== 2 * ticks) fail('failed');
  return peaks;
}

async function processMix(job, probes, { map, total, fps }, request, signal) {
  const { work, output, mode, trackId = null } = request;
  const meters = mode === 'meters';
  if (!meters && trackId === null) {
    const { timeline } = job;
    const solo = timeline.tracks.some((track) => track.solo);
    const audible = timeline.tracks.filter(
      (t) =>
        !t.muted &&
        (!solo || t.solo) &&
        !timeline.master?.buses?.some((bus) => bus.id === t.busId && bus.muted)
    );
    if (
      timeline.master?.muted ||
      !timeline.clips.some(
        (c) =>
          audible.some((t) => t.id === c.track) &&
          !c.disabled &&
          !c.audioMuted &&
          !c.audioDetached &&
          probes.get(c.asset)?.some((stream) => stream.codec_type === 'audio')
      )
    )
      fail('silent');
  }
  const samples = total * (48000 / fps);
  const { buildAudioGraph } = require('./clipRender.cjs');
  const { graph, inputs, outputs } = buildAudioGraph(job, probes, map, total, { work, meters, trackId });
  if (meters && request.timeline.nested?.length) {
    const visible = new Set([
      null,
      ...request.timeline.tracks.map((track) => track.id),
      ...(request.timeline.master?.buses ?? []).map((bus) => bus.id),
    ]);
    for (let index = outputs.length - 1; index >= 0; index--) {
      if (!visible.has(outputs[index].id)) {
        graph.push(outputs[index].label + 'anullsink');
        outputs.splice(index, 1);
      }
    }
  }
  if (
    !outputs.length ||
    outputs.length > job.timeline.tracks.length + (job.timeline.master?.buses?.length ?? 0) + 1 ||
    !outputs.some((row) => row.id === trackId)
  )
    fail('silent');
  if (!meters && outputs.length !== 1) fail('invalid');
  const rate = meterRate(total, fps, outputs.length);
  const targets = meters ? appendMeters(graph, outputs, rate) : ['-map', outputs[0].label];
  const filters = path.join(work, 'audio-filters.txt');
  fs.writeFileSync(filters, graph.join(';'), { flag: 'wx', mode: 0o600 });
  const args = ['-n', ...inputs, '-/filter_complex', filters, ...targets];
  if (meters) args.push('-f', 'null', '-');
  else args.push('-c:a', 'pcm_s24le', '-ar', '48000', '-ac', '2', '-rf64', 'auto', '-f', 'wav', output);
  await runMediaTool(process.env.LIKEAI_FFMPEG || 'ffmpeg', args, { signal, cwd: work, label: '本机混音' });
  signal.throwIfAborted();
  if (!meters) {
    const text = await runMediaTool(
      process.env.LIKEAI_FFPROBE || 'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_name,duration_ts,time_base,sample_rate,channels',
        '-of',
        'json',
        output,
      ],
      { signal, cwd: work, label: '音频文件核验', timeoutMs: 20000 }
    );
    const { streams } = JSON.parse(text);
    const audio = streams?.[0];
    if (
      streams?.length !== 1 ||
      audio?.codec_name !== 'pcm_s24le' ||
      audio?.channels !== 2 ||
      audio?.time_base !== '1/48000' ||
      Number(audio?.sample_rate) !== 48000 ||
      audio?.duration_ts !== samples
    )
      fail('failed');
    return true;
  }
  const ticks = Math.ceil((total * rate) / fps);
  const channels = [];
  for (const [index, row] of outputs.entries()) {
    const filename = path.join(work, 'levels-' + index + '.txt');
    signal.throwIfAborted();
    const peaks = await readPeaks(filename, ticks, signal);
    channels.push({ id: row.id, peaks });
  }
  const loudness = await readProgramLoudness(path.join(work, 'loudness.txt'), signal);
  return { rate, channels, loudness };
}

async function runAudio(request, signal) {
  signal.throwIfAborted();
  const assets = validateRequest(request);
  const { timeline, mode, clipIds, automation } = request;
  const editing = { automation };
  const probes = await inspectAssets(assets, signal, false);
  const projection = timelineProjection(timeline, assets, editing);
  signal.throwIfAborted();
  if (projection.sequences) {
    const { prepareSequences } = require('./sequenceRender.cjs');
    const work = fs.mkdtempSync(path.join(request.work, 'submix-'));
    try {
      const flat = await prepareSequences({ timeline, editing, assets }, projection.sequences, probes, {
        work,
        signal,
        audioOnly: true,
      });
      return await processMix(flat, probes, projection, request, signal);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
  if (mode === 'meters' || mode === 'export')
    return processMix({ timeline, assets, editing }, probes, projection, request, signal);
  const inputs = clipIds.map((id) => {
    const clip = timeline.clips.find((c) => c.id === id);
    if (!clip) fail('invalid');
    const asset = assets[clip.asset];
    if (clip.audioDetached || !probes.get(clip.asset)?.some((stream) => stream.codec_type === 'audio'))
      fail('silent');
    const fx = clip.effects?.disabled ? undefined : clip.effects;
    if (
      mode === 'sync' &&
      ((clip.sourceDuration ?? clip.duration) !== clip.duration ||
        fx?.reverse ||
        fx?.speedRamp ||
        (fx?.ramp && fx.ramp !== 'normal') ||
        clip.stem ||
        clip.disabled)
    )
      fail('unsupported');
    return { path: asset.path, in: clip.in, duration: clip.sourceDuration ?? clip.duration, stem: clip.stem };
  });
  const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg';
  if (mode === 'sync') {
    const { syncAudio } = require('./syncAudio.cjs');
    return syncAudio(ffmpeg, inputs[0], inputs[1], signal, projection.fps);
  }
  const { measureClip } = require('./loudnessMatch.cjs');
  const results = [];
  for (const [index, input] of inputs.entries()) {
    signal.throwIfAborted();
    const { integrated, truePeak } = await measureClip(ffmpeg, input, signal, projection.fps);
    results.push({ id: clipIds[index], integrated, truePeak });
  }
  return results;
}

if (require.main === module) {
  const controller = new AbortController();
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let started = false;
  input.on('line', async (line) => {
    if (started) {
      try {
        if (JSON.parse(line)?.cancel === true) controller.abort();
      } catch {
        controller.abort();
      }
      return;
    }
    started = true;
    let response;
    try {
      const result = await runAudio(JSON.parse(line), controller.signal);
      controller.signal.throwIfAborted();
      response = { ok: true, result };
    } catch (error) {
      const code = controller.signal.aborted
        ? 'cancelled'
        : codes.has(error?.code)
          ? error.code
          : codes.has(error?.message)
            ? error.message
            : 'failed';
      response = { ok: false, error: code };
    }
    process.stdout.write(JSON.stringify(response));
    input.close();
    process.stdin.destroy();
  });
  input.on('close', () => controller.abort());
}
module.exports = { runAudio, validateRequest, readPeaks, meterRate };
