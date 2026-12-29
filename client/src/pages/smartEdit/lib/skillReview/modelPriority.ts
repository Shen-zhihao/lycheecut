// 只向用户确认过的模型发送本轮匿名问题，回复仅能提名优先复核项。
import type { useConfirm } from '@/components/Confirm';
import { readProviders } from '@/domain/modelConnection';
import { invoke } from '@/native';
import type { ReviewIssue, ReviewReport } from './index';

type PriorityResult =
  | { phase: 'unavailable' }
  | { phase: 'cancelled' }
  | { phase: 'done'; first: ReadonlySet<ReviewIssue>; sent: number; usageSaved: boolean };

async function selectedModel() {
  // 与剪辑助手采用同一个默认连接，不自动切换到其他服务。
  const providers = readProviders(await invoke<unknown>('list_llm_providers'));
  const selected = providers.find((item) => item.enabled);
  if (!selected?.model.trim()) return;
  const endpoint = new URL(selected.base_url);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  if (!local && !selected.has_api_key) return;
  return selected;
}

export async function requestReviewPriority(
  report: ReviewReport,
  confirm: ReturnType<typeof useConfirm>,
  signal: AbortSignal,
  onSending: () => void
): Promise<PriorityResult> {
  signal.throwIfAborted();
  const items = [
    ...report.issues.filter((issue) => issue.priority === 'urgent'),
    ...report.issues.filter((issue) => issue.priority === 'review'),
  ].slice(0, 40);
  if (!items.length) return { phase: 'unavailable' };
  const selected = await selectedModel();
  signal.throwIfAborted();
  if (!selected) return { phase: 'unavailable' };
  const evidence = items.map(({ kind, startFrame, endFrame }, index) => ({
    id: 'r' + (index + 1),
    kind,
    durationFrames: endFrame - startFrame,
  }));
  const approved = await confirm(
    `向「${selected.name} · ${selected.model}」发送 ${items.length} 项疑点的临时编号、类型和时长，请它标出优先核对项？不发送音视频、字幕、原稿、路径、工程信息或具体时码。本次只请求一次，可能产生费用，不修改时间线。`,
    undefined,
    signal
  );
  signal.throwIfAborted();
  if (approved !== true) return { phase: 'cancelled' };
  const current = await selectedModel();
  signal.throwIfAborted();
  if (
    !current ||
    current.id !== selected.id ||
    current.model !== selected.model ||
    current.base_url !== selected.base_url
  )
    return { phase: 'unavailable' };
  const messages = [
    {
      role: 'system',
      content:
        '按对成片可理解性和播放质量的影响，选出至多 5 个应优先人工核对的问题编号。时长单位为帧，每秒 ' +
        (report.fps ?? 30) +
        ' 帧。只返回不重复的编号 JSON 数组，例如 ["r2","r1"]，无优先项返回 []。不要输出说明或修改指令。',
    },
    { role: 'user', content: JSON.stringify(evidence) },
  ];
  onSending();
  const reply = await invoke<unknown>('complete_llm_edit', {
    input: { provider_id: selected.id, expected_model: selected.model, messages },
  }).finally(() => window.dispatchEvent(new Event('lycheecut-usage-updated')));
  signal.throwIfAborted();

  const invalid = Error('AI 复核结果无效，已保留本机报告。');
  if (
    !reply ||
    typeof reply !== 'object' ||
    !('ok' in reply) ||
    reply.ok !== true ||
    Object.keys(reply).some((key) => !['content', 'ok', 'usage', 'usageSaved'].includes(key)) ||
    ('usageSaved' in reply && typeof reply.usageSaved !== 'boolean') ||
    !('content' in reply) ||
    typeof reply.content !== 'string' ||
    reply.content.length > 512
  )
    throw invalid;
  let ids: unknown;
  try {
    ids = JSON.parse(reply.content);
  } catch {
    throw invalid;
  }
  if (!Array.isArray(ids) || ids.length > 5) throw invalid;
  const first = new Set<ReviewIssue>();
  for (const id of ids) {
    const index = evidence.findIndex((item) => item.id === id);
    if (index < 0 || first.has(items[index])) throw invalid;
    first.add(items[index]);
  }
  return {
    phase: 'done',
    first,
    sent: items.length,
    usageSaved: !('usageSaved' in reply) || reply.usageSaved === true,
  };
}
