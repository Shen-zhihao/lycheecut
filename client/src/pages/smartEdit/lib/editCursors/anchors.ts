// 从当前可见的文稿行、片段、波形和滚动范围取光标落点，不移动播放头。
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { CursorSlot } from './index';

export type Point = { x: number; y: number };
export type Box = Point & { width: number; height: number };
export type Anchor = { grab: Point; drop: Point; region: Box };
export type Stage = { width: number; height: number; origin: Point; anchors: Anchor[] };

export function measureStage(
  root: HTMLElement,
  slots: CursorSlot[],
  timeMap: EditorController['timeMap'],
  demo: boolean,
  agent?: string
): Stage {
  const bounds = root.getBoundingClientRect();
  const { width, height } = bounds;
  const read = (node: Element | null): Box | undefined => {
    if (!node) return;
    const r = node.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    const scroll = node.closest('.editor-time-scroll,.transcript-lines,.canvas-shots');
    const limit = scroll?.getBoundingClientRect() ?? bounds;
    const gutter = scroll?.querySelector('.track-label')?.getBoundingClientRect().right ?? limit.left;
    const x = Math.max(r.left, bounds.left, gutter),
      y = Math.max(r.top, bounds.top, limit.top);
    const w = Math.min(r.right, limit.right, bounds.right) - x,
      h = Math.min(r.bottom, limit.bottom, bounds.bottom) - y;
    if (w < 1 || h < 1) return;
    return { x: x - bounds.left, y: y - bounds.top, width: w, height: h };
  };
  const box = (selector: string) => read(root.querySelector(selector));
  const center = (r: Box): Point => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  const launch = (agent && box('[data-cursor-origin="mcp"]')) || box('[data-cursor-origin="ai"]');
  const origin = launch ? center(launch) : { x: width * 0.72, y: 30 };
  const wanted = new Set(
    slots.flatMap(({ step }) => [step.clipId, step.captionId]).filter((id): id is string => !!id)
  );
  const clips = new Map<string, Box>();
  for (const node of root.querySelectorAll<HTMLElement>('[data-motion-clip]')) {
    if (!wanted.has(node.dataset.motionClip ?? '')) continue;
    const r = read(node);
    if (r) clips.set(node.dataset.motionLane + ':' + node.dataset.motionClip, r);
  }
  const lines = new Map<string, Box>();
  for (const node of root.querySelectorAll<HTMLElement>('[data-motion-line]')) {
    if (!wanted.has(node.dataset.motionLine ?? '') && (!demo || lines.size)) continue;
    const r = read(node);
    if (r) lines.set(node.dataset.motionLine ?? '', r);
  }
  const overview = box('.overview');
  const lane =
    root.querySelector('.editor-track-row[data-primary] .editor-track-lane') ??
    root.querySelector('.editor-track-lane');
  const full = read(lane);
  const axis = lane?.getBoundingClientRect();
  const audio = box('.overview-audio') ?? box('.editor-track-row.audio .editor-track-lane');
  const subtitles = box('.editor-track-row.captions .editor-track-lane');
  const controls = box('.stage-tools');
  const demoCaption = demo ? [...lines.values()][0] : undefined;
  const guide = box('.cursor-guide');
  const rail = box('.canvas-rail') ?? box('.workbench-library') ?? box('.studio-project');
  const palette = box('.camera-palette input[type=range]') ?? box('.workbench-properties input[type=range]');
  const anchors = slots.map(({ step, edge }, index): Anchor => {
    const caption = step.kind === 'caption' || step.kind === 'style' || step.kind === 'transcript';
    const laneBox = step.kind === 'volume' ? audio : caption ? subtitles : undefined;
    const fallback = laneBox ??
      overview ??
      full ??
      guide ?? { x: 22, y: height - 80, width: Math.max(40, width - 44), height: 54 };
    const time = (frame: number) =>
      demo ? frame / 360 : timeMap.toOutput(frame / 30) / Math.max(0.001, timeMap.duration);
    const xAt = (frame: number) => {
      const x =
        full && !overview && axis
          ? axis.left - bounds.left + axis.width * time(frame)
          : fallback.x + fallback.width * time(frame);
      return Math.max(fallback.x, Math.min(x, fallback.x + fallback.width));
    };
    const start = xAt(step.start);
    const span = Math.max(20, xAt(step.start + step.span) - start);
    const line = step.captionId ? lines.get(step.captionId) : demoCaption;
    const target = step.clipId && clips.get((step.kind === 'volume' ? 'audio:' : 'video:') + step.clipId);
    const subtitle = step.captionId ? clips.get('caption:' + step.captionId) : undefined;
    let region: Box = target ||
      (caption && line) ||
      (subtitle && subtitle.width > 3 && subtitle) || {
        x: Math.min(start, fallback.x + fallback.width - 20),
        y: fallback.y,
        width: Math.min(span, Math.max(20, fallback.x + fallback.width - start)),
        height: fallback.height,
      };
    if (step.kind === 'effects' && palette) region = palette;
    if (demo && !palette && index === 3 && controls) region = controls;
    const mid = center(region);
    const reach = Math.min(68, region.width * 0.35);
    if (step.kind === 'overlay' || step.kind === 'import') {
      const grab = rail
        ? { x: rail.x + rail.width * 0.5, y: rail.y + Math.min(88, rail.height * 0.5) }
        : origin;
      return { region, grab, drop: mid };
    }
    if (step.kind === 'volume') {
      const diff = (step.previousVolume ?? 0) - (step.volume ?? 0);
      const length = Math.max(10, Math.min(34, Math.abs(diff) * 2));
      return {
        region,
        grab: { x: mid.x, y: mid.y - Math.sign(diff) * length },
        drop: { x: mid.x, y: mid.y + Math.sign(diff) * 5 },
      };
    }
    if (step.kind === 'split')
      return {
        region,
        grab: { x: start, y: region.y - 16 },
        drop: { x: start, y: region.y + region.height },
      };
    if (step.kind === 'cut') {
      const delta = Math.max(22, Math.min(90, span));
      const left = edge === 'left';
      const y = mid.y + (left ? -5 : edge ? 5 : 0);
      const x = left
        ? Math.max(fallback.x, start - delta)
        : Math.min(fallback.x + fallback.width, start + delta);
      return { region, grab: { x, y: y + (Math.abs(x - start) < 6 ? -32 : 0) }, drop: { x: start, y } };
    }
    return { region, grab: { x: mid.x - reach, y: mid.y }, drop: { x: mid.x + reach, y: mid.y } };
  });
  return { width, height, origin, anchors };
}
