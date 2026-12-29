// 对最终文件的解码信号和时间线检查结果归并去重。仅输出有限数量的帧区间。
const { contextSignals } = require('./qualityContext.cjs');
const { compareStaticPriority } = require('./qualitySignals.cjs');

function summarize({ frames, fps, offset, checks, issues, truncated = false }) {
  const byKind = new Map();
  for (const item of [...issues].sort((a, b) => a.startFrame - b.startFrame || a.endFrame - b.endFrame)) {
    const { kind, startFrame, endFrame, severity } = item;
    if (
      !Number.isSafeInteger(startFrame) ||
      !Number.isSafeInteger(endFrame) ||
      startFrame < 0 ||
      startFrame >= endFrame ||
      endFrame > frames
    )
      throw Error('质检时间码超出成片范围。');
    const group = byKind.get(kind) ?? [];
    const prev = group.at(-1);
    // 相接的静态区间之间已有实际换帧，不能把下一页的冻结并入上一页。
    if (prev && (startFrame < prev.endFrame || (kind !== 'static_picture' && startFrame === prev.endFrame))) {
      prev.endFrame = Math.max(prev.endFrame, endFrame);
      if (severity === 'warning') prev.severity = severity;
    } else group.push({ kind, startFrame, endFrame, severity });
    byKind.set(kind, group);
  }
  // 前台保留四十项，MCP 还会取前八项。先列警告和其他风险，再列普通静态画面。
  const sorted = [...byKind.values()]
    .flat()
    .sort(
      (a, b) =>
        Number(b.severity === 'warning') - Number(a.severity === 'warning') ||
        compareStaticPriority(a, b) ||
        a.startFrame - b.startFrame ||
        a.kind.localeCompare(b.kind)
    );
  // 每类最高扣 25 分，强信号每处 8 分，需试听或查看的线索每处 3 分。
  let penalty = 0;
  for (const group of byKind.values())
    penalty += Math.min(
      25,
      group.reduce((sum, row) => sum + (row.severity === 'warning' ? 8 : 3), 0)
    );
  return {
    version: 1,
    score: Math.max(0, 100 - penalty),
    frames,
    fps,
    offset,
    checks: [...new Set(checks)],
    issues: sorted.slice(0, 40),
    truncated: truncated || sorted.length > 40,
  };
}
function movieQuality(job, sourceTotal, signals, frames, fps, offset) {
  const context = contextSignals({
    job,
    sourceTotal,
    levels: signals.levels,
    frames,
    fps,
    offset: job.delivery?.start ?? 0,
  });
  return summarize({
    frames,
    fps,
    offset,
    checks: [...signals.checks, ...context.checks],
    issues: [...signals.issues, ...context.issues],
    truncated: signals.truncated === true || context.truncated === true,
  });
}
module.exports = { movieQuality, summarize };
