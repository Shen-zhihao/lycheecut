// 节目监视器的视频示波器入口与本机 SDR 观测面板。
import { useId, useRef, useState } from 'react';
import { Button, Icon, IconButton, Popover, Switch, Tabs } from '@/components/ui';
import type { EditorPlayback } from '@/hooks/useEditorPlayback';
import { ScopeChart } from '@/pages/smartEdit/components/VideoScopes/components/ScopeChart';
import { scopeViews, type ScopeView } from '@/pages/smartEdit/components/VideoScopes/data/scopeViews';
import { useVideoScopes } from '@/pages/smartEdit/components/VideoScopes/hooks/useVideoScopes';
import './style.css';

type VideoScopesProps = { playback: EditorPlayback; previewUrl: string };
const viewItems = scopeViews.map(({ value, label }) => ({ value, label }));

export default function VideoScopes({ playback, previewUrl }: VideoScopesProps) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<ScopeView>('waveform');
  const id = useId();
  const panelId = id + '-chart';
  const { ready, live, setLive, status, signal, sample } = useVideoScopes(playback, previewUrl, open);
  const { playing, error, frame } = playback.state;
  let message: string;
  if (!previewUrl) message = '请先加载节目预览';
  else if (error || playback.captionError || status === 'failed') message = '取样不可用，请检查节目预览';
  else if (!ready) message = '等待预览画面';
  else if (status === 'sampling') message = '正在取样';
  else if (!playing) message = signal && signal.frame !== frame ? '已暂停 · 上次取样' : '预览已暂停';
  else if (live) message = '实时采样 ≤ 2 Hz';
  else message = signal ? '已冻结读数' : '实时采样已关闭';
  return (
    <>
      <IconButton
        ref={anchor}
        size="sm"
        variant="ghost"
        label="视频示波器"
        icon={<Icon name="chart" size={16} />}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-pressed={open}
        onClick={() => setOpen(!open)}
      />
      <Popover
        anchor={anchor}
        id={id}
        label="视频示波器"
        open={open}
        onClose={() => setOpen(false)}
        initialFocus="[aria-selected=true]"
        align="end"
        width={436}
        maxHeight={620}
      >
        <div className="video-scopes" data-editor-shortcuts="off">
          <div className="video-scope-header">
            <strong>视频示波器</strong>
            <Switch label="实时采样" value={live} onChange={setLive} />
            <IconButton
              label="关闭视频示波器"
              icon={<Icon name="x" />}
              variant="ghost"
              size="sm"
              onClick={() => {
                setOpen(false);
                anchor.current?.focus();
              }}
            />
          </div>
          <Tabs
            label="示波器类型"
            panelId={panelId}
            value={view}
            items={viewItems}
            onChange={setView}
            size="sm"
          />
          <ScopeChart id={panelId} view={view} fps={playback.state.fps} signal={signal} message={message} />
          <div className="video-scope-actions">
            <span>{signal ? message : '192 × 108 · SDR'}</span>
            {ready && (
              <>
                {!playing && (
                  <Button size="sm" label="取样当前帧" onClick={sample} disabled={status === 'sampling'} />
                )}
                <IconButton
                  variant="secondary"
                  size="sm"
                  label={playing ? '暂停预览' : '播放预览'}
                  icon={<Icon name={playing ? 'pause' : 'play'} />}
                  onClick={() => playback.command(playing ? 'pause' : 'play')}
                />
              </>
            )}
          </div>
          <p>仅观测 SDR 预览视频层，按 Rec.709 估算。缩采样不含独立字幕，无法判断 HDR 或成片峰值。</p>
        </div>
      </Popover>
    </>
  );
}
