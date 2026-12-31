// 文稿剪辑的纯计划层。所有操作先生成副本，界面确认后再写回编辑器。
import { cutSentences, type MultitrackTimeline } from '@/domain/multitrack';
import { timelineFrames } from '@/domain/timeline';
import { createTimeMap } from '../../../../packages/renderer/runtime/automation.js';
import { normalizeCaptions, type Editing } from '../../../../packages/renderer/runtime/editing.js';

export type TranscriptSelection = {
  revision: string;
  ids: string[];
  start: number;
  end: number;
};

type TranscriptPlanInput = {
  timeline: MultitrackTimeline;
  editing: Editing;
  selectedIds: string[];
  expectedRevision: string;
  actualRevision: string;
};

function verifyRevision(expected: string, actual: string) {
  if (expected !== actual) throw Error('snapshot_stale');
}

export function captureTranscriptSelection(
  editing: Editing,
  selectedIds: string[],
  revision: string
): TranscriptSelection {
  const wanted = new Set(selectedIds);
  const captions = editing.captions.filter((caption) => wanted.has(caption.id));
  if (!selectedIds.length || captions.length !== wanted.size || captions.length !== selectedIds.length) {
    throw Error('invalid_selection');
  }
  return {
    revision,
    ids: captions.map((caption) => caption.id),
    start: Math.min(...captions.map((caption) => caption.start)),
    end: Math.max(...captions.map((caption) => caption.end)),
  };
}

export function summarizeTranscriptCandidate(
  _timeline: MultitrackTimeline,
  selection: TranscriptSelection,
  beforeSeconds: number,
  afterSeconds: number
) {
  return {
    count: selection.ids.length,
    start: selection.start,
    end: selection.end,
    beforeSeconds,
    afterSeconds,
    deltaSeconds: afterSeconds - beforeSeconds,
  };
}

export function planTranscriptCut(input: TranscriptPlanInput) {
  verifyRevision(input.expectedRevision, input.actualRevision);
  const next = cutSentences(input.timeline, input.editing, input.selectedIds);
  const { fps } = input.timeline;
  const beforeSeconds = createTimeMap(
    input.editing.automation,
    timelineFrames(input.timeline) / fps,
    fps
  ).duration;
  const sourceDuration = timelineFrames(next.timeline) / fps;
  const timeMap = createTimeMap(next.editing.automation, sourceDuration, fps);
  const selection = captureTranscriptSelection(input.editing, input.selectedIds, input.expectedRevision);
  return {
    ...next,
    sourceDuration,
    timeMap,
    summary: {
      ...summarizeTranscriptCandidate(input.timeline, selection, beforeSeconds, timeMap.duration),
      removedCount: input.selectedIds.length,
    },
  };
}

export function planTranscriptTextChange(input: TranscriptPlanInput & { captionId: string; text: string }) {
  verifyRevision(input.expectedRevision, input.actualRevision);
  if (!input.text.trim()) throw Error('invalid_text');
  if (!input.editing.captions.some((caption) => caption.id === input.captionId))
    throw Error('invalid_caption');
  return {
    timeline: input.timeline,
    editing: {
      ...input.editing,
      captions: normalizeCaptions(
        input.editing.captions.map((caption) =>
          caption.id === input.captionId ? { ...caption, text: input.text } : caption
        )
      ),
    },
  };
}
