// AI 对话状态只保存本机工程内的摘要和候选状态，不保存密钥、路径或完整媒体内容。
import { parseTimelineProposal, type TimelineProposal } from '@/domain/timelineEditing';

export type EditConversationStatus = 'sending' | 'ready' | 'failed' | 'candidate' | 'applied';

export type EditConversationTurn = {
  id: string;
  question: string;
  reply: string;
  status: EditConversationStatus;
  createdAt: number;
  candidateCount?: number;
  error?: string;
  appliedAt?: number;
};

export type EditConversationState = {
  key: string;
  turns: EditConversationTurn[];
  candidate?: TimelineProposal;
};

const maxTurns = 50;
const statuses: EditConversationStatus[] = ['sending', 'ready', 'failed', 'candidate', 'applied'];

function isTurn(value: unknown): value is EditConversationTurn {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === 'string' && typeof item.question === 'string' && typeof item.reply === 'string' &&
    typeof item.createdAt === 'number' && typeof item.status === 'string' && statuses.includes(item.status as EditConversationStatus);
}

export function readConversation(raw: string | null, key: string): EditConversationState {
  if (!raw) return { key, turns: [], candidate: undefined };
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return { key, turns: [], candidate: undefined };
    const record = value as Record<string, unknown>;
    const turns = Array.isArray(record.turns) ? record.turns.filter(isTurn).slice(-maxTurns) : [];
    const candidate = record.candidate && typeof record.candidate === 'object'
      ? parseTimelineProposal(record.candidate)
      : undefined;
    return { key, turns, candidate };
  } catch {
    return { key, turns: [], candidate: undefined };
  }
}

export function appendConversationTurn(state: EditConversationState, turn: EditConversationTurn): EditConversationState {
  return { ...state, turns: [...state.turns, turn].slice(-maxTurns) };
}

export function setConversationCandidate(state: EditConversationState, candidate: TimelineProposal | undefined): EditConversationState {
  return { ...state, candidate };
}

export function clearConversation(state: EditConversationState): EditConversationState {
  return { key: state.key, turns: [], candidate: undefined };
}

export function serializeConversation(state: EditConversationState): string {
  return JSON.stringify({ key: state.key, turns: state.turns.slice(-maxTurns), candidate: state.candidate ?? null });
}

export function parseCandidateSummary(value: unknown, contextId: string): TimelineProposal | undefined {
  const proposal = parseTimelineProposal(value);
  return proposal?.contextId === contextId ? proposal : undefined;
}
