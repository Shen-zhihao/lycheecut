// 在实际选区中求稳定的取景位置，原图只在本机媒体进程和原生检测器中流转。
import type { Delivery } from '@/domain/delivery';
import { runScopedMedia, type TimelineReviewJob } from '@/lib/scopedMedia';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

export type FramingSuggestion = {
  follow?: Delivery['follow'];
  offset: number;
  method: 'face' | 'detail' | 'uncertain';
  samples: number;
  confidence: number;
  clipped: boolean;
};
type Size = Pick<Delivery, 'width' | 'height'>;
type Point = { focus: number; weight: number; start: number; end: number };
const invalid = '取景分析结果不完整，请重新分析。';
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function unit(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}
function coordinate(size: Size, delivery: Delivery, frames: number) {
  const ratio = (delivery.width * size.height) / (delivery.height * size.width);
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio === 1) throw Error('请先选择需要裁切的导出画幅。');
  if (
    ![frames, delivery.start, delivery.end].every(Number.isSafeInteger) ||
    delivery.start < 0 ||
    delivery.end > frames ||
    delivery.start >= delivery.end ||
    !unit(delivery.x) ||
    !unit(delivery.y)
  )
    throw Error('请检查取景位置与导出范围。');
  return { axis: ratio < 1 ? ('x' as const) : ('y' as const), visible: Math.min(ratio, 1 / ratio) };
}

export function framingSuggestion(
  value: unknown,
  source: Size,
  delivery: Delivery,
  frames: number
): FramingSuggestion {
  const { axis, visible } = coordinate(source, delivery, frames);
  if (!record(value) || value.frames !== frames || !record(value.framing)) throw Error(invalid);
  const { samples, width, height } = value.framing;
  if (
    ![width, height].every(
      (side) => typeof side === 'number' && Number.isInteger(side) && side >= 16 && side <= 320
    ) ||
    !Array.isArray(samples) ||
    !samples.length ||
    samples.length > 30
  )
    throw Error(invalid);
  const faces: Point[] = [],
    details: Point[] = [],
    sampleTimes: number[] = [];
  let previous = delivery.start - 1,
    withFace = 0;
  for (const row of samples) {
    if (
      !record(row) ||
      'image' in row ||
      typeof row.frame !== 'number' ||
      !Number.isSafeInteger(row.frame) ||
      row.frame <= previous ||
      row.frame >= delivery.end ||
      !unit(row.focus) ||
      !unit(row.confidence) ||
      !Array.isArray(row.faces) ||
      row.faces.length > 8
    )
      throw Error(invalid);
    previous = row.frame;
    sampleTimes.push(row.frame - delivery.start);
    if (row.confidence >= 0.32)
      details.push({ focus: row.focus, weight: row.confidence, start: row.focus, end: row.focus });
    if (row.faces.length) withFace++;
    const points: Point[] = row.faces.map((face: unknown) => {
      if (
        !record(face) ||
        !unit(face.x) ||
        !unit(face.y) ||
        !unit(face.width) ||
        !unit(face.height) ||
        !face.width ||
        !face.height ||
        face.x + face.width > 1.000001 ||
        face.y + face.height > 1.000001
      )
        throw Error(invalid);
      const start = axis === 'x' ? face.x : face.y;
      const length = axis === 'x' ? face.width : face.height;
      return {
        start,
        end: start + length,
        focus: start + length / 2,
        weight: Math.sqrt(face.width * face.height),
      };
    });
    // 每个采样时刻权重相同，合照不应盖过其余时间的单人画面。
    const sum = points.reduce((total, p) => total + p.weight, 0);
    for (const p of points) faces.push({ ...p, weight: p.weight / sum });
  }
  const count = samples.length;
  const uncertain = (clipped = false): FramingSuggestion => ({
    method: 'uncertain',
    offset: delivery[axis],
    confidence: 0,
    clipped,
    samples: count,
  });
  const useFaces = withFace >= Math.max(1, Math.ceil(count * 0.4));
  const points = useFaces ? faces : details;
  if (!useFaces && details.length < count * 0.5) return uncertain();
  const total = points.reduce((sum, p) => sum + p.weight, 0);
  // 在可移动范围找保留率最高的位置。先保住脸部边界，再让面部位于上方，优先稳定位置。
  const anchor = useFaces && axis === 'y' ? 0.4 : 0.5;
  // 仅在每个样本都出现单人、相邻位置连续时跟随。跳切或双人交谈交给用户决定。
  if (
    withFace === count &&
    faces.length === count &&
    count >= 4 &&
    visible < 0.94 &&
    faces.every(
      (point, i) =>
        point.end - point.start < visible &&
        (i === 0 ||
          (sampleTimes[i] - sampleTimes[i - 1] <= 90 &&
            Math.abs(point.focus - faces[i - 1].focus) <= Math.min(0.17, visible * 0.45)))
    )
  ) {
    const points = faces.map((point, i) => {
      const focus =
        ((faces[i - 1]?.focus ?? point.focus) + 2 * point.focus + (faces[i + 1]?.focus ?? point.focus)) / 4;
      const margin = Math.min((visible - point.end + point.start) / 2, visible * 0.06);
      const left = Math.max(
        point.end + margin - visible,
        Math.min(point.start - margin, focus - anchor * visible)
      );
      const offset = Math.max(0, Math.min(1, left / (1 - visible)));
      return { frame: sampleTimes[i], offset: Math.round(offset * 10000) / 10000 };
    });
    const offsets = points.map((point) => point.offset);
    if ((Math.max(...offsets) - Math.min(...offsets)) * (1 - visible) > Math.max(0.045, visible * 0.15)) {
      return {
        method: 'face',
        confidence: 1,
        offset: offsets[0],
        samples: count,
        clipped: false,
        follow: { axis, points },
      };
    }
  }
  let best = -Infinity,
    offset = 0.5,
    retained = 0;
  for (let step = 0; step <= 200; step++) {
    const pos = step / 200,
      left = pos * (1 - visible);
    let score = 0,
      covered = 0;
    for (const point of points) {
      const delta = Math.abs((point.focus - left) / visible - anchor);
      const inside = point.start >= left - 1e-6 && point.end <= left + visible + 1e-6;
      if (inside) covered += point.weight;
      const margin = Math.min(point.start - left, left + visible - point.end) / visible;
      score +=
        point.weight *
        ((inside ? 1 : 0) + 0.4 * Math.max(0, 1 - delta * 2) + Math.min(0.06, Math.max(0, margin)));
    }
    score -= 0.001 * Math.abs(pos - 0.5);
    if (score > best) {
      best = score;
      offset = pos;
      retained = covered / total;
    }
  }
  const clipped =
    retained < 0.999 ||
    faces.some((p) => p.start < offset * (1 - visible) || p.end > offset * (1 - visible) + visible);
  if (retained < 0.6) return uncertain(true);
  const confidence = Math.min(1, (retained * total) / count);
  if (confidence < 0.32) return uncertain(clipped);
  return { offset, confidence, clipped, method: useFaces ? 'face' : 'detail', samples: count };
}

export async function suggestFraming(
  app: EditorController,
  delivery: Delivery,
  signal: AbortSignal,
  progress: (message: string) => void
): Promise<FramingSuggestion> {
  signal.throwIfAborted();
  const frames = Math.round(app.timeMap.duration * (app.timeline?.fps ?? 30));
  if (!app.timeline) throw Error('请先将素材加入时间线。');
  const { axis, visible } = coordinate(app.timeline, delivery, frames);
  const source = app.compose();
  if (!('kind' in source)) throw Error('请先打开多轨工程。');
  const assets = Object.fromEntries(
    Object.entries(source.assets).map(([slot, asset]) => [
      slot,
      { ...asset, duration: app.assets[slot].duration, has_audio: app.assets[slot].has_audio },
    ])
  );
  const job: TimelineReviewJob = {
    schema_version: 1,
    kind: 'review-timeline',
    reviewKey: crypto.randomUUID(),
    workspaceId: app.editorProject.workspaceId,
    coverage: [{ startFrame: delivery.start, endFrame: delivery.end }],
    framing: true,
    axis,
    visible,
    assets,
    timeline: source.timeline,
    editing: { automation: source.editing.automation },
  };
  return app.withLocalFiles(async () => {
    signal.throwIfAborted();
    progress('正在准备取景画面…');
    await app.closePreview(true);
    signal.throwIfAborted();
    const result = await runScopedMedia(job, signal, ({ stage, percent }) => {
      progress(
        stage === 'framing'
          ? '正在分析主体位置…'
          : '正在合成取景画面' + (percent === undefined ? '…' : ' · ' + Math.trunc(percent) + '%')
      );
    });
    signal.throwIfAborted();
    return framingSuggestion(result, source.timeline, delivery, frames);
  });
}
