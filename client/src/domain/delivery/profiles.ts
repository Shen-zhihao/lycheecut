// 定义本地多轨导出规格，校验编码组合并估算文件体积。
const frameRates = [24, 25, 30, 50, 60] as const;
const audioRates = [128, 192, 256, 320] as const;
type AudioRate = (typeof audioRates)[number];
type ProResCodec = 'prores' | 'prores4444';

type VideoCodec =
  | { codec: 'h264' | 'hevc'; container: 'mp4' | 'mov'; encoder: 'auto' | 'cpu'; bitrateKbps?: number }
  | { codec: ProResCodec; container: 'mov'; encoder: 'cpu'; bitrateKbps?: never };

type VideoAudio =
  | { audio: 'aac'; audioKbps?: AudioRate }
  | { audio: 'pcm'; container: 'mov'; audioKbps?: never }
  | { audio: 'none'; audioKbps?: never };

export type DeliveryProfile =
  | ({ kind: 'video'; fps: (typeof frameRates)[number] } & VideoCodec & VideoAudio)
  | { kind: 'audio'; codec: 'wav'; bitrateKbps?: never }
  | { kind: 'audio'; codec: 'mp3' | 'aac'; bitrateKbps?: AudioRate }
  | { kind: 'subtitles'; format: 'srt' | 'ass'; trackId?: string };

export function isProRes(codec: unknown): codec is ProResCodec {
  return codec === 'prores' || codec === 'prores4444';
}

function validVideoRate(rate: unknown): rate is number {
  return typeof rate === 'number' && Number.isSafeInteger(rate) && rate >= 128 && rate <= 200000;
}

export function profileProblem(profile: unknown): string {
  const invalid = '请核对导出格式和编码设置。';
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return invalid;
  const fields: Record<string, unknown> = { ...profile };
  const { kind, codec, container, encoder, fps, audio, audioKbps, bitrateKbps, format } = fields;
  const only = (...keys: string[]) =>
    Object.keys(fields).every((key) => key === 'kind' || keys.includes(key));
  if (kind === 'subtitles') {
    if (
      Object.hasOwn(fields, 'trackId') &&
      (typeof fields.trackId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(fields.trackId))
    )
      return '请选择有效字幕轨。';
    return only('format', 'trackId') && (format === 'srt' || format === 'ass')
      ? ''
      : '请选择 SRT 或 ASS 字幕格式。';
  }
  if (kind === 'audio') {
    if (!only('codec', 'bitrateKbps')) return invalid;
    if (codec === 'wav') return bitrateKbps === undefined ? '' : 'WAV 使用 24 位 PCM，无需设置码率。';
    if (codec !== 'mp3' && codec !== 'aac') return invalid;
    if (bitrateKbps !== undefined && !audioRates.some((rate) => rate === bitrateKbps))
      return '请选择有效的音频码率。';
    return '';
  }
  if (kind !== 'video' || !only('codec', 'container', 'fps', 'bitrateKbps', 'audio', 'audioKbps', 'encoder'))
    return invalid;
  if (container !== 'mp4' && container !== 'mov') return invalid;
  if (encoder !== 'auto' && encoder !== 'cpu') return invalid;
  if (!frameRates.some((rate) => rate === fps)) return '请选择有效的导出帧率。';
  if (isProRes(codec)) {
    if (container !== 'mov' || encoder !== 'cpu' || Object.hasOwn(fields, 'bitrateKbps'))
      return 'ProRes 需使用 MOV 和 CPU 编码，不能指定视频码率。';
  } else {
    if (codec !== 'h264' && codec !== 'hevc') return invalid;
    if (bitrateKbps !== undefined && !validVideoRate(bitrateKbps))
      return '视频码率须为 128 到 200000 之间的整数（kbps）。';
  }
  if (audio !== 'none' && audio !== 'aac' && audio !== 'pcm') return invalid;
  if (audio === 'pcm' && container !== 'mov') return '24 位 PCM 音频需使用 MOV 容器。';
  if (audioKbps !== undefined && (audio !== 'aac' || !audioRates.some((rate) => rate === audioKbps)))
    return '仅 AAC 音轨可选择音频码率，请检查设置。';
  return '';
}

export function exportExtension(profile?: DeliveryProfile): string {
  if (!profile) return 'mp4';
  if (profile.kind === 'subtitles') return profile.format;
  if (profile.kind === 'audio') return profile.codec === 'aac' ? 'm4a' : profile.codec;
  return profile.container;
}

// 48 kHz 双声道 24 位 PCM。每千比特计入 1.5% 封装开销后按 1015 比特估算。
const pcmKbps = 48 * 2 * 24;
const bitsPerKbitWithOverhead = 1015;

export function estimateBytes(
  profile: DeliveryProfile | undefined,
  width: number,
  height: number,
  seconds: number
): number | undefined {
  if (!Number.isFinite(seconds) || seconds <= 0 || profile?.kind === 'subtitles') return;
  if (profile !== undefined && profileProblem(profile)) return;
  let totalKbps: number;
  if (profile?.kind === 'audio') {
    totalKbps = profile.codec === 'wav' ? pcmKbps : (profile.bitrateKbps ?? 192);
  } else {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return;
    const fps = profile?.fps ?? 30;
    // 按 1080p30 估算，422 HQ 约 220 Mbps，4444 约 330 Mbps，额外的 Alpha 数据量随画面变化。
    const videoKbps = isProRes(profile?.codec)
      ? ((profile.codec === 'prores4444' ? 330000 : 220000) * width * height * fps) / (1920 * 1080 * 30)
      : (profile?.bitrateKbps ?? Math.max(2500, Math.round((width * height * fps * 0.16) / 1000)));
    const audioKbps =
      profile?.audio === 'none' ? 0 : profile?.audio === 'pcm' ? pcmKbps : (profile?.audioKbps ?? 192);
    totalKbps = videoKbps + audioKbps;
  }
  const bytes = Math.round((totalKbps * seconds * bitsPerKbitWithOverhead) / 8);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined;
}

export function bitrateForTarget(targetMB: number, seconds: number, audioKbps: number): number | undefined {
  if (
    !Number.isFinite(targetMB) ||
    targetMB <= 0 ||
    !Number.isFinite(seconds) ||
    seconds <= 0 ||
    !Number.isSafeInteger(audioKbps) ||
    audioKbps < 0
  )
    return;
  const rate = Math.floor((targetMB * 8000000) / (seconds * bitsPerKbitWithOverhead) - audioKbps);
  return validVideoRate(rate) ? rate : undefined;
}
