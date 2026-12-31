// 在已经授权的镜头内选取半开源帧区间，按相关性、可用时长与画面差异分配时长。
import { StoryEditError } from './storyError.ts';
import type { Caption } from '../../renderer/runtime/editing.js';
import { decodeFeature, type IndexedScene } from './visualEdits.ts';
import type { StoryOptions, StorySource, StoryShot, StoryAnalysis } from './storyEdit.ts';
import type { TimelineClip } from './timeline.ts';
import { protectedText } from './speechSelection.ts';

export type PickedShot = StoryShot & { original?: TimelineClip };
type Scene = { row: IndexedScene; vector: Float32Array; order: number; similarity: number; used: boolean };
const unavailable = '没有匹配且能完整使用的镜头，请换个描述或选择更多素材。';
function cosine(left: Float32Array, right: Float32Array) {
  let score = 0;
  for (let i = 0; i < left.length; i++) score += left[i] * right[i];
  return score;
}
function claim(scenes: Scene[], selected: Scene) {
  selected.used = true;
  for (const scene of scenes) {
    if (scene.used) continue;
    scene.similarity = Math.max(scene.similarity, cosine(selected.vector, scene.vector));
    if (scene.similarity >= 0.975) scene.used = true;
  }
}
function centered(row: IndexedScene, length: number) {
  const duration = Math.min(length, row.endFrame - row.startFrame);
  const startFrame = Math.max(
    row.startFrame,
    Math.min(row.endFrame - duration, row.posterFrame - Math.floor(duration / 2))
  );
  return { assetId: row.assetId, startFrame, endFrame: startFrame + duration };
}
function phrases(captions: Caption[]) {
  const seen = new Set<string>();
  const lines = captions.flatMap((line) => {
    const text = Array.from(line.text.replace(/[\p{Cc}\p{Cs}]/gu, ' ').trim())
      .slice(0, 120)
      .join('');
    if (!text || seen.has(text) || line.end - line.start < 0.4) return [];
    seen.add(text);
    return [{ ...line, text }];
  });
  // 长文稿在全片分布选点，避免只处理开头。
  return lines.length <= 20
    ? lines
    : Array.from({ length: 20 }, (_, i) => lines[Math.round((i * (lines.length - 1)) / 19)]);
}
async function embeddings(texts: string[], analysis: StoryAnalysis, signal: AbortSignal) {
  if (!texts.length) return [];
  const result = await analysis.embed(texts);
  signal.throwIfAborted();
  if (!Array.isArray(result) || result.length !== texts.length)
    throw Error('镜头检索结果不完整，请重新分析。');
  return result.map(decodeFeature);
}
function sourceKey(source: StorySource, slot: string) {
  const asset = source.assets[slot];
  return asset?.asset_id || asset?.sha256 || slot;
}
// 复用上轨素材时沿用同一片段的遮挡和调整。多个副本交叠时不能猜测具体来源。
function overlayOwner(source: StorySource, cut: Pick<StoryShot, 'assetId' | 'startFrame' | 'endFrame'>) {
  const { timeline, assets } = source;
  const key = sourceKey(source, cut.assetId);
  const still = assets[cut.assetId].kind === 'image';
  const owners = timeline.clips.filter(
    (clip) =>
      sourceKey(source, clip.asset) === key &&
      timeline.tracks.some((t) => t.id === clip.track && t.kind === 'video')
  );
  if (!owners.length) return undefined;
  const matches = owners.filter(
    (clip) =>
      still || (clip.in < cut.endFrame && clip.in + (clip.sourceDuration ?? clip.duration) > cut.startFrame)
  );
  if (matches.length !== 1) return false;
  const clip = matches[0],
    fx = clip.effects;
  const start = still ? 0 : clip.in;
  if (
    clip.disabled ||
    clip.groupId ||
    clip.compoundId ||
    clip.splitLinked ||
    clip.stem ||
    fx?.reverse ||
    fx?.speedRamp ||
    fx?.freeze !== undefined ||
    (fx?.ramp && fx.ramp !== 'normal') ||
    (clip.sourceDuration ?? clip.duration) !== clip.duration ||
    start > cut.startFrame ||
    start + clip.duration < cut.endFrame ||
    timeline.tracks.some((t) => t.id === clip.track && (t.locked || t.hidden))
  )
    return false;
  return clip;
}
async function overlays(
  source: StorySource,
  options: StoryOptions,
  scenes: Scene[],
  analysis: StoryAnalysis,
  signal: AbortSignal
) {
  const { timeline, editing } = source;
  const { fps } = timeline;
  const step = (options.shotSeconds ?? 3) * fps;
  const videoTracks = timeline.tracks.filter((track) => track.kind === 'video' && !track.hidden);
  const visible = timeline.clips.filter(
    (clip) => !clip.disabled && videoTracks.some((track) => track.id === clip.track)
  );
  const main = visible.filter((clip) => clip.track === videoTracks[0]?.id).sort((a, b) => a.start - b.start);
  if (!main.length) throw new StoryEditError('请先放入主画面，再匹配空镜。');
  const { speech } = source;
  // 只在没有工程字幕和指定描述时借用同版实录，选镜不会将转写写回字幕轨。
  const useSpeech = !editing.captions.length && !options.query && speech;
  if (
    useSpeech &&
    ((speech.fps ?? 30) !== fps ||
      !Array.isArray(speech.unverified) ||
      speech.unverified.length ||
      !Array.isArray(speech.captions))
  )
    throw new StoryEditError('请先核对转写时间，或填写画面描述。');
  const cues = phrases(useSpeech ? speech.captions : editing.captions);
  if (!cues.length && !options.query) throw new StoryEditError('请先添加字幕、完成本地转写或填写画面描述。');
  const anchors = cues.length
    ? cues.map((line) => ({
        start: Math.max(0, Math.ceil(line.start * fps - 1e-6)),
        end: Math.floor(line.end * fps + 1e-6),
      }))
    : main
        .flatMap((clip) => {
          const length = Math.min(Math.max(1, Math.floor(clip.duration / 2)), step);
          const count = Math.max(1, Math.floor(clip.duration / (step * 2)));
          return Array.from({ length: Math.min(20, count) }, (_, i) => {
            const start =
              clip.start + Math.floor(((i + 0.5) * clip.duration) / Math.min(20, count) - length / 2);
            return { start, end: start + length };
          });
        })
        .slice(0, 20);
  const vectors = await embeddings(
    options.query ? [options.query] : cues.map((line) => line.text),
    analysis,
    signal
  );
  const shots: PickedShot[] = [];
  let previousEnd = 0;
  for (const [i, anchor] of anchors.entries()) {
    signal.throwIfAborted();
    const timelineFrame = anchor.start;
    const base = main.find(
      (clip) => clip.start <= timelineFrame && clip.start + clip.duration > timelineFrame
    );
    if (!base || timelineFrame < previousEnd) continue;
    const length = Math.min(step, anchor.end - timelineFrame, base.start + base.duration - timelineFrame);
    if (length < Math.ceil(fps * 0.4)) continue;
    const overlap = visible.filter(
      (clip) => clip.start < timelineFrame + length && clip.start + clip.duration > timelineFrame
    );
    if (overlap.some((clip) => clip.track !== base.track)) continue;
    let best: Scene | undefined,
      bestScore = -Infinity,
      original: TimelineClip | undefined;
    for (const scene of scenes) {
      if (scene.used || scene.row.endFrame - scene.row.startFrame < Math.ceil(fps * 0.4)) continue;
      const match = cosine(vectors[options.query ? 0 : i], scene.vector);
      if (match < 0.35) continue;
      const cut = centered(scene.row, length);
      if (
        overlap.some((clip) => {
          if (sourceKey(source, clip.asset) !== sourceKey(source, cut.assetId)) return false;
          if (
            source.assets[cut.assetId].kind === 'image' ||
            clip.effects?.reverse ||
            clip.effects?.speedRamp ||
            (clip.sourceDuration ?? clip.duration) !== clip.duration ||
            clip.effects?.freeze !== undefined ||
            clip.effects?.ramp
          )
            return true;
          const from = clip.in + timelineFrame - clip.start;
          return from < cut.endFrame && from + cut.endFrame - cut.startFrame > cut.startFrame;
        })
      )
        continue;
      const score = match - 0.04 * scene.similarity + (0.025 * (cut.endFrame - cut.startFrame)) / length;
      if (score > bestScore) {
        const owner = overlayOwner(source, cut);
        if (owner === false) continue;
        best = scene;
        bestScore = score;
        original = owner;
      }
    }
    if (!best) continue;
    const cut = centered(best.row, length);
    shots.push({ ...cut, timelineFrame, original, reason: options.query ? 'query' : 'caption' });
    previousEnd = timelineFrame + cut.endFrame - cut.startFrame;
    claim(scenes, best);
  }
  return shots;
}

// 以已有片段为边界裁取，原片段的入点、原声状态和蒙版仍然有效。
function windowFor(source: StorySource, row: IndexedScene, limit: number, lines: Caption[]) {
  const { timeline } = source;
  const fps = timeline.fps;
  const owners = timeline.clips.filter(
    (clip) => sourceKey(source, clip.asset) === sourceKey(source, row.assetId)
  );
  if (!owners.length) return { ...centered(row, limit), original: undefined, phrases: [] as string[] };
  const still = source.assets[row.assetId].kind === 'image';
  const matches = owners.filter(
    (clip) => still || (clip.in <= row.posterFrame && row.posterFrame < clip.in + clip.duration)
  );
  if (matches.length !== 1) return;
  const original = matches[0];
  const left = still ? 0 : Math.max(row.startFrame, original.in);
  const right = still
    ? Math.min(row.endFrame, original.duration)
    : Math.min(row.endFrame, original.in + original.duration);
  const shot = centered({ ...row, startFrame: left, endFrame: right }, limit);
  const delta = original.start - (still ? 0 : original.in);
  const relevant = lines.filter(
    (line) => line.start * fps < right + delta - 1e-6 && line.end * fps > left + delta + 1e-6
  );
  if (relevant.length) {
    // 先把切口吸附到完整台词边界。若模型的镜头过短，宁可舍弃这一镜。
    const positions = relevant.map((line) => ({
      start: Math.floor(line.start * fps + 1e-6) - delta,
      end: Math.ceil(line.end * fps - 1e-6) - delta,
    }));
    const spans: { start: number; end: number }[] = [];
    for (const span of positions) {
      const last = spans.at(-1);
      if (last && span.start < last.end) last.end = Math.max(span.end, last.end);
      else spans.push({ ...span });
    }
    const anchor = still ? Math.min(right - 1, row.posterFrame) : row.posterFrame;
    const enclosing = spans.find((span) => span.start <= anchor && anchor < span.end);
    if (
      enclosing &&
      (enclosing.start < left || enclosing.end > right || enclosing.end - enclosing.start > limit)
    )
      return;
    const minimum = enclosing ? Math.max(left, enclosing.end - limit) : Math.max(left, anchor + 1 - limit);
    const maximum = enclosing ? enclosing.start : anchor;
    // 只比较可用的静默区间与语句边界，选包含命中帧且最长、最居中的窗口。
    const starts = new Set([minimum, maximum, Math.min(maximum, Math.max(minimum, shot.startFrame))]);
    for (const span of spans)
      for (const boundary of [span.start, span.end, span.start - limit, span.end - limit])
        if (boundary >= minimum && boundary <= maximum) starts.add(boundary);
    let longest = 0,
      offset = Infinity;
    for (const start of starts) {
      if (spans.some((span) => span.start < start && start < span.end)) continue;
      let end = Math.min(right, start + limit);
      const crossing = spans.find((span) => span.start < end && end < span.end);
      if (crossing) end = crossing.start;
      if (end <= anchor) continue;
      const distance = Math.abs(start + end - 2 * anchor);
      if (end - start > longest || (end - start === longest && distance < offset)) {
        shot.startFrame = start;
        shot.endFrame = end;
        longest = end - start;
        offset = distance;
      }
    }
    if (!longest) return;
  }
  if (
    shot.endFrame <= shot.startFrame ||
    shot.startFrame < left ||
    shot.endFrame > right ||
    (!still && (row.posterFrame < shot.startFrame || row.posterFrame >= shot.endFrame))
  )
    return;
  if (
    owners.some(
      (other) => other !== original && other.in < shot.endFrame && other.in + other.duration > shot.startFrame
    )
  )
    return;
  const included =
    source.editing.caption_primary_enabled === false
      ? []
      : source.editing.captions.filter(
          (line) =>
            line.start * fps >= shot.startFrame + delta - 1e-6 &&
            line.end * fps <= shot.endFrame + delta + 1e-6
        );
  return {
    ...shot,
    original,
    phrases: included
      .map((line) => line.text.normalize('NFKC').trim())
      .filter((text) => text.length > 1)
      .map((text) => text.replace(/[\s\p{P}]/gu, '') + '|' + protectedText(text)),
  };
}

async function highlights(
  source: StorySource,
  options: StoryOptions,
  scenes: Scene[],
  analysis: StoryAnalysis,
  signal: AbortSignal
) {
  const { timeline, editing } = source;
  const fps = timeline.fps;
  const target = (options.targetSeconds ?? 30) * fps;
  const pace =
    (options.shotSeconds ?? (options.style === 'lively' ? 2 : options.style === 'cinema' ? 5 : 3)) * fps;
  const lines = [
    ...editing.captions,
    ...(editing.caption_tracks ?? []).flatMap((track) => track.captions),
  ].sort((a, b) => a.start - b.start);
  const [query] = await embeddings(options.query ? [options.query] : [], analysis, signal);
  const ranking = scenes
    .map((scene) => {
      const { row, vector } = scene;
      const match = query ? cosine(query, vector) : 0;
      const quality = Math.min(1, (row.endFrame - row.startFrame) / pace) * 0.04 + row.labels.length * 0.005;
      return { scene, score: match + quality, match };
    })
    .filter(({ match }) => !query || match >= 0.35);
  const chosen: { shot: PickedShot; order: number }[] = [];
  let elapsed = 0;
  const included = new Set<string>();
  while (elapsed < target && chosen.length < 100) {
    signal.throwIfAborted();
    const remaining = target - elapsed;
    const last = chosen.at(-1)?.shot;
    let best: (typeof ranking)[number] | undefined,
      highest = -Infinity;
    for (const entry of ranking) {
      const { scene, score } = entry;
      if (scene.used) continue;
      const value = score - scene.similarity * 0.065 - (scene.row.assetId === last?.assetId ? 0.025 : 0);
      if (value > highest) {
        highest = value;
        best = entry;
      }
    }
    if (!best) break;
    const { scene } = best;
    scene.used = true;
    const window = windowFor(source, scene.row, Math.min(remaining, pace), lines);
    if (
      !window ||
      window.endFrame - window.startFrame < Math.ceil(fps * 0.4) ||
      window.phrases.some((phrase) => included.has(phrase))
    )
      continue;
    for (const phrase of window.phrases) included.add(phrase);
    const { original, assetId, startFrame, endFrame } = window;
    chosen.push({
      shot: {
        assetId,
        startFrame,
        endFrame,
        timelineFrame: elapsed,
        reason: query ? 'query' : 'diversity',
        original,
      },
      order: scene.order,
    });
    claim(scenes, scene);
    elapsed += endFrame - startFrame;
  }
  if (options.order === 'source') chosen.sort((left, right) => left.order - right.order);
  let start = 0;
  return chosen.map(({ shot }) => {
    shot.timelineFrame = start;
    start += shot.endFrame - shot.startFrame;
    return shot;
  });
}
export async function selectStoryShots(
  source: StorySource,
  options: StoryOptions,
  index: IndexedScene[],
  analysis: StoryAnalysis,
  signal: AbortSignal
) {
  if (!index.length || index.length > 4096) throw new StoryEditError('请先分析需要的素材画面。');
  const ends = new Map<string, number>();
  const scenes = index.map((row, order) => {
    const asset = Object.hasOwn(source.assets, row.assetId) ? source.assets[row.assetId] : undefined;
    if (!asset || asset.missing || !['image', 'video'].includes(asset.kind))
      throw new StoryEditError('选镜素材已变化，请重新分析。', 'snapshot_stale');
    const frames =
      asset.kind === 'image'
        ? source.timeline.fps * 5
        : Math.floor((asset.duration ?? 0) * source.timeline.fps + 0.01);
    const key = sourceKey(source, row.assetId);
    if (
      ![row.startFrame, row.endFrame, row.posterFrame, frames].every(Number.isSafeInteger) ||
      row.startFrame < (ends.get(key) ?? 0) ||
      row.endFrame > frames ||
      row.posterFrame < row.startFrame ||
      row.posterFrame >= row.endFrame
    )
      throw new StoryEditError('镜头区间无效，请重新分析。', 'snapshot_stale');
    ends.set(key, row.endFrame);
    return { row, order, vector: decodeFeature(row.feature), used: false, similarity: 0 };
  });
  const shots =
    options.mode === 'broll'
      ? await overlays(source, options, scenes, analysis, signal)
      : await highlights(source, options, scenes, analysis, signal);
  if (!shots.length) throw new StoryEditError(unavailable, 'no_changes');
  return shots;
}
