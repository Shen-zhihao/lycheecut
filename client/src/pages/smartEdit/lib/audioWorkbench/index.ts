// 只传当前工程已授权的素材标识和音频参数。原生层解析路径、管理临时文件和取消。
import {
  isTimelineFps,
  timelineLimits,
  type Timeline,
  type TimelineClip,
  type TimelineTrack,
} from '@/domain/timeline';
import { invoke, isDesktop } from '@/native';
import { resolveSequences } from '@/domain/timelineBook';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

export type ProgramLoudness = {
  integrated: number | null;
  truePeak: number | null;
  range: number | null;
  momentary: (number | null)[];
  shortTerm: (number | null)[];
};
export type MeterEnvelope = {
  rate: number;
  channels: { id: string | null; peaks: number[] }[];
  loudness?: ProgramLoudness;
};
export type ClipLoudness = { id: string; integrated: number | null; truePeak: number | null };
export type WaveformMatch = { offsetFrames: number; confidence: number; matchedFrames: number };

type Mode = 'meters' | 'loudness' | 'sync' | 'export';
const messages = new Map([
  ['invalid', '工程或时间范围已变化，请重新选择。'],
  ['offline', '请先重新关联所需的本地素材。'],
  ['silent', '没有可用声音，请检查片段、静音和独奏设置。'],
  ['mismatch', '未找到足够相似的声音，请选择包含相同录音的片段。'],
  ['ambiguous', '找到多处相似声音，无法确定唯一位置。请改用包含清晰对白的片段。'],
  ['short', '选段太短，请保留更长的共同录音。'],
  ['unsupported', '当前音频或时间变换不适用于此操作。'],
  ['busy', '另一项音频任务正在进行，请完成或取消后再试。'],
  ['cancelled', '本次音频操作已取消。'],
  ['failed', '本机音频处理未完成，请检查素材、可用空间和音频组件。'],
]);
const invalid = () => Error('音频分析结果不完整，请重新分析。');
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function audioFields(clip: TimelineClip) {
  const {
    id,
    track,
    asset,
    start,
    duration,
    in: sourceIn,
    volume_db,
    fade_in,
    fade_out,
    effects,
    audioMuted,
    audioDetached,
    detachedFrom,
    disabled,
    sourceDuration,
    keepPitch,
    stem,
    stemPair,
  } = clip;
  return {
    id,
    track,
    asset,
    start,
    duration,
    in: sourceIn,
    volume_db,
    fade_in,
    fade_out,
    audioMuted,
    audioDetached,
    detachedFrom,
    disabled,
    sourceDuration,
    keepPitch,
    stem,
    stemPair,
    effects: effects && {
      disabled: effects.disabled,
      reverse: effects.reverse,
      ramp: effects.ramp,
      speedRamp: effects.speedRamp,
      voice: effects.voice,
      denoise: effects.denoise,
      bass: effects.bass,
      mid: effects.mid,
      treble: effects.treble,
      duck: effects.duck,
      audioIn: effects.audioIn,
      audioOut: effects.audioOut,
      audioCurve: effects.audioCurve,
      keyframeOffset: effects.keyframeOffset,
      keyframes: effects.keyframes?.volume ? { volume: effects.keyframes.volume } : undefined,
    },
  };
}
function channelFields(track: TimelineTrack) {
  const {
    id,
    kind,
    hidden,
    muted,
    solo,
    gainDb,
    duckUnder,
    duckDb,
    pan,
    compressor,
    limiterDb,
    deEss,
    reverb,
    bypass,
  } = track;
  return {
    id,
    kind,
    busId: track.busId,
    equalizer: track.equalizer,
    noiseReduction: track.noiseReduction,
    dereverb: track.dereverb,
    processorOrder: track.processorOrder,
    disabledProcessors: track.disabledProcessors,
    mixAutomation: track.mixAutomation,
    hidden,
    muted,
    solo,
    gainDb,
    duckUnder,
    duckDb,
    pan,
    compressor,
    limiterDb,
    deEss,
    reverb,
    bypass,
  };
}
function soundTimeline(timeline: Timeline, selection = timeline.clips) {
  const { width, height, version, fps = 30, tracks, master, nested } = timeline;
  // 图文可能决定片尾。仅保留所占时长，避免把文案、图片路径带入混音请求。
  const end = Math.max(0, ...(timeline.graphics ?? []).map((item) => item.start + item.duration));
  return {
    version,
    fps,
    width,
    height,
    tracks: tracks.map(channelFields),
    master,
    clips: selection.map(audioFields),
    ...(nested?.length && { nested }),
    ...(end > 0 && {
      graphics: [
        {
          id: 'mixEnd',
          kind: 'shape',
          shape: 'rectangle',
          color: '#000000',
          x: 50,
          y: 50,
          width: 50,
          height: 50,
          opacity: 100,
          start: 0,
          duration: end,
          disabled: true,
        },
      ],
    }),
  };
}
function snapshot(app: EditorController, timeline: Timeline, clipIds: string[]) {
  const { fps = 30, tracks } = timeline;
  if (
    !isTimelineFps(fps) ||
    tracks.length > timelineLimits.tracks ||
    timeline.clips.length > timelineLimits.clips
  )
    throw Error(messages.get('invalid'));
  const selection = clipIds.length
    ? clipIds.map((id) => {
        const item = timeline.clips.find((clip) => clip.id === id);
        if (!item) throw Error(messages.get('invalid'));
        return item;
      })
    : timeline.clips;
  const all = new Set(selection.map((clip) => clip.asset));
  const sources =
    !clipIds.length && timeline.nested?.length
      ? resolveSequences(app.timelineBook, { timeline, editing: app.editing, subtitles: app.subtitles })
          .sources
      : undefined;
  const sequenceSources =
    sources &&
    Object.fromEntries(
      Object.entries(sources).map(([id, child]) => {
        for (const clip of child.timeline.clips) all.add(clip.asset);
        return [
          id,
          {
            timeline: soundTimeline(child.timeline),
            editing: { automation: child.editing.automation },
            subtitles: false,
          },
        ];
      })
    );
  const refs = Array.from(all).map((slot) => {
    const asset = app.assets[slot];
    if (!asset?.asset_id || asset.missing || !asset.path) throw Error(messages.get('offline'));
    return { slot, kind: asset.kind, id: asset.asset_id };
  });
  return {
    assets: Object.fromEntries(refs.map((item) => [item.slot, item.id])),
    timeline: {
      ...soundTimeline(
        clipIds.length ? { ...timeline, nested: undefined, graphics: undefined } : timeline,
        selection
      ),
      ...(sequenceSources && { sequenceSources }),
      mediaKinds: Object.fromEntries(refs.map((item) => [item.slot, item.kind])),
    },
  };
}
async function request(
  app: EditorController,
  mode: Mode,
  clipIds: string[],
  signal: AbortSignal,
  trackId: string | null = null
) {
  signal.throwIfAborted();
  if (!isDesktop) throw Error('请在桌面应用中使用本地音频处理。');
  const timeline = app.timeline;
  if (
    !app.timelineActive ||
    !timeline ||
    (!timeline.clips.length && !timeline.nested?.length) ||
    new Set(clipIds).size !== clipIds.length ||
    (trackId !== null &&
      !timeline.tracks.some((track) => track.id === trackId) &&
      !timeline.master?.buses?.some((bus) => bus.id === trackId)) ||
    (mode === 'loudness' && !clipIds.length)
  )
    throw Error(messages.get('invalid'));
  const id = crypto.randomUUID();
  const payload = {
    ...snapshot(app, timeline, clipIds),
    id,
    workspaceId: app.editorProject.workspaceId,
    mode,
    automation: app.editing.automation,
    clipIds,
    trackId,
  };
  const cancel = () => {
    void invoke('cancel_audio_workbench', { id }).catch(() =>
      app.setNotice('停止音频任务未获确认，请等待任务结束。')
    );
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const result = await invoke<unknown>('audio_workbench', { request: payload });
    signal.throwIfAborted();
    return result;
  } catch (error) {
    signal.throwIfAborted();
    const code = error instanceof Error ? error.message : String(error);
    throw Error(messages.get(code) ?? messages.get('failed'));
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export async function readMeters(app: EditorController, signal: AbortSignal): Promise<MeterEnvelope> {
  const fps = app.timeline?.fps ?? 30;
  const frames = Math.max(1, Math.round(app.timeMap.duration * fps));
  const result = await request(app, 'meters', [], signal);
  if (
    !record(result) ||
    typeof result.rate !== 'number' ||
    !Number.isInteger(result.rate) ||
    result.rate < 1 ||
    result.rate > 30 ||
    !Array.isArray(result.channels) ||
    !result.channels.length ||
    result.channels.length > timelineLimits.tracks + (app.timeline?.master?.buses?.length ?? 0) + 1
  )
    throw invalid();
  const rate = result.rate;
  const ids = new Set<string | null>();
  const channels: MeterEnvelope['channels'] = [];
  const expected = Math.ceil((frames * rate) / fps) * 2;
  for (const row of result.channels) {
    if (!record(row)) throw invalid();
    const { id, peaks } = row;
    if (
      (id !== null &&
        (typeof id !== 'string' ||
          (!app.timeline?.tracks.some((track) => track.id === id) &&
            !app.timeline?.master?.buses?.some((bus) => bus.id === id)))) ||
      ids.has(id) ||
      !Array.isArray(peaks) ||
      peaks.length !== expected ||
      !peaks.every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)
    )
      throw invalid();
    ids.add(id);
    channels.push({ id, peaks });
  }
  if (!ids.has(null)) throw invalid();
  if (result.loudness === undefined) return { rate, channels };
  if (!record(result.loudness)) throw invalid();
  const { integrated, truePeak, range, momentary, shortTerm } = result.loudness;
  const validReading = (value: unknown): value is number | null =>
    value === null || (typeof value === 'number' && Number.isFinite(value) && value >= -200 && value <= 120);
  if (
    !validReading(integrated) ||
    !validReading(truePeak) ||
    !validReading(range) ||
    (range !== null && range < 0) ||
    !Array.isArray(momentary) ||
    !Array.isArray(shortTerm) ||
    momentary.length !== shortTerm.length ||
    Math.abs(momentary.length - (frames * 10) / fps) > 1 ||
    !momentary.every(validReading) ||
    !shortTerm.every(validReading)
  )
    throw invalid();
  return { rate, channels, loudness: { integrated, truePeak, range, momentary, shortTerm } };
}
export async function exportWave(
  app: EditorController,
  trackId: string | null,
  signal: AbortSignal
): Promise<boolean> {
  const saved = await request(app, 'export', [], signal, trackId);
  if (typeof saved !== 'boolean') throw invalid();
  return saved;
}
export async function measureLoudness(
  app: EditorController,
  clipIds: string[],
  signal: AbortSignal
): Promise<ClipLoudness[]> {
  const result = await request(app, 'loudness', clipIds, signal);
  if (!Array.isArray(result) || clipIds.length !== result.length) throw invalid();
  return result.map((row, index) => {
    if (!record(row)) throw invalid();
    const { id, integrated, truePeak } = row;
    if (
      typeof id !== 'string' ||
      id !== clipIds[index] ||
      (integrated !== null && (typeof integrated !== 'number' || !Number.isFinite(integrated))) ||
      (truePeak !== null && (typeof truePeak !== 'number' || !Number.isFinite(truePeak)))
    )
      throw invalid();
    return { id, integrated, truePeak };
  });
}
export async function matchWaveforms(
  app: EditorController,
  referenceId: string,
  targetId: string,
  signal: AbortSignal
): Promise<WaveformMatch> {
  const maxFrames = timelineLimits.assetSeconds * (app.timeline?.fps ?? 30);
  const result = await request(app, 'sync', [referenceId, targetId], signal);
  if (!record(result)) throw invalid();
  const { offsetFrames, confidence, matchedFrames } = result;
  if (
    typeof offsetFrames !== 'number' ||
    !Number.isSafeInteger(offsetFrames) ||
    Math.abs(offsetFrames) > maxFrames ||
    typeof confidence !== 'number' ||
    !Number.isFinite(confidence) ||
    confidence < 0 ||
    confidence > 1 ||
    typeof matchedFrames !== 'number' ||
    !Number.isSafeInteger(matchedFrames) ||
    matchedFrames < 1 ||
    matchedFrames > maxFrames
  )
    throw invalid();
  return { offsetFrames, confidence, matchedFrames };
}
