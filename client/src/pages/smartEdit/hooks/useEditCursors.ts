// 只根据当前工程已经应用的改动启动光标回放，布局偏好不写入工程。
import { useEffect, useLayoutEffect, useState } from 'react';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import {
  cursorSettingsKey,
  cursorSteps,
  exampleSteps,
  readCursorSettings,
  type CursorSettings,
  type CursorStep,
  type OnApplied,
} from '@/pages/smartEdit/lib/editCursors';
type Run = {
  steps: CursorStep[];
  agent?: string;
  example: boolean;
  timeline: EditorController['timeline'];
  tab: string;
};
type Scope = Pick<EditorController, 'timeline' | 'editing' | 'subtitles' | 'timelineBook' | 'setNotice'>;
export function useEditCursors(app: Scope) {
  const [settings, setSettings] = useState(() => {
    try {
      return readCursorSettings(localStorage.getItem(cursorSettingsKey));
    } catch {
      return readCursorSettings(null);
    }
  });
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [run, setRun] = useState<Run>();
  const tab = app.timelineBook.activeId;
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setReduced(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  function update(next: CursorSettings) {
    setSettings(next);
    if (!next.enabled) setRun(undefined);
    try {
      localStorage.setItem(cursorSettingsKey, JSON.stringify(next));
    } catch {
      app.setNotice('剪辑动效设置仅在本次打开期间生效。');
    }
  }
  const onApplied: OnApplied = (result, hint) => {
    if (!settings.enabled || reduced || document.hidden) return;
    const steps = cursorSteps(app, result, hint);
    if (steps.length) setRun({ steps, agent: hint?.agent, example: false, timeline: result.timeline, tab });
  };
  const valid = run && tab === run.tab && app.timeline === run.timeline && settings.enabled && !reduced;
  useLayoutEffect(() => {
    if (run && !valid) setRun(undefined);
  }, [run, valid]);
  return {
    settings,
    reduced,
    update,
    onApplied,
    run: valid ? run : undefined,
    sample: () => {
      if (!reduced && settings.enabled)
        setRun({ steps: exampleSteps(), example: true, timeline: app.timeline, tab });
    },
    stop: () => setRun(undefined),
  };
}
