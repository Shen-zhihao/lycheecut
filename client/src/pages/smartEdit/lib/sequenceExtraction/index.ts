// 将复合片段的完整成员移入独立子草稿，在父时间线原区间保留一个引用。
import { timelineLimits, type TimelineClip } from '@/domain/timeline';
import {
  changeTimeline,
  readTimeline,
  readTimelineBook,
  resolveSequences,
  type TimelineBook,
  type TimelineContent,
} from '@/domain/timelineBook';
import { collectionIds, compounds } from '@/pages/smartEdit/lib/clipCollections';
import { trackAudible } from '@/pages/smartEdit/lib/timelineInteraction';
import { hasAutomation } from '@/pages/smartEdit/lib/timelineInteraction/runtime';

// 首次引入嵌套时，原生存档对所有标签及素材槽使用同一套标识约束。
function validSequenceId(id: string) {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(id) && !['constructor', 'prototype', '__proto__'].includes(id);
}

export function extractSequence(
  book: TimelineBook,
  active: TimelineContent,
  compoundId: string,
  name: string
): { book: TimelineBook; content: TimelineContent; sourceId: string } {
  readTimelineBook(book);
  const title = name.trim();
  if (!title || title.length > 60 || /[\r\n]/.test(title)) throw Error('时间线名称请输入 1 至 60 个字符。');
  if (book.tabs.some((tab) => tab.name === title)) throw Error('工程中已有同名时间线。');
  const timeline = readTimeline(active.timeline);
  const renderId = /^[a-zA-Z0-9_-]{1,80}$/;
  if (
    timeline.tracks.some((track) => !renderId.test(track.id)) ||
    timeline.clips.some((clip) => !renderId.test(clip.id))
  )
    throw Error('轨道或片段标识无效，无法提取子序列。');
  if ((timeline.nested?.length ?? 0) >= 64) throw Error('每条时间线最多可添加 64 个子序列引用。');
  if (timeline.tracks.length >= timelineLimits.tracks) throw Error('请为子序列留出一条合成轨道。');
  const compound = compounds(timeline).find((item) => item.id === compoundId);
  if (!compound || compound.ids.length < 2) throw Error('找不到完整的复合片段，请重新选择。');
  const { start, end } = compound;
  const members = timeline.clips.filter((clip) => clip.compoundId === compoundId);
  const remaining = timeline.clips.filter((clip) => clip.compoundId !== compoundId);
  const tracks = timeline.tracks.filter((track) => compound.tracks.includes(track.id));
  if (timeline.clips.some((clip) => clip.volume_db < -60 || clip.volume_db > 12))
    throw Error('片段音量须在 -60 至 12 dB 之间。');
  if (tracks.some((track) => track.locked)) throw Error('请先解锁复合片段所在轨道。');
  if (collectionIds(timeline.clips, compound.ids).length !== members.length)
    throw Error('编组包含复合片段以外的成员，请先取消编组。');
  if (
    members.some((clip) => clip.splitLinked || clip.audioDetached || clip.detachedFrom || clip.stem) ||
    remaining.some((clip) => clip.detachedFrom && compound.ids.includes(clip.detachedFrom))
  )
    throw Error('请先处理复合片段关联的分离原声或声部。');

  // 子序列合成为不透明画幅。组外叠加会改变层级，同轨重叠还会改变相邻片段的隐式淡出。
  const overlaps = (item: { start: number; duration: number }) =>
    item.start < end && item.start + item.duration > start;
  if (remaining.some(overlaps) || timeline.nested?.some(overlaps))
    throw Error('复合片段与其他片段或子序列重叠，请先分开画面、声音和转场。');
  const visible = new Set(
    tracks.filter((track) => track.kind === 'video' && !track.hidden).map((track) => track.id)
  );
  let covered = start;
  for (const clip of members
    .filter((item) => !item.disabled && visible.has(item.track))
    .sort((left, right) => left.start - right.start)) {
    if (clip.start > covered) break;
    covered = Math.max(covered, clip.start + clip.duration);
  }
  if (covered < end) throw Error('复合片段须有连续可见的画面，不能把空隙转换为黑底。');

  // 子级预混后以一条视频轨进入父级，原轨的独奏、动态包络和侧链无法跨序列延续。
  if (hasAutomation(active.editing.automation)) throw Error('请先还原父时间线的全局变速和音量曲线。');
  if (timeline.tracks.some((track) => track.solo)) throw Error('请先关闭轨道独奏。');
  if (
    timeline.tracks.some(
      (track) =>
        track.duckUnder && (compound.tracks.includes(track.id) || compound.tracks.includes(track.duckUnder))
    ) ||
    timeline.clips.some((clip) => !clip.disabled && !clip.effects?.disabled && clip.effects?.duck)
  )
    throw Error('请先解除与复合片段有关的声音压低。');
  if (
    tracks.some(
      (track) =>
        track.busId ||
        track.mixAutomation?.length ||
        (!track.bypass && (track.noiseReduction || track.dereverb || track.equalizer))
    )
  )
    throw Error('子序列无法继承外部路由和时间线处理，请先检查成员轨道的混音。');
  if (
    tracks.some(
      (track) =>
        !track.bypass && (track.compressor || track.reverb || track.deEss || track.limiterDb !== undefined)
    )
  )
    throw Error('成员轨道启用了动态混音或混响，无法独立提取。');

  // 子级默认限幅会先于父级母带生效。没有素材峰值时，可发声的画面也按有声片段处理。
  const audibleTracks = new Set(
    timeline.tracks.filter((track) => trackAudible(timeline, track)).map((track) => track.id)
  );
  const audible = (clip: TimelineClip) =>
    !clip.disabled && !clip.audioMuted && !clip.audioDetached && audibleTracks.has(clip.track);
  const { master } = timeline;
  if (!master?.muted && members.some(audible)) {
    if (
      master?.mixAutomation?.length ||
      (!master?.bypass && (master?.noiseReduction || master?.dereverb || master?.equalizer))
    )
      throw Error('母带正在处理声音，无法独立提取。');
    if (remaining.some(audible) || timeline.nested?.some((item) => !item.disabled && !item.muted))
      throw Error('组外仍有可发声的片段，单独限幅可能改变声音。');
    if (
      master &&
      (master.gainDb ||
        master.pan ||
        (!master.bypass &&
          (master.compressor || master.reverb || master.deEss || master.limiterDb !== undefined)))
    )
      throw Error('父级母带正在处理声音，无法在独立限幅后保留原混音。');
  }

  const child = structuredClone({
    version: timeline.version,
    fps: timeline.fps,
    width: timeline.width,
    height: timeline.height,
    tracks,
    clips: members,
  });
  for (const clip of child.clips) {
    clip.start -= start;
    delete clip.groupId;
    delete clip.compoundId;
    delete clip.compoundName;
  }

  const sourceId = crypto.randomUUID();
  const instance = { id: crypto.randomUUID(), sourceId, start, in: 0, duration: end - start };
  const content = {
    ...active,
    timeline: { ...timeline, clips: remaining, nested: [...(timeline.nested ?? []), instance] },
  };
  // 复用新建空白时间线时的默认编辑和归档规则，只返回父级仍活动的结果。
  const created = changeTimeline(book, content, sourceId, { timeline: child, name: title });
  const parent = changeTimeline(created.book, created.content, book.activeId);
  // 当前时间线也可能是其他标签的子级，须从其祖先检查新增一层后的总深度。
  for (const tab of parent.book.tabs) {
    if (!validSequenceId(tab.id)) throw Error('时间线标识无效，无法建立嵌套引用。');
    const { slots } = resolveSequences(parent.book, parent.content, tab.id);
    for (const slot of slots) {
      if (!validSequenceId(slot)) throw Error('素材槽标识无效，请先重新关联素材。');
    }
  }
  return { ...parent, sourceId };
}
