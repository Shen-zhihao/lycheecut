// 按本轮快照生成勾选项的预览副本和实际变更摘要。
import { parseTimelineProposal, type TimelineChange, type TimelineProposal } from '@/domain/timelineEditing';
import type { EditConversationTurn } from '@/domain/editConversation';
import type { Timeline } from '@/domain/timeline';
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

const looks = { neutral: '原色', cinema: '电影', warm: '暖调', cool: '冷调', mono: '黑白' };
const titles = { title: '标题', price: '价格牌', badge: '角标' };
const transitions = { dissolve: '叠化', black: '过黑', wipe: '擦除' };
const channels = { x: '水平位置', y: '垂直位置', scale: '缩放', rotation: '旋转', opacity: '不透明度' };

export function changeLabel(change: TimelineChange, snapshot: EditSnapshot, timeline?: Timeline) {
  const { clips, captions, assets } = snapshot.context;
  if ('clipId' in change) {
    const clip = clips.find((item) => item.id === change.clipId);
    const asset = assets.find((item) => item.id === clip?.assetId);
    const label = `片段 ${change.clipId.slice(1)} · ${asset?.name ?? '素材'} · `;
    switch (change.type) {
      case 'volume':
        return label + `音量 ${clip?.volumeDb} → ${change.volumeDb} dB`;
      case 'grade':
        return label + `调色「${looks[change.look]}」· 强度 ${change.intensity}%`;
      case 'title':
        return label + `片头加${titles[change.preset]}「${change.text}」· 最多 3 秒`;
      case 'transition': {
        const description = label + `与前段${transitions[change.style]} ${change.frames} 帧`;
        const original = timeline?.clips.find((item) => item.id === snapshot.clips.get(change.clipId));
        if (!original) return description;
        const delta = change.frames - original.fade_in;
        if (!delta) return description + ' · 保持原剪点';
        const head = delta > 0 ? '前延' : '收回';
        return (
          description +
          ` · 片头${head} ${Math.abs(delta)} 帧，片长 ${original.duration} → ${original.duration + delta} 帧，片尾不动`
        );
      }
      case 'keyframe':
        return (
          label +
          `${channels[change.channel]}关键帧 · 片内第 ${change.frame} 帧 → ${change.value}${change.channel === 'rotation' ? '°' : '%'}`
        );
    }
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
  if (JSON.stringify(plan.timeline.graphics) !== JSON.stringify(app.timeline?.graphics)) tracks.push('图文');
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
