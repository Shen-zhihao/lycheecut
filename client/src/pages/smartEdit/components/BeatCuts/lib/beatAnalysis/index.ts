// 按音频片段的实际素材区间提取波形，候选使用变速前的时间线帧。
import type { Timeline } from '@/domain/timeline';
import { availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { clipProblem } from '@/pages/smartEdit/lib/timelineInteraction';

export type Beat = { frame: number; strength: number };
export function musicSource(timeline: Timeline, assets: EditorController['assets'], id: string) {
  const clip = timeline.clips.find((item) => item.id === id);
  if (!clip || !timeline.tracks.some((track) => track.id === clip.track && track.kind === 'audio'))
    return '请选择音频轨上的配乐片段。';
  const asset = assets[clip.asset];
  if (!availableMedia(asset) || !asset.asset_id || asset.kind !== 'audio' || !sourceFrames(asset))
    return '请重新关联本地音频素材。';
  const problem = clipProblem(timeline, clip, clip, asset);
  if (problem) return problem;
  if (clip.sourceDuration !== undefined) return '请先将配乐恢复到原速。';
  const effects = clip.effects;
  if (
    effects &&
    !effects.disabled &&
    (effects.reverse ||
      effects.freeze !== undefined ||
      effects.speedRamp ||
      (effects.ramp && effects.ramp !== 'normal'))
  )
    return '请选择没有倒放、定格或局部变速的配乐。';
  return { clip, assetId: asset.asset_id };
}

// 用一秒内的音量上升幅度估算背景波动，只保留真实起音，不在空白处补拍。
export function detectBeats(peaks: number[], start: number, fps: number): Beat[] {
  const spacing = Math.round(fps * 0.22);
  const radius = Math.round(fps / 2);
  // 裁剪首帧没有前样本，只把紧随其后的明显衰减视作首拍。
  const rises = peaks.map((peak, index) => {
    const baseline = index === 0 ? (peaks[1] ?? peak) * 1.2 : peaks[index - 1];
    return Math.max(0, peak - baseline);
  });
  const beats: Beat[] = [];
  for (const [index, rise] of rises.entries()) {
    if (rise < 0.015) continue;
    const window = rises.slice(Math.max(0, index - radius), index + radius + 1);
    const mean = window.reduce((sum, value) => sum + value, 0) / window.length;
    const variance = window.reduce((sum, value) => sum + (value - mean) ** 2, 0) / window.length;
    if (rise <= mean + 1.5 * Math.sqrt(variance)) continue;
    const previous = beats.at(-1);
    if (previous && start + index - previous.frame < spacing) {
      if (previous.strength >= rise) continue;
      beats.pop();
    }
    beats.push({ frame: start + index, strength: rise });
  }
  return beats;
}

function readPeaks(value: unknown, count: number): number[] {
  if (
    !value ||
    typeof value !== 'object' ||
    !('mode' in value) ||
    value.mode !== 'waveform' ||
    !('peaks' in value) ||
    !Array.isArray(value.peaks) ||
    value.peaks.length !== count
  )
    throw Error('波形数据不完整，请重新分析。');
  const peaks: number[] = [];
  for (const peak of value.peaks) {
    if (typeof peak !== 'number' || !Number.isFinite(peak) || peak < 0 || peak > 1)
      throw Error('波形数值无效，请重新分析。');
    peaks.push(peak);
  }
  return peaks;
}

export async function analyzeBeats(
  timeline: Timeline,
  assets: EditorController['assets'],
  id: string,
  load: typeof import('@/pages/smartEdit/components/MediaVisuals').load,
  signal: AbortSignal,
  onProgress?: (fraction: number) => void
) {
  const source = musicSource(timeline, assets, id);
  if (typeof source === 'string') throw Error(source);
  const { clip, assetId } = source;
  const { fps } = timeline;
  const peaks: number[] = [];
  // 每帧一个峰值。用绝对帧换算每段的首尾，拼好后统一判断分段边缘的起音。
  while (peaks.length < clip.duration) {
    signal.throwIfAborted();
    const first = clip.in + peaks.length;
    const count = Math.min(512, 600 * fps, clip.duration - peaks.length);
    const result = await load(
      {
        asset_id: assetId,
        kind: 'audio',
        mode: 'waveform',
        ...(clip.stem && { stem: clip.stem }),
        start: first / fps,
        end: (first + count) / fps,
        count,
      },
      signal,
      false
    );
    signal.throwIfAborted();
    peaks.push(...readPeaks(result, count));
    onProgress?.(peaks.length / clip.duration);
  }
  return detectBeats(peaks, clip.start, fps);
}
