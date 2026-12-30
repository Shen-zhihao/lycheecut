// 调音台沿用时间线声音行，按实际输出帧读取交错的左右声道峰值。
import type {
  MasterMix,
  MixChannel,
  MixBus,
  MixPoint,
  Timeline,
  TimelineFps,
  TimelineTrack,
} from '@/domain/timeline';
import type { MultitrackTimeline } from '@/domain/multitrack';
import type { MeterEnvelope } from '@/pages/smartEdit/lib/audioWorkbench';
import type { TrackRow } from '@/pages/smartEdit/lib/timelineRows';

export type MixChange = (MixChannel & Pick<TimelineTrack, 'solo' | 'busId'> & { muted?: boolean }) | 'reset';

export interface Channel {
  id: string | null;
  badge: string;
  name: string;
  label: string;
  mix: MasterMix;
  track?: TimelineTrack;
  bus?: MixBus;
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
  const buses = timeline.master?.buses ?? [];
  const masterAudible = channels.some(
    (channel) => !channel.inactive && !buses.find((bus) => bus.id === channel.track?.busId)?.muted
  );
  for (const [index, bus] of buses.entries()) {
    const members = channels.filter((item) => item.track?.busId === bus.id);
    const badge = 'B' + (index + 1);
    channels.push({
      id: bus.id,
      bus,
      badge,
      name: bus.name,
      label: badge + ' ' + bus.name,
      mix: bus,
      inactive: bus.muted
        ? '总线已静音'
        : !members.length
          ? '未接入轨道'
          : members.every((item) => item.inactive)
            ? '无可用声音'
            : '',
    });
  }
  const inactive = timeline.master?.muted
    ? '主输出已静音'
    : masterAudible || timeline.nested?.some((item) => !item.disabled && !item.muted)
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
  'equalizer',
  'noiseReduction',
  'dereverb',
  'processorOrder',
  'disabledProcessors',
  'mixAutomation',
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
  const bus = timeline.master?.buses?.find((item) => item.id === id);
  if (id !== null && !bus && (!track || track.locked)) return timeline;
  if (change !== 'reset' && change.busId && !timeline.master?.buses?.some((item) => item.id === change.busId))
    return timeline;
  const current = track ?? bus ?? timeline.master ?? {};
  const next = { ...current };
  if (change === 'reset') {
    if (!canReset(current)) return timeline;
    for (const field of mixFields) delete next[field];
  } else {
    let changed = false;
    for (const field of [...mixFields, 'muted', 'solo', 'busId'] as const) {
      if (!(field in change) || ((field === 'solo' || field === 'busId') && !track)) continue;
      const value = change[field];
      const previous = field === 'solo' || field === 'busId' ? track?.[field] : current[field];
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
  if (bus)
    return {
      ...timeline,
      master: {
        ...timeline.master,
        buses: timeline.master?.buses?.map((item) =>
          item === bus ? { ...next, id: bus.id, name: bus.name } : item
        ),
      },
    };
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

function busName(buses: MixBus[], name: string, id?: string) {
  const clean = name.trim();
  if (!clean || clean.length > 48 || /[\/\\:\u0000-\u001f\u007f]/.test(clean))
    throw Error('总线名称须为 1 至 48 个字符，不能包含路径分隔符或冒号。');
  if (buses.some((bus) => bus.id !== id && bus.name === clean)) throw Error('总线名称已存在。');
  return clean;
}
export function createBus(timeline: MultitrackTimeline, name: string, source?: string) {
  const buses = timeline.master?.buses ?? [];
  if (buses.length >= 8) throw Error('每条时间线最多 8 条总线。');
  const track = timeline.tracks.find((item) => item.id === source);
  if (source && (!track || track.locked)) throw Error('请先解锁目标轨道。');
  const bus = { id: 'bus_' + crypto.randomUUID().replaceAll('-', ''), name: busName(buses, name) };
  return {
    ...timeline,
    tracks: timeline.tracks.map((item) => (item === track ? { ...track, busId: bus.id } : item)),
    master: { ...timeline.master, buses: [...buses, bus] },
  };
}
export function renameBus(timeline: MultitrackTimeline, id: string, name: string) {
  const buses = timeline.master?.buses ?? [];
  const title = busName(buses, name, id);
  return {
    ...timeline,
    master: {
      ...timeline.master,
      buses: buses.map((item) => (item.id === id ? { ...item, name: title } : item)),
    },
  };
}
export function removeBus(timeline: MultitrackTimeline, id: string) {
  if (timeline.tracks.some((item) => item.busId === id && item.locked))
    throw Error('请先解锁接入此总线的轨道。');
  const tracks = timeline.tracks.map((item) => {
    if (item.busId !== id) return item;
    const copy = { ...item };
    delete copy.busId;
    return copy;
  });
  const master = { ...timeline.master };
  const buses = master.buses?.filter((bus) => bus.id !== id);
  if (buses?.length) master.buses = buses;
  else delete master.buses;
  const next = { ...timeline, tracks };
  if (Object.keys(master).length) next.master = master;
  else delete next.master;
  return next;
}
export function sampleMix(mix: MixChannel, frame: number) {
  const points = mix.mixAutomation;
  if (!points?.length) return { gainDb: mix.gainDb ?? 0, pan: mix.pan ?? 0 };
  const next = points.findIndex((point) => point.frame > frame);
  const left = points[next === -1 ? points.length - 1 : Math.max(0, next - 1)];
  const right = next > 0 ? points[next] : left;
  const part =
    right === left || left.curve === 'hold' ? 0 : (frame - left.frame) / (right.frame - left.frame);
  return {
    gainDb: left.gainDb + (right.gainDb - left.gainDb) * part,
    pan: left.pan + (right.pan - left.pan) * part,
  };
}
export function writePoint(mix: MixChannel, point: MixPoint) {
  const points = (mix.mixAutomation ?? []).filter((item) => item.frame !== point.frame);
  if (points.length >= 64) throw Error('每个通道最多 64 个自动化点。');
  return { mixAutomation: [...points, point].sort((left, right) => left.frame - right.frame) };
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
