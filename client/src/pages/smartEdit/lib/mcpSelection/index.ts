// 从实际选区生成只读快照。只构造允许公开的字段，不复制工程、文稿或媒体路径。
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { EditScope } from '@/pages/smartEdit/lib/editProposal';

type Range = { startFrame: number; endFrame: number };
type Source = Pick<EditorController, 'timeline' | 'editing' | 'assets' | 'captionProblem'>;
type Asset = {
  assetId: string;
  kind: 'image' | 'video' | 'audio';
  durationFrames: number | null;
  hasAudio: boolean | null;
};

export function captureMcpSelection(app: Source, scope: EditScope) {
  const timeline = app.timeline;
  if (!timeline) throw Error('请先打开多轨工程。');
  if (timeline.nested?.length) throw Error('当前共享协议无法完整表示嵌套时间线，请进入子序列后共享。');
  if (timeline.fps !== 30) throw Error('当前共享协议使用 30 fps，请选择 30 fps 时间线。');
  if (!timeline.clips.length) {
    if (scope.kind !== 'all') throw Error('空时间线只能共享整个工程。');
    return { kind: scope.kind, fps: timeline.fps, durationFrames: 0, ranges: [], clips: [], assets: [] };
  }
  const clips = [...timeline.clips].sort((left, right) => left.start - right.start);
  const durationFrames = Math.max(...clips.map((clip) => clip.start + clip.duration));
  if (!Number.isSafeInteger(durationFrames) || durationFrames < 1 || durationFrames > 108000)
    throw Error('时间线时长无效，请先核对选区。');
  const ranges: Range[] = [];
  if (scope.kind === 'captions') {
    if (app.captionProblem) throw Error('请先核对字幕时间。');
    const ids = new Set(scope.ids);
    if (!ids.size || ids.size > 100 || ids.size !== scope.ids.length)
      throw Error('请选取 1 至 100 句不重复的台词。');
    for (const item of [...app.editing.captions].sort((left, right) => left.start - right.start)) {
      if (!ids.delete(item.id)) continue;
      const startFrame = Math.ceil(item.start * 30 - 1e-9);
      const endFrame = Math.floor(item.end * 30 + 1e-9);
      if (
        !Number.isSafeInteger(startFrame) ||
        !Number.isSafeInteger(endFrame) ||
        startFrame < 0 ||
        endFrame > durationFrames ||
        startFrame >= endFrame
      )
        throw Error('所选字幕时间无效。');
      const previous = ranges.at(-1);
      if (previous && startFrame <= previous.endFrame)
        previous.endFrame = Math.max(previous.endFrame, endFrame);
      else ranges.push({ startFrame, endFrame });
    }
    if (ids.size) throw Error('所选台词已变化。');
  } else if (scope.kind === 'clip') {
    const matches = clips.filter((item) => item.id === scope.id);
    if (matches.length !== 1) throw Error('所选片段已变化。');
    const [clip] = matches;
    ranges.push({ startFrame: clip.start, endFrame: clip.start + clip.duration });
  } else if (scope.kind === 'all') {
    ranges.push({ startFrame: 0, endFrame: durationFrames });
  } else throw Error('选区类型无效，请重新选择。');
  const assets = new Map<string, Asset>();
  const tracks = new Map<string, number>();
  const primary = timeline.tracks.find((row) => row.kind === 'video');
  const solo = timeline.tracks.some((track) => track.solo);
  const visible = ranges.flatMap((range) =>
    clips.flatMap((clip) => {
      if (scope.kind === 'clip' && clip.id !== scope.id) return [];
      const track = timeline.tracks.find((row) => row.id === clip.track);
      if (!track || clip.disabled || track.hidden || (scope.kind === 'captions' && track !== primary))
        return [];
      const startFrame = Math.max(clip.start, range.startFrame);
      const endFrame = Math.min(clip.start + clip.duration, range.endFrame);
      if (endFrame <= startFrame) return [];
      // read_timeline 分页裁边会把轨道帧差直接加到源入点。画面属性和编组不改变这一关系。
      const effects = clip.effects?.disabled ? undefined : clip.effects;
      if (
        (clip.sourceDuration ?? clip.duration) !== clip.duration ||
        effects?.reverse ||
        (track.kind === 'video' && effects?.freeze !== undefined) ||
        effects?.speedRamp ||
        (effects?.ramp && effects.ramp !== 'normal')
      )
        throw Error('选区内含变速、倒放或定格，当前共享无法准确表示素材时码。');
      const file = app.assets[clip.asset];
      if (!file || file.missing || !file.path) throw Error('请先重新关联选区内缺失的素材。');
      const key = file.asset_id || file.sha256 || file.path;
      const asset = assets.get(key) ?? {
        assetId: crypto.randomUUID(),
        kind: file.kind,
        durationFrames: file.duration === undefined ? null : Math.floor(file.duration * 30 + 0.01),
        hasAudio: file.has_audio ?? null,
      };
      const sourceStartFrame = clip.in + startFrame - clip.start;
      const sourceEndFrame = sourceStartFrame + endFrame - startFrame;
      if (
        ![clip.start, clip.in, clip.duration, sourceStartFrame, sourceEndFrame].every(Number.isSafeInteger) ||
        clip.start < 0 ||
        clip.in < 0 ||
        clip.duration <= 0 ||
        sourceStartFrame < 0 ||
        sourceEndFrame > 108000 ||
        (file.kind !== 'image' &&
          asset.durationFrames !== null &&
          (!Number.isSafeInteger(asset.durationFrames) || sourceEndFrame > asset.durationFrames))
      )
        throw Error('所选片段的共享范围超出素材时长，请先核对入点和出点。');
      assets.set(key, asset);
      const number = tracks.get(track.id) ?? tracks.size + 1;
      tracks.set(track.id, number);
      return [
        {
          clipId: crypto.randomUUID(),
          assetId: asset.assetId,
          track: number,
          trackKind: track.kind,
          muted: Boolean(
            timeline.master?.muted ||
            timeline.master?.buses?.some((bus) => bus.id === track.busId && bus.muted) ||
            track.muted ||
            (solo && !track.solo) ||
            clip.audioMuted ||
            clip.audioDetached
          ),
          startFrame,
          endFrame,
          sourceStartFrame,
        },
      ];
    })
  );
  if (!visible.length) throw Error('当前选区没有可共享的可见片段。');
  return {
    kind: scope.kind,
    fps: timeline.fps,
    durationFrames,
    ranges,
    clips: visible,
    assets: [...assets.values()],
  };
}
