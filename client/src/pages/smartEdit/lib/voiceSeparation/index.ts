// 分离和恢复只生成时间线候选。两条声部共享素材和帧区间，不生成文件或复制媒体。
import type { MultitrackTimeline } from '@/domain/multitrack';
import type { StemPart, Timeline, TimelineClip, TimelineTrack } from '@/domain/timeline';
import { detachAudio, relinkAudio, sameMix } from '@/pages/smartEdit/lib/audioLinks';
import {
  checkClip,
  currentTimeline,
  editableTrack,
  type ClipProject,
} from '@/pages/smartEdit/lib/clipOperations/selection.ts';

export type VoiceChoice = StemPart | 'both';
export type VoiceChange = { timeline: MultitrackTimeline; selectedId: string };

function linkedStem(timeline: Timeline, clip: TimelineClip) {
  if (clip.stem || clip.stemPair) return clip;
  if (clip.audioDetached) return timeline.clips.find((item) => item.detachedFrom === clip.id && item.stem);
}

export function voiceAction(timeline: Timeline, clip: TimelineClip) {
  const stem = linkedStem(timeline, clip);
  return stem?.stemPair ? 'merge' : stem ? 'restore' : 'separate';
}

function checkSource(timeline: MultitrackTimeline, assets: ClipProject['assets'], clip: TimelineClip) {
  const asset = checkClip(timeline, assets, clip);
  if (asset.kind === 'image' || asset.has_audio === false || (asset.kind === 'video' && !asset.has_audio))
    throw Error('请先选择包含声音的本地素材。');
  if (clip.groupId || clip.compoundId) throw Error('请先解除编组或拆开复合片段。');
  if (clip.splitLinked || timeline.clips.some((item) => item.splitLinked && item.detachedFrom === clip.id))
    throw Error('请先解除音画移动联动。');
  if (
    timeline.clips.some(
      (item) =>
        item !== clip &&
        item.track === clip.track &&
        item.start < clip.start + clip.duration &&
        clip.start < item.start + item.duration
    )
  )
    throw Error('片段存在交叉淡化或重叠，请先调整剪辑点。');
  if (timeline.tracks.some((track) => track.duckUnder === clip.track))
    throw Error('当前轨道正在触发其他轨道的闪避，请先解除关联。');
}

// 仅在同时保留两条声部时，另找一条混音兼容、区间空闲的背景声轨。
function backgroundLane(timeline: Timeline, source: TimelineTrack, clip: TimelineClip) {
  const free = timeline.tracks.find(
    (track) =>
      track.kind === 'audio' &&
      !track.hidden &&
      !track.locked &&
      sameMix(track, source) &&
      !timeline.tracks.some((other) => other.duckUnder === track.id) &&
      !timeline.clips.some(
        (item) =>
          item.track === track.id &&
          item.start < clip.start + clip.duration &&
          clip.start < item.start + item.duration
      )
  );
  if (free) return { tracks: timeline.tracks, track: free.id };
  if (timeline.tracks.length >= 24) throw Error('已达 24 轨上限，请先腾出混音设置相同的音轨。');
  const tracks = [...timeline.tracks];
  const track = crypto.randomUUID();
  const last = tracks.filter((item) => item.kind === 'audio').at(-1);
  tracks.splice(last ? tracks.indexOf(last) + 1 : 0, 0, {
    ...structuredClone(source),
    id: track,
    kind: 'audio',
    name: '背景声',
    hidden: false,
  });
  return { tracks, track };
}

function checkLink(
  timeline: MultitrackTimeline,
  assets: ClipProject['assets'],
  audio: TimelineClip,
  count: number
) {
  if (!audio.detachedFrom) return;
  const video = timeline.clips.find((item) => item.id === audio.detachedFrom);
  if (!video?.audioDetached || video.asset !== audio.asset) throw Error('关联画面已缺失或素材已变化。');
  checkSource(timeline, assets, video);
  if (timeline.clips.filter((item) => item.detachedFrom === video.id).length !== count)
    throw Error('原声已拆分或存在其他关联片段，请先核对。');
}

export function separateVoice(app: ClipProject, id: string, choice: VoiceChoice): VoiceChange {
  const timeline = currentTimeline(app);
  const source = timeline.clips.find((item) => item.id === id);
  if (!source || source.stem || source.stemPair || source.audioDetached)
    throw Error('请先选择尚未分离的声音片段。');
  if (choice !== 'both' && choice !== 'voice' && choice !== 'background') throw Error('请选择要保留的声部。');
  checkSource(timeline, app.assets, source);
  checkLink(timeline, app.assets, source, 1);
  const origin = editableTrack(timeline, source.track);
  const video = origin.kind === 'video';
  if (timeline.clips.length + Number(video) + Number(choice === 'both') > 1000)
    throw Error('分离后将超过 1000 个片段，请先减少片段。');

  const next = video ? detachAudio(timeline, id, app.assets) : timeline;
  const audio = video ? next.clips.find((item) => item.detachedFrom === id) : source;
  if (!audio) throw Error('未能分离对应视频的原声。');
  const first: TimelineClip = {
    ...structuredClone(audio),
    stem: choice === 'background' ? 'background' : 'voice',
  };
  const clips = next.clips.map((item) => (item === audio ? first : item));
  let tracks = next.tracks;
  if (choice === 'both') {
    const lane = backgroundLane(next, origin, audio);
    tracks = lane.tracks;
    first.stemPair = crypto.randomUUID();
    clips.push({ ...structuredClone(first), id: crypto.randomUUID(), track: lane.track, stem: 'background' });
  }
  if (video && !timeline.tracks.some((track) => track.id === audio.track)) {
    const name = choice === 'background' ? '背景声' : '人声';
    tracks = tracks.map((track) => (track.id === audio.track ? { ...track, name } : track));
  }
  return { timeline: { ...next, tracks, clips }, selectedId: first.id };
}

export function restoreVoice(app: ClipProject, id: string): VoiceChange {
  const timeline = currentTimeline(app);
  const selected = timeline.clips.find((item) => item.id === id);
  const stem = selected && linkedStem(timeline, selected);
  if (!selected || !stem?.stem) throw Error('找不到要恢复的声部，请重新选择。');
  const members = stem.stemPair ? timeline.clips.filter((item) => item.stemPair === stem.stemPair) : [stem];
  const first = members.find((item) => item.stem === 'voice') ?? stem;
  if (stem.stemPair) {
    const other = members.find((item) => item.stem === 'background');
    if (
      members.length !== 2 ||
      first.stem !== 'voice' ||
      !other ||
      other.id === first.id ||
      other.track === first.track ||
      other.asset !== first.asset ||
      other.detachedFrom !== first.detachedFrom
    )
      throw Error('配对声部缺失、已拆分或来源不一致，请先核对。');
    const voiceEffects = first.effects?.disabled ? undefined : first.effects;
    const backgroundEffects = other.effects?.disabled ? undefined : other.effects;
    if (
      first.start !== other.start ||
      first.in !== other.in ||
      first.duration !== other.duration ||
      (first.sourceDuration ?? first.duration) !== (other.sourceDuration ?? other.duration) ||
      (first.keepPitch ?? true) !== (other.keepPitch ?? true) ||
      Boolean(voiceEffects?.reverse) !== Boolean(backgroundEffects?.reverse) ||
      (voiceEffects?.ramp ?? 'normal') !== (backgroundEffects?.ramp ?? 'normal') ||
      JSON.stringify(voiceEffects?.speedRamp) !== JSON.stringify(backgroundEffects?.speedRamp)
    )
      throw Error('声部已移动、修剪或变速，请先对齐两条声部。');
  }
  for (const member of members) checkSource(timeline, app.assets, member);
  checkLink(timeline, app.assets, first, members.length);

  // 恢复只合并同一对声部。保留既有轨道，绝不按轨名清理看似空闲的用户音轨。
  const restored = { ...first };
  delete restored.stem;
  delete restored.stemPair;
  const clips = timeline.clips.flatMap((item) =>
    item === first ? [restored] : members.includes(item) ? [] : [item]
  );
  const next = { ...timeline, clips };
  if (selected.audioDetached && first.detachedFrom === selected.id) {
    return { timeline: relinkAudio(next, selected.id, app.assets), selectedId: selected.id };
  }
  return { timeline: next, selectedId: restored.id };
}
