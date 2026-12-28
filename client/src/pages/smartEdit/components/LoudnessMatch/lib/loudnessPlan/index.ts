// 素材测量值不含现有推子。按目标响度重算绝对增益，并在写回前复核选区。
import type { TimelineClip } from '@/domain/timeline';
import type { ClipLoudness } from '@/pages/smartEdit/lib/audioWorkbench';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

export interface LoudnessSelection {
  app: EditorController;
  clips: TimelineClip[];
  locked: boolean;
}

type Goal = { target: number; ceiling: number };
type Match = {
  clip: TimelineClip;
  measurement?: ClipLoudness;
  gain?: number;
  note: string;
};

export function readGoal(level: string, peak: string): Goal | undefined {
  const target = Number(level);
  const ceiling = Number(peak);
  if (
    !level.trim() ||
    !peak.trim() ||
    !Number.isFinite(target) ||
    !Number.isFinite(ceiling) ||
    target < -70 ||
    target > -5 ||
    ceiling < -18 ||
    ceiling > 0
  )
    return;
  return { target, ceiling };
}

export function selectionProblem(initial: LoudnessSelection, current: LoudnessSelection) {
  const { app, clips, locked } = current;
  const { timeline, editorProject } = app;
  const previous = initial.app;
  if (locked) return '当前选区不可编辑，请检查轨道锁定和候选预览。';
  if (
    !timeline ||
    !app.timelineActive ||
    !clips.length ||
    timeline !== previous.timeline ||
    app.assets !== previous.assets ||
    app.timelineBook.activeId !== previous.timelineBook.activeId ||
    editorProject.workspaceId !== previous.editorProject.workspaceId ||
    editorProject.generation !== previous.editorProject.generation ||
    editorProject.id !== previous.editorProject.id ||
    app.editorRevision !== previous.editorRevision ||
    clips.length !== initial.clips.length ||
    clips.some((clip, index) => clip !== initial.clips[index] || !timeline.clips.includes(clip))
  )
    return '工程或选段已变化，请重新选择。';
  for (const clip of clips) {
    const track = timeline.tracks.find((item) => item.id === clip.track);
    if (!track || track.locked) return '请先解锁所选轨道。';
    const asset = app.assets[clip.asset];
    if (!asset?.asset_id || !asset.path || asset.missing) return '请先重新关联离线素材。';
    if (clip.audioDetached || asset.kind === 'image' || asset.has_audio === false)
      return '请选择包含声音的片段。';
  }
  return '';
}

function skipReason(app: EditorController, clip: TimelineClip) {
  if (clip.disabled) return '片段已停用，跳过';
  if (clip.audioMuted || app.timeline?.tracks.some((track) => track.id === clip.track && track.muted))
    return '已静音，跳过';
  if (clip.effects?.keyframes?.volume?.length) return '保留音量关键帧，跳过';
  return '';
}

export function matchLevels(
  { app, clips }: LoudnessSelection,
  measurements: ClipLoudness[],
  goal: Goal | undefined
): Match[] {
  const byId = new Map(measurements.map((item) => [item.id, item]));
  return clips.map((clip) => {
    const measurement = byId.get(clip.id);
    if (!measurement) return { clip, note: '缺少测量值，跳过' };
    const skip = skipReason(app, clip);
    if (skip) return { clip, measurement, note: skip };
    const { integrated, truePeak } = measurement;
    if (integrated === null)
      return { clip, measurement, note: truePeak === null ? '静音，跳过' : '过短或低于响度门限，跳过' };
    if (truePeak === null) return { clip, measurement, note: '无法核对真峰值，跳过' };

    if (!goal) return { clip, measurement, note: '' };
    const desired = Number((goal.target - integrated).toFixed(2));
    // 保留两位小数。保护上限向下取整，不让舍入把信号推过真峰上限。
    const safe = Math.floor((goal.ceiling - truePeak) * 100 + 1e-8) / 100;
    if (safe < -60) return { clip, measurement, note: '最低增益仍超过真峰上限，跳过' };
    const gain = Math.max(-60, Math.min(12, safe, desired));
    const note =
      safe < Math.min(desired, 12)
        ? '真峰保护'
        : desired > 12
          ? '已达增益上限'
          : desired < -60
            ? '已达增益下限'
            : '';
    return { clip, measurement, gain, note };
  });
}

export function matchedTimeline(initial: LoudnessSelection, current: LoudnessSelection, rows: Match[]) {
  const { app, clips } = current;
  const timeline = app.timeline;
  if (!timeline || selectionProblem(initial, current) || rows.length !== clips.length) return;
  const gains = new Map<string, number>();
  for (const [index, { clip, gain, measurement }] of rows.entries()) {
    if (clip !== clips[index] || measurement?.id !== clip.id) return;
    if (gain === undefined || gain === clip.volume_db) continue;
    if (skipReason(app, clip) || !Number.isFinite(gain) || gain < -60 || gain > 12) return;
    gains.set(clip.id, gain);
  }
  if (!gains.size) return;
  return {
    ...timeline,
    clips: timeline.clips.map((clip) => {
      const volume = gains.get(clip.id);
      return volume === undefined ? clip : { ...clip, volume_db: volume };
    }),
  };
}
