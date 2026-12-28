// 校验原生试剪回执，按用户正在查看的工程重建候选。原生回执不携带工程或素材。
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { transcriptSource } from '@/domain/multitrack';
import type { TimelinePlan } from '@/pages/smartEdit/lib/editProposal';
import { createTimeMap, hasAutomation } from '../../../../../../packages/renderer/runtime/automation.js';
import { pauseBounds, pauseCut, projectPause, type PauseScope, type VoiceEdge } from '../../../../../../packages/renderer/runtime/pauseCut.js';

export type PauseTrial = {
  plan?: TimelinePlan;
  message: string;
  start: number;
};

type PauseTrialRequest = ReturnType<typeof pauseJob>;
type PauseTrialContext = Pick<EditorController, 'timeline' | 'assets' | 'subtitles'>;

export function pauseJob(app: EditorController, index: number, keepFrames = 12) {
  const job = app.compose();
  if (!('kind' in job) || job.kind !== 'timeline' || !app.timeline || app.captionProblem ||
    app.timeline.transcriptSource !== transcriptSource(app.timeline, app.assets)) {
    throw Error('请先核对当前主轨和字幕时间。');
  }
  const { timeline, editing } = job;
  const track = timeline.tracks.find(row => row.kind === 'video');
  const clips = [...timeline.clips].sort((first, second) => first.start - second.start);
  const sourceFrames = Math.max(...clips.map(clip => clip.start + clip.duration));
  if (!track || track.hidden || track.muted || sourceFrames > 900 || clips.length > 99 ||
    hasAutomation(editing.automation) || clips.some((clip, position) =>
      clip.track !== track.id || clip.start !== (position ? clips[position - 1].start + clips[position - 1].duration : 0) ||
      clip.fade_in || clip.fade_out || clip.volume_db || app.assets[clip.asset].kind !== 'video' || !app.assets[clip.asset].has_audio)) {
    throw Error('试剪仅支持 30 秒内的连续原声视频，请移除配乐、变速和转场后再试。');
  }
  const left = editing.captions[index], right = editing.captions[index + 1];
  if (!left || !right || editing.captions.some((item, position) => position > 0 && editing.captions[position - 1].end > item.start)) {
    throw Error('请先校对相邻字幕，消除重叠。');
  }
  const scope: PauseScope = { fps: 30, start: Math.round(left.end * 30), end: Math.round(right.start * 30), keepFrames };
  if (scope.start < 1 || scope.end >= sourceFrames) throw Error('请在停顿两侧保留可试听的原声。');
  const bounds = pauseBounds(editing.captions, scope);
  const assets = Object.fromEntries(Object.entries(job.assets).map(([slot, asset]) => [
    slot, { ...asset, duration: app.assets[slot].duration, has_audio: app.assets[slot].has_audio },
  ]));
  return {
    bounds, sourceFrames,
    job: {
      schema_version: 1, kind: 'pause-trial' as const, workspaceId: app.editorProject.workspaceId,
      timeline, editing, assets, scope, trialKey: crypto.randomUUID()
    },
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function edge(value: unknown): value is VoiceEdge {
  return value === 'clear' || value === 'clipped' || value === 'unknown';
}

export function readPauseTrial(app: PauseTrialContext, request: PauseTrialRequest, result: unknown): PauseTrial {
  const { job, bounds, sourceFrames } = request;
  const invalid = Error('试剪结果与当前片段不符，已保留原片。');
  if (!app.timeline || !record(result) || result.trialKey !== job.trialKey || !Array.isArray(result.attempts) ||
    !result.attempts.length || result.attempts.length > 2) throw invalid;
  let previous: { tail: VoiceEdge; head: VoiceEdge; ref: string } | undefined;
  for (const [index, row] of result.attempts.entries()) {
    const cut = pauseCut(bounds, job.scope.keepFrames, sourceFrames, previous);
    const frames = sourceFrames - (cut.end - cut.start);
    if (!record(row) || !record(row.cut) || row.cut.start !== cut.start || row.cut.end !== cut.end ||
      cut.start >= cut.end || row.cut.sourceFrames !== sourceFrames || row.cut.music !== false ||
      row.music !== 'absent' || row.frames !== frames || typeof row.audioSamples !== 'number' ||
      !Number.isSafeInteger(row.audioSamples) || Math.abs(frames * 1600 - row.audioSamples) > 1920 ||
      typeof row.candidateRef !== 'string' || !row.candidateRef || row.candidateRef === previous?.ref ||
      !edge(row.tail) || !edge(row.head)) throw invalid;
    const start = cut.start;
    if (row.captions !== 'clear' || row.tail === 'unknown' || row.head === 'unknown') {
      return { start, message: '字幕或原声证据不足，已保留原片。' };
    }
    if (row.tail === 'clipped' || row.head === 'clipped') {
      previous = { head: row.head, tail: row.tail, ref: row.candidateRef };
      continue;
    }
    if (result.status !== 'ready' || index !== result.attempts.length - 1) throw invalid;
    const projected = projectPause(job.timeline.clips, job.editing.captions, cut);
    const timeline = { ...app.timeline, clips: projected.clips };
    timeline.transcriptSource = transcriptSource(timeline, app.assets);
    const editing = { ...job.editing, captions: projected.captions };
    const sourceDuration = frames / 30;
    const plan = { timeline, editing, subtitles: app.subtitles, sourceDuration, timeMap: createTimeMap(editing.automation, sourceDuration) };
    const prefix = previous ? '已收窄切点保护原声。' : '';
    return {
      plan, start,
      message: prefix + '缩短 ' + ((cut.end - cut.start) / 30).toFixed(2) + ' 秒，应用前请试听。'
    };
  }
  return {
    start: job.scope.start,
    message: '可能截断尾音或下句起音，已保留原片。'
  };
}
