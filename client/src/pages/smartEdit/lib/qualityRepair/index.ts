// 将可安全处理的成片疑点转换为现有候选预览，应用前始终保留人工确认。
import { timelineFrames } from '@/domain/timeline';
import type { QualityIssue } from '@/domain/exportQuality';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { TimelinePlan } from '@/pages/smartEdit/lib/editProposal';
import { createTimeMap } from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import type { WholeResult } from '@/pages/smartEdit/lib/wholeEdit';

type RepairContext = Pick<
  EditorController,
  'timeline' | 'assets' | 'editing' | 'subtitles' | 'sourceDuration' | 'timeMap'
>;

const safePosition = 10;
const safeFontSize = 72;

function sourceFrame(app: Pick<EditorController, 'timeMap' | 'timeline'>, frame: number) {
  return Math.max(
    0,
    Math.round(app.timeMap.toSource(frame / (app.timeline?.fps ?? 30)) * (app.timeline?.fps ?? 30))
  );
}

function sourceFrames(timeline: NonNullable<EditorController['timeline']>) {
  return Math.max(1, timelineFrames(timeline));
}

function intersects(start: number, end: number, from: number, to: number) {
  return start < to && end > from;
}

function planResult(
  app: RepairContext,
  editing: EditorController['editing'],
  timeline: NonNullable<EditorController['timeline']>,
  label: string,
  frame: number
): WholeResult {
  const frames = sourceFrames(timeline);
  const sourceDuration = frames / timeline.fps;
  const plan: TimelinePlan = {
    timeline,
    editing,
    subtitles: app.subtitles,
    sourceDuration,
    timeMap: createTimeMap(editing.automation, sourceDuration),
  };
  return {
    id: crypto.randomUUID(),
    rows: [],
    visual: [],
    plan,
    frames,
    sourceFrames: Math.max(frames, Math.round(app.sourceDuration * timeline.fps)),
    music: 'unchecked',
    keepFrames: 0,
    expires: Date.now() + 900000,
    changes: [{ kind: 'quality', frame, label }],
    mode: 'quality',
  };
}

function validGain(value: number) {
  return Number.isFinite(value) && value >= -60 && value <= 12;
}

function repairPeak(app: RepairContext, issue: QualityIssue) {
  if (!app.timeline) return;
  const timeline = structuredClone(app.timeline);
  const current = timeline.master?.gainDb ?? 0;
  const gainDb = Math.max(-60, current - 3);
  timeline.master = { ...timeline.master, gainDb };
  return planResult(
    app,
    structuredClone(app.editing),
    timeline,
    `全片主混音增益${gainDb === -60 ? '降至 -60 dB' : '降低 3 dB'}，请试听峰值段落`,
    issue.startFrame
  );
}

function repairMusicMask(app: RepairContext, issue: QualityIssue) {
  if (!app.timeline) return;
  const from = sourceFrame(app, issue.startFrame);
  const to = sourceFrame(app, issue.endFrame);
  if (
    to <= from ||
    !app.editing.captions.some((line) =>
      intersects(line.start * (app.timeline?.fps ?? 30), line.end * (app.timeline?.fps ?? 30), from, to)
    )
  )
    return;

  const timeline = structuredClone(app.timeline);
  const main = timeline.tracks.find((track) => track.kind === 'video')?.id;
  const solo = timeline.tracks.some((track) => track.solo);
  const tracks = new Map(timeline.tracks.map((track) => [track.id, track]));
  const detached = new Map(
    timeline.clips
      .filter((clip) => clip.track === main && !clip.disabled && clip.audioDetached)
      .map((clip) => [clip.id, clip.asset])
  );

  // 质检只返回区间。先按检测器的峰值筛选，带音量关键帧的其他片段也可能触发同一告警。
  const audible = timeline.clips.flatMap((clip) => {
    const track = tracks.get(clip.track);
    const asset = app.assets[clip.asset];
    const effects = clip.effects?.disabled ? undefined : clip.effects;
    if (
      !track ||
      track.muted ||
      (solo && !track.solo) ||
      !asset ||
      asset.missing ||
      asset.kind === 'image' ||
      asset.has_audio === false ||
      clip.disabled ||
      clip.audioMuted ||
      clip.audioDetached ||
      clip.start > from ||
      clip.start + clip.duration < to
    )
      return [];
    const volume = effects?.keyframes?.volume;
    const peak = volume?.length ? Math.max(...volume.map((point) => point.value)) : clip.volume_db;
    const gain = peak + (track.gainDb ?? 0);
    return gain > -45 ? [{ clip, track, asset, effects, gain }] : [];
  });
  const voices = audible.filter(
    ({ clip, effects }) =>
      !effects?.keyframes?.volume?.length &&
      clip.stem !== 'background' &&
      (clip.track === main || (clip.detachedFrom && detached.get(clip.detachedFrom) === clip.asset))
  );
  if (!voices.length) return;

  // 与 qualityContext.checkMix 一致，排除淡入淡出，并在疑点起点计入主声曲线、轨道增益和闪避。
  const voiceGain = 20 * Math.log10(app.timeMap.at(from / timeline.fps).gain);
  const beds = audible.filter(({ clip, track, effects, gain }) => {
    if (
      track.kind !== 'audio' ||
      (clip.stem !== 'background' && (clip.detachedFrom || clip.stem === 'voice')) ||
      clip.start + (effects?.audioIn ?? clip.fade_in) > from ||
      clip.start + clip.duration - (effects?.audioOut ?? clip.fade_out) < to
    )
      return false;
    return voices.some((voice) => {
      const duck = track.duckUnder
        ? track.duckUnder === voice.track.id
          ? (track.duckDb ?? 0)
          : 0
        : (effects?.duck ?? 0);
      const voiceDb = voice.gain + voiceGain;
      const bedDb = gain - duck;
      return voiceDb > -45 && bedDb >= -12 && bedDb >= voiceDb - 6;
    });
  });
  if (beds.length !== 1) return;
  const { clip, track, asset, effects } = beds[0];
  if (track.locked || clip.splitLinked || effects?.voice || effects?.keyframes?.volume?.length) return;
  if (clip.detachedFrom && detached.get(clip.detachedFrom) !== clip.asset) return;

  // 录音也能触发检测。独立音频只认素材名中的配乐标记，普通音轨无需改名。
  const name = asset.name?.normalize('NFKC') ?? '';
  const nonMusic =
    /录音|旁白|对白|人声|配音|解说|对话|台词|访谈|音效|record|voice|vocal|speech|dialog|narrat|sfx/i;
  if (nonMusic.test(track.name.normalize('NFKC')) || nonMusic.test(name)) return;
  const musicName = /(?:^|[\s\p{P}])(?:配乐|伴奏|背景音乐|音乐|bgm|music)\d*(?=$|[\s\p{P}])/iu;
  if (clip.stem !== 'background' && (asset.kind !== 'audio' || !musicName.test(name.replace(/\.[^.]+$/, ''))))
    return;
  clip.volume_db -= 3;
  const part = clip.stem === 'background' ? '背景声' : '配乐';
  return planResult(
    app,
    structuredClone(app.editing),
    timeline,
    `整个${part}片段降低 3 dB，请试听对白和片段前后的衔接`,
    issue.startFrame
  );
}

function repairCaptionOverlap(app: RepairContext, issue: QualityIssue) {
  if (!app.timeline) return;
  const from = sourceFrame(app, issue.startFrame) / app.timeline.fps;
  const to = sourceFrame(app, issue.endFrame) / app.timeline.fps;
  if (to <= from) return;
  const editing = structuredClone(app.editing);
  const ordered = [...editing.captions].sort((left, right) => left.start - right.start);
  let changed = 0;
  for (let index = 0; index < ordered.length - 1; index += 1) {
    const current = ordered[index];
    const next = ordered[index + 1];
    if (current.end <= next.start || !intersects(next.start, Math.min(current.end, next.end), from, to))
      continue;
    if (next.start <= current.start || next.start <= 0) continue;
    if (current.word_timing?.words.some((word) => word.end > next.start)) continue;
    current.end = next.start;
    if (current.word_timing) current.word_timing.end = current.end;
    changed += 1;
  }
  if (!changed) return;
  return planResult(
    app,
    editing,
    structuredClone(app.timeline),
    '把重叠字幕的前一句收至下一句起点，预览阅读节奏',
    issue.startFrame
  );
}

function repairCaptionBounds(app: RepairContext, issue: QualityIssue) {
  if (!app.timeline) return;
  const editing = structuredClone(app.editing);
  const style = editing.caption_style;
  const nextStyle = {
    ...style,
    x: Math.min(90, Math.max(safePosition, style.x)),
    y: Math.min(90, Math.max(safePosition, style.y)),
    font_size: Math.min(safeFontSize, style.font_size),
  };
  if (nextStyle.x === style.x && nextStyle.y === style.y && nextStyle.font_size === style.font_size) return;
  editing.caption_style = nextStyle;
  return planResult(
    app,
    editing,
    structuredClone(app.timeline),
    '调整全局字幕样式，影响全片字幕的位置或字号，请检查边距和遮挡',
    issue.startFrame
  );
}

export function createQualityRepair(app: RepairContext, issue: QualityIssue): WholeResult | undefined {
  const { timeline } = app;
  if (
    !timeline ||
    !Number.isSafeInteger(issue.startFrame) ||
    !Number.isSafeInteger(issue.endFrame) ||
    issue.startFrame < 0 ||
    issue.endFrame <= issue.startFrame
  )
    return;
  if (issue.kind === 'audio_peak' || issue.kind === 'music_mask') {
    const { gainDb = 0, muted } = timeline.master ?? {};
    if (
      muted ||
      !validGain(gainDb) ||
      gainDb === -60 ||
      timeline.tracks.some(({ gainDb = 0 }) => !validGain(gainDb)) ||
      timeline.clips.some((clip) => !validGain(clip.volume_db))
    )
      return;
    return issue.kind === 'audio_peak' ? repairPeak(app, issue) : repairMusicMask(app, issue);
  }
  // 单轨回执没有语言轨 ID，多轨情况下避免将译文问题写入主字幕。
  if (
    app.editing.caption_primary_enabled === false ||
    app.editing.caption_tracks?.some((track) => track.enabled && track.captions.length)
  )
    return;
  if (issue.kind === 'caption_overlap') return repairCaptionOverlap(app, issue);
  if (issue.kind === 'caption_bounds') return repairCaptionBounds(app, issue);
  return;
}
