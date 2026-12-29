// 只记录当前多轨工程的编辑动作，素材引用与字幕跟随片段一起撤销。
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FocusEvent } from 'react';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { EditorPlayback } from '@/hooks/useEditorPlayback';

type Edit = Pick<
  EditorController,
  'timeline' | 'editing' | 'subtitles' | 'assets' | 'transcript' | 'paramsText' | 'aiSource'
>;
const limitKey = 'likeai.multitrackHistoryLimit';
export const defaultHistoryLimit = 50;
export const maxHistoryLimit = 200;

function readHistoryLimit() {
  try {
    const value = Number(localStorage.getItem(limitKey));
    if (Number.isInteger(value) && value >= 1 && value <= maxHistoryLimit) return value;
  } catch {
    // 本机偏好不可读时仍可使用默认的会话历史。
  }
  return defaultHistoryLimit;
}

export function useMultitrackHistory(
  app: EditorController,
  playback: EditorPlayback,
  interacting: boolean,
  locked: boolean
) {
  const { timeline, editing, subtitles, assets, transcript, paramsText, aiSource } = app;
  const current = useMemo(
    () => ({ timeline, editing, subtitles, assets, transcript, paramsText, aiSource }),
    [timeline, editing, subtitles, assets, transcript, paramsText, aiSource]
  );
  const history = useRef<{ past: Edit[]; present: Edit; future: Edit[] }>({
    past: [],
    present: current,
    future: [],
  });
  const activeId = app.timelineBook.activeId;
  const histories = useRef(new Map<string, typeof history.current>());
  const extractions = useRef(
    new WeakMap<NonNullable<Edit['timeline']>, EditorController['timelineBook']['tabs'][number]>()
  );
  const previousId = useRef(activeId);
  const pendingBatch = useRef<{
    before: Edit;
    assets: Edit['assets'];
    timeline: Edit['timeline'];
    generation: number;
  } | null>(null);
  const batch = useRef<{ before: Edit; after: Edit; generation: number } | null>(null);
  const input = useRef<{ changed: boolean } | null>(null);
  const [historyLimit, setHistoryLimit] = useState(readHistoryLimit);
  const [available, setAvailable] = useState({ undoCount: 0, redoCount: 0 });

  function updateButtons() {
    const { past, future } = history.current;
    setAvailable({ undoCount: past.length, redoCount: future.length });
  }

  useLayoutEffect(() => {
    if (previousId.current !== activeId) {
      histories.current.set(previousId.current, history.current);
      const saved = histories.current.get(activeId);
      history.current = { present: current, past: saved?.past ?? [], future: saved?.future ?? [] };
      previousId.current = activeId;
      pendingBatch.current = batch.current = input.current = null;
      updateButtons();
      return;
    }
    // 指针松开再记一步。取消拖动、非法重叠回弹都不会清掉已有重做记录。
    const state = history.current;
    if (interacting || state.present === current) return;
    // 词时间由当前原声投影得出，校正派生字段不再追加一条撤销。
    const withoutWordTiming = (key: string, value: unknown) => (key === 'word_timing' ? undefined : value);
    if (JSON.stringify(state.present, withoutWordTiming) === JSON.stringify(current, withoutWordTiming)) {
      state.present = current;
      return;
    }
    const pending = pendingBatch.current;
    pendingBatch.current = null;
    const imported =
      pending &&
      pending.before === state.present &&
      pending.assets === current.assets &&
      pending.timeline === current.timeline &&
      pending.generation === app.editorProject.generation;
    batch.current = imported
      ? { before: pending.before, after: current, generation: pending.generation }
      : null;
    if (imported || !input.current?.changed) {
      state.past.push(state.present);
      if (state.past.length > historyLimit) state.past.shift();
    }
    if (input.current) input.current.changed = true;
    state.present = current;
    state.future = [];
    updateButtons();
  }, [current, interacting, historyLimit, activeId]);

  function restore(direction: 'past' | 'future') {
    if (locked || interacting) return;
    const state = history.current;
    const next = state[direction].pop();
    if (!next) return;
    const extraction = direction === 'past' ? state.present.timeline : next.timeline;
    const child = extraction && extractions.current.get(extraction);
    if (child) {
      const { tabs } = app.timelineBook;
      const currentTab = tabs.find((tab) => tab.id === child.id);
      // 仅随撤销移走未经独立编辑、未被其他时间线使用的新子草稿。
      if (
        direction === 'past' &&
        currentTab === child &&
        !tabs.some((tab) => tab.draft?.timeline.nested?.some((instance) => instance.sourceId === child.id))
      ) {
        app.setTimelineBook({ ...app.timelineBook, tabs: tabs.filter((tab) => tab !== child) });
      } else if (direction === 'future' && !currentTab) {
        app.setTimelineBook({ ...app.timelineBook, tabs: [...tabs, child] });
      }
    }
    batch.current = pendingBatch.current = null;
    const opposite = state[direction === 'past' ? 'future' : 'past'];
    opposite.push(state.present);
    if (opposite.length > historyLimit) opposite.shift();
    state.present = next;
    input.current = null;
    if (
      next.timeline !== timeline ||
      next.assets !== assets ||
      JSON.stringify(next.editing.automation) !== JSON.stringify(editing.automation)
    )
      playback.command('pause');
    app.setTimeline(next.timeline);
    app.setEditing(next.editing);
    app.setSubtitles(next.subtitles);
    // 共享素材和模板参数不能被另一条时间线的旧撤销记录覆盖。
    if (app.timelineBook.tabs.length === 1) {
      app.setAssets(next.assets);
      app.setTranscript(next.transcript);
      app.setParamsText(next.paramsText);
      app.setAiSource(next.aiSource);
    } else {
      state.present = { ...next, assets, transcript, paramsText, aiSource };
    }
    updateButtons();
  }

  function currentBatch() {
    const item = batch.current;
    return Boolean(
      item &&
      item.generation === app.editorProject.generation &&
      history.current.present === item.after &&
      current === item.after &&
      history.current.past.at(-1) === item.before
    );
  }

  return {
    ...available,
    historyLimit,
    canUndo: available.undoCount > 0,
    canRedo: available.redoCount > 0,
    extract(
      book: EditorController['timelineBook'],
      sourceId: string,
      timeline: NonNullable<Edit['timeline']>
    ) {
      const child = book.tabs.find((tab) => tab.id === sourceId);
      if (!child?.draft || book.activeId !== activeId) throw Error('子序列草稿已失效，请重新选择复合片段。');
      extractions.current.set(timeline, child);
      app.setTimelineBook(book);
      app.setTimeline(timeline);
    },
    saveLimit(value: number) {
      if (!Number.isInteger(value) || value < 1 || value > maxHistoryLimit)
        throw Error(`请输入 1 到 ${maxHistoryLimit} 之间的整数。`);
      try {
        localStorage.setItem(limitKey, String(value));
      } catch {
        throw Error('无法保存撤销步数，请检查本机存储后重试。');
      }
      for (const state of [history.current, ...histories.current.values()]) {
        state.past = state.past.slice(-value);
        state.future = state.future.slice(-value);
      }
      setHistoryLimit(value);
      updateButtons();
    },
    applyImport(next: Edit['assets'], nextTimeline = history.current.present.timeline) {
      pendingBatch.current = {
        before: history.current.present,
        assets: next,
        timeline: nextTimeline,
        generation: app.editorProject.generation,
      };
      app.setAssets(next);
      if (nextTimeline !== history.current.present.timeline) app.setTimeline(nextTimeline);
    },
    canUndoImport: currentBatch(),
    undoImport() {
      if (currentBatch()) restore('past');
    },
    undo: () => restore('past'),
    redo: () => restore('future'),
    onFocusCapture(event: FocusEvent<HTMLElement>) {
      input.current = event.target.matches('textarea,input[type="text"],input[type="number"]')
        ? { changed: false }
        : null;
    },
    onBlurCapture() {
      input.current = null;
    },
  };
}
