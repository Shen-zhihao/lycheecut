// 编辑字幕文字、时间和样式，不改变音视频剪辑点。
import { useEffect, useMemo, useState } from 'react';
import { withCaptionWords } from '@/components/CaptionEditor/lib/captionWords';
import { BusyButton } from '@/components/Loading';
import { TimeInput } from '@/components/TemplateItemProperties';
import TranscriptionDownload from '@/components/TranscriptionDownload';
import { Button, Input, Selector, Textarea } from '@/components/ui';
import { transcriptSource } from '@/domain/multitrack';
import type { EditorPlayback } from '@/hooks/useEditorPlayback';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { timeText } from '@/templateEditing';
import { extendedOutput } from '../../../../packages/renderer/runtime/automation.js';
import { captionDisplayEnd } from '../../../../packages/renderer/runtime/caption-layer.js';
import { captionHighlightColor, normalizeCaptions } from '../../../../packages/renderer/runtime/editing.js';

export default function CaptionEditor({
  app,
  playback,
  locked,
  selectedId,
  onSelected,
}: {
  app: EditorController;
  playback: EditorPlayback;
  locked: boolean;
  selectedId?: string;
  onSelected?: (id: string) => void;
}) {
  const [local, setLocal] = useState('');
  const [error, setError] = useState('');
  const [fontSizeDraft, setFontSizeDraft] = useState(() => String(app.editing.caption_style.font_size));
  const { editing, setEditing } = app;
  const style = editing.caption_style;
  const mode = style.word_mode ?? 'sentence';
  const speech = app.timelineActive && !app.captionProblem && !app.speechError ? app.speech : undefined;
  const synced = useMemo(() => withCaptionWords(editing, speech), [editing, speech]);
  // 保留超出新片尾的条目，方便用户在时间线缩短后重新定位。
  const captions = useMemo(
    () =>
      synced.captions.map((caption) => ({
        ...caption,
        start: extendedOutput(app.timeMap, caption.start),
        end: extendedOutput(app.timeMap, caption.end),
      })),
    [synced.captions, app.timeMap]
  );
  const selected = captions.find((caption) => caption.id === (selectedId || local)) ?? captions[0];
  const timedCount = captions.filter((caption) => caption.word_timing).length;
  useEffect(() => {
    setFontSizeDraft(String(style.font_size));
  }, [style.font_size]);
  const overlaps = captions.filter((caption, index) => captionDisplayEnd(captions, index) < caption.end);
  const outside = captions.find((caption) => caption.end > app.timeMap.duration + 0.000001);
  const source = app.timelineActive && app.timeline ? transcriptSource(app.timeline, app.assets) : undefined;
  function locate(id: string, start: number) {
    setLocal(id);
    onSelected?.(id);
    playback.seek(
      Math.max(
        0,
        Math.min(
          Math.round(start * playback.state.fps),
          Math.ceil(app.timeMap.duration * playback.state.fps) - 1
        )
      )
    );
  }
  const [draftText, setDraftText] = useState(selected?.text || '');
  useEffect(() => {
    setDraftText(selected?.text || '');
    setError('');
  }, [selected?.id, selected?.text]);
  function patch(value: { text?: string; start?: number; end?: number }) {
    if (!selected) return;
    try {
      const next = { ...selected, ...value };
      if (
        next.end <= next.start ||
        next.start < 0 ||
        next.end > app.timeMap.duration + 0.000001 ||
        !next.text.trim()
      ) {
        throw Error('字幕须有文字，起止时间须位于视频内，结束须晚于开始。');
      }
      const revised = normalizeCaptions(
        editing.captions.map((caption) =>
          caption.id === next.id
            ? {
                ...caption,
                text: next.text,
                start: value.start === undefined ? caption.start : app.timeMap.toSource(next.start),
                end: value.end === undefined ? caption.end : app.timeMap.toSource(next.end),
              }
            : caption
        )
      );
      setEditing((old) => withCaptionWords({ ...old, captions: revised }, speech));
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '请核对字幕文字和时间。');
    }
  }
  function paint(value: Partial<typeof style>) {
    setEditing((old) => {
      const updated = { ...old, caption_style: { ...old.caption_style, ...value } };
      return value.word_mode ? withCaptionWords(updated, speech) : updated;
    });
  }
  return (
    <>
      {app.transcribing && !app.timelineActive && (
        <Button size="sm" label="取消转写" onClick={app.cancelTranscription} />
      )}
      <fieldset className="caption-editor" disabled={locked}>
        <div className="section-heading">
          <h3>完整字幕</h3>
          <BusyButton
            title={app.canTranscribe ? undefined : '请添加有原声的视频，并检查主轨是否静音或隐藏'}
            className="button small secondary"
            busy={app.transcribing}
            disabled={locked || app.transcribing || !app.canTranscribe || app.renderMode === 'export'}
            onClick={() => app.run(app.transcribeMain)}
          >
            {app.transcribing && app.render?.stage !== 'download-model'
              ? app.speechProgress || '本地转写中…'
              : '本地转写'}
          </BusyButton>
        </div>
        {app.transcribing && app.render?.stage === 'download-model' && (
          <TranscriptionDownload percent={app.render.percent} />
        )}
        <label className="check">
          <Input
            type="checkbox"
            checked={app.subtitles}
            onChange={(e) => app.setSubtitles(e.target.checked)}
          />
          显示字幕（预览与导出）
        </label>
        <Selector
          label="字幕显示方式"
          size="sm"
          value={mode}
          disabled={locked}
          options={[
            { value: 'sentence', label: '整句' },
            { value: 'highlight', label: '逐词点亮', description: '只高亮正在读的词' },
            { value: 'reveal', label: '逐词显现', description: '读到哪个词，就显示到哪里' },
          ]}
          onChange={(value) => {
            if (value === 'highlight')
              paint({ word_mode: value, highlight_color: style.highlight_color ?? captionHighlightColor });
            else if (value === 'sentence' || value === 'reveal') paint({ word_mode: value });
          }}
        />
        {mode === 'highlight' && (
          <label>
            高亮颜色
            <Input
              type="color"
              value={style.highlight_color ?? captionHighlightColor}
              onChange={(event) => paint({ highlight_color: event.target.value })}
            />
          </label>
        )}
        {mode !== 'sentence' && captions.length > 0 && (
          <p className="helper" role="status">
            {timedCount ? `已为 ${timedCount} 句匹配逐词时间。` : '暂未匹配到准确的逐词时间。'}
            {timedCount < captions.length && `${captions.length - timedCount} 句按整句显示。`}
            {app.timelineActive && !speech && !app.captionProblem && '可通过本地转写获取逐词时间。'}
          </p>
        )}
        <details className="property-group">
          <summary>字幕样式</summary>
          <div>
            <label>
              字号
              <Input
                type="number"
                min="18"
                max="120"
                step="1"
                value={fontSizeDraft}
                onChange={(e) => {
                  const draft = e.target.value;
                  setFontSizeDraft(draft);
                  const n = Number(draft);
                  if (/^\d+$/.test(draft) && n >= 18 && n <= 120) paint({ font_size: n });
                }}
                onBlur={() => {
                  const n = Number(fontSizeDraft);
                  if (!/^\d+$/.test(fontSizeDraft) || n < 18 || n > 120)
                    setFontSizeDraft(String(style.font_size));
                }}
              />
            </label>
            <label>
              文字颜色
              <Input type="color" value={style.color} onChange={(e) => paint({ color: e.target.value })} />
            </label>
            {(['x', 'y'] as const).map((key) => (
              <label key={key}>
                {key === 'x' ? '水平位置' : '垂直位置'} · {style[key]}%
                <Input
                  type="range"
                  min="5"
                  max="95"
                  step="1"
                  value={style[key]}
                  onChange={(e) => paint({ [key]: +e.target.value })}
                />
              </label>
            ))}
            <label>
              描边宽度
              <Input
                type="number"
                min="0"
                max="12"
                step="1"
                value={style.outline_width}
                onChange={(e) => {
                  const n = e.target.valueAsNumber;
                  if (Number.isFinite(n) && n >= 0 && n <= 12) paint({ outline_width: n });
                }}
              />
            </label>
            <label>
              描边颜色
              <Input
                type="color"
                value={style.outline_color}
                onChange={(e) => paint({ outline_color: e.target.value })}
              />
            </label>
            <label className="check">
              <Input
                type="checkbox"
                checked={style.background}
                onChange={(e) => paint({ background: e.target.checked })}
              />
              半透明背景
            </label>
          </div>
        </details>
        {app.captionProblem && (
          <div className="notice warn" role="alert">
            {app.captionProblem}
            {outside ? (
              <Button size="sm" onClick={() => locate(outside.id, outside.start)}>
                定位越界字幕
              </Button>
            ) : (
              source && (
                <Button
                  size="sm"
                  onClick={() => app.setTimeline((old) => old && { ...old, transcriptSource: source })}
                >
                  已核对时间
                </Button>
              )
            )}
          </div>
        )}
        {overlaps.length > 0 && (
          <p className="notice warn" role="status">
            有 {overlaps.length}{' '}
            句字幕重叠。预览和导出会在后句开始时结束前句，原时码保留。可在下方选择标记的字幕校正。
          </p>
        )}
        {selected && selected.end > app.timeMap.duration + 0.000001 && app.timeMap.duration > 0 && (
          <Button
            size="sm"
            onClick={() => {
              const start = Math.max(
                0,
                Math.min(
                  playback.state.frame / playback.state.fps,
                  app.timeMap.duration - 1 / playback.state.fps
                )
              );
              patch({ start, end: Math.min(app.timeMap.duration, start + selected.end - selected.start) });
            }}
          >
            将本句移到播放头并裁至片尾
          </Button>
        )}
        {!captions.length ? (
          <p className="helper">尚无完整字幕。可在本地转写有声素材，或从已有项目按分段带入。</p>
        ) : (
          <>
            <h3>字幕 · {captions.length} 句</h3>
            <div className="caption-list">
              {captions.map((caption, index) => {
                const displayEnd = captionDisplayEnd(captions, index);
                return (
                  <Button
                    className={selected?.id === caption.id ? 'selected' : ''}
                    key={caption.id}
                    onClick={() => locate(caption.id, caption.start)}
                  >
                    <span>
                      {index + 1}. {caption.text}
                    </span>
                    <small>
                      {timeText(caption.start)} — {timeText(caption.end)}
                      {displayEnd < caption.end &&
                        (displayEnd === caption.start
                          ? ' · 同时起句，前句不显示'
                          : ' · 重叠，显示至 ' + timeText(displayEnd))}
                      {caption.end > app.timeMap.duration + 0.000001 && ' · 超出片尾'}
                      {mode !== 'sentence' &&
                        !caption.word_timing &&
                        displayEnd > caption.start &&
                        ' · 整句显示'}
                    </small>
                  </Button>
                );
              })}
            </div>
            {selected && (
              <div className="caption-correction">
                <label>
                  本句文字
                  <Textarea
                    rows={3}
                    value={draftText}
                    onChange={(event) => {
                      const text = event.target.value;
                      setDraftText(text);
                      if (text.trim()) patch({ text });
                    }}
                    onBlur={() => {
                      if (!draftText.trim()) {
                        setDraftText(selected.text);
                        setError('字幕文字不能为空，已保留原文。');
                      }
                    }}
                  />
                </label>
                <div className="item-time-fields">
                  <TimeInput
                    label="字幕开始"
                    value={selected.start}
                    fps={playback.state.fps}
                    change={(start) => patch({ start })}
                  />
                  <TimeInput
                    label="字幕结束"
                    value={selected.end}
                    fps={playback.state.fps}
                    change={(end) => patch({ end })}
                  />
                </div>
              </div>
            )}
          </>
        )}
        {error && (
          <p className="notice err" role="alert">
            {error}
          </p>
        )}
      </fieldset>
    </>
  );
}
