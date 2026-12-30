// 独立导出只核验新规格的音视频文件，字幕另行处理。
const { spawn } = require('node:child_process');
const path = require('node:path');
const { validateProfile } = require('./exportProfile.cjs');
const { mediaFailure, runMediaTool } = require('./media-process.cjs');
const { timelineProgress } = require('./timelineProgress.cjs');
const { qualitySignals } = require('./qualitySignals.cjs');

function matchesDuration(duration, seconds, tolerance = 0.000001) {
  return Math.abs(Number(duration) - seconds) <= tolerance;
}

function checkContainer(format, container) {
  if (container === 'wav' || container === 'mp3') return format?.format_name === container;
  // MOV、MP4、M4A 共用解封装器。临时文件名没有可靠的扩展名，按主品牌区分。
  if (!format?.format_name?.split(',').includes('mov')) return false;
  const brand = format.tags?.major_brand?.trim();
  if (container === 'mov') return brand === 'qt';
  if (container === 'm4a') return brand === 'M4A';
  return container === 'mp4' && /^(isom|iso[2-9]|mp4[12]|avc1)$/.test(brand);
}

function checkVideo(stream, { profile, width, height, frames }) {
  // prores_ks 接收 10 位输入，4444 在不同解码器中可呈现为 10 或 12 位。ap4h 本身不保证带 Alpha。
  const expected = {
    h264: { codec: 'h264', tag: 'avc1', formats: { yuv420p: 8 } },
    hevc: { codec: 'hevc', tag: 'hvc1', formats: { yuv420p: 8 } },
    prores: { codec: 'prores', tag: 'apch', profile: 'HQ', formats: { yuv422p10le: 10 } },
    prores4444: {
      codec: 'prores',
      tag: 'ap4h',
      profile: '4444',
      formats: { yuva444p10le: 10, yuva444p12le: 12 },
    },
  }[profile.codec];
  const depth = expected.formats[stream.pix_fmt];
  if (
    stream.codec_name !== expected.codec ||
    stream.codec_tag_string !== expected.tag ||
    !Number.isInteger(depth) ||
    (stream.bits_per_raw_sample !== undefined && Number(stream.bits_per_raw_sample) !== depth) ||
    (expected.profile && stream.profile !== expected.profile) ||
    stream.disposition?.attached_pic ||
    stream.width !== width ||
    stream.height !== height
  )
    throw Error('导出视频编码、色深或画幅不符。');
  for (const rate of [stream.avg_frame_rate, stream.r_frame_rate]) {
    const [numerator, denominator] = String(rate).split('/').map(Number);
    if (!(denominator > 0) || numerator / denominator !== profile.fps) throw Error('导出视频帧率不符。');
  }
  if (
    Number(stream.nb_frames) !== frames ||
    !matchesDuration(stream.start_time, 0) ||
    !matchesDuration(stream.duration, frames / profile.fps)
  )
    throw Error('导出视频帧数或时长不符。');
}

function checkAudio(stream, codec, samples) {
  const pcm = codec === 'wav' || codec === 'pcm';
  if (
    stream.codec_name !== (pcm ? 'pcm_s24le' : codec) ||
    (pcm && stream.bits_per_sample !== 24) ||
    Number(stream.sample_rate) !== 48000 ||
    stream.channels !== 2 ||
    stream.channel_layout !== 'stereo'
  )
    throw Error('导出音频编码、采样率或声道不符。');
  const start = Number(stream.start_time ?? 0);
  const seconds = samples / 48000;
  // 部分版本的 MP3 解封装器把 LAME 前置延迟和最后一包补齐计入时长。解码后仍须逐采样相等。
  if (codec === 'mp3') {
    const delay = Math.round(start * 48000);
    if (delay !== 1105 && delay !== 0) throw Error('导出音频起点不符。');
    const packetSeconds = (Math.ceil((samples + delay) / 1152) * 1152) / 48000;
    if (matchesDuration(stream.duration, packetSeconds)) return packetSeconds;
  } else if (start !== 0) throw Error('导出音频起点不符。');
  if (!matchesDuration(stream.duration, seconds)) throw Error('导出音频时长不符。');
  return seconds;
}

async function decode(file, { frames, fps, samples, signal, report, quality, alpha }) {
  const label = '完整解码导出文件';
  const update = timelineProgress('verify-decode', frames || samples, fps || 48000, report);
  if (signal?.aborted) throw mediaFailure(label, { aborted: true });
  // 两个编码线程并行写统计，共用同一管道会交错甚至丢失数字。分开读取帧号和有效采样数。
  const child = spawn(
    process.env.LIKEAI_FFMPEG || 'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-xerror',
      '-err_detect',
      'explode',
      '-protocol_whitelist',
      'file',
      '-i',
      file,
      ...(quality
        ? [
            '-map',
            '0:v:0',
            '-vf',
            // 逐帧提取 Alpha，禁止自动补出缺失的平面。仅质检缩略图垫中灰，避免把透明空白报成黑帧。
            alpha
              ? 'split[image][opacity];[opacity]alphaextract,scale=16:16,format=gray[mask];' +
                "[image]scale=16:16,format=gray[luma];[luma][mask]blend=all_expr='128+(A-128)*B/255'"
              : 'scale=16:16',
            '-pix_fmt',
            alpha ? '+gray' : 'gray',
            '-fps_mode:v',
            'passthrough',
            '-f',
            'rawvideo',
            'pipe:3',
            ...(samples ? ['-map', '0:a:0', '-f', 's16le', 'pipe:1'] : []),
          ]
        : [
            ...(frames
              ? [
                  '-map',
                  '0:v:0',
                  ...(alpha ? ['-vf', 'alphaextract', '-pix_fmt', '+'] : []),
                  '-fps_mode:v',
                  'passthrough',
                  '-stats_enc_pre:v',
                  'pipe:3',
                  '-stats_enc_pre_fmt:v',
                  '{n}',
                ]
              : []),
            ...(samples
              ? ['-map', '0:a:0', '-stats_enc_pre:a', 'pipe:1', '-stats_enc_pre_fmt:a', '{samp}']
              : []),
            '-f',
            'null',
            '-',
          ]),
    ],
    {
      windowsHide: true,
      signal,
      stdio: ['ignore', samples ? 'pipe' : 'ignore', 'pipe', frames ? 'pipe' : 'ignore'],
    }
  );
  let failed = false;
  const closed = new Promise((resolve) => {
    child.once('error', () => {
      failed = true;
    });
    child.stderr.on('data', () => {
      failed = true;
    });
    child.once('close', (code) => resolve(code));
  });
  async function count(stream, video) {
    if (quality) {
      const bytes = video ? 256 : 4;
      let total = 0,
        rest = Buffer.alloc(0);
      for await (const chunk of stream) {
        if (signal?.aborted) break;
        const data = rest.length ? Buffer.concat([rest, chunk]) : chunk;
        const end = data.length - (data.length % bytes);
        if (video) {
          for (let offset = 0; offset < end; offset += bytes)
            quality.video(data.subarray(offset, offset + bytes));
        } else quality.audio(data.subarray(0, end));
        total += end / bytes;
        rest = data.subarray(end);
        if (video) update(total);
      }
      if (rest.length && !signal?.aborted) throw Error('解码统计不完整。');
      return total;
    }
    let total = 0,
      carry = '';
    for await (const chunk of stream) {
      if (signal?.aborted) break;
      const records = (carry + chunk).split(/\r?\n/);
      carry = records.pop();
      if (carry.length > 64) throw Error('解码统计无效。');
      for (const record of records) {
        const value = Number(record);
        if (!record || !Number.isSafeInteger(value) || (video ? value !== total : value <= 0))
          throw Error('解码统计无效。');
        total += video ? 1 : value;
      }
      if (video || !frames) update(total);
    }
    if (carry && !signal?.aborted) throw Error('解码统计不完整。');
    return total;
  }
  try {
    const [verifiedFrames, audioSamples] = await Promise.all([
      frames ? count(child.stdio[3], true) : 0,
      samples ? count(child.stdout, false) : null,
    ]);
    const code = await closed;
    if (signal?.aborted || failed || code !== 0)
      throw mediaFailure(label, { code, aborted: signal?.aborted });
    return { verifiedFrames, audioSamples };
  } finally {
    if (child.exitCode === null && child.signalCode === null && !child.killed) child.kill();
    await closed;
  }
}

async function verifyEncodedFile(
  file,
  {
    profile,
    width,
    height,
    frames,
    sourceFrames,
    sourceFps = 30,
    signal,
    report = () => {},
    collectQuality = false,
  }
) {
  if (profile?.kind !== 'audio' && profile?.kind !== 'video') throw Error('不支持的音视频导出规格。');
  const video = profile.kind === 'video';
  const codec = video ? profile.audio : profile.codec;
  const audio = codec !== 'none';
  const container = validateProfile(profile);
  if (
    ![24, 25, 30, 50, 60].includes(sourceFps) ||
    !Number.isSafeInteger(sourceFrames) ||
    sourceFrames < 1 ||
    (video && frames !== Math.max(1, Math.round((sourceFrames * profile.fps) / sourceFps)))
  )
    throw Error('导出选区或帧数无效。');
  const samples = audio ? sourceFrames * (48000 / sourceFps) : null;
  const input = path.resolve(file);
  report({ stage: 'verify-probe' });
  const metadata = await runMediaTool(
    process.env.LIKEAI_FFPROBE || 'ffprobe',
    [
      '-v',
      'quiet',
      '-protocol_whitelist',
      'file',
      '-show_entries',
      'stream=codec_type,codec_name,codec_tag_string,profile,width,height,pix_fmt,bits_per_raw_sample,avg_frame_rate,r_frame_rate,nb_frames,sample_rate,channels,channel_layout,bits_per_sample,start_time,duration:stream_disposition=attached_pic:format=format_name,duration:format_tags=major_brand',
      '-of',
      'json',
      input,
    ],
    { signal, label: '核对导出媒体规格', timeoutMs: 120000 }
  );
  const { streams, format } = JSON.parse(metadata);
  if (!Array.isArray(streams) || !checkContainer(format, container))
    throw Error('导出文件容器与所选格式不符。');
  const picture = streams.find((stream) => stream.codec_type === 'video');
  const sound = streams.find((stream) => stream.codec_type === 'audio');
  if (
    streams.length !== Number(video) + Number(audio) ||
    Boolean(picture) !== video ||
    Boolean(sound) !== audio
  )
    throw Error('导出文件的音视频轨道不符。');
  if (video) checkVideo(picture, { profile, width, height, frames });
  const audioSeconds = audio ? checkAudio(sound, codec, samples) : 0;
  const seconds = Math.max(video ? frames / profile.fps : 0, audioSeconds);
  if (!matchesDuration(format.duration, seconds, 0.001001)) throw Error('导出容器时长不符。');
  const quality =
    video && collectQuality ? qualitySignals({ frames, fps: profile.fps, picture, sound, samples }) : null;
  const result = await decode(input, {
    quality,
    alpha: profile.codec === 'prores4444',
    frames: video ? frames : 0,
    fps: profile.fps,
    samples,
    signal,
    report,
  });
  if (result.verifiedFrames !== (video ? frames : 0)) throw Error('实际解码帧数不符。');
  // 容器的有效时长已精确核对。兼容解码器保留 AAC 最后一包的补齐采样。
  if (codec === 'aac' && result.audioSamples === Math.ceil(samples / 1024) * 1024)
    result.audioSamples = samples;
  if (result.audioSamples !== samples) throw Error('实际解码采样数不符。');
  if (quality) result.signals = quality.finish();
  return result;
}

module.exports = { verifyEncodedFile };
