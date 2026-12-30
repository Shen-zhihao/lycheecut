// 在原画面上预演随主体移动的裁切窗口。应用到当前剪辑或保留全部音画的独立时间线。
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Input } from '@/components/ui';
import {
  framingWindow,
  sampleFraming,
  type FollowPace,
  type FramingTrack,
  type Timeline,
  type TimelineClip,
} from '@/domain/timeline';
import {
  applyFraming,
  editablePicture,
  framingRatios,
  framingSize,
  type FramingRatio,
} from '@/domain/visualIntelligence';
import { frameTime } from '@/hooks/useEditorPlayback';
import { visualAnalysis, type Detector } from '@/pages/smartEdit/lib/visualAnalysis';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { useVisionTask } from '@/pages/smartEdit/hooks/useVisionTask';
import {
  InspectorSection,
  type EffectEditor,
} from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import {
  sourceMonitorMedia,
  readSourceStill,
} from '@/pages/smartEdit/components/SourceMonitor/lib/nativeMedia';
import VisionProgress from '@/pages/smartEdit/components/VisionProgress';
import './style.css';

export type ReframeCopy = (timeline: Timeline, ratio: FramingRatio) => void;
type ReframeProps = { app: EditorController; editor: EffectEditor; onCopy?: ReframeCopy };
type Candidate = { clipId: string; track: FramingTrack; samples: number; uncertain: number };
export default function AutoReframe(props: ReframeProps) {
  const { app, editor } = props;
  const key = [
    app.editorProject.workspaceId,
    app.editorProject.generation,
    app.timelineBook.activeId,
    editor.clip.id,
    app.editorRevision,
  ].join('/');
  return (
    <InspectorSection title="智能横竖屏重构" marked={!!editor.clip.effects?.reframe}>
      {app.timeline && <FramingEditor {...props} key={key} timeline={app.timeline} />}
    </InspectorSection>
  );
}
function FramingEditor({ app, editor, onCopy, timeline }: ReframeProps & { timeline: Timeline }) {
  const { clip } = editor;
  const [ratio, setRatio] = useState<FramingRatio>(timeline.width > timeline.height ? '9:16' : '16:9');
  const [pace, setPace] = useState<FollowPace>('normal');
  const [detector, setDetector] = useState<Detector>('portrait');
  const [all, setAll] = useState(false);
  const [selected, setSelected] = useState(clip.id);
  const [changes, setChanges] = useState<Candidate[]>();
  const [previewReady, setPreviewReady] = useState(false);
  const [issue, setIssue] = useState('');
  const { error, progress, run, cancel } = useVisionTask();
  const target = framingSize(timeline, ratio);
  const candidates = timeline.clips.filter(
    (item) => editablePicture(timeline, item) && ['video', 'image'].includes(app.assets[item.asset]?.kind)
  );
  const clips = all ? candidates : candidates.filter((item) => item === clip);
  const item = clips.find((item) => item.id === selected) ?? clip;
  const current = changes?.find((change) => change.clipId === item.id);
  const blockedMask = timeline.clips.some(
    (source) =>
      source.effects?.regionMask &&
      (timeline.width * target.height !== target.width * timeline.height || clips.includes(source))
  );
  const ready =
    !blockedMask && clips.length > 0 && clips.every((source) => !app.assets[source.asset]?.missing);
  const needsModel = clips.some((source) => !source.effects?.subjectMask);
  const savedTrack = clip.effects?.reframe;
  const editingManually = changes?.every((change) => change.samples === 0);
  function analyze() {
    if (editor.disabled || !ready || progress) return;
    setIssue('');
    void run(
      (work) => visualAnalysis(app, work, (analysis) => analysis.reframe(clips, detector, pace)),
      (result) => {
        setPreviewReady(false);
        setChanges(result);
        setSelected(clip.id);
      }
    );
  }
  function apply(copy: boolean) {
    if (!changes || !current || !previewReady || editor.disabled || !ready || app.timeline !== timeline)
      return;
    try {
      const next = applyFraming(timeline, ratio, changes);
      if (copy) onCopy?.(next, ratio);
      else app.setTimeline(next);
    } catch (reason) {
      setIssue(reason instanceof Error ? reason.message : '当前时间线已变化，请重新分析构图。');
    }
  }
  return (
    <div className="auto-reframe" data-editor-shortcuts="off">
      <label>
        目标画幅
        <select
          aria-label="目标画幅"
          value={ratio}
          onChange={(e) => {
            const choice = e.currentTarget.value;
            if (Object.hasOwn(framingRatios, choice)) setRatio(choice as FramingRatio);
          }}
        >
          {Object.keys(framingRatios).map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label>
        取景主体
        <select
          aria-label="取景主体"
          disabled={!!changes}
          value={detector}
          onChange={(e) => setDetector(e.currentTarget.value === 'object' ? 'object' : 'portrait')}
        >
          <option value="portrait">人物</option>
          <option value="object">前景物体</option>
        </select>
      </label>
      <label>
        跟随速度
        <select
          aria-label="跟随速度"
          disabled={!!changes}
          value={pace}
          onChange={(e) => {
            const speed = e.currentTarget.value;
            if (speed === 'steady' || speed === 'normal' || speed === 'fast') setPace(speed);
          }}
        >
          <option value="steady">平稳</option>
          <option value="normal">适中</option>
          <option value="fast">快速</option>
        </select>
      </label>
      <label>
        分析范围
        <select
          aria-label="构图分析范围"
          disabled={!!changes}
          value={all ? 'all' : 'selected'}
          onChange={(e) => setAll(e.currentTarget.value === 'all')}
        >
          <option value="selected">当前片段</option>
          <option value="all">全部可编辑画面（{candidates.length}）</option>
        </select>
      </label>
      <p className="clip-note">
        画布将改为 {target.width} × {target.height}。未选片段保留现有适配方式。
        {editingManually
          ? '正在调整取景点，无需下载模型。'
          : needsModel
            ? '首次自动分析下载约 ' + (detector === 'portrait' ? '25.9' : '4.6') + ' MB，已有蒙版优先。'
            : '使用已存蒙版，无需下载。'}
      </p>
      {!ready && (
        <p className="clip-warning" role="status">
          {blockedMask
            ? '已有画布蒙版会因裁切错位，请先移除钢笔蒙版或动态模糊框，重构后再绑定。主体蒙版可直接沿用。'
            : '请先显示轨道并重新关联可用的画面素材。'}
        </p>
      )}
      {changes && current ? (
        <>
          {changes.length > 1 && (
            <label>
              复查镜头
              <select
                aria-label="复查镜头"
                value={item.id}
                onChange={(event) => {
                  setPreviewReady(false);
                  setSelected(event.target.value);
                }}
              >
                {clips.map((source, i) => (
                  <option key={source.id} value={source.id}>
                    {i + 1} · {app.assets[source.asset]?.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <FocusPreview
            key={item.id}
            onReady={setPreviewReady}
            app={app}
            clip={item}
            track={current.track}
            fps={timeline.fps}
            targetAspect={target.width / target.height}
            onChange={(track) =>
              setChanges(changes.map((entry) => (entry === current ? { ...current, track } : entry)))
            }
          />
          <p className="clip-note">
            {current.track.points.length} 个取景点 ·{' '}
            {current.track.points.filter((point) => point.cut).length}{' '}
            处切镜。画框按原片显示，保留原调色、字幕和变换。
          </p>
          {changes.some((change) => change.uncertain > 0) && (
            <p className="clip-warning" role="status">
              {changes.filter((change) => change.uncertain).length}{' '}
              个片段存在主体不清晰的画面，已保持前一机位或居中，请复查。
            </p>
          )}
          <div className="motion-actions">
            <Button
              size="sm"
              variant="primary"
              disabled={!previewReady || !ready || !onCopy}
              onClick={() => apply(true)}
            >
              生成重构副本
            </Button>
            <Button size="sm" disabled={!previewReady || !ready} onClick={() => apply(false)}>
              应用到当前时间线
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setChanges(undefined);
                setPreviewReady(false);
                setIssue('');
              }}
            >
              取消构图
            </Button>
          </div>
        </>
      ) : (
        <div className="motion-actions">
          <Button size="sm" disabled={!ready || !!progress} onClick={analyze} variant="primary">
            分析构图
          </Button>
          {!savedTrack && !all && (
            <Button
              size="sm"
              disabled={!ready || !!progress}
              onClick={() => {
                setIssue('');
                setPreviewReady(false);
                setSelected(clip.id);
                setChanges([
                  {
                    clipId: clip.id,
                    track: { points: [{ frame: clip.in, x: 0.5, y: 0.5 }] },
                    samples: 0,
                    uncertain: 0,
                  },
                ]);
              }}
            >
              手动取景
            </Button>
          )}
          {savedTrack && (
            <>
              <Button
                size="sm"
                onClick={() => {
                  const original = Object.entries(framingRatios).find(
                    ([, size]) => size[0] * timeline.height === size[1] * timeline.width
                  );
                  if (original) setRatio(original[0] as FramingRatio);
                  setAll(false);
                  setSelected(clip.id);
                  setChanges([{ clipId: clip.id, track: savedTrack, samples: 0, uncertain: 0 }]);
                }}
              >
                调整已有取景点
              </Button>
              <Button size="sm" onClick={() => editor.change({ reframe: undefined })}>
                移除当前构图
              </Button>
            </>
          )}
        </div>
      )}
      {((!changes && error) || issue) && (
        <p role="alert" className="clip-warning">
          {error || issue}
        </p>
      )}
      {progress && <VisionProgress title="正在逐镜分析构图" progress={progress} onCancel={cancel} />}
    </div>
  );
}

function FocusPreview({
  app,
  clip,
  fps,
  targetAspect,
  track,
  onChange,
  onReady,
}: {
  onReady: (ready: boolean) => void;
  app: EditorController;
  clip: TimelineClip;
  fps: number;
  targetAspect: number;
  track: FramingTrack;
  onChange: (track: FramingTrack) => void;
}) {
  const asset = app.assets[clip.asset];
  const media =
    asset?.asset_id && sourceMonitorMedia(app.editorProject.workspaceId, asset.asset_id, asset.kind);
  const video = useRef<HTMLVideoElement>(null);
  const [poster, setPoster] = useState('');
  const [aspect, setAspect] = useState(0);
  const [frame, setFrame] = useState(clip.in);
  const [playing, setPlaying] = useState(false);
  const [seeking, setSeeking] = useState(true);
  const [playbackError, setPlaybackError] = useState('');
  const [failed, setFailed] = useState(false);
  const loaded = !!aspect && !failed && !seeking;
  useLayoutEffect(() => {
    onReady(loaded);
  }, [loaded, onReady]);
  const end = clip.in + (clip.sourceDuration ?? clip.duration) - 1;
  const point = sampleFraming(track, frame);
  const crop = framingWindow(point, aspect || 1, targetAspect);
  const selected = track.points.find((item) => item.frame === frame);
  useLayoutEffect(() => {
    if (!media || media.kind !== 'image') return;
    const controller = new AbortController();
    let url = '';
    void readSourceStill(media, controller.signal)
      .then((blob) => {
        if (blob && !controller.signal.aborted) {
          url = URL.createObjectURL(blob);
          setPoster(url);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [asset.asset_id, app.editorProject.workspaceId]);
  useLayoutEffect(() => {
    const element = video.current;
    if (!element || !playing) return;
    let animation = 0,
      active = true;
    const update = () => {
      if (!active) return;
      if (element.ended || element.currentTime >= (end + 1) / fps)
        element.currentTime = (clip.in + 0.5) / fps;
      setFrame(Math.max(clip.in, Math.min(end, Math.floor(element.currentTime * fps))));
      animation = requestAnimationFrame(update);
    };
    setPlaybackError('');
    void element
      .play()
      .then(update)
      .catch(() => {
        if (active) {
          setPlaying(false);
          setPlaybackError('播放未开始，可用滑杆逐帧复查。');
        }
      });
    return () => {
      active = false;
      cancelAnimationFrame(animation);
      element.pause();
    };
  }, [playing, end, clip.in, fps]);
  function seek(value: number) {
    if (!aspect || failed) return;
    setPlaying(false);
    setFrame(value);
    if (video.current?.readyState) {
      setSeeking(true);
      video.current.currentTime = (value + 0.5) / fps;
    }
  }
  function setPosition(axis: 'x' | 'y', value: number) {
    if (!loaded || playing || (!selected && track.points.length >= 32)) return;
    const next = { ...selected, frame, ...point, [axis]: value / 100 };
    onChange({
      points: [...track.points.filter((item) => item.frame !== frame), next].sort(
        (a, b) => a.frame - b.frame
      ),
    });
  }
  return (
    <div className="focus-preview">
      {!media || failed ? (
        <p className="clip-warning">无法显示原片，请检查素材或重新关联后再预览。</p>
      ) : (
        <div className="focus-source" style={{ aspectRatio: aspect || 1 }}>
          {media.kind === 'video' && (
            <video
              ref={video}
              src={media.url}
              muted
              playsInline
              preload="auto"
              onLoadedMetadata={(event) => {
                const current = event.currentTarget;
                setAspect(current.videoWidth / current.videoHeight);
                current.currentTime = (frame + 0.5) / fps;
              }}
              onSeeked={(event) => {
                if (Math.abs(event.currentTarget.currentTime * fps - frame - 0.5) < 1) setSeeking(false);
              }}
              onError={() => {
                setPlaying(false);
                setFailed(true);
              }}
            />
          )}
          {poster && (
            <img
              alt="构图原片"
              src={poster}
              onLoad={(event) => {
                setAspect(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight);
                setSeeking(false);
              }}
              onError={() => setFailed(true)}
            />
          )}
          {!!aspect && (
            <span
              className="focus-window"
              style={{
                left: crop.left * 100 + '%',
                top: crop.top * 100 + '%',
                width: crop.width * 100 + '%',
                height: crop.height * 100 + '%',
              }}
            />
          )}
        </div>
      )}
      {media && media.kind === 'video' && !failed && (
        <Button size="sm" disabled={!loaded} onClick={() => setPlaying(!playing)}>
          {playing ? '暂停取景' : '播放取景'}
        </Button>
      )}
      {playbackError && (
        <p role="alert" className="clip-warning">
          {playbackError}
        </p>
      )}
      <label>
        源帧 {frameTime(frame, fps)}
        <Input
          type="range"
          aria-label="构图复查帧"
          disabled={!aspect || failed}
          min={clip.in}
          max={end}
          value={frame}
          onChange={(event) => seek(event.currentTarget.valueAsNumber)}
        />
      </label>
      <div className="motion-points" aria-label="取景关键帧">
        {track.points
          .filter((item) => item.frame >= clip.in && item.frame <= end)
          .map((item) => (
            <Button
              key={item.frame}
              variant="bare"
              size="sm"
              disabled={!aspect || failed}
              aria-pressed={frame === item.frame}
              onClick={() => seek(item.frame)}
            >
              {item.cut ? '切镜 · ' : ''}
              {item.frame} 帧
            </Button>
          ))}
      </div>
      {(['x', 'y'] as const).map((axis) => (
        <label key={axis}>
          {axis === 'x' ? '水平焦点' : '垂直焦点'}
          <Input
            aria-label={axis === 'x' ? '水平焦点' : '垂直焦点'}
            type="range"
            min={0}
            max={100}
            step={0.1}
            disabled={!loaded || playing || (!selected && track.points.length >= 32)}
            value={point[axis] * 100}
            onChange={(event) => setPosition(axis, event.currentTarget.valueAsNumber)}
          />
        </label>
      ))}
      {selected && track.points.length > 1 && (
        <Button
          size="sm"
          disabled={!loaded || playing}
          onClick={() => onChange({ points: track.points.filter((point) => point !== selected) })}
        >
          移除当前取景点
        </Button>
      )}
      <p className="clip-note">拖动焦点即可在当前素材帧打点，最多 32 个。按原片速度预演。</p>
    </div>
  );
}
