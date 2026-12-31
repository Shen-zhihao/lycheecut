// 无界面视觉任务只读已安装模型。传入的素材路径与片段标识均由原生工程会话解析。
'use strict';
const { shared } = require('./headlessCore.cjs');
const { measureClip } = require('./loudnessMatch.cjs');
const { openVision } = require('./visionInference.cjs');
const { analyzeVisual } = require('./visualAnalysis.cjs');
const {
  manualFraming,
  repairSubject,
  applyFraming,
  editablePicture,
  readSceneIndex,
  searchScenes,
  subjectEdit,
} = shared('visualEdits');

async function analyzeScenes(source, args, signal) {
  const root = process.env.LYCHEECUT_VISION_DIR;
  if (args.query !== undefined) {
    const { feature } = await analyzeVisual(
      undefined,
      { type: 'search', fps: 30, query: args.query },
      { signal, root }
    );
    return { scenes: searchScenes(source.index, feature) };
  }
  // 缓存全部命中时无需加载推理引擎。首次未命中后，整批素材共用同一个会话。
  let model;
  const session = {
    async describe(frames) {
      model ??= await openVision(root, 'vision-scenes', signal);
      return model.describe(frames);
    },
  };
  try {
    const scenes = [];
    for (const [assetId, asset] of Object.entries(source.assets)) {
      signal.throwIfAborted();
      const result = await analyzeVisual(
        asset,
        { type: 'scenes', fps: 30, ranges: asset.ranges },
        { signal, session }
      );
      const frames = asset.kind === 'image' ? 150 : Math.floor(asset.duration * 30 + 0.01);
      scenes.push(...readSceneIndex(result, assetId, frames, asset.ranges));
      if (scenes.length > 4096) throw Error('not_ready');
    }
    return { scenes };
  } finally {
    await model?.close();
  }
}
async function visualCandidate(source, action, args, editing, signal) {
  const { timeline, assets, subtitles } = source;
  const { fps } = timeline;
  const { clipId, detector = 'portrait' } = args;
  const target = timeline.clips.find((clip) => clip.id === clipId);
  if (clipId !== undefined && !target) throw Error('snapshot_stale');
  if (action === 'preview_subject') {
    if (
      !target ||
      !editablePicture(timeline, target) ||
      (target.sourceDuration ?? target.duration) !== target.duration ||
      target.effects?.speedRamp ||
      target.effects?.reverse ||
      target.effects?.freeze !== undefined ||
      (target.effects?.ramp && target.effects.ramp !== 'normal')
    )
      throw Error('not_ready');
    let output;
    if (detector === 'saved') {
      const mask = repairSubject(target, fps, args.strokes);
      const dimensions = args.effect.startsWith('track_')
        ? await analyzeVisual(assets[target.asset], { type: 'dimensions', fps }, { signal })
        : { width: mask.width, height: mask.height };
      output = { ...dimensions, mask, uncertainFrames: [] };
    } else
      output = await analyzeVisual(
        assets[target.asset],
        {
          type: 'subject',
          fps,
          start: target.in,
          frames: target.duration,
          detector,
          anchor: args.anchor ?? 0,
          ...(args.region ? { region: args.region } : {}),
        },
        { signal }
      );
    const next = subjectEdit(timeline, target, output, args);
    return { timeline: next, editing, subtitles, changes: 1, cuts: [] };
  }
  const clips = (target ? [target] : timeline.clips).filter((clip) => editablePicture(timeline, clip));
  if (!clips.length || clips.length > 100) throw Error('not_ready');
  if (args.focusPoints !== undefined && !target) throw Error('invalid_input');
  const tracks = await reframeClips(clips, assets, detector, args.pace, signal, args.focusPoints);
  return {
    timeline: applyFraming(timeline, args.ratio, tracks),
    editing,
    subtitles,
    changes: tracks.length,
    cuts: [],
  };
}

async function reframeClips(clips, assets, detector, pace = 'normal', signal, focusPoints) {
  const fps = 30;
  const tracks = [];
  let session;
  try {
    for (const clip of clips) {
      signal.throwIfAborted();
      if (focusPoints !== undefined) {
        tracks.push({ clipId: clip.id, track: manualFraming(clip, fps, focusPoints) });
        continue;
      }
      const mask = clip.effects?.subjectMask;
      if (!mask) session ??= await openVision(process.env.LYCHEECUT_VISION_DIR, 'vision-' + detector, signal);
      const result = await analyzeVisual(
        assets[clip.asset],
        {
          type: 'reframe',
          fps,
          detector,
          pace,
          start: clip.in,
          frames: clip.sourceDuration ?? clip.duration,
          ...(mask ? { mask } : {}),
        },
        { signal, session }
      );
      tracks.push({ clipId: clip.id, track: result.track, uncertain: result.uncertain });
    }
    return tracks;
  } finally {
    await session?.close();
  }
}
// 原生端只下发与快照索引对应的槽位。返回的证据恢复为调用方持有的临时编号。
async function storyCandidate(source, args, editing, signal) {
  const { planStory, readStoryOptions } = shared('storyEdit');
  const { assets, timeline, subtitles } = source;
  let options;
  try {
    options = readStoryOptions(args);
  } catch {
    throw Error('invalid_input');
  }
  const refs = new Map();
  if (options.mode !== 'finish' && (!Array.isArray(source.index) || !source.slots))
    throw Error('snapshot_stale');
  const index =
    options.mode === 'finish'
      ? []
      : source.index.map((row) => {
          const slot = Object.hasOwn(source.slots, row.assetId) && source.slots[row.assetId];
          if (
            typeof slot !== 'string' ||
            !Object.hasOwn(assets, slot) ||
            (refs.has(slot) && refs.get(slot) !== row.assetId)
          )
            throw Error('snapshot_stale');
          refs.set(slot, row.assetId);
          return { ...row, assetId: slot };
        });
  const analysis = {
    async measure(_timeline, clips) {
      const levels = [];
      for (const clip of clips) {
        signal.throwIfAborted();
        const input = {
          path: assets[clip.asset].path,
          in: clip.in,
          duration: clip.sourceDuration ?? clip.duration,
          stem: clip.stem,
        };
        const level = await measureClip(process.env.LIKEAI_FFMPEG || 'ffmpeg', input, signal, timeline.fps);
        levels.push({ id: clip.id, ...level });
      }
      return levels;
    },
    async embed(queries) {
      return (await analyzeVisual(undefined, { type: 'search', queries, fps: 30 }, { signal })).features;
    },
    reframe: (clips, detector, pace) => reframeClips(clips, assets, detector, pace, signal),
  };
  const { StoryEditError } = shared('storyError');
  let plan;
  try {
    plan = await planStory(
      { timeline, editing, assets, subtitles, speech: source.speech },
      options,
      index,
      analysis,
      signal
    );
  } catch (reason) {
    if (reason instanceof StoryEditError) throw Error(reason.code);
    throw reason;
  }
  const shots = plan.shots.map((shot) => ({ ...shot, assetId: refs.get(shot.assetId) }));
  return {
    timeline: plan.timeline,
    editing: plan.editing,
    subtitles: plan.subtitles,
    changes: plan.changes.length,
    cuts: [],
    shots,
  };
}
module.exports = { analyzeScenes, visualCandidate, storyCandidate };
