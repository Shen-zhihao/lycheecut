// 按本轮快照生成勾选项的预览副本和实际变更摘要。
import { parseTimelineProposal, type TimelineChange, type TimelineProposal } from '@/domain/timelineEditing';
import type { EditConversationTurn } from '@/domain/editConversation';
import { planTimeline, type EditSnapshot } from '@/pages/smartEdit/lib/editProposal';

export function conversationStorageKey(projectId: string | null, timelineId?: string) {
  const base = `lycheecut.ai-conversation:${projectId || 'draft'}`;
  return timelineId && timelineId !== 'main' ? `${base}:${timelineId}` : base;
}

export function parseProposal(reply: string) {
  const fenced = reply.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? reply;
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end <= start) return;
  try {
    return parseTimelineProposal(JSON.parse(fenced.slice(start, end + 1)));
  } catch {
    return;
  }
}

export function changeLabel(change: TimelineChange, snapshot: EditSnapshot) {
  const { clips, captions, assets } = snapshot.context;
  if (change.type === 'volume') {
    const clip = clips.find((item) => item.id === change.clipId);
    const asset = assets.find((item) => item.id === clip?.assetId);
    return `片段 ${change.clipId.slice(1)} · ${asset?.name ?? '原声'} · 音量 ${clip?.volumeDb} → ${change.volumeDb} dB`;
  }
  const sentence = `第 ${change.captionId.slice(1)} 句`;
  const caption = captions.find((item) => item.id === change.captionId);
  if (change.type === 'cut') return `${sentence} · 剪掉「${caption?.text}」及对应音画`;
  if (change.type === 'caption') return `${sentence} · 字幕「${caption?.text}」→「${change.text}」`;
  const asset = assets.find((item) => item.id === change.assetId);
  return `${sentence} · 加入空镜「${asset?.name}」`;
}

export function planSelectedChanges(
  app: Parameters<typeof planTimeline>[0],
  snapshot: EditSnapshot,
  proposal: TimelineProposal,
  excluded: number[]
) {
  const changes = proposal.changes.filter((_, index) => !excluded.includes(index));
  if (!changes.length) return { plan: undefined, tracks: [] };
  const plan = planTimeline(app, snapshot, { ...proposal, changes });
  // 删句还会移动切点后方的片段。比较前后副本才能区分受影响的轨道和未动的轨道。
  const tracks = plan.timeline.tracks
    .filter((track) => {
      const before = app.timeline?.clips.filter((clip) => clip.track === track.id);
      const after = plan.timeline.clips.filter((clip) => clip.track === track.id);
      return JSON.stringify(before) !== JSON.stringify(after);
    })
    .map((track) => track.name);
  if (
    plan.subtitles !== app.subtitles ||
    JSON.stringify(plan.editing.captions) !== JSON.stringify(app.editing.captions)
  ) {
    tracks.push('字幕');
  }
  return { plan, tracks };
}

export function conversationSummary(turn: EditConversationTurn, activeTurn?: string): EditConversationTurn {
  // 旧版本会把原始回复写入对话。重开只展示摘要，历史候选不能再次确认。
  const status = turn.status === 'candidate' && turn.id !== activeTurn ? 'ready' : turn.status;
  if (!turn.reply.includes('{') && !turn.reply.trimStart().startsWith('[') && !turn.reply.includes('```'))
    return { ...turn, status };
  const proposal = parseProposal(turn.reply);
  const reply = proposal ? `提出了 ${proposal.changes.length} 项剪辑建议。` : '这次回复没有可用的剪辑建议。';
  return { ...turn, status, reply };
}
