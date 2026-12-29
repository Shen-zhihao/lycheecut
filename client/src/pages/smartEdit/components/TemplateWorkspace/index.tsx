// 在独立工作区内选择、编辑和导出本地模板，保留多轨工程。
import { useEffect, useMemo, useRef, useState } from 'react';
import EditorSettings from '@/pages/smartEdit/components/EditorSettings';
import EditorProjectBar, { type ProjectActions } from '@/components/EditorProjectBar';
import { BusyButton, Spinner } from '@/components/Loading';
import PlaybackBar from '@/components/PlaybackBar';
import { Button, Icon, Input } from '@/components/ui';
import { templateKey } from '@/domain/templateDrafts';
import { useAutoPreview } from '@/hooks/useAutoPreview';
import { useEditorPlayback } from '@/hooks/useEditorPlayback';
import { useEditorShortcuts } from '@/hooks/useEditorShortcuts';
import { useWorkspaceDocument } from '@/hooks/useWorkspaceDocument';
import { useMediaOwner } from '@/mediaTasks';
import { isDesktop } from '@/native';
import TemplateGallery from '@/pages/smartEdit/components/TemplateWorkspace/components/TemplateGallery';
import TemplateInspector from '@/pages/smartEdit/components/TemplateWorkspace/components/TemplateInspector';
import {
  returnToMultitrack,
  templateSession,
} from '@/pages/smartEdit/components/TemplateWorkspace/lib/templateSession';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { templatePresentation } from '@/templates';
import '@/styles/editor-flow.css';
import './style.css';

export default function TemplateWorkspace({ app }: { app: EditorController }) {
  return <Workspace key={app.editorProject.generation} app={app} />;
}

function Workspace({ app }: { app: EditorController }) {
  const owner = useMediaOwner();
  const ownerDocument = useWorkspaceDocument();
  const projectActions = useRef<ProjectActions>(null);
  const [settings, setSettings] = useState(false);
  const [projectDialog, setProjectDialog] = useState(false);
  const [browsing, setBrowsing] = useState(!app.templateChosen);
  const [leaving, setLeaving] = useState(false);
  const session = templateSession(app, owner);
  const locked = session.locked || leaving;
  const previewEnabled = isDesktop && !browsing && session.ready && !projectDialog;
  const interacting = useAutoPreview(
    app.previewKey,
    app.previewAttempt,
    previewEnabled && !app.exportRecovery.job,
    locked,
    app.startPreview,
    () => app.setError('预览启动失败，请检查素材和参数后重新加载。')
  );

  // 参数与字幕走预览消息，仅素材、画幅或模板变化才更换预览进程。
  const template = useMemo(() => {
    if (browsing || !session.ready) return;
    const job = app.compose();
    if ('kind' in job) return;
    return {
      output: job.output,
      payload: JSON.stringify({ params: job.params, editing: job.editing }),
    };
  }, [app, browsing, session.ready]);
  const playback = useEditorPlayback(
    browsing ? '' : session.previewUrl,
    app.template.id,
    template?.payload ?? '{}',
    app.editorProject.generation + ':' + templateKey(app.template),
    false,
    app.timeMap
  );
  const preparing = app.previewStarting || (session.previewing && !app.previewUrl);
  const { width, height, fps } = template?.output ?? app.template.manifest.canvas;
  const { name } = templatePresentation(app.template.manifest);
  const keyboard = useEditorShortcuts(
    {
      play: () => playback.command(playback.state.playing ? 'pause' : 'play'),
      frameBack: () => playback.command('step', -1),
      frameNext: () => playback.command('step', 1),
      save: () =>
        void app.run(async () => {
          await projectActions.current?.save();
        }),
    },
    locked
  );

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        ownerDocument.querySelector('dialog[open],[role="dialog"],[role="alertdialog"],[data-popup-layer]')
      )
        return;
      event.preventDefault();
      setLeaving(true);
    };
    ownerDocument.addEventListener('keydown', onEscape);
    return () => ownerDocument.removeEventListener('keydown', onEscape);
  }, [ownerDocument]);

  useEffect(() => {
    if (!leaving || session.pending) return;
    setLeaving(false);
    void app.run(() => returnToMultitrack(app, owner));
  }, [leaving, session.pending, app, owner]);

  return (
    <section
      className="editor-workbench template-flow local-templates"
      aria-label="模板剪辑"
      tabIndex={-1}
      onKeyDown={keyboard}
    >
      <header className="workbench-toolbar">
        <Button
          size="sm"
          variant="secondary"
          aria-keyshortcuts="Escape"
          disabled={leaving}
          icon={<Icon name="back" />}
          onClick={() => setLeaving(true)}
        >
          返回多轨 <kbd aria-hidden="true">Esc</kbd>
        </Button>
        {leaving && <span role="status">当前操作完成后返回多轨…</span>}
        <Button
          size="sm"
          variant="ghost"
          label="组件管理"
          icon={<Icon name="gear" size={15} />}
          onClick={() => setSettings(true)}
        />
        {settings && <EditorSettings initial="components" onClose={() => setSettings(false)} />}
        <EditorProjectBar
          app={app}
          disabled={locked}
          pauseSave={interacting || browsing}
          onDialogChange={setProjectDialog}
          actionsRef={projectActions}
        />
        {!browsing && (
          <BusyButton
            className="button small ghost"
            disabled={locked}
            onClick={() =>
              app.run(async () => {
                if (app.renderMode === 'preview') await app.closePreview(true);
                setBrowsing(true);
              })
            }
          >
            <Icon name="layers" />
            更换模板
          </BusyButton>
        )}
      </header>
      {browsing ? (
        <TemplateGallery app={app} locked={locked} edit={() => setBrowsing(false)} />
      ) : (
        <div className="workbench-panels">
          <section className="workbench-preview" aria-label="模板预览">
            <div className="preview-caption">
              <span>{name}</span>
              <span>
                {width} × {height} · {fps} fps
              </span>
              {session.previewing && (
                <BusyButton
                  className="button small ghost"
                  disabled={locked}
                  onClick={() => app.run(app.closePreview)}
                >
                  关闭预览
                </BusyButton>
              )}
            </div>
            <div className="preview-picture">
              {playback.url ? (
                <iframe
                  ref={playback.iframe}
                  src={playback.url}
                  title="模板画面预览"
                  sandbox="allow-scripts allow-same-origin"
                  allow="autoplay"
                  tabIndex={-1}
                  onLoad={playback.sync}
                />
              ) : (
                <div className="preview-empty" role="status">
                  <strong>{name}</strong>
                  {preparing && <Spinner />}
                  <p>
                    {!isDesktop
                      ? '请在桌面应用中导入素材、预览和导出。'
                      : session.exporting
                        ? '正在导出模板视频'
                        : app.previewProblem || (preparing ? '正在准备预览…' : '可在播放栏打开预览。')}
                  </p>
                </div>
              )}
            </div>
            {playback.state.error && (
              <p className="preview-error" role="alert">
                画面加载失败，请检查素材和参数后重新加载。
              </p>
            )}
            <Input
              type="range"
              aria-label="预览进度"
              min={0}
              step={1}
              max={Math.max(0, Math.ceil(playback.state.duration * playback.state.fps) - 1)}
              value={playback.state.frame}
              disabled={!playback.state.ready}
              onChange={(event) => playback.seek(event.target.valueAsNumber)}
            />
            <PlaybackBar
              playback={playback}
              preparing={preparing}
              disabled={locked || !previewEnabled}
              refresh={() => app.run(app.startPreview)}
            />
          </section>
          <TemplateInspector
            key={templateKey(app.template)}
            app={app}
            playback={playback}
            locked={locked}
            ready={session.ready}
            owner={owner}
          />
        </div>
      )}
    </section>
  );
}
