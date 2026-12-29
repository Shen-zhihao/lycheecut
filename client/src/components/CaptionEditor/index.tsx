// 编辑字幕文字、时间和样式，不改变音视频剪辑点。
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { CaptionTrackDialog } from '@/components/CaptionEditor/components/CaptionTrackDialog';
import { withCaptionWords } from '@/components/CaptionEditor/lib/captionWords';
import { BusyButton } from '@/components/Loading';
import { TimeInput } from '@/components/TemplateItemProperties';
import TranscriptionDownload from '@/components/TranscriptionDownload';
import { Button, Input, Selector, Textarea } from '@/components/ui';
import { transcriptSource } from '@/domain/multitrack';
import type { EditorPlayback } from '@/hooks/useEditorPlayback';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import {
  captionHighlightColor,
  captionDisplayEnd,
  maxLanguageCaptionTracks,
  normalizeCaptionTracks,
  extendedOutput,
  normalizeCaptions,
} from '@/pages/smartEdit/lib/timelineInteraction/runtime';
import { timeText } from '@/templateEditing';
import './style.css';

export default function CaptionEditor({
  app,
  playback,
  locked,
  selectedId,
  languageSelection,
  onSelected,
}: {
  app: EditorController;
  playback: EditorPlayback;
  locked: boolean;
  selectedId?: string;
  languageSelection?: { trackId: string; captionId: string };
  onSelected?: (id: string) => void;
}) {
  const [primaryCaptionId, setPrimaryCaptionId] = useState('');
  const [trackCaptionId, setTrackCaptionId] = useState('');
  const [trackId, setTrackId] = useState('primary');
  const [dialog, setDialog] = useState<'import' | 'edit'>();
  const [error, setError] = useState('');
  const [fontSizeDraft, setFontSizeDraft] = useState(() => String(app.editing.caption_style.font_size));
  const { editing, setEditing } = app;
  const fps = app.timelineActive && app.timeline ? app.timeline.fps : playback.state.fps;
  const tracks = editing.caption_tracks ?? [];
  const track = tracks.find((item) => item.id === trackId);
  const atLimit = tracks.length >= maxLanguageCaptionTracks;
  const canImport = !locked && !atLimit && app.timeMap.duration > 0;
  useLayoutEffect(() => {
    setTrackId('primary');
    setPrimaryCaptionId('');
    setTrackCaptionId('');
    setDialog(undefined);
  }, [app.editorProject.generation, app.timelineBook.activeId, app.timelineActive, app.template.id]);
  useEffect(() => {
    if (locked || (dialog === 'import' && !canImport) || (dialog === 'edit' && !track)) setDialog(undefined);
  }, [locked, canImport, dialog, track]);
  useLayoutEffect(() => {
    if (languageSelection) {
      setTrackId(languageSelection.trackId);
      setTrackCaptionId(languageSelection.captionId);
    }
  }, [languageSelection]);
  useEffect(() => {
    if (selectedId) setTrackId('primary');
  }, [selectedId]);
  const style = editing.caption_style;
  const mode = track ? 'sentence' : (style.word_mode ?? 'sentence');
  const speech = app.timelineActive && !app.captionProblem && !app.speechError ? app.speech : undefined;
  const sourceCaptions = useMemo(
    () => track?.captions ?? withCaptionWords(editing, speech).captions,
    [track, editing, speech]
  );
  // 保留超出新片尾的条目，方便用户在时间线缩短后重新定位。
  const captions = useMemo(
    () =>
      sourceCaptions.map((caption) => ({
        ...caption,
        start: extendedOutput(app.timeMap, caption.start),
        end: extendedOutput(app.timeMap, caption.end),
      })),
    [sourceCaptions, app.timeMap]
  );
  const activeCaptionId = track ? trackCaptionId : selectedId || primaryCaptionId;
  const selected = captions.find((caption) => caption.id === activeCaptionId) ?? captions[0];
  const timedCount = captions.filter((caption) => caption.word_timing).length;
  useEffect(() => {
    setFontSizeDraft(String(style.font_size));
  }, [style.font_size]);
  const overlaps = captions.filter((caption, index) => captionDisplayEnd(captions, index) < caption.end);
  const outside = captions.find((caption) => caption.end > app.timeMap.duration + 0.000001);
  const source = app.timelineActive && app.timeline ? transcriptSource(app.timeline, app.assets) : undefined;
  function locate(id: string, start: number) {
    if (track) setTrackCaptionId(id);
    else {
      setPrimaryCaptionId(id);
      onSelected?.(id);
    }
    playback.seek(
      Math.max(
        0,
        Math.min(
          track ? Math.ceil(start * fps - 1e-6) : Math.round(start * fps),
          Math.ceil(app.timeMap.duration * fps) - 1
        )
      )
    );
  }
  const [draftText, setDraftText] = useState(selected?.text || '');
  useLayoutEffect(() => {
    setDraftText(selected?.text || '');
    setError('');
  }, [track?.id, selected?.id, selected?.text]);
  function patch(value: { text?: string; start?: number; end?: number }) {
    if (!selected) return;
    try {
      const next = { ...selected, ...value };
      if (next.text.length > 2000) throw Error('本句超过 2000 个字符，请缩短后再保存。原文已保留。');
      if (
        next.end <= next.start ||
        next.start < 0 ||
        next.end > app.timeMap.duration + 0.000001 ||
        !next.text.trim()
      ) {
        throw Error('字幕须有文字，起止时间须位于视频内，结束须晚于开始。');
      }
      const revised = normalizeCaptions(
        (track?.captions ?? editing.captions).map((caption) =>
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
      if (track) {
        setEditing((old) => ({
          ...old,
          caption_tracks: old.caption_tracks?.map((item) =>
            item.id === track.id ? { ...item, captions: revised } : item
          ),
        }));
      } else setEditing((old) => withCaptionWords({ ...old, captions: revised }, speech));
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
        <div className="caption-track-actions">
          <Button size="sm" disabled={!canImport} onClick={() => setDialog('import')}>
            导入 SRT
          </Button>
          <span>
            {tracks.length} / {maxLanguageCaptionTracks} 条语言轨
          </span>
        </div>
        {!canImport && !locked && (
          <p className="helper">{atLimit ? '语言轨已满，请先移除一轨。' : '请先添加有时长的素材。'}</p>
        )}
        {!locked && dialog && (dialog === 'import' ? canImport : track) && (
          <CaptionTrackDialog
            track={dialog === 'edit' ? track : undefined}
            timeMap={app.timeMap}
            fps={fps}
            onClose={() => setDialog(undefined)}
            onSave={(updated) => {
              const revised = normalizeCaptionTracks(
                dialog === 'import'
                  ? [...tracks, updated]
                  : tracks.map((item) => (item.id === updated.id ? updated : item))
              );
              setEditing((current) => ({ ...current, caption_tracks: revised }));
              if (dialog === 'import') {
                setTrackId(updated.id);
                setTrackCaptionId('');
              }
              setDialog(undefined);
            }}
            onRemove={() => {
              if (!track) return;
              setEditing((current) => ({
                ...current,
                caption_tracks: current.caption_tracks?.filter((item) => item.id !== track.id),
              }));
              setTrackId('primary');
              setTrackCaptionId('');
              setDialog(undefined);
            }}
          />
        )}
        <label className="check">
          <Input
            type="checkbox"
            checked={app.subtitles}
            onChange={(e) => app.setSubtitles(e.target.checked)}
          />
          显示字幕（预览与导出）
        </label>
        {(tracks.length > 0 || editing.caption_primary_enabled !== undefined) && (
          <>
            <Selector
              label="编辑字幕轨"
              size="sm"
              disabled={locked}
              value={track?.id ?? 'primary'}
              options={[
                {
                  value: 'primary',
                  label: '主字幕',
                  description:
                    (editing.caption_primary_enabled === false ? '已隐藏' : '已显示') + ' · 文稿与逐词时码',
                },
                ...tracks.map((item) => ({
                  value: item.id,
                  label: item.label + ' · ' + item.language,
                  description: (item.enabled ? '已显示' : '已隐藏') + ' · ' + item.captions.length + ' 句',
                })),
              ]}
              onChange={(id) => {
                setTrackId(id);
                setTrackCaptionId('');
              }}
            />
            <div className="caption-track-actions">
              <label className="check">
                <Input
                  type="checkbox"
                  checked={track ? track.enabled : editing.caption_primary_enabled !== false}
                  onChange={(event) => {
                    const enabled = event.currentTarget.checked;
                    setEditing((current) =>
                      track
                        ? {
                            ...current,
                            caption_tracks: current.caption_tracks?.map((item) =>
                              item.id === track.id ? { ...item, enabled } : item
                            ),
                          }
                        : { ...current, caption_primary_enabled: enabled }
                    );
                  }}
                />
                显示本轨
              </label>
              {track && (
                <Button size="sm" onClick={() => setDialog('edit')}>
                  管理本轨
                </Button>
              )}
            </div>
            <p className="helper">
              {app.subtitles
                ? '开启多轨时，语言字幕在主字幕上方整句叠放。'
                : '字幕总开关已关闭。开启后可预览所选轨道。'}
              {track && '文稿、逐词时码和本地转写仅用于主字幕。'}
            </p>
          </>
        )}
        {!track && (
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
        )}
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
        {(track ? outside : app.captionProblem) && (
          <div className="notice warn" role="alert">
            {track ? '本轨有字幕超出片尾，请调整时间。' : app.captionProblem}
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
              const start = Math.max(0, Math.min(playback.state.frame / fps, app.timeMap.duration - 1 / fps));
              patch({ start, end: Math.min(app.timeMap.duration, start + selected.end - selected.start) });
            }}
          >
            将本句移到播放头并裁至片尾
          </Button>
        )}
        {!captions.length ? (
          <p className="helper">
            {track ? '本轨暂无字幕。' : '尚无完整字幕。可在本地转写有声素材，或导入 SRT 作为独立语言轨。'}
          </p>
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
              <div className="caption-correction" key={(track?.id ?? 'primary') + ':' + selected.id}>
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
                    fps={fps}
                    change={(start) => patch({ start })}
                  />
                  <TimeInput
                    label="字幕结束"
                    value={selected.end}
                    fps={fps}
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
