// 校验桌面导出预设，生成音视频编码参数。
const { videoArgs } = require('./media-encoding.cjs');

const audioRates = [128, 192, 256, 320];

function validateProfile(profile) {
  if (
    !profile ||
    typeof profile !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(profile))
  ) {
    throw Error('请检查导出预设。');
  }
  const only = (...fields) => Reflect.ownKeys(profile).every((key) => key === 'kind' || fields.includes(key));
  const hasBitrate = Object.hasOwn(profile, 'bitrateKbps');
  const { kind, codec, bitrateKbps } = profile;
  if (kind === 'subtitles') {
    if (
      Object.hasOwn(profile, 'trackId') &&
      (typeof profile.trackId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(profile.trackId))
    )
      throw Error('请选择有效的字幕轨。');
    if (!only('format', 'trackId') || !['srt', 'ass'].includes(profile.format))
      throw Error('请检查字幕导出格式。');
    return profile.format;
  }
  if (kind === 'audio') {
    if (
      !only('codec', 'bitrateKbps') ||
      !['wav', 'mp3', 'aac'].includes(codec) ||
      (hasBitrate && (codec === 'wav' || !audioRates.includes(bitrateKbps)))
    ) {
      throw Error('请检查音频格式和码率。');
    }
    return codec === 'aac' ? 'm4a' : codec;
  }
  if (
    kind !== 'video' ||
    !only('codec', 'container', 'fps', 'bitrateKbps', 'audio', 'audioKbps', 'encoder')
  ) {
    throw Error('请检查导出类型和预设选项。');
  }
  const { container, fps, audio, audioKbps, encoder } = profile;
  if (
    !['h264', 'hevc', 'prores', 'prores4444'].includes(codec) ||
    !['mp4', 'mov'].includes(container) ||
    ![24, 25, 30, 50, 60].includes(fps) ||
    !['auto', 'cpu'].includes(encoder)
  ) {
    throw Error('请检查视频格式、帧率和编码方式。');
  }
  if (
    (codec === 'prores' || codec === 'prores4444') &&
    (container !== 'mov' || encoder !== 'cpu' || hasBitrate)
  ) {
    throw Error('ProRes 需要使用 MOV 和软件编码，不能指定视频码率。');
  }
  if (hasBitrate && (!Number.isSafeInteger(bitrateKbps) || bitrateKbps < 128 || bitrateKbps > 200000)) {
    throw Error('视频码率应为 128 到 200000 之间的整数。');
  }
  if (
    !['aac', 'pcm', 'none'].includes(audio) ||
    (audio === 'pcm' && container !== 'mov') ||
    (Object.hasOwn(profile, 'audioKbps') && (audio !== 'aac' || !audioRates.includes(audioKbps)))
  ) {
    throw Error('请检查音轨格式、封装格式和音频码率。');
  }
  return container;
}

function videoCodecArgs(profile, backend, { width, height, threads = 4 } = {}) {
  validateProfile(profile);
  const { kind, codec, encoder, fps, bitrateKbps } = profile;
  if (
    kind !== 'video' ||
    !['cpu', 'videotoolbox', 'nvenc', 'qsv', 'amf'].includes(backend) ||
    (encoder === 'cpu' && backend !== 'cpu') ||
    (codec === 'hevc' && !['cpu', 'videotoolbox'].includes(backend))
  ) {
    throw Error('当前编码方式不支持所选视频格式。');
  }
  if (!Number.isSafeInteger(threads) || threads < 1) throw Error('请检查视频编码线程数。');
  if (codec === 'prores' || codec === 'prores4444') {
    const alpha = codec === 'prores4444';
    return [
      '-c:v',
      'prores_ks',
      '-profile:v',
      alpha ? '4' : '3',
      '-pix_fmt',
      alpha ? 'yuva444p10le' : 'yuv422p10le',
      ...(alpha ? ['-alpha_bits', '16'] : []),
      '-threads',
      String(threads),
    ];
  }

  // 保留现有各后端的预设。用成对选项覆盖码率，避免同一标志被传递两次。
  const base = videoArgs(backend, { width, height, fps, threads, bitrate: bitrateKbps });
  const args = new Map();
  for (let index = 0; index < base.length; index += 2) args.set(base[index], base[index + 1]);
  if (bitrateKbps !== undefined) {
    for (const flag of ['-crf', '-cq', '-global_quality', '-qp_i', '-qp_p', '-qp_b']) args.delete(flag);
    if (backend === 'amf') args.set('-rc', 'cbr');
    args.set('-b:v', bitrateKbps + 'k');
    args.set('-maxrate', bitrateKbps + 'k');
    args.set('-bufsize', bitrateKbps * 2 + 'k');
  }
  if (codec === 'hevc') {
    args.set('-c:v', backend === 'cpu' ? 'libx265' : 'hevc_videotoolbox');
    args.set('-tag:v', 'hvc1');
    if (backend === 'cpu') {
      args.set('-x265-params', 'pools=' + Math.min(threads, 16) + ':frame-threads=' + Math.min(threads, 4));
    }
  }
  return [...args].flat();
}

function audioCodecArgs(profile) {
  validateProfile(profile);
  if (profile.kind === 'subtitles') throw Error('字幕导出不包含音轨。');
  const video = profile.kind === 'video';
  const codec = video ? profile.audio : profile.codec;
  if (codec === 'none') return ['-an'];
  const format = ['-ar', '48000', '-ac', '2'];
  if (codec === 'pcm' || codec === 'wav') return ['-c:a', 'pcm_s24le', ...format];
  const rate = (video ? profile.audioKbps : profile.bitrateKbps) ?? 192;
  return ['-c:a', codec === 'mp3' ? 'libmp3lame' : 'aac', ...format, '-b:a', rate + 'k'];
}

module.exports = { validateProfile, videoCodecArgs, audioCodecArgs };
