// 非模态调音台与时间线共用播放头和撤销历史，电平来自本机音频工作台。
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, HorizontalScroll, Icon, IconButton, Selector, Tabs } from '@/components/ui';
import { frameTime, type EditorPlayback } from '@/hooks/useEditorPlayback';
import { useWorkspaceDocument } from '@/hooks/useWorkspaceDocument';
import ChannelStrip from '@/pages/smartEdit/components/AudioMixer/components/ChannelStrip';
import ProcessorRack from '@/pages/smartEdit/components/AudioMixer/components/ProcessorRack';
import Equalizer from '@/pages/smartEdit/components/AudioMixer/components/Equalizer';
import Automation from '@/pages/smartEdit/components/AudioMixer/components/Automation';
import Routing from '@/pages/smartEdit/components/AudioMixer/components/Routing';
import ProgramMeter from '@/pages/smartEdit/components/AudioMixer/components/ProgramMeter';
import {
  applyMix,
  channelList,
  exportProblem,
  type Channel,
  type MixChange,
} from '@/pages/smartEdit/components/AudioMixer/lib/mixer';
import { mixerRequests, type MixerStatus } from '@/pages/smartEdit/components/AudioMixer/lib/mixer/requests';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import { exportWave, readMeters } from '@/pages/smartEdit/lib/audioWorkbench';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { editingRows } from '@/pages/smartEdit/lib/timelineInteraction';
import { useBindings } from '@/shortcuts/bindings';
import { matchesKey } from '@/shortcuts/keyCombo';
import './style.css';

interface AudioMixerProps {
  app: EditorController;
  editing: MultitrackEditing;
  playback: EditorPlayback;
  locked: boolean;
  onClose: () => void;
  focusTrackId?: string;
}

export default function AudioMixer({
  app,
  editing,
  playback,
  locked,
  onClose,
  focusTrackId,
}: AudioMixerProps) {
  const ownerDocument = useWorkspaceDocument();
  const bindings = useBindings();
  const bank = useRef<HTMLDivElement>(null);
  const rack = useRef<HTMLDivElement>(null);
  const session = useRef<ReturnType<typeof mixerRequests> | null>(null);
  const [status, setStatus] = useState<MixerStatus>({ phase: 'waiting', message: '等待测量' });
  const [selected, setSelected] = useState<string | null>(focusTrackId ?? null);
  const [view, setView] = useState<'effects' | 'eq' | 'automation' | 'route' | 'level'>('effects');
  const panelId = useId();
  const { t } = editing;
  const channels = useMemo(
    () => channelList(t, editingRows(t, app.assets, app.timeMap, '')),
    [t, app.assets, app.timeMap]
  );
  const current = channels.find((item) => item.id === selected) ?? channels[channels.length - 1];
  const stripOrder = JSON.stringify(channels.map(({ id }) => id));
  const { frame, playing } = playback.state;
  const duration = Math.max(1, Math.round(app.timeMap.sourceDuration * t.fps));
  const sourceFrame = Math.min(
    duration - 1,
    Math.max(0, Math.round(app.timeMap.toSource(frame / t.fps) * t.fps))
  );
  useLayoutEffect(() => {
    if (rack.current) rack.current.scrollTop = 0;
  }, [current.id, view]);
  const blocked =
    locked ||
    !app.timelineActive ||
    !app.timeline ||
    app.timeline !== t ||
    app.busy ||
    app.localFilesBusy ||
    app.analysisActivity.active ||
    app.transcribing ||
    app.storage.changing ||
    app.renderMode === 'export' ||
    !!(app.mcpActivity && app.mcpActivity !== 'connected');
  const measuring = status.phase === 'reading' || status.phase === 'waiting';
  const processing = status.phase === 'exporting' || status.phase === 'cancelling';
  const readOnly = blocked || app.editorProject.saving || !!editing.draft || processing;
  const disabled = readOnly || !!current.track?.locked;

  useLayoutEffect(() => {
    setSelected(focusTrackId ?? null);
  }, [focusTrackId, app.editorProject.generation, app.timelineBook.activeId]);
  useLayoutEffect(() => {
    const bankElement = bank.current;
    const strip = bankElement?.querySelector<HTMLElement>('.mix-strip[data-selected]');
    const master = bankElement?.querySelector<HTMLElement>('.mix-strip[data-master]');
    if (!bankElement || !strip || !master) return;
    // 主条吸附在右边时不属于轨道的可视宽度。只滚动通道区，避免带走时间线。
    const reveal = () => {
      const left = bankElement.getBoundingClientRect().left;
      const sticky =
        master !== strip && ownerDocument.defaultView?.getComputedStyle(master).position === 'sticky';
      const right = sticky ? master.getBoundingClientRect().left - 8 : left + bankElement.clientWidth;
      const bounds = strip.getBoundingClientRect();
      if (bounds.left < left) bankElement.scrollLeft += Math.floor(bounds.left - left);
      else if (bounds.right > right) bankElement.scrollLeft += Math.ceil(bounds.right - right);
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(bankElement);
    return () => observer.disconnect();
  }, [current.id, stripOrder, ownerDocument]);

  useLayoutEffect(() => {
    function escape(event: KeyboardEvent) {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        ownerDocument.querySelector('dialog[open],[data-popup-layer]')
      )
        return;
      if (
        ownerDocument.activeElement?.closest(
          'textarea,select,input:not([type="range"]):not([type="checkbox"]),[contenteditable="true"],[role="textbox"],[data-dragging="true"]'
        )
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
    ownerDocument.addEventListener('keydown', escape, true);
    return () => ownerDocument.removeEventListener('keydown', escape, true);
  }, [ownerDocument, onClose]);

  // 编辑器实例和播放帧会频繁更新。仅工程内容或可用状态变化时撤销旧快照。
  useLayoutEffect(() => {
    if (blocked || (!t.clips.length && !t.nested?.length)) {
      setStatus({ phase: 'idle', message: blocked ? '当前工程只读' : '时间线没有片段' });
      return;
    }
    const requests = mixerRequests(
      (signal) => readMeters(app, signal),
      (id, signal) => exportWave(app, id, signal),
      setStatus
    );
    session.current = requests;
    setStatus({ phase: 'waiting', message: '等待测量' });
    const timer = setTimeout(() => void requests.run(), 350);
    return () => {
      clearTimeout(timer);
      requests.dispose();
      session.current = null;
    };
  }, [app.editorRevision, app.editorProject.generation, app.timelineBook.activeId, t, blocked]);

  function change(channel: Channel, patch: MixChange) {
    if (readOnly || channel.track?.locked) return;
    app.setTimeline((timeline) => timeline && applyMix(timeline, channel.id, patch));
  }

  const problem = disabled
    ? current.track?.locked
      ? '轨道已锁定'
      : '工程暂不可编辑'
    : measuring
      ? '等待实测电平'
      : exportProblem(current, status.meters?.get(current.id));
  const message = status.message || (status.meters ? '实测峰值 · 保持 1 秒' : '无电平数据');
  const canCancel = status.phase === 'reading' || processing;
  return (
    <section
      className="audio-mixer"
      aria-label="调音台"
      style={{ width: Math.max(586, channels.length * 152 + 274) }}
      onKeyDown={(event) => {
        if (matchesKey(bindings.remove, event) || matchesKey(bindings.split, event)) event.stopPropagation();
      }}
    >
      <div className="mix-toolbar">
        <h2>
          <Icon name="mixer" size={17} />
          调音台
        </h2>
        <Selector
          label="当前混音通道"
          hideLabel
          size="sm"
          value={String(channels.indexOf(current))}
          options={channels.map(({ label }, index) => ({ label, value: String(index) }))}
          onChange={(value) => {
            const choice = channels.find((_, index) => String(index) === value);
            if (!choice) return;
            const body = bank.current?.parentElement;
            if (body) body.scrollTop = 0;
            setSelected(choice.id);
          }}
        />
        <time aria-label="调音台时码">{frameTime(frame, t.fps)}</time>
        <IconButton
          label={playing ? '调音台暂停' : '调音台播放'}
          icon={<Icon name={playing ? 'pause' : 'play'} />}
          variant="primary"
          size="sm"
          disabled={!playing && (!playback.mediaReady || blocked)}
          onClick={() => playback.command(playing ? 'pause' : 'play')}
        />
        <IconButton label="关闭调音台" variant="ghost" size="sm" icon={<Icon name="x" />} onClick={onClose} />
      </div>
      <div className="mix-body">
        <HorizontalScroll ref={bank} className="mix-bank" role="region" aria-label="混音通道条">
          {channels.map((channel) => (
            <ChannelStrip
              key={channel.id === null ? 'master' : 'track:' + channel.id}
              channel={channel}
              selected={current.id === channel.id}
              frame={frame}
              sourceFrame={sourceFrame}
              fps={t.fps}
              data={status.meters?.get(channel.id)}
              loading={measuring}
              disabled={readOnly || !!channel.track?.locked}
              select={() => setSelected(channel.id)}
              inspect={() => {
                setView(channel.mix.mixAutomation?.length ? 'automation' : 'effects');
                rack.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              }}
              change={(patch) => change(channel, patch)}
            />
          ))}
        </HorizontalScroll>
        <div className="mix-rack-area">
          <Tabs
            label="混音工具"
            size="sm"
            panelId={panelId}
            value={view}
            onChange={setView}
            items={[
              { value: 'effects', label: '效果' },
              { value: 'eq', label: '均衡' },
              { value: 'automation', label: '自动化' },
              { value: 'route', label: '路由' },
              { value: 'level', label: '响度' },
            ]}
          />
          <div
            id={panelId}
            ref={rack}
            role="tabpanel"
            className="mix-rack-content"
            key={current.id === null ? 'master' : 'strip:' + current.id}
          >
            {view === 'effects' && (
              <ProcessorRack
                channel={current}
                disabled={disabled}
                openEq={() => setView('eq')}
                change={(patch) => change(current, patch)}
              />
            )}
            {view === 'eq' && (
              <Equalizer
                value={current.mix.equalizer}
                disabled={disabled || !!current.mix.bypass}
                onChange={(equalizer) => change(current, { equalizer })}
              />
            )}
            {view === 'automation' && (
              <Automation
                channel={current}
                frame={sourceFrame}
                duration={duration}
                fps={t.fps}
                disabled={disabled || playing}
                seek={(point) => {
                  if (playback.mediaReady) {
                    playback.command('pause');
                    playback.seek(Math.round(app.timeMap.toOutput(point / t.fps) * t.fps));
                  }
                }}
                change={(patch) => change(current, patch)}
              />
            )}
            {view === 'route' && (
              <Routing
                channel={current}
                timeline={t}
                disabled={disabled}
                change={(patch) => change(current, patch)}
                select={setSelected}
                commit={(next) => {
                  if (!disabled) app.setTimeline((before) => (before === t ? next : before));
                }}
              />
            )}
            {view === 'level' && (
              <ProgramMeter report={status.loudness} seconds={frame / t.fps} loading={measuring} />
            )}
          </div>
        </div>
      </div>
      <div className="mix-footer">
        <div className="mix-status" data-failed={status.failed || undefined} role="status">
          <span title={message}>{message}</span>
          {status.phase === 'idle' && !status.failed && !blocked && problem && <small>{problem}</small>}
        </div>
        {canCancel ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={status.phase === 'cancelling'}
            onClick={() => session.current?.cancel()}
          >
            {processing ? '取消导出' : '取消测量'}
          </Button>
        ) : (
          <IconButton
            label="重新测量电平"
            icon={<Icon name="refresh" />}
            size="sm"
            variant="ghost"
            disabled={blocked || measuring || (!t.clips.length && !t.nested?.length)}
            onClick={() => void session.current?.run()}
          />
        )}
        <Button
          variant="primary"
          size="sm"
          icon={<Icon name="download" />}
          disabled={!!problem || status.phase !== 'idle'}
          aria-label={current.label + ' 导出 WAV'}
          title={problem || current.label + ' 导出 WAV'}
          onClick={() => {
            if (!problem && status.phase === 'idle') void session.current?.run(current);
          }}
        >
          导出{current.id === null ? '主混音' : ' ' + current.badge + ' '} WAV
        </Button>
      </div>
    </section>
  );
}
