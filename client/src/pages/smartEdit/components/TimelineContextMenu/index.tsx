// 根据右击的真实时间线对象生成命令，播放头、鼠标位置与联动行各自保留。
import type { LocalEditIntent } from '@/pages/smartEdit/components/LocalEditAssistant';
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MutableRefObject } from 'react';
import { Button, Icon, Input, Popover } from '@/components/ui';
import { frameTime, type EditorPlayback } from '@/hooks/useEditorPlayback';
import { isDesktop } from '@/native';
import { splitClip, splitProblem, type TimelineClip } from '@/domain/timeline';
import type { MultitrackEditing } from '@/pages/smartEdit/hooks/useMultitrack';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { adjacentGap, type MenuTarget, type ClipPart } from '@/pages/smartEdit/lib/contextTarget';
import { loopFrames } from '@/pages/smartEdit/lib/timelineInteraction';
import ClipVolume from '@/pages/smartEdit/components/TimelineContextMenu/components/ClipVolume';
import ReplaceSource from '@/pages/smartEdit/components/TimelineContextMenu/components/ReplaceSource';
import RippleImpact from '@/pages/smartEdit/components/TimelineContextMenu/components/RippleImpact';
import PrecisionTrim from '@/pages/smartEdit/components/TimelineContextMenu/components/PrecisionTrim';
import { changeCollection } from '@/pages/smartEdit/lib/clipCollections';
import { expandAudio, alignAudio, detachAudio, relinkAudio } from '@/pages/smartEdit/lib/audioLinks';
import {
  copyClips,
  pasteClips,
  duplicateClips,
  removeClips,
  replaceClip,
  joinClips,
  copyAttributes,
  pasteAttributes,
  closeAllGaps,
  rippleDeleteClips,
  type ClipClipboard,
  type AttributeClipboard,
} from '@/pages/smartEdit/lib/clipOperations';
import SceneCuts from '@/pages/smartEdit/components/SceneCuts';
import EditPointMenu from '@/pages/smartEdit/components/EditPointMenu';
import MenuItem from '@/pages/smartEdit/components/TimelineContextMenu/components/MenuItem';
import { voiceAction } from '@/pages/smartEdit/lib/voiceSeparation';
import AudioSync from '@/pages/smartEdit/components/AudioSync';
import LoudnessMatch from '@/pages/smartEdit/components/LoudnessMatch';
import VoiceSeparation from '@/pages/smartEdit/components/VoiceSeparation';
import PeakLevel from '@/pages/smartEdit/components/TimelineContextMenu/components/PeakLevel';
import './style.css';

type ContextProps = {
  target?: MenuTarget;
  close: () => void;
  app: EditorController;
  editing: MultitrackEditing;
  playback: EditorPlayback;
  locked: boolean;
  onAssistant?: (intent?: LocalEditIntent) => void;
  onBeat?: (clipId: string) => void;
  onMixer?: (id: string) => void;
  onReveal?: (slot: string, frame: number) => void;
  onProperties?: (section?: string) => void;
  onRangeExport?: () => void;
  onAdjustment: (frame: number) => void;
  onCaption?: (id: string) => void;
  onMarker: (id: string) => void;
  onFit: () => void;
  selectTarget?: (id: string, scene?: number) => void;
};
type Scope = AttributeClipboard['scope'];
type Clipboard = { clips?: ClipClipboard; attributes?: AttributeClipboard };
type Page =
  | 'main'
  | 'picture'
  | 'sound'
  | 'tools'
  | 'attributes'
  | 'linked'
  | 'replace'
  | 'level'
  | 'sync'
  | 'loudness'
  | 'separate'
  | 'volume'
  | 'remove'
  | 'ripple'
  | 'gaps'
  | 'clips'
  | 'point'
  | 'precision'
  | 'compound'
  | 'align'
  | 'scenes';
const titles: Record<Page, string> = {
  main: '片段操作',
  picture: '画面与速度',
  sound: '声音处理',
  tools: 'AI 剪辑',
  attributes: '复制与粘贴属性',
  linked: '音画一起编辑',
  replace: '保时长替换',
  level: '采样峰值归一化',
  sync: '波形同步',
  loudness: '响度匹配',
  separate: '人声与背景声',
  volume: '调整音量',
  remove: '确认移除',
  ripple: '确认波纹删除',
  gaps: '确认闭合本轨间隙',
  clips: '片段编辑',
  point: '剪辑点',
  scenes: '按场景切分',
  precision: '精确修剪',
  compound: '复合片段',
  align: '对齐原声',
};
const names: Record<Scope, string> = {
  all: '全部属性',
  audio: '音频属性',
  picture: '画面属性',
  grade: '调色',
};
const handles: Record<ClipPart, string> = {
  in: '片头剪辑点',
  out: '片尾剪辑点',
  transition: '转场',
  fadeIn: '淡入手柄',
  fadeOut: '淡出手柄',
  gain: '音量线',
};

export default function TimelineContextMenu(props: ContextProps) {
  const clipboard = useRef<Clipboard>({});
  const { target, app, locked } = props;
  if (!target || locked || target.revision !== app.editorRevision || target.tab !== app.timelineBook.activeId)
    return null;
  return (
    <MenuBody
      key={JSON.stringify([target.point, target.row?.id, target.item?.id, target.part])}
      {...props}
      target={target}
      clipboard={clipboard}
    />
  );
}

function MenuBody({
  app,
  editing,
  playback,
  target,
  locked,
  close,
  onProperties,
  onCaption,
  onAssistant,
  onBeat,
  onMixer,
  onReveal,
  onRangeExport,
  onAdjustment,
  onMarker,
  onFit,
  selectTarget,
  clipboard,
}: ContextProps & { target: MenuTarget; clipboard: MutableRefObject<Clipboard> }) {
  const anchor = useRef(target.origin);
  const menu = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<Page>(target.part ? 'point' : 'main');
  const [part, setPart] = useState<ClipPart>(target.part ?? 'in');
  const [error, setError] = useState('');
  const { item, row, frame, outputFrame, playhead, playheadOutput } = target;
  const track = row?.track;
  const linked = !!row?.linked;
  const audio = row?.kind === 'audio';
  const timeline = editing.t;
  const clip = item && !item.caption ? timeline.clips.find((c) => c.id === item.id) : undefined;
  const asset = clip && app.assets[clip.asset];
  const ids = clip ? (editing.selectedIds.includes(clip.id) ? editing.selectedIds : [clip.id]) : [];
  const clips = timeline.clips.filter((c) => ids.includes(c.id));
  const multiple = clips.length > 1;
  const bundle = row?.id.startsWith('compound:') ? clip?.compoundId : undefined;
  const grouped = clip?.groupId && clips.every((c) => c.groupId === clip.groupId);
  const [name, setName] = useState(clip?.compoundName ?? '复合片段');
  const original = clip?.detachedFrom ? timeline.clips.find((c) => c.id === clip.detachedFrom) : clip;
  const voice = clip?.detachedFrom ? clip : timeline.clips.find((c) => c.detachedFrom === clip?.id);
  const voiceLocked = !!voice && timeline.tracks.some((t) => t.id === voice.track && t.locked);
  const offset = original && voice ? voice.start - original.start : 0;
  const stemAction = clip ? voiceAction(timeline, clip) : undefined;
  const shifted = !!(
    original &&
    voice &&
    (offset ||
      voice.in !== original.in ||
      voice.duration !== original.duration ||
      (voice.sourceDuration ?? voice.duration) !== (original.sourceDuration ?? original.duration) ||
      (voice.keepPitch ?? true) !== (original.keepPitch ?? true))
  );
  const originalLocked = !!original && timeline.tracks.some((t) => t.id === original.track && t.locked);
  const onOneTrack = !!track && clips.every((c) => c.track === track.id);
  const unavailable = clips.some(
    (c) => app.assets[c.asset]?.missing || !app.assets[c.asset]?.path || !app.assets[c.asset]?.asset_id
  );
  const protectedTrack =
    track?.locked || clips.some((c) => timeline.tracks.some((r) => r.id === c.track && r.locked));
  const blocked = !!protectedTrack || locked;
  const reason = blocked ? '请先解锁所选轨道' : unavailable ? '请先关联缺失的素材' : undefined;
  const [batch, setBatch] = useState<ReturnType<typeof closeAllGaps>>();
  const copied = clipboard.current.attributes;
  const differentKind =
    copied && clips.some((c) => timeline.tracks.find((r) => r.id === c.track)?.kind !== copied.kind);
  const withAudio =
    clips.length > 0 &&
    clips.every(
      (c) =>
        !c.audioDetached && app.assets[c.asset]?.kind !== 'image' && app.assets[c.asset]?.has_audio !== false
    );
  const linkedAV = clips.some(
    (c) =>
      !c.audioDetached &&
      !c.detachedFrom &&
      app.assets[c.asset]?.kind === 'video' &&
      app.assets[c.asset]?.has_audio
  );
  const allMuted = clips.every((c) => c.audioMuted);
  const allDisabled = clips.every((c) => c.disabled);
  const fmt = (n: number) => frameTime(n, timeline.fps);
  function targetName() {
    if (!row) return '时间标尺';
    if (item?.caption) return '字幕片段';
    if (!app.timelineActive) return '模板片段';
    if (!item) return '轨道空白';
    if (bundle) return '复合片段';
    if (linked) return '联动原声';
    if (clip?.stem) return clip.stem === 'voice' ? '人声片段' : '背景声片段';
    if (clip?.splitLinked) return '展开原声';
    if (audio) return clip?.detachedFrom ? '分离音频' : '独立音频';
    return asset?.kind === 'image' ? '图片片段' : '视频片段';
  }
  const title = page === 'main' ? targetName() : page === 'point' ? handles[part] : titles[page];
  const range = loopFrames(timeline, app.timeMap);
  const gap = !item && track && !linked ? adjacentGap(timeline.clips, track.id, frame) : undefined;
  const gapDuration = gap
    ? app.timeMap.toOutput(gap.end / timeline.fps) - app.timeMap.toOutput(gap.start / timeline.fps)
    : 0;
  const total = Math.max(0, ...timeline.clips.map((c) => c.start + c.duration));
  const atFrame = Boolean(total) && frame >= 0 && frame < total;
  const hasClipboard = !!clipboard.current.clips;
  useLayoutEffect(() => {
    const panel = menu.current?.parentElement;
    if (panel) panel.scrollTop = 0;
    const focus =
      menu.current?.querySelector<HTMLElement>('[role=menuitem]:not(:disabled),input:not(:disabled)') ??
      menu.current?.querySelector<HTMLElement>('button:not(:disabled)');
    focus?.focus({ preventScroll: true });
  }, [page, part]);
  function show(next: Page) {
    setError('');
    setPage(next);
  }
  function back() {
    show('main');
  }
  function run(action: () => void, stay = false) {
    if (locked || app.timelineBook.activeId !== target.tab || app.editorRevision !== target.revision)
      return close();
    try {
      action();
      if (!stay) close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '操作未完成，请重新选择。');
    }
  }
  function guarded(action: () => void, stay = false) {
    if (blocked) return;
    run(action, stay);
  }
  function commit(next: typeof timeline, selection?: string[]) {
    app.setTimeline(next);
    if (selection) editing.selectIds(selection);
  }
  function patchAll(change: (c: TimelineClip) => Partial<TimelineClip>) {
    commit({
      ...timeline,
      clips: timeline.clips.map((c) => (ids.includes(c.id) ? { ...c, ...change(c) } : c)),
    });
  }
  function next(label: string, destination: Page, disabled = false, hint?: string) {
    return <MenuItem label={label} next disabled={disabled} hint={hint} run={() => show(destination)} />;
  }
  function properties(section?: string) {
    if (clip) editing.selectClip(clip.id, 'context', linked);
    onProperties?.(section);
    close();
  }
  function jump(id: string) {
    editing.setSelected(id);
    close();
    const root = anchor.current.closest('.editor-time-area');
    const mate = Array.from(root?.querySelectorAll<HTMLElement>('[data-motion-clip]') ?? []).find(
      (el) => el.dataset.motionClip === id && el.dataset.motionLane === 'video'
    );
    mate?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    mate?.focus({ preventScroll: true });
  }
  function ask(kind: LocalEditIntent['kind']) {
    onAssistant?.({ id: crypto.randomUUID(), kind, clipIds: ids });
    close();
  }
  function keydown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.target instanceof Element &&
      event.target.closest('input,select,textarea,[contenteditable=true],[role=slider]')
    )
      return;
    if (event.key === 'Tab') {
      close();
      return;
    }
    if (event.key === 'ArrowLeft' && page !== 'main') {
      event.preventDefault();
      back();
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        '[role=menuitem]:not(:disabled),button:not(:disabled)'
      )
    ).filter((el) => el.getClientRects().length > 0);
    const i = buttons.indexOf(event.target as HTMLElement);
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'ArrowRight') {
      if (buttons[i]?.dataset.next) buttons[i].click();
      return;
    }
    const index =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : (i + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
    buttons[index]?.focus();
  }
  function split(at: number) {
    if (!clip || multiple) return;
    guarded(() => commit(splitClip(timeline, clip.id, at)));
  }
  function join(chosen: string[]) {
    guarded(() => {
      const result = joinClips(app, chosen);
      commit(
        result,
        chosen.filter((id) => result.clips.some((c) => c.id === id))
      );
    });
  }
  function confirmBatch(mode: 'gaps' | 'ripple') {
    guarded(() => {
      if (!track) return;
      setBatch(mode === 'gaps' ? closeAllGaps(app, track.id) : rippleDeleteClips(app, ids));
      show(mode);
    }, true);
  }
  function requestPoint(which: ClipPart) {
    setPart(which);
    show('point');
  }
  const clickSplit = clip ? reason || splitProblem(timeline, clip.id, frame) : '请先选择片段';
  const headSplit = clip
    ? reason || (!playback.mediaReady ? '请先等待预览就绪' : splitProblem(timeline, clip.id, playhead))
    : '请先选择片段';
  function rangePoint(point: 'in' | 'out' | 'clear') {
    run(() => {
      if (playback.state.looping) playback.command('pause');
      editing.range(point, frame);
    });
  }
  const timeItems = (
    <>
      <MenuItem
        label="在此添加标记"
        hint="M"
        disabled={!atFrame}
        run={() =>
          run(() => {
            const saved = editing.mark(frame);
            if (saved) onMarker(saved.id);
          })
        }
      />
      <MenuItem label="设为入点" hint="I" disabled={!atFrame} run={() => rangePoint('in')} />
      <MenuItem label="设为出点" hint="O" disabled={!atFrame} run={() => rangePoint('out')} />
      {range && (
        <MenuItem
          label={playback.state.looping ? '停止循环' : '循环播放选区'}
          disabled={!playback.mediaReady}
          run={() =>
            run(() => {
              if (playback.state.looping) playback.command('pause');
              else playback.loop(range.start, range.end);
            })
          }
        />
      )}
      {range && <MenuItem label="导出选区…" run={() => run(() => onRangeExport?.())} />}
      {(timeline.inFrame !== undefined || timeline.outFrame !== undefined) && (
        <MenuItem label="清除入出点" run={() => rangePoint('clear')} />
      )}
    </>
  );
  const splitItems = clip && !multiple && (
    <>
      <MenuItem label="在此处分割" reason={clickSplit} hint={fmt(outputFrame)} run={() => split(frame)} />
      <MenuItem
        label="在播放头分割"
        reason={headSplit}
        hint={fmt(playheadOutput)}
        run={() => split(playhead)}
      />
    </>
  );
  const removeItems = clip && (
    <>
      <hr />
      <MenuItem
        label={
          multiple
            ? '移除所选 ' + ids.length + ' 段'
            : linkedAV
              ? '移除画面和原声'
              : audio
                ? '移除音频'
                : '移除片段'
        }
        danger
        disabled={!!reason}
        run={() => {
          if (linked || linkedAV || multiple) show('remove');
          else guarded(() => commit(removeClips(app, ids), []));
        }}
      />
      <MenuItem
        label={linkedAV ? '波纹删除画面和原声' : '波纹删除'}
        danger
        disabled={!!reason || !onOneTrack || !!bundle}
        run={() => {
          if (multiple) return confirmBatch('ripple');
          editing.requestRipple('delete', clip.id, true);
          close();
        }}
      />
    </>
  );
  const soundItems = clip && (
    <>
      {next(
        linked ? '调整本段原声音量' : '片段音量',
        'volume',
        !!reason || !withAudio,
        multiple ? undefined : clip.volume_db + ' dB'
      )}
      <MenuItem
        label={allMuted ? '恢复本段声音' : linked ? '仅静音本段原声' : '静音所选音频'}
        checked={allMuted}
        disabled={!!reason || !withAudio}
        run={() => guarded(() => patchAll(() => ({ audioMuted: !allMuted || undefined })))}
      />
      {next('声音处理', 'sound', !!reason || !withAudio)}
      {!multiple && audio && !linked && !clip.detachedFrom && (
        <MenuItem
          label="音乐卡点…"
          disabled={!!reason || !isDesktop || !onBeat}
          run={() => run(() => onBeat?.(clip.id))}
        />
      )}
    </>
  );
  const actions = clip && (
    <>
      {!multiple && audio && (
        <MenuItem
          label="在素材库中定位"
          disabled={unavailable}
          run={() => run(() => onReveal?.(clip.asset, clip.in))}
        />
      )}
      <MenuItem
        label="复制片段"
        disabled={!!reason}
        run={() =>
          guarded(() => {
            clipboard.current.clips = copyClips(app, ids);
            app.setNotice('已复制 ' + ids.length + ' 个片段，可右击空白位置粘贴。');
          })
        }
      />
      <MenuItem
        label="复制到轨道末尾"
        disabled={!!reason}
        run={() =>
          guarded(() => {
            const result = duplicateClips(app, ids);
            commit(result.timeline, result.ids);
          })
        }
      />
      {!multiple && <MenuItem label="设置播放时长…" disabled={!!reason} run={() => properties('片段属性')} />}
      {!multiple && next('保时长替换', 'replace', !!reason || !!clip.detachedFrom || !!clip.audioDetached)}
      {multiple && !bundle && onOneTrack && (
        <MenuItem label="合并相邻片段" disabled={!!reason} run={() => join(ids)} />
      )}
      {!multiple && (
        <MenuItem
          label="闭合前方间隙"
          disabled={!!reason || !adjacentGap(timeline.clips, clip.track, clip.start - 1)}
          run={() => run(() => editing.requestRipple('gap', clip.id))}
        />
      )}
      <MenuItem
        label={allDisabled ? '启用片段' : '禁用片段'}
        disabled={!!reason}
        run={() => guarded(() => patchAll(() => ({ disabled: !allDisabled || undefined })))}
      />
    </>
  );
  const audioLink = clip &&
    !multiple &&
    !voice?.stem &&
    !clip.stem &&
    asset?.kind === 'video' &&
    asset.has_audio && (
      <MenuItem
        disabled={!!reason || voiceLocked || originalLocked || shifted || !!clip.groupId || !!clip.compoundId}
        reason={shifted ? '请先将原声对齐画面' : undefined}
        label={
          clip.audioDetached && !timeline.clips.some((c) => c.detachedFrom === clip.id)
            ? '恢复原声'
            : clip.audioDetached || clip.detachedFrom
              ? '重新链接音画'
              : '分离音频'
        }
        run={() =>
          guarded(() => {
            if (clip.audioDetached || clip.detachedFrom) {
              commit(relinkAudio(timeline, clip.id, app.assets), [clip.detachedFrom ?? clip.id]);
            } else {
              const result = detachAudio(timeline, clip.id, app.assets);
              const sound = result.clips.find((c) => c.detachedFrom === clip.id);
              commit(result, [sound?.id ?? clip.id]);
            }
          })
        }
      />
    );
  const linkControls = clip &&
    !multiple &&
    !voice?.stem &&
    !clip.stem &&
    asset?.kind === 'video' &&
    asset.has_audio && (
      <>
        {!clip.audioDetached && !clip.detachedFrom && (
          <MenuItem
            label="展开音频 · J/L 剪辑"
            disabled={!!reason || !!clip.groupId || !!clip.compoundId}
            run={() =>
              guarded(() => {
                const result = expandAudio(timeline, clip.id, app.assets);
                const sound = result.clips.find((c) => c.detachedFrom === clip.id);
                commit(result, [sound?.id ?? clip.id]);
                app.setNotice('拖动两侧边缘可单独修剪，移动片段时音画一起走。');
              })
            }
          />
        )}
        {voice &&
          original &&
          shifted &&
          next('将原声对齐画面', 'align', !!reason || voiceLocked || originalLocked)}
        {voice?.splitLinked && (
          <MenuItem
            label="解除移动联动"
            disabled={!!reason || voiceLocked || originalLocked}
            run={() =>
              guarded(() =>
                commit({
                  ...timeline,
                  clips: timeline.clips.map((c) => (c === voice ? { ...c, splitLinked: undefined } : c)),
                })
              )
            }
          />
        )}
      </>
    );
  const collectionItems = clip && multiple && (
    <>
      {bundle && (
        <MenuItem
          label={editing.openedCompound === bundle ? '收起复合片段' : '展开复合片段'}
          run={() => run(() => editing.openCompound(editing.openedCompound === bundle ? undefined : bundle))}
        />
      )}
      {bundle ? (
        <>
          {next('重命名复合片段', 'compound', blocked)}
          <MenuItem
            label="拆开复合片段"
            disabled={blocked}
            run={() => guarded(() => editing.collect('unpack'))}
          />
        </>
      ) : (
        <>
          {grouped ? (
            <MenuItem
              label="取消编组"
              disabled={blocked}
              hint="⇧⌘G"
              run={() => guarded(() => editing.collect('ungroup'))}
            />
          ) : (
            <MenuItem
              label="编组"
              disabled={blocked || clips.some((c) => !!c.groupId)}
              hint="⌘G"
              run={() => guarded(() => editing.collect('group'))}
            />
          )}
          {!clips.some((c) => c.compoundId) && next('创建复合片段', 'compound', !!reason)}
        </>
      )}
      <hr />
    </>
  );
  const propertyItems = clip && (
    <>
      {!audio && !multiple && (
        <MenuItem label="复制画面属性" disabled={!!reason} run={() => copy('picture')} />
      )}
      {!audio && !multiple && <MenuItem label="仅复制调色" disabled={!!reason} run={() => copy('grade')} />}
      {!multiple && withAudio && (
        <MenuItem label="复制音频属性" disabled={!!reason} run={() => copy('audio')} />
      )}
      {!linked && !multiple && <MenuItem label="复制全部属性" disabled={!!reason} run={() => copy('all')} />}
      <MenuItem
        label={
          copied ? '粘贴' + names[copied.scope] + (multiple ? '到 ' + ids.length + ' 段' : '') : '粘贴属性'
        }
        disabled={
          !copied ||
          !!reason ||
          (linked && copied.scope !== 'audio') ||
          !!differentKind ||
          (copied.scope === 'audio' && !withAudio)
        }
        run={() =>
          guarded(() => {
            if (copied) commit(pasteAttributes(app, ids, copied));
          })
        }
      />
    </>
  );
  function copy(scope: Scope) {
    if (!clip || multiple) return;
    guarded(() => {
      clipboard.current.attributes = copyAttributes(app, clip.id, scope);
      app.setNotice('已复制' + names[scope]);
    });
  }
  function body() {
    if (!row)
      return (
        <>
          {timeItems}
          <hr />
          <MenuItem label="适配时间线" run={() => run(onFit)} />
        </>
      );
    if (item?.caption) {
      const captionId = item.caption;
      return (
        <>
          <MenuItem label="编辑字幕" run={() => run(() => onCaption?.(captionId))} />
          <MenuItem
            label="定位到字幕"
            disabled={!playback.state.ready}
            run={() => run(() => playback.seek(Math.round(item.start * timeline.fps)))}
          />

          {onAssistant && (
            <MenuItem
              label="让 AI 校对这句…"
              run={() => {
                onCaption?.(captionId);
                onAssistant();
                close();
              }}
            />
          )}
          <hr />
          <MenuItem
            label="删除字幕"
            danger
            run={() =>
              run(() => {
                app.setEditing((old) => ({
                  ...old,
                  captions: old.captions.filter((c) => c.id !== captionId),
                }));
                onCaption?.('');
              })
            }
          />
        </>
      );
    }
    if (!app.timelineActive && item)
      return <MenuItem label="打开片段属性" run={() => run(() => selectTarget?.(item.id, item.scene))} />;
    if (page === 'gaps' || page === 'ripple') {
      return (
        batch && (
          <>
            <RippleImpact app={app} batch={batch} trackId={track?.id} />
            <MenuItem label="取消" run={close} />
            <MenuItem
              label={page === 'gaps' ? '确认闭合全部间隙' : '确认波纹删除'}
              danger
              disabled={blocked}
              run={() =>
                guarded(() => {
                  commit(batch.timeline, []);
                  app.setEditing(batch.editing);
                })
              }
            />
          </>
        )
      );
    }
    if (!item) {
      const full = timeline.tracks.length >= 8;
      const count = timeline.clips.filter((c) => c.track === track?.id).length;
      return (
        <>
          {gap && (
            <MenuItem
              label="闭合此间隙"
              hint={gapDuration.toFixed(2) + ' 秒'}
              disabled={blocked}
              run={() => run(() => editing.requestRipple('gap', gap.nextId))}
            />
          )}
          {gap && count > 1 && (
            <MenuItem label="闭合本轨全部间隙…" disabled={blocked} run={() => confirmBatch('gaps')} />
          )}
          {!linked && track && (
            <MenuItem
              label="粘贴到此处"
              disabled={blocked || !hasClipboard}
              reason={
                hasClipboard &&
                !clipboard.current.clips?.preserveTracks &&
                clipboard.current.clips?.kind !== track.kind
                  ? '请选择相同类型的轨道'
                  : undefined
              }
              run={() =>
                guarded(() => {
                  if (!clipboard.current.clips) return;
                  const result = pasteClips(app, clipboard.current.clips, track.id, frame);
                  commit(result.timeline, result.ids);
                })
              }
            />
          )}
          {track && (
            <MenuItem
              label={linked ? '选择关联画面' : '选择本轨全部片段'}
              disabled={!count}
              run={() =>
                run(() =>
                  editing.selectIds(timeline.clips.filter((c) => c.track === track.id).map((c) => c.id))
                )
              }
            />
          )}
          <MenuItem
            label="全选片段"
            disabled={!timeline.clips.length}
            run={() => run(() => editing.selectIds(timeline.clips.map((c) => c.id)))}
          />
          <hr />
          <MenuItem
            label="在此添加标记"
            disabled={!atFrame}
            run={() => run(() => onMarker(editing.mark(frame)?.id ?? ''))}
          />
          <MenuItem
            label="添加视频轨"
            disabled={full}
            run={() => run(() => editing.addTrack('video', track?.id, 'above'))}
          />
          <MenuItem
            label="添加音频轨"
            disabled={full}
            run={() => run(() => editing.addTrack('audio', track?.id, 'below'))}
          />
          <MenuItem
            label="添加调整图层…"
            disabled={!atFrame || (timeline.adjustments?.length ?? 0) >= 8}
            run={() => run(() => onAdjustment(frame))}
          />
          {track && !linked && !count && (
            <MenuItem
              label="删除空轨道"
              disabled={blocked || timeline.tracks.length === 1}
              run={() => guarded(() => editing.removeTrack(track.id))}
            />
          )}
          <MenuItem label="适配时间线" run={() => run(onFit)} />
          <MenuItem
            label="重置轨道高度"
            disabled={!timeline.tracks.some((r) => r.height && !r.locked)}
            run={() =>
              run(() =>
                commit({
                  ...timeline,
                  tracks: timeline.tracks.map((r) => (r.locked ? r : { ...r, height: undefined })),
                })
              )
            }
          />
        </>
      );
    }
    if (!clip || !track) return null;
    if (page === 'precision')
      return (
        <PrecisionTrim
          app={app}
          editing={editing}
          clip={clip}
          locked={!!reason}
          playhead={playhead}
          ready={playback.mediaReady}
          close={close}
        />
      );
    if (page === 'compound')
      return (
        <>
          <div className="context-peak">
            <label>
              复合片段名称
              <Input
                aria-label="复合片段名称"
                maxLength={60}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
          </div>
          <p className="context-note">
            {ids.length} 个片段 · {new Set(clips.map((c) => c.track)).size}{' '}
            条轨道。双击复合片段可展开编辑，拆开后保留内部编组。
          </p>
          <MenuItem
            label={bundle ? '保存名称' : '确认创建复合片段'}
            disabled={blocked || !name.trim()}
            run={() =>
              guarded(() =>
                commit(changeCollection(timeline, ids, bundle ? 'rename' : 'compound', name), ids)
              )
            }
          />
        </>
      );
    if (page === 'align' && original && voice)
      return (
        <>
          <p className="context-note">
            原声与画面起点相差 {Math.abs(offset)}{' '}
            帧。将重置声音的位置、素材入点、时长、倍率和音调选项，保留画面。
          </p>
          <MenuItem label="取消" run={close} />
          <MenuItem
            label="确认对齐原声"
            disabled={blocked || voiceLocked || originalLocked}
            run={() => guarded(() => commit(alignAudio(timeline, clip.id, app.assets), [voice.id]))}
          />
        </>
      );
    if (page === 'point')
      return (
        <EditPointMenu
          app={app}
          editing={editing}
          clip={clip}
          part={part}
          audio={audio}
          linked={linked}
          locked={!!reason}
          close={close}
          onJoin={linked ? undefined : (a, b) => join([a, b])}
        />
      );
    if (page === 'volume')
      return (
        <ClipVolume
          gain={clip.volume_db}
          count={ids.length}
          linked={linked}
          locked={!!reason}
          onApply={(volume_db) => guarded(() => patchAll(() => ({ volume_db })))}
        />
      );
    if (page === 'scenes') return <SceneCuts app={app} clip={clip} close={close} locked={!!reason} />;
    if (page === 'loudness') return <LoudnessMatch app={app} clips={clips} locked={!!reason} close={close} />;
    if (page === 'sync') return <AudioSync app={app} clip={clip} locked={!!reason} close={close} />;
    if (page === 'separate')
      return <VoiceSeparation app={app} editing={editing} clip={clip} locked={!!reason} close={close} />;
    if (page === 'level') return <PeakLevel app={app} clips={clips} close={close} locked={!!reason} />;
    if (page === 'remove')
      return (
        <>
          <p className="context-note">
            {linkedAV ? '所选画面和联动原声将一起移除。' : '将移除 ' + ids.length + ' 个片段。'}
            保留空隙，不删除源文件。
          </p>
          <MenuItem label="取消" run={close} />
          <MenuItem
            label={linkedAV ? '确认移除画面和原声' : '确认移除'}
            danger
            disabled={blocked}
            run={() => guarded(() => commit(removeClips(app, ids), []))}
          />
        </>
      );
    if (page === 'replace')
      return (
        <ReplaceSource
          app={app}
          clip={clip}
          locked={!!reason}
          onReplace={(slot) => guarded(() => commit(replaceClip(app, clip.id, slot)))}
        />
      );
    if (page === 'attributes') return propertyItems;
    if (page === 'linked')
      return (
        <>
          {splitItems}
          {actions}
          {removeItems}
        </>
      );
    if (page === 'clips') return actions;
    if (page === 'sound')
      return (
        <>
          {!audio && (
            <>
              {next(
                '片段音量',
                'volume',
                !!reason || !withAudio,
                multiple ? undefined : clip.volume_db + ' dB'
              )}
              <MenuItem
                label={allMuted ? '恢复原声' : '仅静音原声'}
                disabled={!!reason || !withAudio}
                run={() => guarded(() => patchAll(() => ({ audioMuted: !allMuted || undefined })))}
              />
            </>
          )}
          {next('响度匹配', 'loudness', !isDesktop || !!reason || !withAudio, 'LUFS')}
          {next('峰值归一化', 'level', !isDesktop || !!reason || !withAudio)}
          {onMixer && onOneTrack && (
            <MenuItem label="在调音台中打开" run={() => run(() => onMixer(track.id))} />
          )}
          {!multiple && (
            <>
              <MenuItem label="淡入和淡出…" run={() => properties('声音淡变')} />
              <MenuItem label="三段均衡…" run={() => properties('三段均衡')} />
              <MenuItem label="对白增强与降噪…" run={() => properties('对白与配乐')} />
              <MenuItem label="配乐压低…" run={() => properties('对白与配乐')} />
              <hr />
              <MenuItem label="调整淡入" run={() => requestPoint('fadeIn')} />
              <MenuItem label="调整淡出" run={() => requestPoint('fadeOut')} />
            </>
          )}
        </>
      );
    if (page === 'picture')
      return (
        <>
          <MenuItem label="构图与运动" run={() => properties('构图与运动')} />
          <MenuItem label="调色与 LUT" run={() => properties('调色与 LUT')} />
          <MenuItem label="遮罩与阴影" run={() => properties('遮罩与阴影')} />
          <MenuItem label="绿幕抠像" run={() => properties('绿幕抠像')} />
          {!multiple && asset?.kind === 'video' && (
            <>
              <hr />
              <MenuItem label="变速与倒放…" run={() => properties('变速与倒放')} />
              <MenuItem
                label={clip.effects?.reverse ? '取消倒放' : '倒放片段'}
                disabled={!!reason || clip.effects?.disabled}
                run={() =>
                  guarded(() =>
                    editing.patch(clip.id, { effects: { ...clip.effects, reverse: !clip.effects?.reverse } })
                  )
                }
              />
              <MenuItem
                label={clip.effects?.freeze !== undefined ? '取消定格' : '在此帧定格'}
                disabled={!!reason || clip.effects?.disabled}
                run={() =>
                  guarded(() =>
                    editing.patch(clip.id, {
                      effects: {
                        ...clip.effects,
                        freeze:
                          clip.effects?.freeze !== undefined
                            ? undefined
                            : Math.max(0, Math.min(clip.duration - 1, frame - clip.start)),
                      },
                    })
                  )
                }
              />
            </>
          )}
          <hr />
          <MenuItem label="片头转场…" run={() => requestPoint('in')} />
          <MenuItem label="片尾转场…" run={() => requestPoint('out')} />
        </>
      );
    if (page === 'tools')
      return (
        <>
          {!linked && <MenuItem label="对这段提要求" run={() => ask('prompt')} />}
          {!audio && asset?.kind === 'video' && <MenuItem label="AI 精剪选区" run={() => ask('polish')} />}
          {withAudio && clip.stem !== 'background' && (
            <MenuItem label="识别选段字幕" run={() => ask('transcribe')} />
          )}
          {!audio && asset?.kind === 'video' && <MenuItem label="自动匹配空镜" run={() => ask('broll')} />}
          {withAudio && <MenuItem label="AI 优化声音" run={() => ask('audio')} />}
        </>
      );
    return (
      <>
        {collectionItems}
        {!linked && splitItems}
        {!multiple &&
          !audio &&
          asset?.kind === 'video' &&
          next('按场景切分', 'scenes', !!reason || !isDesktop)}
        {audio && soundItems}
        {audio &&
          !linked &&
          !multiple &&
          !clip.stem &&
          next('按波形同步', 'sync', !isDesktop || !!reason || !withAudio)}

        {linked && <MenuItem label="定位关联画面" run={() => jump(clip.id)} />}
        {!audio && !multiple && next('画面与速度', 'picture', !!reason)}
        {!audio && withAudio && next('声音处理', 'sound', !!reason)}
        {!multiple &&
          stemAction &&
          (withAudio || stemAction !== 'separate') &&
          next(
            stemAction === 'merge'
              ? '合并人声与背景声'
              : stemAction === 'restore'
                ? '恢复完整声音'
                : '人声分离',
            'separate',
            !!reason
          )}
        {!multiple && !linked && next('精确修剪', 'precision', !!reason)}
        {!multiple && (
          <MenuItem
            label="关键帧与曲线…"
            disabled={!!reason || clip.effects?.disabled}
            run={() => properties('关键帧与曲线')}
          />
        )}
        {!multiple && audio && !linked && (
          <MenuItem label="变速与倒放…" disabled={!!reason} run={() => properties('变速与倒放')} />
        )}
        {linkControls}
        {audioLink}
        {!audio && !multiple && (
          <MenuItem
            label="在素材库中定位"
            disabled={unavailable}
            run={() => run(() => onReveal?.(clip.asset, clip.in))}
          />
        )}
        <hr />
        {next('复制与粘贴属性', 'attributes', !!reason)}
        {!linked && next('片段编辑', 'clips')}
        {!multiple &&
          asset?.kind !== 'image' &&
          next('AI 剪辑', 'tools', !!reason || !!clip.disabled || !onAssistant)}
        {!multiple && (
          <MenuItem label="打开片段属性" run={() => properties(linked ? '声音淡变' : undefined)} />
        )}
        {linked ? next('音画一起编辑', 'linked', blocked) : removeItems}
      </>
    );
  }
  return (
    <Popover
      open
      role="menu"
      anchor={anchor}
      anchorPoint={target.point}
      label={title}
      className="timeline-context-popover"
      width={254}
      maxHeight={510}
      onClose={close}
    >
      <div
        ref={menu}
        className="timeline-context"
        data-editor-shortcuts="off"
        onKeyDown={keydown}
        onContextMenu={(e) => e.preventDefault()}
      >
        <header>
          {page !== 'main' && (
            <Button variant="bare" size="sm" aria-label="返回片段菜单" onClick={back}>
              <Icon name="back" size={15} />
            </Button>
          )}
          <strong>{title}</strong>
          <small>{multiple && page !== 'point' ? '已选 ' + ids.length + ' 段' : fmt(outputFrame)}</small>
        </header>
        {linked && page === 'main' && <p className="context-note">与画面联动 · 可单独静音</p>}
        {!multiple && page === 'main' && voice?.splitLinked && (
          <p className="context-note">音画一起移动 · 起止边缘分别修剪</p>
        )}
        {reason && <p className="context-note">{reason}</p>}
        {body()}
        {error && (
          <p role="alert" className="context-alert">
            {error}
          </p>
        )}
      </div>
    </Popover>
  );
}
