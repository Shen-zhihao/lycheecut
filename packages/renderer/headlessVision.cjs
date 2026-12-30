// 无界面视觉任务只读已安装模型。传入的素材路径与片段标识均由原生工程会话解析。
'use strict';
const { shared } = require('./headlessCore.cjs');
const { verifyAssets } = require('./job.cjs');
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
  await verifyAssets(source.assets);
  const session = await openVision(root, 'vision-scenes', signal);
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
    await session.close();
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
  const tracks = [];
  let session;
  try {
    for (const clip of clips) {
      if (args.focusPoints !== undefined) {
        if (!target) throw Error('invalid_input');
        tracks.push({ clipId: clip.id, track: manualFraming(clip, fps, args.focusPoints) });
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
          pace: args.pace ?? 'normal',
          start: clip.in,
          frames: clip.sourceDuration ?? clip.duration,
          ...(mask ? { mask } : {}),
        },
        { signal, session }
      );
      tracks.push({ clipId: clip.id, track: result.track });
    }
    return {
      timeline: applyFraming(timeline, args.ratio, tracks),
      editing,
      subtitles,
      changes: tracks.length,
      cuts: [],
    };
  } finally {
    await session?.close();
  }
}
module.exports = { analyzeScenes, visualCandidate };
