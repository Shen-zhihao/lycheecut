// 在本地读取并预检 SRT，确认语言和标签后一次性加入当前时间线。
import { useLayoutEffect, useRef, useState } from 'react';
import { readSrtFile } from '@/components/CaptionEditor/lib/srtImport';
import { Button, FormDialog, Input, TextInput } from '@/components/ui';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

type LanguageCaptionTrack = NonNullable<EditorController['editing']['caption_tracks']>[number];

export function CaptionTrackDialog({
  track,
  timeMap,
  fps,
  onSave,
  onClose,
  onRemove,
}: {
  track?: LanguageCaptionTrack;
  timeMap: EditorController['timeMap'];
  fps: number;
  onSave: (track: LanguageCaptionTrack) => void;
  onClose: () => void;
  onRemove: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [language, setLanguage] = useState(track?.language ?? '');
  const [label, setLabel] = useState(track?.label ?? '');
  const [confirming, setConfirming] = useState(false);
  const [file, setFile] = useState<File>();
  const [imported, setImported] = useState<LanguageCaptionTrack['captions']>();
  const captions = track?.captions ?? imported;
  const [error, setError] = useState('');

  useLayoutEffect(() => {
    if (!file) return;
    // 文件或工程时钟变化后，重新预检结束前不能提交上一次换算的字幕。
    setImported(undefined);
    setError('');
    let cancelled = false;
    void readSrtFile(file, timeMap, fps).then(
      (result) => {
        if (!cancelled) setImported(result);
      },
      (reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : '读取失败，请重新选择字幕文件。');
      }
    );
    return () => {
      cancelled = true;
    };
  }, [file, timeMap, fps]);

  function save() {
    if (!captions) return;
    try {
      onSave({
        id: track?.id ?? crypto.randomUUID(),
        label: label.trim() || language.trim(),
        language: language.trim(),
        enabled: track?.enabled ?? true,
        captions,
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '请核对字幕轨信息。');
    }
  }

  if (track && confirming)
    return (
      <FormDialog
        title="移除字幕轨"
        role="alertdialog"
        size="compact"
        height="content"
        viewKey="remove"
        onClose={() => setConfirming(false)}
        actions={
          <>
            <Button onClick={() => setConfirming(false)}>取消移除</Button>
            <Button variant="destructive" onClick={onRemove}>
              确认移除
            </Button>
          </>
        }
      >
        <p className="caption-track-message">
          将从当前时间线移除「{track.label}」的 {track.captions.length} 句字幕。原始文件会保留。
        </p>
      </FormDialog>
    );
  return (
    <FormDialog
      title={track ? '管理字幕轨' : '导入 SRT 字幕'}
      size="compact"
      height="content"
      onClose={onClose}
      feedback={error}
      actions={
        <>
          {track && (
            <Button variant="destructive" onClick={() => setConfirming(true)}>
              移除字幕轨
            </Button>
          )}
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={!captions || !language.trim()} onClick={save}>
            {track ? '保存修改' : '添加字幕轨'}
          </Button>
        </>
      }
    >
      <div className="caption-track-form" data-editor-shortcuts="off">
        {!track && (
          <>
            <Input
              type="file"
              accept=".srt"
              hidden
              ref={input}
              aria-label="选择 SRT 文件"
              onChange={(event) => {
                const selected = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (!selected) return;
                setFile(selected);
              }}
            />
            <Button onClick={() => input.current?.click()}>
              {file ? '重新选择 SRT 文件' : '选择 SRT 文件'}
            </Button>
            <p className="helper" role="status">
              {file
                ? file.name + (captions ? ' · 共 ' + captions.length + ' 句' : error ? '' : ' · 读取中…')
                : '按当前成片时码导入为新轨。支持 UTF-8 或带 BOM 的 UTF-16，最大 16 MB。'}
            </p>
          </>
        )}
        <label>
          语言代码
          <Input
            value={language}
            placeholder="例如 en、zh-Hans、ja"
            required
            onChange={(event) => setLanguage(event.currentTarget.value)}
          />
        </label>
        <TextInput label="轨道标签" value={label} placeholder="留空使用语言代码" onChange={setLabel} />
      </div>
    </FormDialog>
  );
}
