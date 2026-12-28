// 旁白按工程源帧放入指定音轨，只使用从落点开始的连续空隙。
import type { Timeline, TimelineClip } from '@/domain/timeline';
import { appendImportedMedia, appendTrackAsset } from '@/lib/editorMedia';
import type { LocalAsset } from '@/native';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { isCurrentDraft } from '@/pages/smartEdit/lib/localMediaImport';
import { importLibraryMedia } from '@/pages/smartEdit/lib/mediaImport';
import { clipProblem, trackAudible } from '@/pages/smartEdit/lib/timelineInteraction';

export const audioExtensions = ['.wav', '.mp3', '.m4a', '.flac', '.ogg', '.aac'];

export function audioFileProblem(file: File) {
  if (!file.size) return '音频文件为空，请重新选择。';
  if (!audioExtensions.some((suffix) => file.name.toLowerCase().endsWith(suffix)))
    return '请选择 WAV、MP3、M4A、FLAC、OGG 或 AAC 音频。';
  return '';
}

export function voiceoverSpace(timeline: Timeline | undefined, trackId: string, frame: number) {
  const track = timeline?.tracks.find((item) => item.id === trackId);
  if (!timeline || track?.kind !== 'audio' || track.id.startsWith('overlay_'))
    return { frames: 0, problem: '请选择独立音频轨道。' };
  if (track.locked) return { frames: 0, problem: '轨道已锁定，请先解锁。' };
  if (track.hidden || !trackAudible(timeline, track))
    return { frames: 0, problem: '请先启用这条音轨，检查静音和独奏设置。' };
  if (timeline.clips.length >= 100) return { frames: 0, problem: '片段已达 100 个，请先减少片段。' };
  const end = 3600 * timeline.fps;
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= end)
    return { frames: 0, problem: '请选择 60 分钟以内的有效起点。' };

  let frames = Math.min(600 * timeline.fps, end - frame);
  for (const clip of timeline.clips) {
    if (clip.track !== trackId || clip.start + clip.duration <= frame) continue;
    if (clip.start <= frame) return { frames: 0, problem: '此处已有音频，请移到空隙或另选音轨。' };
    frames = Math.min(frames, clip.start - frame);
  }
  return { frames, problem: '' };
}

export function sameVoiceoverDraft(initial: EditorController, app: EditorController) {
  return (
    isCurrentDraft(initial.editorProject, app) &&
    initial.timelineBook.activeId === app.timelineBook.activeId &&
    initial.editorRevision === app.editorRevision
  );
}

export function voiceoverBusy(app: EditorController) {
  return (
    app.busy ||
    app.editorProject.saving ||
    app.analysisActivity.active ||
    app.storage.changing ||
    app.transcribing ||
    app.renderMode === 'export' ||
    Boolean(app.mcpActivity && app.mcpActivity !== 'connected')
  );
}

export async function addVoiceover(
  app: EditorController,
  current: () => EditorController | null,
  trackId: string,
  frame: number,
  file: File
) {
  function destination() {
    const latest = current();
    if (!latest?.timeline || !sameVoiceoverDraft(app, latest))
      throw Error('工程或时间线已变化，未加入旁白。');
    if (voiceoverBusy(latest)) throw Error('工程正在处理其他任务，请稍后再试。');
    const { timeline, assets } = latest;
    const { frames, problem } = voiceoverSpace(timeline, trackId, frame);
    if (problem) throw Error(problem);
    return { latest, timeline, assets, frames };
  }
  const before = destination();
  if (before.latest.localFilesBusy) throw Error('正在处理本地文件，请稍后再试。');
  const fileProblem = audioFileProblem(file);
  if (fileProblem) throw Error(fileProblem);
  const result = await before.latest
    .withLocalFiles(() => importLibraryMedia(file))
    .catch(() => {
      throw Error('未能导入旁白，请检查音频文件和工作磁盘空间后重试。');
    });
  const { latest, timeline, assets, frames } = destination();
  const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  if (
    !result ||
    result.kind !== 'audio' ||
    result.name !== file.name ||
    typeof result.path !== 'string' ||
    !result.path ||
    result.missing !== false ||
    typeof result.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(result.sha256) ||
    result.asset_id !== result.sha256 + extension ||
    result.has_audio !== true ||
    typeof result.duration !== 'number' ||
    !(result.duration > 0 && result.duration <= 600)
  )
    throw Error('无法确认音频内容或时长，请重新选择 10 分钟以内的音频。');
  const selected: LocalAsset = {
    kind: result.kind,
    name: result.name,
    path: result.path,
    asset_id: result.asset_id,
    sha256: result.sha256,
    has_audio: result.has_audio,
    duration: result.duration,
    missing: result.missing,
  };
  if (
    Object.values(assets).some(
      (asset) => asset.asset_id === selected.asset_id && (asset.missing || !asset.path)
    )
  )
    throw Error('工程中有同一份离线素材，请先重新关联。');
  const duration = sourceFrames(selected);
  if (!duration || duration > frames) throw Error('旁白超出可用空隙，请重录或选择更短的音频。');
  const imported = appendImportedMedia(timeline, assets, [selected], false);
  if (!imported.accepted) throw Error(imported.failures[0].message);
  const binding = appendTrackAsset(imported.assets, selected);
  const clip: TimelineClip = {
    id: crypto.randomUUID(),
    asset: binding.slot,
    track: trackId,
    start: frame,
    in: 0,
    duration,
    volume_db: 0,
    fade_in: 0,
    fade_out: 0,
  };
  const next = { ...timeline, clips: [...timeline.clips, clip] };
  const problem = clipProblem(next, clip, clip, selected);
  if (problem) throw Error(problem);
  latest.setAssets(binding.assets);
  latest.setTimeline(next);
}
