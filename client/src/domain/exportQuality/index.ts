// 校验本机生成的成片质检摘要，只返回协议白名单字段。
export type QualityCheck = 'picture' | 'audio' | 'sync' | 'captions' | 'cuts' | 'mix' | 'crop' | 'repeat';
export type QualityIssueKind =
  | 'black_frames'
  | 'static_picture'
  | 'repeat_picture'
  | 'short_frame'
  | 'audio_peak'
  | 'audio_drop'
  | 'long_silence'
  | 'av_offset'
  | 'caption_bounds'
  | 'caption_overlap'
  | 'caption_silence'
  | 'cut_speech'
  | 'music_mask'
  | 'crop_risk';
export type QualityIssue = {
  kind: QualityIssueKind;
  startFrame: number;
  endFrame: number;
  severity: 'warning' | 'review';
};
export type QualityReport = {
  version: 1;
  score: number;
  frames: number;
  fps: 24 | 25 | 30 | 50 | 60;
  offset: number;
  checks: QualityCheck[];
  issues: QualityIssue[];
  truncated: boolean;
};

const checks: readonly QualityCheck[] = [
  'picture',
  'audio',
  'sync',
  'captions',
  'cuts',
  'mix',
  'crop',
  'repeat',
];
const issueLabels: Record<QualityIssueKind, string> = {
  black_frames: '检测到黑场',
  static_picture: '画面长时间静止',
  repeat_picture: '检测到重复画面',
  short_frame: '发现极短画面',
  audio_peak: '音频峰值偏高',
  audio_drop: '音量突然变化',
  long_silence: '存在较长静音',
  av_offset: '音画可能不同步',
  caption_bounds: '字幕接近画面边缘',
  caption_overlap: '字幕时间区间重叠',
  caption_silence: '字幕附近存在静音',
  cut_speech: '切点可能打断语音',
  music_mask: '配乐可能盖过人声',
  crop_risk: '取景可能裁切重要画面',
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function integer(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]) {
  const actual = Reflect.ownKeys(value);
  return actual.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

export function parseQuality(value: unknown, frames?: number): QualityReport | undefined {
  if (!record(value)) return;
  const { version, score, frames: total, fps, offset, checks: completed, issues, truncated } = value;
  if (
    version !== 1 ||
    !integer(score, 0, 100) ||
    !integer(total, 1, 864000) ||
    (fps !== 24 && fps !== 25 && fps !== 30 && fps !== 50 && fps !== 60) ||
    !integer(offset, 0, 432000) ||
    typeof truncated !== 'boolean' ||
    (frames !== undefined && (!integer(frames, 1, 864000) || frames !== total)) ||
    !Array.isArray(completed) ||
    completed.length > checks.length ||
    !Array.isArray(issues) ||
    issues.length > 40
  )
    return;
  const parsedChecks: QualityCheck[] = [];
  for (const value of completed) {
    const check = checks.find((entry) => entry === value);
    if (!check || parsedChecks.includes(check)) return;
    parsedChecks.push(check);
  }
  const parsedIssues: QualityIssue[] = [];
  for (const issue of issues) {
    if (!record(issue) || !hasExactKeys(issue, ['kind', 'startFrame', 'endFrame', 'severity'])) return;
    const { kind, startFrame, endFrame, severity } = issue;
    if (
      typeof kind !== 'string' ||
      !Object.hasOwn(issueLabels, kind) ||
      !integer(startFrame, 0, total - 1) ||
      !integer(endFrame, 1, total) ||
      startFrame >= endFrame ||
      (severity !== 'warning' && severity !== 'review')
    )
      return;
    parsedIssues.push({ kind: kind as QualityIssueKind, startFrame, endFrame, severity });
  }
  return {
    version: 1,
    score,
    frames: total,
    fps,
    offset,
    checks: parsedChecks,
    issues: parsedIssues,
    truncated,
  };
}

export function qualityLabel(kind: QualityIssueKind): string {
  return Object.hasOwn(issueLabels, kind) ? issueLabels[kind] : '其他成片疑点';
}
