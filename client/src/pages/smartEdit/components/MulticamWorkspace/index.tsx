// 在独立草稿里对齐工程机位，确认监看剪点后再生成可编辑时间线。
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { safeMessage } from '@/api';
import { Button, FormDialog, Icon, Input } from '@/components/ui';
import type { MultitrackTimeline } from '@/domain/multitrack';
import { frameTime } from '@/hooks/useEditorPlayback';
import { libraryItems, availableMedia } from '@/pages/smartEdit/components/MediaLibrary/lib/libraryItems';
import MulticamMonitor, { type MulticamCut } from '@/pages/smartEdit/components/MulticamMonitor';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { matchCameras, planMulticam, syncWindow, type CameraSource } from '@/pages/smartEdit/lib/multicam';
import './style.css';

type MulticamProps = {
  app: EditorController;
  locked: boolean;
  onClose: () => void;
  onCreate: (timeline: MultitrackTimeline) => void;
};

export default function MulticamWorkspace({ app, locked, onClose, onCreate }: MulticamProps) {
  const [origin] = useState(app.editorRevision);
  const outdated = origin !== app.editorRevision;
  const fps = app.timeline?.fps ?? 30;
  const items = useMemo(
    () =>
      libraryItems(app.assets, app.timeline).filter(
        (item) => item.kind === 'video' && availableMedia(app.assets[item.id])
      ),
    [app.assets, app.timeline]
  );
  const [cameras, setCameras] = useState<CameraSource[]>([]);
  const [master, setMaster] = useState('');
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState(false);
  const [ready, setReady] = useState(false);
  const [cuts, setCuts] = useState<MulticamCut[]>([]);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [offsetInputs, setOffsetInputs] = useState<Record<string, string>>({});
  const invalidOffset = cameras.some(
    ({ slot }) =>
      Object.hasOwn(offsetInputs, slot) &&
      (offsetInputs[slot] === '' || !Number.isSafeInteger(Number(offsetInputs[slot])))
  );
  const active = useRef<AbortController | undefined>(undefined);
  const blocked = outdated || busy;
  const masterAudio = cameras.find((camera) => camera.slot === master)?.asset.has_audio === true;
  const alignment = useMemo(() => {
    if (cameras.length < 2) return {};
    try {
      return { window: syncWindow(cameras, master, fps) };
    } catch (reason) {
      return { problem: safeMessage(reason) };
    }
  }, [cameras, master, fps]);
  const range = invalidOffset ? undefined : alignment.window;
  useLayoutEffect(() => () => active.current?.abort(), []);
  useLayoutEffect(() => {
    if (outdated) {
      active.current?.abort();
      setBusy(false);
      setStatus('');
    }
  }, [outdated]);
  function update(next: CameraSource[], anchor: string) {
    setCameras(next);
    setMaster(anchor);
    setError('');
    setStatus('');
    setCuts([]);
    setReady(false);
  }
  function toggle(slot: string) {
    if (blocked) return;
    if (cameras.some((camera) => camera.slot === slot)) {
      const next = cameras.filter((camera) => camera.slot !== slot);
      if (slot === master) {
        const anchor = next[0];
        setOffsetInputs({});
        update(
          next.map((item) => ({ ...item, offsetFrames: item.offsetFrames - anchor.offsetFrames })),
          anchor?.slot ?? ''
        );
      } else {
        setOffsetInputs(Object.fromEntries(Object.entries(offsetInputs).filter(([id]) => id !== slot)));
        update(next, master);
      }
    } else if (cameras.length < 4) {
      const asset = app.assets[slot];
      update([...cameras, { slot, asset, offsetFrames: 0 }], master || slot);
    }
  }
  async function align() {
    if (blocked || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    setStatus('正在匹配原声 0 / ' + (cameras.length - 1));
    try {
      const next = await matchCameras(app, cameras, master, controller.signal, (_, done) => {
        if (!controller.signal.aborted) setStatus('正在匹配原声 ' + done + ' / ' + (cameras.length - 1));
      });
      if (controller.signal.aborted) return;
      setOffsetInputs({});
      update(next, master);
      setStatus('已对齐 ' + next.length + ' 路原声');
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(safeMessage(reason));
        setStatus('');
      }
    } finally {
      if (active.current === controller) {
        active.current = undefined;
        setBusy(false);
      }
    }
  }
  function submit() {
    if (!app.timeline || blocked || !range) return;
    if (!preview) {
      if (!cuts.length) setCuts([{ slot: master, frame: 0 }]);
      setPreview(true);
      setReady(false);
      setError('');
      return;
    }
    if (!ready || locked) return;
    try {
      onCreate(planMulticam(cameras, master, cuts, app.timeline));
    } catch (reason) {
      setError(safeMessage(reason));
    }
  }
  const search = query.trim().toLocaleLowerCase();
  const filtered = items.filter((item) => item.name.toLocaleLowerCase().includes(search));
  return (
    <FormDialog
      title={preview ? '多机位监看' : '多机位剪辑'}
      className="camera-desk"
      size="wide"
      height="content"
      trackChanges={false}
      onClose={() => {
        active.current?.abort();
        onClose();
      }}
      onBack={
        preview
          ? () => {
              setPreview(false);
              setReady(false);
            }
          : undefined
      }
      subtitle={preview ? cameras.length + ' 路 · ' + fps + ' fps · ' + cuts.length + ' 段画面' : undefined}
      feedback={
        outdated
          ? '工程已变化，请关闭后重新选择机位。'
          : invalidOffset
            ? '偏移帧必须是整数。'
            : error || alignment.problem
      }
      actions={
        <>
          {!preview &&
            (busy ? (
              <Button
                variant="ghost"
                onClick={() => {
                  active.current?.abort();
                  setBusy(false);
                  setStatus('已取消对齐');
                }}
                label="取消对齐"
              />
            ) : (
              <Button
                variant="ghost"
                icon={<Icon name="mixer" />}
                label="按原声对齐"
                disabled={blocked || cameras.length < 2 || cameras.some((item) => !item.asset.has_audio)}
                onClick={() => void align()}
              />
            ))}
          <Button
            variant="primary"
            icon={<Icon name={preview ? 'check' : 'video'} />}
            label={preview ? '生成多机位时间线' : '进入监看'}
            disabled={blocked || !range || (preview && (!ready || locked))}
            onClick={submit}
          />
        </>
      }
    >
      {preview && range && !outdated ? (
        <MulticamMonitor
          angles={range.angles}
          workspaceId={app.editorProject.workspaceId}
          fps={fps}
          duration={range.duration}
          master={master}
          cuts={cuts}
          onChange={setCuts}
          locked={blocked}
          onReadyChange={setReady}
        />
      ) : (
        <div className="camera-setup" data-editor-shortcuts="off">
          <section aria-label="可用机位">
            <header>
              <strong>工程视频</strong>
              <span>{cameras.length} / 4</span>
            </header>
            <Input
              aria-label="搜索机位素材"
              value={query}
              placeholder="搜索视频"
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            <div className="camera-sources">
              {!filtered.length && (
                <p role="status">{items.length ? '没有匹配的视频' : '素材库暂无可用视频'}</p>
              )}
              {filtered.map(({ id, name, duration }) => {
                const index = cameras.findIndex((camera) => camera.slot === id);
                return (
                  <Button
                    key={id}
                    variant="bare"
                    disabled={blocked || (index < 0 && cameras.length === 4)}
                    aria-pressed={index >= 0}
                    aria-label={name}
                    title={name}
                    onClick={() => toggle(id)}
                  >
                    <span>{index >= 0 ? index + 1 : <Icon name="film" size={16} />}</span>
                    <span>{name}</span>
                    <small>{frameTime(Math.floor((duration ?? 0) * fps), fps)}</small>
                  </Button>
                );
              })}
            </div>
          </section>
          <section aria-label="同步机位">
            <header>
              <strong>机位同步</strong>
              <span>{fps} fps</span>
            </header>
            <div className="camera-row camera-head">
              <span>机位</span>
              <span>主声源</span>
              <span>偏移帧</span>
            </div>
            {cameras.map(({ slot, asset, offsetFrames }, index) => (
              <div className="camera-row" key={slot}>
                <div>
                  <strong title={asset.name}>
                    {index + 1} · {asset.name}
                  </strong>
                  <small>
                    {!asset.has_audio ? '无原声' : slot === master ? '主机位' : '机位 ' + (index + 1)}
                  </small>
                </div>
                <input
                  aria-label={'主机位 ' + (index + 1)}
                  type="radio"
                  name="camera-master"
                  disabled={blocked}
                  checked={master === slot}
                  onChange={() => {
                    setOffsetInputs({});
                    update(
                      cameras.map((item) => ({ ...item, offsetFrames: item.offsetFrames - offsetFrames })),
                      slot
                    );
                  }}
                />
                <Input
                  type="number"
                  step={1}
                  aria-label={'机位 ' + (index + 1) + ' 偏移帧'}
                  value={offsetInputs[slot] ?? offsetFrames}
                  disabled={blocked || slot === master}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setOffsetInputs({ ...offsetInputs, [slot]: value });
                    const frames = event.currentTarget.valueAsNumber;
                    if (Number.isSafeInteger(frames))
                      update(
                        cameras.map((item) =>
                          item.slot === slot ? { ...item, offsetFrames: frames } : item
                        ),
                        master
                      );
                  }}
                />
              </div>
            ))}
            {cameras.length < 2 && <p>至少需要 2 个机位</p>}
            <footer>
              <span role="status">{status}</span>
              {range && <strong>共同区间 {frameTime(range.duration, fps)}</strong>}
            </footer>
            {master && !masterAudio && <p role="status">主机位无原声，成片将静音。</p>}
          </section>
        </div>
      )}
    </FormDialog>
  );
}
