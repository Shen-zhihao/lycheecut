// 文稿行内校字，只改对应字幕，保留相邻片段与原声时码。
import { useState } from 'react';
import { Button, Icon, Textarea } from '@/components/ui';
import { withCaptionWords } from '@/components/CaptionEditor/lib/captionWords';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { normalizeCaptions } from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import './style.css';
type Props = {
  app: EditorController;
  caption: EditorController['editing']['captions'][number];
  locked: boolean;
};
export default function ScriptLine({ app, caption, locked }: Props) {
  const [drafts, setDrafts] = useState<Record<string, { original: string; text: string; error: string }>>({});
  const saved = drafts[caption.id];
  const draft = saved?.original === caption.text ? saved : undefined;
  const text = draft?.text ?? caption.text;
  const error = draft?.error ?? '';
  function update(value: string, message = '') {
    setDrafts((previous) => {
      const next = { ...previous };
      if (value === caption.text && !message) delete next[caption.id];
      else next[caption.id] = { original: caption.text, text: value, error: message };
      return next;
    });
  }
  function setError(message: string) {
    update(text, message);
  }
  const changed = text !== caption.text;
  function commit() {
    if (locked || !changed) return;
    if (!text.trim()) {
      setError('字幕不能为空');
      return;
    }
    if (text.length > 2000) {
      setError('单句字幕最多 2000 个字符');
      return;
    }
    try {
      const captions = normalizeCaptions(
        app.editing.captions.map((item) => (item.id === caption.id ? { ...item, text } : item))
      );
      app.setEditing(
        withCaptionWords({ ...app.editing, captions }, app.captionProblem ? undefined : app.speech)
      );
      update(caption.text);
    } catch {
      setError('请检查字幕文字和时间后再更新。');
    }
  }
  function restore() {
    update(caption.text);
  }
  return (
    <div className="script-correction" data-editor-shortcuts="off">
      <Icon name="text" size={16} />
      <Textarea
        aria-label="修改当前字幕"
        value={text}
        disabled={locked}
        rows={1}
        onChange={(e) => update(e.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            commit();
          }
          if (event.key === 'Escape' && changed) {
            event.preventDefault();
            event.stopPropagation();
            restore();
          }
        }}
      />
      {changed && <Button size="sm" variant="ghost" onClick={restore} label="还原" disabled={locked} />}
      <Button label="更新字幕" variant="secondary" size="sm" onClick={commit} disabled={!changed || locked} />
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
