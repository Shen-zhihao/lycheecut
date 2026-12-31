// 桌面和无界面编辑共用的包装与混音建议，只修改副本中的图文、样式、画面效果和混音参数。
import { StoryEditError } from './storyError.ts';
import { sampleFraming } from '../../renderer/runtime/autoReframe.js';
import { captionDisplayEnd, captionLayout } from '../../renderer/runtime/caption-layer.js';
import {
  normalizeCaptions,
  type Caption,
  type CaptionDisplayStyle,
  type Editing,
} from '../../renderer/runtime/editing.js';
import { processors } from '../../renderer/runtime/mixerBounds.js';
import { isMulticamMasterId } from '../../renderer/runtime/timelineBounds.js';
import { clipFitsSource, clipTimeProjection, subtitleReview, type MultitrackTimeline } from './multitrack.ts';
import {
  resolveGraphic,
  timelineFrames,
  validateGraphics,
  type MixChannel,
  type Timeline,
  type TimelineClip,
  type TimelineGraphic,
  type TimelineTrack,
} from './timeline.ts';
import type { EditorAsset } from './types.ts';

export type FinishOptions = {
  style?: 'clean' | 'cinema' | 'lively';
  title?: string;
  autoTitle?: boolean;
  look?: 'neutral' | 'cinema' | 'warm' | 'cool' | 'mono';
  audio?: 'speech' | 'balanced';
};

// id 对应候选时间线片段。综合响度单位为 LUFS，真峰值单位为 dBTP，双空值表示选段静音。
export type StoryLevel = { id: string; integrated: number | null; truePeak: number | null };

type Change = { kind: string; frame: number; label: string };
type Assets = Readonly<Record<string, EditorAsset>>;
type Style = NonNullable<FinishOptions['style']>;
type Span = Pick<TimelineClip, 'start' | 'duration'>;
type Band = { top: number; bottom: number };
const styles = {
  clean: { font: 0.047, title: 6, accent: '#FFFFFF', back: '#182330', fade: 0.08, zoom: 3 },
  cinema: { font: 0.041, title: 6.5, accent: '#FFE7BB', back: '#201F24', fade: 0.17, zoom: 5 },
  lively: { font: 0.056, title: 7.5, accent: '#FFE04B', back: '#19213C', fade: 0.09, zoom: 7 },
};

function available(clip: TimelineClip, timeline: Timeline, assets: Assets) {
  const asset = Object.hasOwn(assets, clip.asset) && assets[clip.asset];
  return asset && !asset.missing && !clip.disabled && clipFitsSource(clip, asset, timeline.fps)
    ? asset
    : undefined;
}

function overlapFrames(left: Span, right: Span) {
  return Math.max(
    0,
    Math.min(left.start + left.duration, right.start + right.duration) - Math.max(left.start, right.start)
  );
}

// 只取原文中的完整短句。不按字数砍掉否定、数值或单位，也不用素材名代替台词。
function openingLine(captions: Caption[]) {
  for (const caption of captions.slice(0, 8)) {
    for (const part of caption.text.split(/[。；;\r\n]+|(?<=[！？!?])/u)) {
      const text = part.trim();
      if (Array.from(text).length > 26 || !/[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(text)) continue;
      if (
        /^(?:嗯|哦|啊|呃|哈|好|那个|这个|大家好|你好|欢迎大家|谢谢大家|背景音乐|音乐|掌声|笑声|music|hello|hi)+$/iu.test(
          text.replace(/[\p{P}\p{Z}]/gu, '')
        ) ||
        /[\p{Cc}\p{Cs}\p{Extended_Pictographic}]/u.test(text)
      )
        continue;
      return text;
    }
  }
}

// 取景点在原片上，裁切可能把焦点移向中央。中央始终留空，有轨迹时再避开该时段扫过的纵向范围。
function focusBand(clip: TimelineClip, span: Span): Band {
  const area = { top: 34, bottom: 66 };
  const reframe = clip.effects?.reframe;
  if (!reframe || clip.effects?.disabled) return area;
  const { sourceFrameAt } = clipTimeProjection(clip);
  const first = sourceFrameAt(Math.max(clip.start, span.start));
  const last = sourceFrameAt(Math.min(clip.start + clip.duration, span.start + span.duration) - 1);
  const positions = [
    sampleFraming(reframe, first),
    sampleFraming(reframe, last),
    ...reframe.points.filter(
      (point) => point.frame > Math.min(first, last) && point.frame < Math.max(first, last)
    ),
  ];
  for (const point of positions) {
    area.top = Math.min(area.top, point.y * 100 - 9);
    area.bottom = Math.max(area.bottom, point.y * 100 + 9);
  }
  return area;
}

function graphicBand(layer: TimelineGraphic): Band {
  const offsets = layer.motionPath?.map((point) => point.y) ?? [0];
  return {
    top: layer.y + Math.min(...offsets) - layer.height / 2 - (layer.exit === 'rise' ? 8 : 0),
    bottom: layer.y + Math.max(...offsets) + layer.height / 2 + (layer.entrance === 'rise' ? 8 : 0),
  };
}

function styledCaptions(
  editing: Editing,
  timeline: Timeline,
  style: Style,
  primary: Caption[],
  rows: Caption[][]
): CaptionDisplayStyle {
  const { width, height } = timeline;
  const portrait = height > width;
  const preset = styles[style];
  // 中文和拉丁文都交给与预览、烧录相同的排版器判断换行。长句和多语言轨适当缩小字号。
  const size = Math.round((Math.min(width, height) * preset.font) / Math.sqrt(rows.length));
  const dynamic =
    style === 'lively' &&
    primary.some((line, index) => {
      const end = captionDisplayEnd(primary, index);
      return (
        (line.word_timing?.words.filter((word) => word.start < end && /[\p{L}\p{N}]/u.test(word.text))
          .length ?? 0) > 1
      );
    });
  const next: CaptionDisplayStyle = {
    ...editing.caption_style,
    x: 50,
    y: portrait ? 77 : width === height ? 82 : 85,
    font_size: Math.max(18, Math.min(120, size)),
    color: style === 'cinema' ? '#FFF4DE' : '#FFFFFF',
    background: style === 'lively' && height >= 240,
    outline_color: '#101319',
    outline_width: Math.max(1, Math.min(6, Math.round(size / 17))),
    word_mode: dynamic ? 'highlight' : 'sentence',
    ...(dynamic && { highlight_color: preset.accent }),
  };
  if (
    next.font_size > 18 &&
    rows.some((lines) =>
      lines.some((line) => captionLayout(line.text, next, width, height).text.split('\n').length > 2)
    )
  )
    next.font_size = Math.max(18, Math.floor(next.font_size * 0.85));
  // 字幕样式全片共用，按实际有字幕的时段选边，避免在句间空档被无关图文挤走。
  const lines = rows.flat();
  const overlapsText = (span: Span) =>
    lines.some(
      (line) => line.start * timeline.fps < span.start + span.duration && line.end * timeline.fps > span.start
    );
  const graphics = timeline.graphics ?? [];
  const occupied = graphics
    .filter(overlapsText)
    .map((layer) => resolveGraphic(graphics, layer))
    .filter((layer) => !layer.disabled && layer.opacity > 0)
    .map(graphicBand);
  for (const clip of timeline.clips) {
    if (clip.disabled || !clip.effects?.reframe || !overlapsText(clip)) continue;
    if (timeline.tracks.some((track) => track.id === clip.track && track.kind === 'video' && !track.hidden))
      occupied.push(focusBand(clip, clip));
  }
  const band = captionBand(timeline, rows, next, 0, timelineFrames(timeline));
  if (band) {
    const clear = (area: Band) =>
      (area.bottom <= 34 || area.top >= 66) &&
      occupied.every((item) => area.bottom <= item.top || area.top >= item.bottom);
    if (!clear(band)) {
      for (const y of [portrait ? 87 : 90, portrait ? 18 : 16, 10]) {
        const candidate = captionBand(timeline, rows, { ...next, y }, 0, timelineFrames(timeline));
        if (candidate && clear(candidate)) {
          next.y = y;
          break;
        }
      }
    }
  }
  return next;
}

// 图文字号基于画布高度，drawtext 不会自动换行。先保留用户分行，再按全角宽度装入安全区。
function titleBox(text: string, timeline: Timeline, style: Style) {
  const { width, height } = timeline;
  const paragraphs = text.split('\n').map((line) => Array.from(line));
  const minimum = Math.max(1, Math.round(height / 100));
  const preferred = Math.max(
    minimum,
    Math.round(Math.min((height * styles[style].title) / 100, width * 0.092))
  );
  for (let pixels = preferred; pixels >= minimum; pixels--) {
    const columns = Math.floor((width * 0.8 - 4) / (pixels * 1.06));
    if (!columns) continue;
    const lines = paragraphs.flatMap((characters) => {
      const count = Math.max(1, Math.ceil(characters.length / columns));
      const length = Math.ceil(characters.length / count);
      return Array.from({ length: count }, (_, index) =>
        characters.slice(index * length, (index + 1) * length).join('')
      );
    });
    const boxHeight = Math.ceil(((pixels * 1.5 * lines.length + 4) * 100) / height);
    if (lines.length <= 4 && boxHeight <= 25 && Array.from(lines.join('\n')).length <= 200) {
      const longest = Math.max(...lines.map((line) => Array.from(line).length));
      return {
        text: lines.join('\n'),
        width: Math.min(86, Math.ceil(((longest * pixels * 1.06 + 4) * 100) / width) + 6),
        height: boxHeight,
        fontSize: Math.max(1, (pixels * 100) / height),
      };
    }
  }
}

// 只避让片头实际显示的字幕。多语言轨的行位由全片最长的字幕决定，句间留白仍占行。
function captionBand(
  timeline: Timeline,
  rows: Caption[][],
  style: CaptionDisplayStyle,
  start: number,
  end: number
) {
  const { width, height, fps } = timeline;
  const overlaps = (line: Caption) => line.start * fps < end && line.end * fps > start;
  if (!rows.some((lines) => lines.some(overlaps))) return;
  const margin = Math.max(style.outline_width, style.background ? 14 : 0);
  let top = height,
    bottom = 0;
  const radii = rows.map((lines) => {
    let radius = 0;
    for (const line of lines) {
      if (rows.length === 1 && !overlaps(line)) continue;
      const layout = captionLayout(line.text, style, width, height);
      const extent = Math.ceil(layout.text.split('\n').length * 0.7 * layout.size + margin);
      top = Math.min(top, layout.y - extent);
      bottom = Math.max(bottom, layout.y + extent);
      radius = Math.max(radius, extent);
    }
    return radius;
  });
  if (rows.length > 1) {
    const stack = radii.reduce((sum, radius) => sum + 2 * radius, 0);
    const edge = Math.ceil(height * 0.05);
    bottom = Math.max(edge + stack, Math.min(height - edge, Math.round((style.y * height) / 100) + radii[0]));
    top = bottom - stack;
  }
  return { top: (top * 100) / height, bottom: (bottom * 100) / height };
}

function addTitle(
  timeline: Timeline,
  first: TimelineClip,
  text: string,
  style: Style,
  explicit: boolean,
  rows: Caption[][],
  captionStyle: CaptionDisplayStyle,
  changes: Change[]
): Timeline {
  const graphics = timeline.graphics ?? [];
  const { fps } = timeline;
  const start = first.start;
  const duration = Math.min(
    first.duration,
    Math.round(fps * Math.min(3.8, 1.55 + Array.from(text).length * 0.11))
  );
  const active = graphics
    .filter((layer) => overlapFrames(layer, { start, duration }) > 0)
    .map((layer) => resolveGraphic(graphics, layer))
    .filter((layer) => !layer.disabled && layer.opacity > 0);
  if (
    active.some(
      (layer) =>
        layer.kind === 'text' && (!explicit || layer.text.replaceAll('\n', '') === text.replaceAll('\n', ''))
    )
  )
    return timeline;
  if (graphics.length >= 64) {
    if (explicit) throw new StoryEditError('图文轨已满 64 个元素，请先移除不需要的图文。');
    return timeline;
  }
  const box = titleBox(text, timeline, style);
  if (!box) {
    if (explicit) throw new StoryEditError('当前画幅放不下完整标题，请缩短文字或减少分行。');
    return timeline;
  }
  const motionFrames = Math.min(
    Math.round(fps * (style === 'cinema' ? 0.36 : 0.2)),
    Math.floor(duration / 4)
  );
  let rise = style === 'lively' && motionFrames >= 2;
  const band = captionBand(timeline, rows, captionStyle, start, start + duration);
  const occupied = [focusBand(first, { start, duration }), ...active.map(graphicBand)];
  if (band) occupied.push(band);
  const margin = box.height / 2 + 7;
  const preferred = timeline.height > timeline.width ? 15 : timeline.height === timeline.width ? 16 : 18;
  const centers = [Math.max(margin, preferred), margin, 66 + box.height / 2 + 2, 100 - margin];
  const fits = (center: number) => {
    const top = center - box.height / 2 - 2;
    const bottom = center + box.height / 2 + (rise ? 8 : 0) + 2;
    return top >= 5 && bottom <= 95 && occupied.every((area) => bottom <= area.top || top >= area.bottom);
  };
  let y = centers.find(fits);
  if (y === undefined && rise) {
    rise = false;
    y = centers.find(fits);
  }
  if (y === undefined) {
    if (explicit) throw new StoryEditError('片头安全区已被图文或字幕占用，请先调整位置。');
    return timeline;
  }
  let id = 'story_title';
  for (let index = 1; graphics.some((layer) => layer.id === id); index++) id = 'story_title_' + index;
  const title: TimelineGraphic = {
    id,
    kind: 'text',
    ...box,
    start,
    duration,
    x: 50,
    y,
    opacity: 100,
    align: 'center',
    color: styles[style].accent,
    background: styles[style].back,
    ...(motionFrames >= 2 && { entrance: rise ? 'rise' : 'fade', exit: 'fade', motionFrames }),
  };
  changes.push({
    kind: 'title',
    frame: start,
    label: explicit ? '添加指定片头标题' : '从已有台词提取片头标题',
  });
  return { ...timeline, graphics: validateGraphics([...graphics, title], fps) };
}

// 仅处理基础画面。未知效果也按人工设置保留，尤其不能在蒙版或跟踪坐标系上追加缩放。
const simpleEffects = new Set([
  'reframe',
  'fit',
  'motion',
  'scale',
  'look',
  'intensity',
  'audioIn',
  'audioOut',
  'audioCurve',
  'voice',
  'denoise',
  'bass',
  'mid',
  'treble',
  'duck',
  'disabled',
]);
const lookNames = { neutral: '原色', cinema: '电影', warm: '暖色', cool: '冷色', mono: '黑白' };
function finishPictures(
  timeline: Timeline,
  pictures: TimelineClip[],
  captions: Caption[],
  options: FinishOptions,
  changes: Change[]
): Timeline {
  const { style, look } = options;
  const { fps } = timeline;
  const main = timeline.tracks.find(
    (track) =>
      track.kind === 'video' &&
      !track.hidden &&
      timeline.clips.some((clip) => !clip.disabled && clip.track === track.id)
  );
  const lane = pictures.filter((clip) => clip.track === main?.id);
  const updated = new Map<string, TimelineClip>();
  const editable = new Set<TimelineClip>();
  for (const clip of pictures) {
    const effects = clip.effects;
    if (
      effects?.disabled ||
      effects?.look === 'custom' ||
      Object.keys(effects ?? {}).some((key) => !simpleEffects.has(key))
    )
      continue;
    const adjusted =
      look &&
      timeline.adjustments?.some(
        (layer) => !layer.disabled && !layer.effects.disabled && overlapFrames(layer, clip) > 0
      );
    if (
      look &&
      !adjusted &&
      ((effects?.look ?? 'neutral') !== look || (look !== 'neutral' && effects?.intensity === 0))
    ) {
      const intensity = look === 'neutral' ? 0 : look === 'mono' ? 100 : look === 'cinema' ? 72 : 55;
      updated.set(clip.id, { ...clip, effects: { ...effects, look, intensity } });
      changes.push({ kind: 'grade', frame: clip.start, label: '画面调为' + lookNames[look] });
    }
    // 预设调色不改变几何位置。已有构图、推拉或静态缩放时，只允许上面的独立调色。
    if (
      !style ||
      effects?.reframe ||
      effects?.fit ||
      effects?.motion ||
      effects?.scale !== undefined ||
      clip.track !== main?.id ||
      clip.fade_in ||
      clip.fade_out ||
      clip.compoundId ||
      clip.groupId ||
      (clip.sourceDuration ?? clip.duration) !== clip.duration
    )
      continue;
    editable.add(clip);
  }
  if (style) {
    const preset = styles[style];
    const linked = new Set<TimelineClip>();
    for (const [index, clip] of lane.entries()) {
      const previous = lane[index - 1];
      if (!previous) continue;
      const end = previous.start + previous.duration;
      if (
        end > clip.start ||
        (end === clip.start &&
          previous.asset === clip.asset &&
          previous.in + (previous.sourceDuration ?? previous.duration) === clip.in)
      ) {
        linked.add(previous);
        linked.add(clip);
      }
    }
    let lastFade = -Infinity;
    for (const [index, clip] of lane.entries()) {
      if (!editable.has(clip) || linked.has(clip)) continue;
      const current = updated.get(clip.id) ?? clip;
      const seconds = clip.duration / fps;
      if (seconds >= (style === 'clean' ? 3 : 1.5)) {
        const scale = 100 + Math.min(preset.zoom, Math.ceil(seconds * 3));
        const motion = index % 2 === 0 ? 'in' : 'out';
        updated.set(clip.id, { ...current, effects: { ...current.effects, motion, scale } });
        changes.push({
          kind: 'motion',
          frame: clip.start,
          label: motion === 'in' ? '缓慢推进画面' : '缓慢拉远画面',
        });
      }
      const previous = lane[index - 1];
      if (
        !previous ||
        !editable.has(previous) ||
        linked.has(previous) ||
        previous.start + previous.duration !== clip.start ||
        clip.start - lastFade < fps * 2
      )
        continue;
      const frames = Math.min(
        Math.round(preset.fade * fps),
        Math.floor(Math.min(previous.duration, clip.duration) / 6)
      );
      if (
        frames < 2 ||
        captions.some(
          (line) => line.start * fps < clip.start + frames && line.end * fps > clip.start - frames
        )
      )
        continue;
      // 相接片段只在各自片内淡变。显式固定原声包络，否则合成器会默认同步淡变声音。
      const left = updated.get(previous.id) ?? previous;
      const right = updated.get(clip.id) ?? clip;
      updated.set(left.id, {
        ...left,
        fade_out: frames,
        effects: { ...left.effects, audioOut: left.effects?.audioOut ?? 0 },
      });
      updated.set(right.id, {
        ...right,
        fade_in: frames,
        effects: { ...right.effects, audioIn: right.effects?.audioIn ?? 0 },
      });
      changes.push({
        kind: 'transition',
        frame: clip.start,
        label: '剪点两侧各淡变 ' + frames + ' 帧，保留原声',
      });
      lastFade = clip.start;
    }
  }
  return updated.size
    ? { ...timeline, clips: timeline.clips.map((clip) => updated.get(clip.id) ?? clip) }
    : timeline;
}

function manualMix(channel: MixChannel, includeLimiter = true) {
  return Boolean(
    channel.bypass ||
    channel.mixAutomation?.length ||
    channel.processorOrder?.length ||
    channel.disabledProcessors?.length ||
    (includeLimiter && channel.limiterDb !== undefined) ||
    processors.some((key) => channel[key] !== undefined)
  );
}

type AudioLane = {
  track: TimelineTrack;
  sounds: TimelineClip[];
  role: 'voice' | 'background' | 'other' | 'unknown';
  protectedMix: boolean;
  level?: { integrated: number; truePeak: number };
};

// 测量和回写都按实际混音路由筛选。隐藏画面不静音，分离原声保留发声侧的 ID 和源区间。
function audioLanes(timeline: Timeline, assets: Assets, measured: boolean): AudioLane[] {
  const { master, tracks, clips } = timeline;
  if (master?.muted || master?.bypass || master?.gainDb === -60) return [];
  if (measured && master && manualMix(master, false)) return [];
  const primary = tracks.find((track) => track.kind === 'video')?.id;
  const solo = tracks.some((track) => track.solo);
  const voiceName =
    /录音|旁白|对白|人声|配音|解说|对话|台词|访谈|采访|口播|原声(?!音乐)|voice|vocal|speech|dialog|narrat|podcast|interview/iu;
  const musicName = /配乐|伴奏|背景音乐|音乐|(?:^|[^a-z])(?:bgm|music|soundtrack)(?![a-z])/iu;
  return tracks.flatMap<AudioLane>((track) => {
    const bus = master?.buses?.find((bus) => bus.id === track.busId);
    if (track.muted || (solo && !track.solo) || bus?.muted || track.gainDb === -60 || bus?.gainDb === -60)
      return [];
    const active = clips.filter(
      (clip) =>
        clip.track === track.id &&
        !clip.disabled &&
        !clip.audioMuted &&
        !clip.audioDetached &&
        clip.volume_db > -60
    );
    const sounds: TimelineClip[] = [];
    for (const clip of active) {
      const asset = available(clip, timeline, assets);
      // 同轨增益会影响整轨，不能只测量其中在线的一段就改动其余原声。
      if (!asset || (measured && !asset.path?.trim())) {
        if (measured) return [];
        continue;
      }
      if (asset.kind === 'image' || asset.has_audio === false) continue;
      if (asset.kind === 'video' && !asset.has_audio && !clip.detachedFrom && !clip.stem) {
        if (measured) return [];
        continue;
      }
      sounds.push(clip);
    }
    if (!sounds.length) return [];
    sounds.sort((left, right) => left.start - right.start);
    const roles = sounds.map((clip): AudioLane['role'] => {
      if (clip.stem) return clip.stem;
      const name = (track.name + ' ' + assets[clip.asset].name).normalize('NFKC');
      if (/音效|环境[声音]|拟音|sfx|foley|ambien[ct]|sound[ _-]?effect/iu.test(name)) return 'other';
      if (musicName.test(name)) return 'background';
      if (clip.effects?.voice || voiceName.test(name)) return 'voice';
      if (
        (clip.track === primary && assets[clip.asset].kind === 'video') ||
        (clip.detachedFrom &&
          (isMulticamMasterId(clip.detachedFrom) ||
            clips.some(
              (source) =>
                source.id === clip.detachedFrom &&
                source.track === primary &&
                source.audioDetached &&
                source.asset === clip.asset
            )))
      )
        return 'voice';
      return 'unknown';
    });
    const role = roles.every((role) => role === roles[0]) ? roles[0] : 'other';
    const protectedMix =
      !!track.locked ||
      manualMix(track) ||
      (bus && manualMix(bus)) ||
      track.duckUnder !== undefined ||
      track.duckDb !== undefined ||
      sounds.some(
        ({ effects }) =>
          effects?.keyframes ||
          effects?.disabled ||
          effects?.voice !== undefined ||
          effects?.denoise !== undefined ||
          effects?.duck !== undefined ||
          effects?.bass !== undefined ||
          effects?.mid !== undefined ||
          effects?.treble !== undefined
      );
    const preserveLevel =
      measured &&
      (role === 'other' ||
        role === 'unknown' ||
        track.gainDb !== undefined ||
        track.pan !== undefined ||
        (track.busId !== undefined && (!bus || bus.gainDb !== undefined || bus.pan !== undefined)) ||
        sounds.some(
          ({ volume_db, effects }) =>
            volume_db !== 0 || effects?.audioIn || effects?.audioOut || effects?.audioCurve
        ));
    return [{ track, sounds, role, protectedMix: protectedMix || preserveLevel }];
  });
}

// 交付原片段本身。调用方用工程帧率、in、sourceDuration ?? duration 和 stem 测量授权区间。
export function storyAudioClips(timeline: Timeline, assets: Assets): TimelineClip[] {
  return audioLanes(timeline, assets, true).flatMap((lane) => (lane.protectedMix ? [] : lane.sounds));
}

// 原声读数不含推子。按成片占用时长加权能量，只估算轨道响度，不当作整片复测值。
function measuredLanes(lanes: AudioLane[], levels: readonly StoryLevel[]): AudioLane[] {
  const readings = new Map<string, StoryLevel | undefined>();
  for (const level of levels) readings.set(level.id, readings.has(level.id) ? undefined : level);
  return lanes.flatMap((lane) => {
    if (lane.protectedMix) return [];
    const sounds: TimelineClip[] = [];
    let energy = 0;
    let frames = 0;
    let peak = -Infinity;
    for (const clip of lane.sounds) {
      const reading = readings.get(clip.id);
      if (!reading) return [];
      const { integrated, truePeak } = reading;
      // 只有双空值是确认静音。过短、读数不全或重复时，保留整轨原值，防止未知峰值被提升。
      if (integrated === null && truePeak === null) continue;
      if (
        integrated === null ||
        truePeak === null ||
        !Number.isFinite(integrated) ||
        !Number.isFinite(truePeak)
      )
        return [];
      energy += clip.duration * 10 ** (integrated / 10);
      frames += clip.duration;
      peak = Math.max(peak, truePeak);
      sounds.push(clip);
    }
    if (!frames || !Number.isFinite(energy) || energy <= 0) return [];
    return [{ ...lane, sounds, level: { integrated: 10 * Math.log10(energy / frames), truePeak: peak } }];
  });
}

const limiterDb = -2;

function finishAudio(
  timeline: Timeline,
  assets: Assets,
  mode: NonNullable<FinishOptions['audio']>,
  { captions, automation }: Pick<Editing, 'captions' | 'automation'>,
  changes: Change[],
  levels?: readonly StoryLevel[]
): Timeline {
  const { master, tracks, fps } = timeline;
  const speech = mode === 'speech';
  const candidates = audioLanes(timeline, assets, levels !== undefined);
  // 画面原声及其分离声会套用工程音量曲线，素材读数不含这些人工调整。
  if (levels !== undefined && automation.points.some((point) => point.gain !== 1)) {
    for (const lane of candidates) {
      if (lane.track.kind === 'video' || lane.sounds.some((clip) => clip.detachedFrom))
        lane.protectedMix = true;
    }
  }
  const lanes = levels === undefined ? candidates : measuredLanes(candidates, levels);
  // 仅保留旧五参调用的单路录音预设。实测不从响度或独奏状态推断内容。
  if (
    levels === undefined &&
    speech &&
    lanes.length === 1 &&
    lanes[0].role === 'unknown' &&
    lanes[0].track.kind === 'audio'
  )
    lanes[0].role = 'voice';
  const voices = lanes.filter((lane) => lane.role === 'voice');
  const updated = new Map<string, TimelineTrack>();
  // 静态母带衰减是用户偏好，不反向补偿。正增益则必须预先扣除，真峰上限向下取整。
  const ceiling = Math.min(limiterDb, master?.limiterDb ?? limiterDb) - Math.max(0, master?.gainDb ?? 0);
  const gainFor = (
    level: NonNullable<AudioLane['level']>,
    target: number,
    headroom: number,
    maxGain: number
  ) => {
    const safe = Math.floor((ceiling - headroom - level.truePeak) * 100 + 1e-8) / 100;
    const desired = target - headroom - level.integrated;
    return Math.max(
      -12,
      Math.min(maxGain, safe, Math.abs(desired) < 0.25 ? 0 : Math.round(desired * 100) / 100)
    );
  };
  // 轨道闪避只有一个检测源。按真实重叠时长优先选择覆盖台词最多的人声轨，不能让无关轨触发。
  const music = lanes.filter((lane) => lane.role === 'background');
  for (const { track, sounds, role, protectedMix, level } of [...voices, ...music]) {
    if (protectedMix) continue;
    const frame = sounds[0].start;
    const manualLevel = sounds.some((clip) => clip.volume_db !== 0);
    const measured = level
      ? '估算 ' + level.integrated.toFixed(1) + ' LUFS，最高真峰 ' + level.truePeak + ' dBTP，'
      : '';
    if (role === 'voice') {
      const concurrent = voices.some(
        (other) =>
          other.track !== track &&
          sounds.some((clip) => other.sounds.some((item) => overlapFrames(clip, item) >= fps / 4))
      );
      if (level) {
        const gainDb = gainFor(level, speech ? -16 : -18, concurrent ? 3 : 0, 6);
        if (!speech && !gainDb) continue;
        const next = { ...track, ...(gainDb !== 0 && { gainDb }) };
        let label = (concurrent ? '重叠对白' : '对白') + measured + '轨道增益 ' + gainDb + ' dB';
        if (speech) {
          // 处理器位于推子之前，按原声估计压缩起点，不把压缩当作额外的真峰余量。
          const thresholdDb = Math.max(-28, Math.min(-12, Math.round(level.integrated + 4)));
          next.noiseReduction = 18;
          next.compressor = { thresholdDb, ratio: 1.6 };
          label +=
            '，降噪 ' +
            next.noiseReduction +
            '%，压缩阈值 ' +
            thresholdDb +
            ' dB，压缩比 ' +
            next.compressor.ratio +
            ':1';
        }
        updated.set(track.id, next);
        changes.push({ kind: 'audio', frame, label });
        continue;
      }
      const gain = track.gainDb ?? (manualLevel ? 0 : concurrent ? -3 : speech ? 2 : 1);
      updated.set(track.id, {
        ...track,
        gainDb: gain,
        noiseReduction: speech ? 32 : 16,
        compressor: { thresholdDb: speech ? -18 : -14, ratio: speech ? 2.5 : 1.6 },
      });
      const reason = concurrent ? '多路对白重叠，降噪压缩并预留余量' : '对白降噪与压缩';
      changes.push({ kind: 'audio', frame, label: reason + '，轨道增益 ' + gain + ' dB' });
    } else if (role === 'background') {
      let trigger: AudioLane | undefined;
      let best = 0;
      for (const voice of voices) {
        let score = 0;
        for (const bed of sounds) {
          for (const dialogue of voice.sounds) {
            const frames = overlapFrames(bed, dialogue);
            if (!frames) continue;
            const start = Math.max(bed.start, dialogue.start);
            const spoken = captions.some(
              (line) => line.start * fps < start + frames && line.end * fps > start
            );
            score += frames * (spoken ? 2 : 1);
          }
        }
        if (score > best) {
          best = score;
          trigger = voice;
        }
      }
      if (level) {
        const gainDb = gainFor(level, trigger ? (speech ? -22 : -20) : -18, 0, 0);
        let duckDb = 0;
        if (trigger?.level) {
          const dialogue = trigger.level.integrated + (updated.get(trigger.track.id)?.gainDb ?? 0);
          const difference = level.integrated + gainDb - dialogue;
          duckDb = Math.max(0, Math.min(speech ? 12 : 7, Math.round(difference + (speech ? 14 : 9))));
        }
        if (!gainDb && !duckDb) continue;
        updated.set(track.id, {
          ...track,
          ...(gainDb !== 0 && { gainDb }),
          ...(trigger && duckDb > 0 && { duckUnder: trigger.track.id, duckDb }),
        });
        changes.push({
          kind: duckDb ? 'duck' : 'audio',
          frame,
          label:
            '配乐' +
            measured +
            '轨道增益 ' +
            gainDb +
            ' dB' +
            (duckDb ? '，对白时压低 ' + duckDb + ' dB' : ''),
        });
        continue;
      }
      if (!trigger) continue;
      const duckDb = speech ? 12 : 7;
      const gainDb = track.gainDb ?? (manualLevel ? 0 : speech ? -6 : -3);
      updated.set(track.id, { ...track, gainDb, duckUnder: trigger.track.id, duckDb });
      changes.push({
        kind: 'duck',
        frame,
        label: '配乐增益 ' + gainDb + ' dB，有人声时再压低 ' + duckDb + ' dB',
      });
    }
  }
  if (!updated.size) return timeline;
  // 限幅作用于整片，不能单独写入或改变锁轨、子序列和手调母带的输出。
  const limit =
    !tracks.some((track) => track.locked) &&
    !candidates.some((lane) => lane.protectedMix) &&
    !timeline.nested?.length &&
    master?.gainDb === undefined &&
    master?.pan === undefined &&
    !manualMix(master ?? {});
  if (limit)
    changes.push({
      kind: 'limiter',
      frame: 0,
      label: '主输出限幅设为 ' + limiterDb + ' dB，为编码预留峰值余量',
    });
  return {
    ...timeline,
    tracks: tracks.map((track) => updated.get(track.id) ?? track),
    ...(limit && { master: { ...master, limiterDb } }),
  };
}

// 只有省略 levels 的旧调用使用预设。传数组时无修改返回空 changes，交给选镜和重构层统一判断。
export function finishStory(
  timeline: Timeline,
  editing: Editing,
  subtitles: boolean,
  assets: Assets,
  options: FinishOptions,
  levels?: readonly StoryLevel[]
): { timeline: Timeline; editing: Editing; subtitles: boolean; changes: Change[] } {
  const changes: Change[] = [];
  const { style, look, audio } = options;
  const title = options.title?.trim();
  if (!style && !title && !look && !audio) return { timeline, editing, subtitles, changes };
  if (!timeline.clips.length) throw new StoryEditError('时间线没有可处理的素材片段，请先添加画面或声音。');
  if (
    title &&
    (Array.from(title).length > 200 ||
      title.split('\n').length > 4 ||
      /[\p{Cc}\p{Cs}]/u.test(title.replaceAll('\n', '')))
  )
    throw new StoryEditError('标题最多 200 个字符、4 行，不能包含控制字符。');
  const duration = timelineFrames(timeline) / timeline.fps;
  const primaryEnabled = editing.caption_primary_enabled !== false;
  const source: MultitrackTimeline = timeline;
  const stale =
    primaryEnabled &&
    !!editing.captions.length &&
    (source.transcriptSource !== undefined
      ? !!subtitleReview(source, assets, editing.captions)
      : editing.captions.some((line) => line.end > duration));
  const primary = primaryEnabled ? normalizeCaptions(editing.captions) : [];
  // 在本次包装可能改变字幕显示之前判定来源，不能将隐藏或未核对的文字复制到独立图文轨。
  const reviewed = source.transcriptSource !== undefined && !stale;
  const autoTitle =
    style && !title && options.autoTitle !== false && subtitles && reviewed
      ? openingLine(primary)
      : undefined;
  const rows = [
    primary,
    ...(editing.caption_tracks ?? []).filter((track) => track.enabled).map((track) => track.captions),
  ].filter((lines) => lines.length > 0);
  const pictures = timeline.clips
    .filter((clip) => {
      const track = timeline.tracks.find((track) => track.id === clip.track);
      if (track?.kind !== 'video' || track.hidden || track.locked || clip.detachedFrom) return false;
      const asset = available(clip, timeline, assets);
      return asset?.kind === 'image' || asset?.kind === 'video';
    })
    .sort((left, right) => left.start - right.start);
  let next = timeline;
  if (
    style &&
    rows.length &&
    !stale &&
    rows.every((lines) => lines.every((line) => line.end <= duration + 1e-6))
  ) {
    const captionStyle = styledCaptions(editing, timeline, style, primary, rows);
    const current = editing.caption_style;
    const changed = Object.keys(captionStyle).some(
      (key) => captionStyle[key as keyof CaptionDisplayStyle] !== current[key as keyof CaptionDisplayStyle]
    );
    // 未保存核对记录的旧工程可以预设样式，但不能替用户确认主轨或打开待核对的字幕。
    const enable = subtitles || !primary.length || source.transcriptSource !== undefined;
    if (changed || enable !== subtitles) {
      editing = { ...editing, caption_style: captionStyle };
      subtitles = enable;
      changes.push({
        kind: 'caption_style',
        frame: Math.floor(Math.min(...rows.map((lines) => lines[0].start)) * timeline.fps),
        label: !enable
          ? '已设置字幕样式，请核对主轨后开启字幕'
          : captionStyle.word_mode === 'highlight'
            ? '字幕移入安全区，有词级时码的台词逐词高亮'
            : '字幕按画幅排入安全区，整句显示',
      });
    }
  }
  if (title || style) {
    const first = pictures[0];
    const text = title || autoTitle;
    if (title && !first) throw new StoryEditError('请先添加可用画面，或显示并解锁视频轨道再添加标题。');
    if (first && text) {
      next = addTitle(
        next,
        first,
        text,
        style ?? 'clean',
        !!title,
        subtitles ? rows : [],
        editing.caption_style,
        changes
      );
    }
  }
  if (style || look) next = finishPictures(next, pictures, rows.flat(), options, changes);
  if (audio)
    next = finishAudio(
      next,
      assets,
      audio,
      { automation: editing.automation, captions: reviewed ? primary : [] },
      changes,
      levels
    );
  if (!changes.length) {
    // 选镜、重构可能已经产生了修改。可选包装和实测混音无可用调整时交由上层合并判断。
    if (levels !== undefined || (style && !audio && !title)) return { timeline, editing, subtitles, changes };
    if (audio && !style && !look && !title)
      throw new StoryEditError(
        '没有可优化的声音，请检查音频、静音、独奏、锁定和已有混音设置。',
        'no_changes'
      );
    if (stale && style) throw new StoryEditError('主轨或时长已变化，请先核对字幕时间。', 'snapshot_stale');
    throw new StoryEditError(
      '没有可调整的画面或字幕，请检查轨道锁定、素材和已有的图文或效果。',
      'no_changes'
    );
  }
  return {
    timeline: next,
    editing,
    subtitles,
    changes: changes.sort((left, right) => left.frame - right.frame),
  };
}
