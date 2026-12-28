// 光标调度仅消费已核对的编辑结果。时间统一为主时间线源帧，渲染时再映射到实际像素。
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { Timeline } from '@/domain/timeline';

export type CursorKind =
  'cut' | 'caption' | 'volume' | 'overlay' | 'effects' | 'split' | 'style' | 'import' | 'transcript';
export type CursorStep = {
  kind: CursorKind;
  start: number;
  span: number;
  clipId?: string;
  captionId?: string;
  volume?: number;
  previousVolume?: number;
  count?: number;
};
export type CursorSettings = { enabled: boolean; speed: 0.5 | 1 | 2 };
export const cursorSettingsKey = 'lycheecut.edit-cursors.v1';
export type ChangeSet = Pick<EditorController, 'editing' | 'subtitles'> & { timeline: Timeline };
export type CursorHint = {
  cuts?: readonly { start: number; end: number; outputFrame: number }[];
  imported?: boolean;
  transcript?: boolean;
  transcriptIds?: readonly string[];
  agent?: string;
};
export type OnApplied = (result: ChangeSet, hint?: CursorHint) => void;

export function readCursorSettings(input: string | null): CursorSettings {
  const defaults: CursorSettings = { enabled: true, speed: 1 };
  if (!input) return defaults;
  let raw: unknown;
  try {
    raw = JSON.parse(input);
  } catch {
    return defaults;
  }
  if (!raw || typeof raw !== 'object') return defaults;
  const speed = 'speed' in raw ? raw.speed : undefined;
  return {
    enabled: !('enabled' in raw && raw.enabled === false),
    speed: speed === 0.5 || speed === 2 ? speed : 1,
  };
}

// 外部进程自报名称不受信任。绝不展示 PID、原始 caller、客户端路径或未经筛选的名称。
export function cursorAgent(host?: string) {
  const key = host
    ?.trim()
    .toLowerCase()
    .replace(/[ _-]+/g, '');
  switch (key) {
    case 'claude':
    case 'claudedesktop':
    case 'claudecode':
      return 'Claude';
    case 'chatgpt':
    case 'chatgptdesktop':
      return 'ChatGPT';
    case 'codex':
    case 'codexcli':
    case 'codexdesktop':
      return 'Codex';
    case 'cursor':
      return 'Cursor';
    case 'gemini':
    case 'geminicli':
      return 'Gemini';
    default:
      return 'MCP';
  }
}
export function cursorSteps(
  before: Pick<EditorController, 'timeline' | 'editing' | 'subtitles'>,
  after: ChangeSet,
  hint: CursorHint = {}
): CursorStep[] {
  const steps: CursorStep[] = [];
  const oldClips = new Map(before.timeline?.clips.map((c) => [c.id, c]));
  const oldCaptions = before.editing.captions;
  const captions = new Map(after.editing.captions.map((c) => [c.id, c]));
  const fps = after.timeline.fps;
  if (hint.imported) {
    for (const c of after.timeline.clips) {
      if (!oldClips.has(c.id)) steps.push({ kind: 'import', clipId: c.id, start: c.start, span: c.duration });
    }
    return steps;
  }
  const cut = hint.cuts?.length;
  if (cut) {
    for (const item of hint.cuts ?? [])
      if (item.end > item.start)
        steps.push({ kind: 'cut', start: item.outputFrame, span: item.end - item.start });
  } else if (hint.transcript) {
    const updated = hint.transcriptIds && new Set(hint.transcriptIds);
    const lines = updated
      ? after.editing.captions.filter((line) => updated.has(line.id))
      : after.editing.captions;
    const first = lines[0];
    if (first)
      steps.push({
        kind: 'transcript',
        start: Math.round(first.start * fps),
        span: Math.round((first.end - first.start) * fps),
        captionId: first.id,
        count: lines.length,
      });
  } else {
    let removed = 0,
      until = 0;
    for (const previous of oldCaptions) {
      const now = captions.get(previous.id);
      if (!now) {
        const first = Math.max(until, Math.round(previous.start * fps));
        const last = Math.round(previous.end * fps);
        if (last > first) {
          steps.push({ kind: 'cut', start: first - removed, span: last - first });
          removed += last - first;
          until = last;
        }
      } else if (previous.text !== now.text) {
        steps.push({
          kind: 'caption',
          start: Math.round(now.start * fps),
          span: Math.round((now.end - now.start) * fps),
          captionId: now.id,
        });
      }
    }
  }
  if (
    JSON.stringify(before.editing.caption_style) !== JSON.stringify(after.editing.caption_style) ||
    (before.subtitles !== after.subtitles &&
      !steps.some((step) => step.kind === 'caption' || step.kind === 'transcript'))
  ) {
    const first = after.editing.captions[0];
    steps.push({
      kind: 'style',
      start: Math.round((first?.start ?? 0) * fps),
      span: Math.round(((first?.end ?? 0) - (first?.start ?? 0)) * fps),
      captionId: first?.id,
    });
  }
  const trimmed = steps.some((step) => step.kind === 'cut');
  for (const clip of after.timeline.clips) {
    const old = oldClips.get(clip.id);
    const target = { clipId: clip.id, start: clip.start, span: clip.duration };
    if (!old) {
      const split = before.timeline?.clips.some(
        (source) =>
          source.track === clip.track &&
          source.asset === clip.asset &&
          clip.start > source.start &&
          clip.start < source.start + source.duration
      );
      if (!split && (!trimmed || clip.track.startsWith('overlay_')))
        steps.push({ ...target, kind: 'overlay' });
      else if (!trimmed) steps.push({ ...target, kind: 'split' });
      continue;
    }
    if (old.volume_db !== clip.volume_db)
      steps.push({ ...target, kind: 'volume', volume: clip.volume_db, previousVolume: old.volume_db });
    if (
      !trimmed &&
      old.effects !== clip.effects &&
      JSON.stringify(old.effects) !== JSON.stringify(clip.effects)
    )
      steps.push({ ...target, kind: 'effects' });
  }
  return steps.sort((a, b) => a.start - b.start);
}

export function exampleSteps(): CursorStep[] {
  return [
    { kind: 'cut', start: 54, span: 24 },
    { kind: 'caption', start: 112, span: 38 },
    { kind: 'volume', start: 182, span: 52, previousVolume: 0, volume: -6 },
    { kind: 'effects', start: 258, span: 62 },
  ];
}
export const labels: Record<CursorKind, string> = {
  cut: '剪掉区间',
  caption: '校对字幕',
  volume: '调节音量',
  overlay: '加入空镜',
  effects: '调整画面',
  split: '分割镜头',
  style: '字幕样式',
  import: '素材上轨',
  transcript: '更新文稿',
};
export type CursorSlot = {
  step: CursorStep;
  edge?: 'left' | 'right';
  actor: number;
  begin: number;
  grab: number;
  release: number;
  finish: number;
  park: boolean;
};
export function scheduleCursors(steps: readonly CursorStep[], external: boolean) {
  // 同一轨道的大批量操作分波演示，只画代表性切点，所有实际修改仍由工程一次提交。
  const max = external ? 8 : 64;
  const pair = !external && steps.length === 1 && steps[0].kind === 'cut';
  const visible = pair
    ? [steps[0], steps[0]]
    : steps.length <= max
      ? steps
      : Array.from({ length: max }, (_, i) => steps[Math.round((i * (steps.length - 1)) / (max - 1))]);
  const count = external ? Math.min(1, visible.length) : visible.length;
  const slots: CursorSlot[] = [];
  let last = 0;
  for (const [i, step] of visible.entries()) {
    const begin = external
      ? last
      : Math.round(
          (i * 95 + Math.sqrt(i) * 102) *
            (visible.length > 12 ? Math.min(1, 3600 / (visible.length * 110)) : 1)
        );
    const grab = begin + (external ? 300 : 465) + ((i * 71) % 133);
    const release = grab + (external ? 248 : 470) + ((i * 53) % 117);
    const finish = release + (external ? 80 : 660) + ((i * 37) % 120);
    slots.push({
      step,
      edge: pair ? (i === 0 ? 'left' : 'right') : undefined,
      actor: external ? 0 : i,
      begin,
      grab,
      release,
      finish,
      park: external && i === visible.length - 1,
    });
    last = finish;
  }
  const duration = slots.reduce((end, s) => Math.max(s.finish, end), 0);
  return { slots, count, duration };
}
export function sampleCursor(slot: CursorSlot, time: number) {
  const { begin, grab, release, finish, park } = slot;
  if (time < begin || time > finish) return;
  if (time < grab) return { stage: 'fly' as const, progress: (time - begin) / (grab - begin) };
  if (time < release) return { stage: 'drag' as const, progress: (time - grab) / (release - grab) };
  return {
    stage: park ? ('park' as const) : ('return' as const),
    progress: (time - release) / (finish - release),
  };
}
