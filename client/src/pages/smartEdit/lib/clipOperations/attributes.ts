// 复用属性面板的分组与清空规则，切点、开关和音画关联始终保留在目标上。
import type { MultitrackTimeline } from '@/domain/multitrack';
import type { ClipEffects, TimelineClip, TimelineTrack, KeyframeChannel } from '@/domain/timeline';
import {
  groupValues,
  mergeEffects,
  type EffectGroup,
} from '@/pages/smartEdit/components/MultitrackProperties/lib/effectGroups';
import { checkClip, clipKind, selectedClips, type ClipProject } from './selection.ts';

type AttributeScope = 'all' | 'audio' | 'picture' | 'grade';
export type AttributeClipboard = {
  scope: AttributeScope;
  kind: TimelineTrack['kind'];
  effects: ClipEffects;
  volume_db?: number;
  curves?: ClipEffects['keyframes'];
};

function attributeTarget(app: ClipProject, clip: TimelineClip, scope: AttributeScope) {
  const asset = app.assets[clip.asset];
  const kind = clipKind(clip, asset);
  const picture = kind === 'video';
  const sound = !clip.audioDetached && asset.kind !== 'image' && asset.has_audio !== false;
  if ((scope === 'picture' || scope === 'grade') && !picture) throw Error('请选择有画面的片段。');
  if (scope === 'audio' && !sound) throw Error('请选中可编辑的原声或独立音频片段。');
  return { kind, picture, sound };
}

export function copyAttributes(app: ClipProject, id: string, scope: AttributeScope): AttributeClipboard {
  const {
    clips: [clip],
  } = selectedClips(app, [id]);
  const { kind, picture, sound } = attributeTarget(app, clip, scope);
  const groups: EffectGroup[] = [];
  if (scope === 'grade') groups.push('grade');
  if (picture && (scope === 'all' || scope === 'picture'))
    groups.push('transform', 'freeze', 'grade', 'texture', 'mask', 'chroma');
  // 倒放和曲线变速会同时改变画面与声音，只有整套属性才携带。
  if (scope === 'all') groups.push('playback');
  const audio = sound && (scope === 'all' || scope === 'audio');
  if (audio) groups.push('audioFade', 'equalizer', 'voice');
  const effects: ClipEffects = {};
  for (const group of groups) Object.assign(effects, groupValues(group, clip.effects));
  const channels = Object.entries(clip.effects?.keyframes ?? {}).filter(
    ([key]) => scope === 'all' || (key === 'volume' ? audio : scope === 'picture')
  );
  const curves = Object.fromEntries(
    channels.map(([key, points]) => [
      key,
      points.map((point) => ({ ...point, frame: point.frame - (clip.effects?.keyframeOffset ?? 0) })),
    ])
  );
  return {
    scope,
    kind,
    effects: structuredClone(effects),
    ...(audio && { volume_db: clip.volume_db }),
    ...(channels.length && { curves: structuredClone(curves) }),
  };
}

export function pasteAttributes(
  app: ClipProject,
  ids: string[],
  clipboard: AttributeClipboard
): MultitrackTimeline {
  const { timeline, clips } = selectedClips(app, ids);
  const next = timeline.clips.map((clip) => {
    if (!clips.includes(clip)) return clip;
    const { kind, sound } = attributeTarget(app, clip, clipboard.scope);
    if (kind !== clipboard.kind) throw Error('请将属性粘贴到同类型的片段。');
    if (clipboard.scope === 'all' && sound !== (clipboard.volume_db !== undefined))
      throw Error('原声状态不同，请单独复制画面或调色。');
    const changed = { ...clip };
    const copied = structuredClone(clipboard.effects);
    if (clipboard.scope !== 'grade' && (clipboard.curves || clip.effects?.keyframes)) {
      const curves = { ...clip.effects?.keyframes };
      for (const key of Object.keys(curves) as KeyframeChannel[]) {
        if (
          clipboard.scope === 'all' ||
          (key === 'volume' ? clipboard.scope === 'audio' : clipboard.scope === 'picture')
        )
          delete curves[key];
      }
      for (const key of Object.keys(clipboard.curves ?? {}) as KeyframeChannel[]) {
        const points = structuredClone(clipboard.curves?.[key] ?? []);
        if (points.some((point) => point.frame < 0 || point.frame >= clip.duration))
          throw Error('目标片段无法容纳整段关键帧，请先核对时长与裁剪范围。');
        curves[key] = points.map((point) => ({
          ...point,
          frame: point.frame + (clip.effects?.keyframeOffset ?? 0),
        }));
      }
      copied.keyframes = Object.keys(curves).length ? curves : undefined;
    }
    const effects = mergeEffects(clip.effects, copied);
    if (effects) changed.effects = effects;
    else delete changed.effects;
    if (clipboard.volume_db !== undefined) {
      changed.volume_db = clipboard.volume_db;
      // 未指定声音淡出时，后段叠化会在本段末尾自动产生等长的淡出。
      const { audioIn, audioOut } = clipboard.effects;
      if (
        audioIn &&
        audioOut === undefined &&
        timeline.clips.some(
          (item) =>
            !item.disabled &&
            item.track === clip.track &&
            item.start > clip.start &&
            item.start < clip.start + audioIn
        )
      )
        throw Error('声音淡入与后方转场重叠，请先缩短淡变。');
    }
    checkClip(timeline, app.assets, changed);
    return changed;
  });
  return { ...timeline, clips: next };
}
