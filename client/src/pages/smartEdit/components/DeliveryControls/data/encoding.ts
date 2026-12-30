// 本次导出的表单和业务值分开保存，允许用户在数字框里暂时留空。
import { bitrateForTarget, isProRes, type DeliveryOptions, type DeliveryProfile } from '@/domain/delivery';

type VideoProfile = Extract<DeliveryProfile, { kind: 'video' }>;
export type Settings = {
  kind: DeliveryProfile['kind'];
  preset: string;
  codec: VideoProfile['codec'];
  container: 'mp4' | 'mov';
  fps: VideoProfile['fps'];
  audio: 'aac' | 'pcm' | 'none';
  audioFormat: 'mp3' | 'aac' | 'wav';
  audioKbps: 128 | 192 | 256 | 320;
  format: 'srt' | 'ass';
  trackId?: string;
  encoder: 'auto' | 'cpu';
  quality: 'auto' | 'light' | 'high' | 'rate' | 'size';
  rate: string;
  targetMB: string;
  custom: boolean;
  width: string;
  height: string;
};
export const defaults: Settings = {
  kind: 'video',
  preset: 'auto',
  codec: 'h264',
  container: 'mp4',
  fps: 30,
  audio: 'aac',
  audioFormat: 'mp3',
  audioKbps: 192,
  format: 'srt',
  encoder: 'auto',
  quality: 'auto',
  rate: '10000',
  targetMB: '20',
  custom: false,
  width: '',
  height: '',
};
export const formats = [
  { value: 'video', label: '视频' },
  { value: 'audio', label: '仅音频' },
  { value: 'subtitles', label: '仅字幕' },
] as const;
export const codecLabels: Record<Settings['codec'], string> = {
  h264: 'H.264',
  hevc: 'H.265',
  prores: 'ProRes 422 HQ',
  prores4444: 'ProRes 4444',
};
export const recipes = [
  { value: 'auto', label: '跟随工程', description: '自动编码 · 原画幅' },
  { value: 'vertical', label: '抖音 / 快手', description: '9:16 · 1080 × 1920' },
  { value: 'channels', label: '微信视频号', description: '9:16 · 1080 × 1920' },
  { value: 'portrait', label: '小红书', description: '3:4 · 1080 × 1440' },
  { value: 'wide', label: 'B 站 / YouTube', description: '16:9 · 1920 × 1080' },
  { value: 'share', label: '小体积分享', description: '原比例 · H.265' },
  { value: 'master', label: '剪辑母版', description: '原画幅 · ProRes 422 HQ' },
  { value: 'transparent', label: '透明母版', description: '原画幅 · ProRes 4444 · 保留透明通道' },
];
export function presetOptions(
  value: string,
  sourceFps: Settings['fps'] = defaults.fps
): { settings: Settings; size?: DeliveryOptions['size'] } {
  const settings = { ...defaults, preset: value };
  switch (value) {
    case 'wide':
      return { settings: { ...settings, quality: 'high' }, size: { width: 1920, height: 1080 } };
    case 'portrait':
      return { settings, size: { width: 1080, height: 1440 } };
    case 'vertical':
      return { settings, size: { width: 1080, height: 1920 } };
    case 'channels':
      return {
        settings: { ...settings, quality: 'rate', rate: '8000' },
        size: { width: 1080, height: 1920 },
      };
    case 'master':
      return { settings: { ...settings, codec: 'prores', container: 'mov', encoder: 'cpu', audio: 'pcm' } };
    case 'transparent':
      return {
        settings: {
          ...settings,
          codec: 'prores4444',
          container: 'mov',
          encoder: 'cpu',
          audio: 'pcm',
          fps: sourceFps,
        },
      };
    case 'share':
      return { settings: { ...settings, codec: 'hevc', quality: 'light' } };
    default:
      return { settings: defaults };
  }
}
export function encoding(
  settings: Settings,
  width: number,
  height: number,
  seconds: number,
  sourceFps = 30
): { profile?: DeliveryProfile; problem?: string } {
  const { kind, codec, fps, audio, audioKbps, audioFormat, format, encoder, quality, container } = settings;
  if (kind === 'subtitles')
    return {
      profile: {
        kind,
        format,
        ...(settings.trackId && settings.trackId !== 'primary' && { trackId: settings.trackId }),
      },
    };
  if (kind === 'audio')
    return {
      profile:
        audioFormat === 'wav'
          ? { kind, codec: audioFormat }
          : { kind, codec: audioFormat, bitrateKbps: audioKbps },
    };
  if (
    codec === 'h264' &&
    container === 'mp4' &&
    fps === sourceFps &&
    quality === 'auto' &&
    audio === 'aac' &&
    audioKbps === 192 &&
    encoder === 'auto'
  )
    return {};
  const audioOptions =
    audio === 'aac'
      ? { audio, audioKbps }
      : audio === 'pcm'
        ? { audio, container: 'mov' as const }
        : { audio };
  if (isProRes(codec))
    return { profile: { kind, codec, container: 'mov', fps, encoder: 'cpu', ...audioOptions } };
  let rate: number | undefined;
  if (quality === 'size') {
    rate = bitrateForTarget(
      Number(settings.targetMB),
      seconds,
      audio === 'none' ? 0 : audio === 'pcm' ? 2304 : audioKbps
    );
    if (!rate) return { problem: '请调整目标大小，使视频码率在 128 至 200000 kbps 之间。' };
  } else if (quality === 'rate') {
    rate = Number(settings.rate);
    if (!Number.isSafeInteger(rate) || rate < 128 || rate > 200000)
      return { problem: '视频码率应为 128 至 200000 之间的整数。' };
  } else if (quality !== 'auto') {
    rate = Math.max(
      500,
      Math.min(200000, Math.round((width * height * fps * (quality === 'high' ? 0.25 : 0.067)) / 1000))
    );
  }
  const picture = { kind, codec, fps, encoder, ...(rate !== undefined && { bitrateKbps: rate }) } as const;
  if (audio === 'pcm') return { profile: { ...picture, container: 'mov', audio } };
  return { profile: { ...picture, container, ...(audio === 'aac' ? { audio, audioKbps } : { audio }) } };
}
