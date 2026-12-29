// 统一审片问题的人工处理顺序和建议。参考标记不计入需处理的问题。
import { parseQuality, type QualityCheck, type QualityIssueKind } from '@/domain/exportQuality';
import type { ReviewRange } from '@/lib/scopedMedia';

export type ReviewPriority = 'urgent' | 'review' | 'info';
const guidance = {
  black_frames: ['urgent', '疑似黑场', '查看片段间隙和淡入淡出，确认是否缺少画面。'],
  short_frame: ['urgent', '疑似短残帧', '逐帧查看切点两侧，检查是否夹入了多余的画面。'],
  cut_jump: ['review', '切点画面跳变', '对照前后动作，确认跳切是否符合剪辑意图。'],
  static_picture: ['info', '静止画面', '可能是定格、图卡或固定机位。确认停留时长是否合适。'],
  scene_change: ['info', '镜头切换', '可从这里对照前后镜头，正常转场无需修改。'],
  repeat_picture: ['review', '疑似重复画面', '对照前后镜头，检查是否重复插入同一段素材。'],
  quiet: ['review', '混音低音量或留白', '试听前后语气，区分有意留白与原声中断。'],
  long_silence: ['review', '较长静音', '检查静音设置和声音片段间隙，保留有意停顿。'],
  audio_peak: ['urgent', '音频峰值偏高', '试听最响的音节，若有失真请降低轨道增益。'],
  audio_drop: ['review', '音量骤降', '检查接点、淡出设置和音量曲线。'],
  av_offset: ['urgent', '音画可能不同步', '对照口型或动作声，检查音轨与画面的起点。'],
  caption_bounds: ['urgent', '字幕超出片尾', '对照片尾，调整最后一句的起止时间。'],
  caption_overlap: ['urgent', '字幕重叠', '核对前句结束和后句开始的时间，避免两句重叠。'],
  alignment_unchecked: ['review', '时码待核对', '先听原声，再在文稿中校正字幕起止时间。'],
  missing_caption: ['review', '缺少字幕', '试听本句，确认是否需要补充字幕。'],
  number_difference: ['urgent', '字幕数字疑点', '逐字核对原声和字幕中的数字、单位和正负号。'],
  wording_difference: ['review', '字幕措辞疑点', '对照原声，区分手工改写和漏字、错字。'],
  script_number_difference: ['urgent', '原声数字疑点', '对照原稿重听数字和单位，确认是否需要补录。'],
  script_wording_difference: ['review', '原声措辞疑点', '对照分段原稿，核对是否漏说或改变原意。'],
  possible_filler: ['review', '疑似口癖', '听清上下文，确认语气词是否影响节奏。'],
  possible_repeat: ['review', '疑似重复', '对照前后两次表达，保留有意强调和新增信息。'],
  possible_retake: ['review', '疑似重录', '对照前后说法，确认哪一次表达完整、准确。'],
  possible_tangent: ['review', '疑似题外话', '结合主题判断这段补充说明是否需要保留。'],
} as const satisfies Record<string, readonly [ReviewPriority, string, string]>;

export type Finding = ReviewRange & {
  kind: keyof typeof guidance;
  detail?: string;
  severity?: 'warning' | 'review';
};
export type ReviewIssue = Finding & { priority: ReviewPriority; label: string; advice: string };

// 底片不含烧录字幕。只采纳解码信号实际覆盖的检查项，不推断字幕遮挡或内容质量。
const signals = {
  black_frames: 'picture',
  static_picture: 'picture',
  short_frame: 'picture',
  repeat_picture: 'repeat',
  audio_peak: 'audio',
  audio_drop: 'audio',
  long_silence: 'audio',
  av_offset: 'sync',
} as const satisfies Partial<Record<QualityIssueKind, QualityCheck>>;

export function readPictureQuality(value: unknown, frames: number, hasAudio: boolean, fps = 30) {
  const report = parseQuality(value, frames);
  if (!report || report.fps !== fps || report.offset !== 0 || !report.checks.length) return;
  const { score, checks, truncated } = report;
  if (
    checks.some(
      (check) =>
        check !== 'picture' && check !== 'repeat' && !(hasAudio && (check === 'audio' || check === 'sync'))
    )
  )
    return;
  const findings: Finding[] = [];
  for (const issue of report.issues) {
    const kind = issue.kind;
    if (!Object.hasOwn(signals, kind)) return;
    const signal = kind as keyof typeof signals;
    if (!checks.includes(signals[signal])) return;
    findings.push({ ...issue, kind: signal });
  }
  return { quality: { score, checks, truncated }, findings };
}

export function summarizeReview(findings: Finding[], coverage: ReviewRange[]) {
  const summary = {
    coveredFrames: coverage.reduce((total, range) => total + range.endFrame - range.startFrame, 0),
    urgent: 0,
    review: 0,
    info: 0,
  };
  const issues: ReviewIssue[] = [];
  const latest = new Map<Finding['kind'], ReviewIssue>();
  const ordered = [...findings].sort(
    (a, b) =>
      a.startFrame - b.startFrame ||
      Number(a.kind === 'scene_change') - Number(b.kind === 'scene_change') ||
      a.endFrame - b.endFrame
  );
  for (const finding of ordered) {
    const { kind, startFrame, endFrame } = finding;
    if (
      kind === 'scene_change' &&
      ((latest.get('cut_jump')?.endFrame ?? 0) >= endFrame ||
        (latest.get('short_frame')?.endFrame ?? 0) >= endFrame)
    )
      continue;
    const [level, label, advice] = guidance[kind];
    const priority = finding.severity === 'warning' ? 'urgent' : level;
    const family = kind === 'long_silence' || kind === 'audio_drop' ? 'quiet' : kind;
    const previous = latest.get(family);
    if (previous && startFrame < previous.endFrame && previous.detail === finding.detail) {
      previous.endFrame = Math.max(previous.endFrame, endFrame);
      if (priority === 'urgent') previous.priority = priority;
      if (finding.severity === 'warning') previous.severity = 'warning';
      if (kind !== family) Object.assign(previous, { kind, label, advice });
      continue;
    }
    const issue = { ...finding, priority, label, advice };
    latest.set(family, issue);
    issues.push(issue);
  }
  for (const issue of issues) summary[issue.priority]++;
  return { issues, summary };
}
