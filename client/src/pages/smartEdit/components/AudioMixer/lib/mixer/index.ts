// 调音台沿用时间线声音行，按实际输出帧读取交错的左右声道峰值。
import type { MasterMix, MixChannel, Timeline, TimelineFps, TimelineTrack } from '@/domain/timeline';
import type { MultitrackTimeline } from '@/domain/multitrack';
import type { MeterEnvelope } from '@/pages/smartEdit/lib/audioWorkbench';
import type { TrackRow } from '@/pages/smartEdit/lib/timelineRows';

export type MixChange = (MasterMix & Pick<TimelineTrack, 'solo'>) | 'reset';

export interface Channel {
  id: string | null;
  badge: string;
  name: string;
  label: string;
  mix: MasterMix;
  track?: TimelineTrack;
  inactive: string;
}

export function channelList(timeline: Timeline, rows: TrackRow[]) {
  const solo = timeline.tracks.some((track) => track.solo);
  const channels: Channel[] = [];
  for (const row of rows) {
    const { track, items } = row;
    if (row.kind !== 'audio' || !track) continue;
    const name = track.name + (row.linked ? ' · 原声' : '');
    const badge = row.badge ?? 'A';
    let inactive = '';
    if (track.muted) inactive = '轨道已静音';
    else if (solo && !track.solo) inactive = '其他轨道独奏中';
    else if (!items.length) inactive = '空轨道';
    else if (
      !items.some(
        ({ clip, asset }) =>
          clip &&
          !clip.disabled &&
          !clip.audioMuted &&
          !clip.audioDetached &&
          asset &&
          !asset.missing &&
          asset.kind !== 'image' &&
          asset.has_audio !== false
      )
    )
      inactive = '无可用声音';
    channels.push({ id: track.id, track, name, badge, label: badge + ' ' + name, mix: track, inactive });
  }
  const inactive = timeline.master?.muted
    ? '主输出已静音'
    : channels.some((channel) => !channel.inactive)
      ? ''
      : '没有启用的有声轨道';
  channels.push({
    id: null,
    name: '主输出',
    label: '主输出',
    badge: '主',
    mix: timeline.master ?? {},
    inactive,
  });
  return channels;
}

const mixFields = [
  'gainDb',
  'pan',
  'compressor',
  'deEss',
  'reverb',
  'limiterDb',
  'bypass',
] as const satisfies readonly (keyof MixChannel)[];

export function canReset(mix: MasterMix) {
  return mixFields.some((key) => mix[key] !== undefined);
}

export function applyMix(
  timeline: MultitrackTimeline,
  id: string | null,
  change: MixChange
): MultitrackTimeline {
  const track = timeline.tracks.find((item) => item.id === id);
  if (id !== null && (!track || track.locked)) return timeline;
  const current = track ?? timeline.master ?? {};
  const next = { ...current };
  if (change === 'reset') {
    if (!canReset(current)) return timeline;
    for (const field of mixFields) delete next[field];
  } else {
    let changed = false;
    for (const field of [...mixFields, 'muted', 'solo'] as const) {
      if (!(field in change) || (field === 'solo' && !track)) continue;
      const value = change[field];
      const previous = field === 'solo' ? track?.solo : current[field];
      if (previous === value) continue;
      const neutral =
        value === undefined ||
        (value === 0 && field !== 'limiterDb') ||
        (value === false && !(track && field === 'muted'));
      if (neutral && previous === undefined) continue;
      if (neutral) Reflect.deleteProperty(next, field);
      else Object.assign(next, { [field]: value });
      changed = true;
    }
    if (!changed) return timeline;
  }
  if (!track) {
    const result = { ...timeline };
    if (Object.keys(next).length) result.master = next;
    else delete result.master;
    return result;
  }
  return {
    ...timeline,
    tracks: timeline.tracks.map((item) => (item === track ? (next as TimelineTrack) : item)),
  };
}

export function sliderValue(fraction: number, min: number, max: number, step: number) {
  const ticks = Math.round((Math.max(0, Math.min(1, fraction)) * (max - min)) / step);
  return Number((min + ticks * step).toFixed(2));
}

export interface MeterData {
  peaks: number[];
  rate: number;
  signal: boolean;
}

export function indexMeters({ channels, rate }: MeterEnvelope) {
  const meters = new Map<string | null, MeterData>();
  for (const { id, peaks } of channels) {
    if (peaks.length && peaks.length % 2 === 0)
      meters.set(id, { peaks, rate, signal: peaks.some((value) => value > 0) });
  }
  return meters;
}

export function exportProblem(channel: Channel, data?: MeterData) {
  if (channel.inactive) return channel.inactive;
  if (!data) return '没有该通道的实测电平';
  return data.signal ? '' : '整段没有声音';
}

export function decibels(peak: number) {
  return 20 * Math.log10(peak);
}

export function meterAt(data: MeterData | undefined, frame: number, fps: TimelineFps = 30) {
  if (!data || !Number.isSafeInteger(frame) || frame < 0) return;
  const { peaks, rate } = data;
  const index = Math.floor((frame * rate) / fps) * 2;
  if (index + 1 >= peaks.length) return;
  const left = peaks[index];
  const right = peaks[index + 1];
  let holdLeft = left;
  let holdRight = right;
  // 保持窗口以当前播放帧为右端。跳转、倒退、循环都不会携带未来的峰值。
  for (let at = Math.max(0, index - (rate - 1) * 2); at < index; at += 2) {
    holdLeft = Math.max(holdLeft, peaks[at]);
    holdRight = Math.max(holdRight, peaks[at + 1]);
  }
  return { left, right, holdLeft, holdRight };
}
