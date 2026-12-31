// 统一从本地索引、字幕和当前工程生成候选，调用方决定可访问的素材和是否下载模型。
import { StoryEditError } from './storyError.ts';
import { hasAutomation } from '../../renderer/runtime/automation.js';
import type { Editing, Caption } from '../../renderer/runtime/editing.js';
import {
  clipFitsSource,
  mapCaptionTime,
  subtitleReview,
  transcriptSource,
  type MultitrackTimeline,
} from './multitrack.ts';
import { splitClip, timelineFrames, timelineLimits, type TimelineClip, type FollowPace } from './timeline.ts';
import {
  applyFraming,
  editablePicture,
  framingRatios,
  type FramingChange,
  type FramingRatio,
  type IndexedScene,
} from './visualEdits.ts';
import type { EditorAsset } from './types.ts';
import type { TimelineSpeech } from './timelineSpeech.ts';
import { finishStory, storyAudioClips, type StoryLevel, type FinishOptions } from './storyFinish.ts';
import { selectStoryShots, type PickedShot } from './storySelection.ts';

export type StoryOptions = FinishOptions & {
  mode: 'highlights' | 'broll' | 'finish';
  query?: string;
  targetSeconds?: number;
  shotSeconds?: number;
  order?: 'source' | 'relevance';
  ratio?: FramingRatio;
  detector?: 'portrait' | 'object';
  pace?: FollowPace;
};
export type StorySource = {
  timeline: MultitrackTimeline;
  editing: Editing;
  assets: Record<string, EditorAsset>;
  subtitles: boolean;
  speech?: Pick<TimelineSpeech, 'captions' | 'unverified' | 'fps'>;
};
export type StoryShot = {
  assetId: string;
  startFrame: number;
  endFrame: number;
  timelineFrame: number;
  reason: 'caption' | 'query' | 'diversity';
};
export type StoryAnalysis = {
  embed: (texts: string[]) => Promise<string[]>;
  measure: (
    timeline: MultitrackTimeline,
    clips: TimelineClip[],
    signal: AbortSignal
  ) => Promise<StoryLevel[]>;
  reframe: (
    clips: TimelineClip[],
    detector: 'portrait' | 'object',
    pace: FollowPace
  ) => Promise<(FramingChange & { uncertain: number })[]>;
};
export type StoryChange = { kind: string; frame: number; label: string; originalFrame?: number };
export type StoryPlan = Omit<StorySource, 'assets' | 'speech'> & {
  changes: StoryChange[];
  shots: StoryShot[];
};
const invalid = '剪辑要求的参数无效，请检查画幅、时长和素材范围。';
const choices = {
  style: ['clean', 'cinema', 'lively'],
  look: ['neutral', 'cinema', 'warm', 'cool', 'mono'],
  audio: ['speech', 'balanced'],
  ratio: Object.keys(framingRatios),
  detector: ['portrait', 'object'],
  pace: ['steady', 'normal', 'fast'],
  order: ['relevance', 'source'],
};
export function readStoryOptions(value: unknown): StoryOptions {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Object.hasOwn(value, 'mode') ||
    !('mode' in value)
  )
    throw Error(invalid);
  const { mode } = value;
  if (mode !== 'highlights' && mode !== 'broll' && mode !== 'finish') throw Error(invalid);
  const keys = new Set(['mode', 'style', 'look', 'title', 'audio', 'ratio']);
  if (Object.hasOwn(value, 'ratio')) {
    keys.add('detector');
    keys.add('pace');
  }
  if (mode !== 'finish') {
    keys.add('query');
    keys.add('shotSeconds');
  }
  if (mode === 'highlights') {
    keys.add('targetSeconds');
    keys.add('order');
  }
  if (mode === 'finish' && Object.keys(value).length < 2) throw Error(invalid);
  for (const [key, entry] of Object.entries(value)) {
    if (!keys.has(key)) throw Error(invalid);
    if (key === 'mode') continue;
    if (key === 'query' || key === 'title') {
      if (
        typeof entry !== 'string' ||
        !entry.trim() ||
        [...entry].length > (key === 'title' ? 60 : 120) ||
        /[\p{Cc}\p{Cs}]/u.test(entry)
      )
        throw Error(invalid);
    } else if (key === 'shotSeconds' || key === 'targetSeconds') {
      if (
        typeof entry !== 'number' ||
        !Number.isInteger(entry) ||
        entry < 1 ||
        entry > (key === 'targetSeconds' ? 600 : 12)
      )
        throw Error(invalid);
    } else if (typeof entry !== 'string' || !choices[key as keyof typeof choices].includes(entry))
      throw Error(invalid);
  }
  return { ...value } as StoryOptions;
}

function checkHighlights({ timeline, editing, assets }: StorySource) {
  const main = timeline.tracks.find((track) => track.kind === 'video');
  if (!main || main.hidden || main.locked) throw new StoryEditError('请先显示并解锁主视频轨。');
  if (
    timeline.graphics?.length ||
    timeline.adjustments?.length ||
    timeline.originals?.length ||
    timeline.markers?.length ||
    timeline.inFrame !== undefined ||
    timeline.outFrame !== undefined ||
    hasAutomation(editing.automation) ||
    timeline.tracks.some((track) => track.mixAutomation?.length) ||
    timeline.master?.mixAutomation?.length ||
    timeline.master?.buses?.some((bus) => bus.mixAutomation?.length)
  )
    throw new StoryEditError(
      '高光粗剪会改变时间位置，请在没有图文、调整层、标记、原稿和自动化的副本中操作。'
    );
  let end = 0;
  for (const clip of [...timeline.clips].sort((left, right) => left.start - right.start)) {
    const track = timeline.tracks.find((track) => track.id === clip.track);
    const fx = clip.effects;
    if (
      !track ||
      track.locked ||
      track.hidden ||
      clip.disabled ||
      clip.groupId ||
      clip.compoundId ||
      clip.detachedFrom ||
      clip.audioDetached ||
      clip.splitLinked ||
      clip.stemPair ||
      fx?.reverse ||
      fx?.freeze !== undefined ||
      fx?.speedRamp ||
      (fx?.ramp && fx.ramp !== 'normal') ||
      (clip.sourceDuration ?? clip.duration) !== clip.duration
    )
      throw new StoryEditError('请先在副本中解锁、启用并还原片段，解除音画关联、编组和变速。');
    if (track.kind === 'audio') {
      const role = (track.name + ' ' + (assets[clip.asset]?.name ?? '')).normalize('NFKC');
      if (
        track.syncLocked ||
        fx?.voice ||
        clip.stem === 'voice' ||
        /录音|对白|解说|旁白|配音|口播|现场|同期|人声|台词|采访|voice|speech|narrat|vocal|dialog|interview|podcast/iu.test(
          role
        ) ||
        !/配乐|背景音乐|伴奏|(?:^|[^a-z])(?:bgm|music|soundtrack)(?![a-z])/iu.test(role)
      )
        throw new StoryEditError('高光重排会改变音画同步，请在副本中仅保留明确的独立配乐，移除同步音轨。');
      continue;
    }
    if (clip.track !== main.id || clip.start < end)
      throw new StoryEditError('高光粗剪需要单条主画面轨，请先在副本中移除叠画与重叠转场。');
    end = clip.start + clip.duration;
  }
}
function trimClip(timeline: MultitrackTimeline, clip: TimelineClip, offset: number, length: number) {
  let cut = clip;
  if (offset > 0) cut = splitClip({ ...timeline, clips: [clip] }, clip.id, clip.start + offset).clips[1];
  if (length < cut.duration)
    cut = splitClip({ ...timeline, clips: [cut] }, cut.id, cut.start + length).clips[0];
  return cut;
}
function assemble(source: StorySource, shots: PickedShot[], isOverlay: boolean) {
  const { timeline, editing, assets } = source;
  const primary = timeline.tracks.find((track) => track.kind === 'video');
  if (!primary) throw new StoryEditError('请先添加视频轨道。');
  const track = isOverlay ? 'overlay_' + crypto.randomUUID() : primary.id;
  const clips: TimelineClip[] = shots.map((shot) => {
    const duration = shot.endFrame - shot.startFrame;
    if (shot.original) {
      const clip = trimClip(
        timeline,
        shot.original,
        shot.startFrame - (assets[shot.assetId].kind === 'image' ? 0 : shot.original.in),
        duration
      );
      const overlay = isOverlay
        ? {
            audioMuted: true,
            ...(!clip.effects?.regionMask && !clip.effects?.fit
              ? { effects: { ...clip.effects, fit: 'cover' as const } }
              : {}),
          }
        : {};
      return {
        ...clip,
        ...overlay,
        id: crypto.randomUUID(),
        asset: shot.assetId,
        track,
        start: shot.timelineFrame,
        in: shot.startFrame,
      };
    }
    return {
      id: crypto.randomUUID(),
      asset: shot.assetId,
      track,
      start: shot.timelineFrame,
      in: shot.startFrame,
      duration,
      volume_db: 0,
      fade_in: 0,
      fade_out: 0,
      ...(isOverlay ? { audioMuted: true, effects: { fit: 'cover' as const } } : {}),
    };
  });
  if (isOverlay) {
    if (
      timeline.tracks.length >= timelineLimits.tracks ||
      timeline.clips.length + clips.length > timelineLimits.clips
    )
      throw new StoryEditError('空镜超出工程容量，请减少选段或轨道。');
    const next: MultitrackTimeline = {
      ...timeline,
      tracks: [
        ...timeline.tracks,
        { id: track, name: '智能空镜', kind: 'video', muted: true, hidden: false },
      ],
      clips: [...timeline.clips, ...clips],
    };
    return { timeline: next, editing };
  }
  const total = timelineFrames({ clips });
  // 独立配乐只裁到新片尾，主轨原声跟随所选的原片区间。
  const audio = timeline.clips
    .filter((clip) => clip.track !== primary.id && clip.start < total)
    .map((clip) => trimClip(timeline, clip, 0, Math.min(clip.duration, total - clip.start)));
  if (audio.length + clips.length > timelineLimits.clips)
    throw new StoryEditError('高光剪辑后片段过多，请减少配乐或目标时长。');
  const next: MultitrackTimeline = { ...timeline, clips: [...clips, ...audio] };
  const remap = (lines: Caption[]) =>
    shots.flatMap(({ original, assetId, startFrame, endFrame, timelineFrame }) => {
      if (!original) return [];
      const origin = original.start + startFrame - (assets[assetId].kind === 'image' ? 0 : original.in);
      const stop = origin + endFrame - startFrame;
      const fps = timeline.fps;
      return lines
        .filter((line) => line.start * fps >= origin - 1e-6 && line.end * fps <= stop + 1e-6)
        .map((line) =>
          mapCaptionTime(line, (time) =>
            Math.max(0, Math.min(total / fps, (time * fps + timelineFrame - origin) / fps))
          )
        );
    });
  next.transcriptSource = transcriptSource(next, assets);
  const captions = remap(editing.captions);
  const languages = editing.caption_tracks?.map((track) => ({ ...track, captions: remap(track.captions) }));
  return {
    timeline: next,
    editing: { ...editing, captions, ...(languages ? { caption_tracks: languages } : {}) },
  };
}

export async function planStory(
  source: StorySource,
  options: StoryOptions,
  index: IndexedScene[],
  analysis: StoryAnalysis,
  signal: AbortSignal,
  selection?: readonly number[]
): Promise<StoryPlan> {
  signal.throwIfAborted();
  if (source.timeline.nested?.length) throw new StoryEditError('请先进入子序列进行智能剪辑。');
  if (options.mode !== 'finish' && subtitleReview(source.timeline, source.assets, source.editing.captions))
    throw new StoryEditError('主轨或字幕已变化，请先核对文稿时间。', 'snapshot_stale');
  if (options.mode === 'highlights') checkHighlights(source);
  const changes: StoryChange[] = [];
  let { timeline, editing } = source;
  const shots: StoryShot[] = [];
  if (options.mode !== 'finish') {
    const proposed = await selectStoryShots(source, options, index, analysis, signal);
    let selected = proposed;
    if (selection) {
      if (
        !selection.length ||
        new Set(selection).size !== selection.length ||
        selection.some(
          (value, i) =>
            !Number.isInteger(value) ||
            value < 0 ||
            value >= proposed.length ||
            (options.mode === 'broll' && i > 0 && selection[i - 1] >= value)
        )
      )
        throw new StoryEditError('镜头选择已变化，请重新分析。', 'snapshot_stale');
      let cursor = 0;
      selected = selection.map((position) => {
        const item = proposed[position];
        const picked = options.mode === 'highlights' ? { ...item, timelineFrame: cursor } : item;
        cursor += item.endFrame - item.startFrame;
        return picked;
      });
    }
    signal.throwIfAborted();
    ({ timeline, editing } = assemble(source, selected, options.mode === 'broll'));
    for (const { assetId, startFrame, endFrame, timelineFrame, reason, original } of selected) {
      const originalFrame = original
        ? original.start + (source.assets[assetId].kind === 'image' ? 0 : startFrame - original.in)
        : undefined;
      shots.push({ assetId, startFrame, endFrame, timelineFrame, reason });
      changes.push({
        kind: options.mode,
        frame: timelineFrame,
        originalFrame,
        label:
          { caption: '按台词配空镜', query: '画面与描述匹配', diversity: '保留差异镜头' }[reason] +
          ' · 原片 ' +
          startFrame +
          '–' +
          endFrame +
          ' 帧',
      });
    }
  }
  if (
    !timeline.clips.length ||
    timeline.clips.some(
      (clip) =>
        !Object.hasOwn(source.assets, clip.asset) ||
        source.assets[clip.asset].missing ||
        !clipFitsSource(clip, source.assets[clip.asset], timeline.fps)
    )
  )
    throw new StoryEditError('请先检查时间线片段和原素材。');
  if (options.ratio) {
    const clips = timeline.clips.filter((clip) => editablePicture(timeline, clip));
    if (!clips.length || clips.length > 100)
      throw new StoryEditError('请选择 1 至 100 段可编辑画面进行重构。');
    const tracks = await analysis.reframe(clips, options.detector ?? 'portrait', options.pace ?? 'normal');
    signal.throwIfAborted();
    if (tracks.length !== clips.length || tracks.some((entry, i) => entry.clipId !== clips[i].id))
      throw Error('构图结果不完整，请重新分析。');
    timeline = applyFraming(timeline, options.ratio, tracks);
    const uncertain = tracks.filter((item) => item.uncertain > 0).length;
    changes.push({
      kind: 'reframe',
      frame: 0,
      label: '重构为 ' + options.ratio + (uncertain ? ' · ' + uncertain + ' 段需复核' : ''),
    });
  }
  if (options.style || options.title || options.look || options.audio) {
    const sounds = options.audio ? storyAudioClips(timeline, source.assets) : [];
    const levels = sounds.length ? await analysis.measure(timeline, sounds, signal) : [];
    signal.throwIfAborted();
    const result = finishStory(timeline, editing, source.subtitles, source.assets, options, levels);
    changes.push(...result.changes);
    if (!changes.length)
      throw new StoryEditError(
        options.audio
          ? '没有可优化的声音，请检查静音、锁轨、声音角色和已有混音。'
          : '没有可应用的包装，请检查已有图文、手动效果和字幕。',
        'no_changes'
      );
    return {
      timeline: result.timeline,
      editing: result.editing,
      subtitles: result.subtitles,
      changes,
      shots,
    };
  }
  if (!changes.length) throw new StoryEditError('没有可预览的剪辑修改。', 'no_changes');
  return { timeline, editing, subtitles: source.subtitles, changes, shots };
}
