// 轨头命令只作用于真实轨道，联动行共用画面轨 ID。
import type { Timeline, TimelineTrack } from '@/domain/timeline';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import type { TrackRow } from '@/pages/smartEdit/lib/timelineRows';

export type TrackDraft =
  | { panel: 'name'; name: string }
  | { panel: 'appearance'; height: string; color?: string }
  | { panel: 'sound'; gainDb: string; duckUnder: string; duckDb: number };

export type TrackPatch = Parameters<MultitrackEditing['updateTrack']>[1];
export const duckLevels = [6, 12, 18, 24];

interface TrackMenuOptions {
  track: TimelineTrack;
  linked?: boolean;
  visible: readonly string[];
  editing: MultitrackEditing;
  locked: boolean;
  onVoiceover?: (id: string) => void;
  onMixer?: (id: string) => void;
  locate: () => void;
  configure: (panel: TrackDraft['panel']) => void;
}

export function trackMenu({
  track,
  linked,
  visible,
  editing,
  locked,
  onVoiceover,
  onMixer,
  locate,
  configure,
}: TrackMenuOptions) {
  const { t } = editing;
  const { id, kind } = track;
  const video = kind === 'video' && !linked;
  const readOnly = locked ? '时间线只读' : '';
  const blocked = readOnly || (track.locked ? '轨道已锁定' : '');
  function item(label: string, run: () => void, reason = blocked) {
    return { label, reason, run: reason ? undefined : run };
  }

  const lock = item(
    (track.locked ? '解锁' : '锁定') + (kind === 'video' ? '画面和原声' : '轨道'),
    () => editing.toggle(id, 'locked'),
    readOnly
  );
  const mute = item((track.muted ? '取消' : '') + (kind === 'video' ? '整轨原声静音' : '静音'), () =>
    editing.toggle(id, 'muted')
  );
  const solo = item((track.solo ? '取消' : '') + (kind === 'video' ? '原声独奏' : '独奏'), () =>
    editing.toggle(id, 'solo')
  );
  const action = video
    ? item(track.hidden ? '显示画面' : '隐藏画面', () => editing.toggle(id, 'hidden'))
    : mute;
  const sync = item(track.syncLocked ? '关闭同步锁' : '开启同步锁', () => editing.toggle(id, 'syncLocked'));
  const items = [lock, action, sync];
  if (track.syncLocked !== undefined)
    items.push(item('恢复自动随动', () => editing.updateTrack(id, { syncLocked: undefined })));
  if (video) items.push(mute);
  if (!video || track.solo) items.push(solo);
  if (linked) items.push(item('定位对应画面轨', locate, ''));
  if (onMixer) items.push(item('在调音台中打开', () => onMixer(id), readOnly));
  if (!video) items.push(item('轨道增益与自动压低…', () => configure('sound')));
  if (linked) return { lock, action, solo, sync, items, blocked };

  if (kind === 'audio' && onVoiceover) items.push(item('录旁白…', () => onVoiceover(id)));
  const type = video ? '视频' : '音频';
  const from = t.tracks.findIndex((other) => other.id === id);
  const ordinal = t.tracks.slice(0, from + 1).filter((other) => other.kind === kind).length;
  const defaultName = type + ' ' + ordinal;
  items.push(
    item('重命名轨道…', () => configure('name')),
    item(
      '清除名称',
      () => editing.updateTrack(id, { name: defaultName }),
      blocked || (track.name === defaultName ? '已是默认名称' : '')
    ),
    item('轨道高度与色标…', () => configure('appearance'))
  );
  const addReason = blocked || (t.tracks.length >= 24 ? '最多 24 条轨道' : '');
  for (const placement of ['above', 'below'] as const) {
    items.push(
      item(
        (placement === 'above' ? '在上方' : '在下方') + '添加' + type + '轨',
        () => editing.addTrack(kind, id, placement),
        addReason
      )
    );
  }

  const index = visible.indexOf(id);
  for (const direction of [-1, 1]) {
    const dest = index < 0 ? -1 : t.tracks.findIndex((other) => other.id === visible[index + direction]);
    const reason = blocked || (dest < 0 ? '已到边界' : t.tracks[dest].locked ? '相邻轨已锁定' : '');
    items.push(
      item(direction === -1 ? '轨道上移' : '轨道下移', () => editing.reorder(id, dest - from), reason)
    );
  }
  const occupied = t.clips.some((clip) => clip.track === id);
  items.push(
    item(
      '删除空轨道',
      () => editing.removeTrack(id),
      blocked || (occupied ? '轨道有片段' : t.tracks.length === 1 ? '需保留一轨' : '')
    )
  );
  return { lock, action, solo, sync, items, blocked };
}

export function hasTrackAudio(timeline: Timeline, { track, kind, items, linked }: TrackRow) {
  if (kind !== 'audio' || !track) return false;
  return items.some(({ id, asset }) => {
    if (!asset || asset.missing) return false;
    const clip = timeline.clips.find((item) => item.id === id);
    if (!clip || clip.track !== track.id || clip.disabled || clip.audioMuted || clip.audioDetached)
      return false;
    if (asset.kind === 'audio') return !linked;
    return asset.kind === 'video' && asset.has_audio && (linked || Boolean(clip.detachedFrom));
  });
}

export function audioSources(
  timeline: Timeline,
  id: string,
  headers: readonly { audioSource?: string; badge?: string }[]
) {
  return headers.flatMap(({ audioSource, badge }) => {
    const track = timeline.tracks.find((item) => item.id === audioSource);
    if (!track || track.id === id) return [];
    const name = track.name + (track.kind === 'video' ? '原声' : '');
    return [{ value: track.id, label: badge ? badge + ' · ' + name : name }];
  });
}

export function settingsPatch(
  track: TimelineTrack,
  draft: TrackDraft,
  sources: readonly { value: string }[] = []
): TrackPatch | undefined {
  const changes: TrackPatch = {};
  if (draft.panel === 'name') {
    const name = draft.name.trim();
    if (name && name !== track.name) changes.name = name;
  } else if (draft.panel === 'appearance') {
    const height = draft.height === '' ? undefined : Number(draft.height);
    if (height !== undefined && (!Number.isInteger(height) || height < 48 || height > 132)) return;
    if (height !== track.height) changes.height = height;
    if (draft.color !== track.color) changes.color = draft.color;
  } else {
    const gainDb = Number(draft.gainDb);
    if (!draft.gainDb.trim() || !Number.isFinite(gainDb) || gainDb < -60 || gainDb > 12) return;
    if (gainDb !== (track.gainDb ?? 0)) changes.gainDb = gainDb;
    const duckUnder = draft.duckUnder || undefined;
    const duckDb = duckUnder ? draft.duckDb : undefined;
    if (
      duckUnder &&
      (!sources.some(({ value }) => value === duckUnder) || !duckLevels.includes(draft.duckDb))
    )
      return;
    if (duckUnder !== track.duckUnder || duckDb !== track.duckDb) {
      changes.duckUnder = duckUnder;
      changes.duckDb = duckDb;
    }
  }
  if (Object.keys(changes).length) return changes;
}
