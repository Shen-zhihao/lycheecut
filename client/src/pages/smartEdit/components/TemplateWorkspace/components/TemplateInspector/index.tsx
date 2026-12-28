// 编辑模板内容与字幕，复用工程控制器的导出、取消和续渲流程。
import { useId, useState } from 'react';
import CaptionEditor from '@/components/CaptionEditor';
import ExportProfile from '@/components/ExportProfile';
import { BusyButton } from '@/components/Loading';
import { ExportWaiting } from '@/components/TaskWaiting';
import TemplateProperties from '@/components/TemplateProperties';
import { Button, Input, Tabs } from '@/components/ui';
import type { EditorPlayback } from '@/hooks/useEditorPlayback';
import { invoke, isDesktop } from '@/native';
import TemplateMedia from '@/pages/smartEdit/components/TemplateWorkspace/components/TemplateMedia';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';

type Panel = 'media' | 'params' | 'captions' | 'export';

export default function TemplateInspector({
  app,
  playback,
  locked,
  ready,
  owner,
}: {
  app: EditorController;
  playback: EditorPlayback;
  locked: boolean;
  ready: boolean;
  owner: string;
}) {
  const panelId = useId();
  const missing = app.template.manifest.slots.some(
    (slot) => app.assets[slot.id]?.missing || (!slot.optional && !app.assets[slot.id])
  );
  const [panel, setPanel] = useState<Panel>(missing ? 'media' : 'params');
  const [scene, setScene] = useState<number | null>(null);
  const exporting = app.renderMode === 'export';
  const tabs: { value: Panel; label: string }[] = [
    { value: 'media', label: '素材' },
    { value: 'params', label: '参数' },
  ];
  if (app.template.manifest.duration.mode === 'slot') tabs.push({ value: 'captions', label: '字幕' });
  tabs.push({ value: 'export', label: '导出' });

  return (
    <aside className="workbench-properties" aria-label="模板设置">
      <Tabs
        label="模板设置"
        size="sm"
        panelId={panelId}
        value={panel}
        items={tabs}
        disabled={locked}
        onChange={setPanel}
      />
      <div key={panel} id={panelId} className="workbench-scroll" role="tabpanel" tabIndex={0}>
        {panel === 'media' && <TemplateMedia app={app} locked={locked} />}
        {panel === 'params' && (
          <TemplateProperties
            app={app}
            selected={scene}
            select={setScene}
            locked={locked}
            previewDuration={playback.state.duration}
          />
        )}
        {panel === 'captions' && <CaptionEditor app={app} playback={playback} locked={locked} />}
        {panel === 'export' && (
          <>
            <ExportWaiting
              event={app.render}
              active={exporting && Boolean(app.activeTask)}
              cancel={() => app.run(app.cancelExport)}
            />
            {app.previewProblem && (
              <p className="notice warn" role="status">
                {app.previewProblem}
              </p>
            )}
            {app.exportRecovery.message && (
              <div className="notice warn" role="status">
                <p>{app.exportRecovery.message}</p>
                {app.exportRecovery.job && (
                  <BusyButton
                    className="button secondary"
                    disabled={locked || !isDesktop || !ready || Boolean(owner || app.activeTask)}
                    onClick={() => app.run(app.resumeExport)}
                  >
                    继续上次导出
                  </BusyButton>
                )}
              </div>
            )}
            {app.render?.type === 'error' && !app.activeTask && !app.exportRecovery.message && (
              <p className="notice err" role="alert">
                处理失败，请检查素材和参数后重试。
              </p>
            )}
            {app.output && (
              <>
                <p className="notice ok" role="status">
                  {app.exportFingerprint === app.fingerprint ? '成片已保存' : '上次成片与当前内容不同'}
                </p>
                <BusyButton
                  className="button secondary"
                  disabled={!isDesktop}
                  onClick={() => app.run(() => invoke('show_output', { path: app.output }))}
                >
                  在文件夹中查看
                </BusyButton>
              </>
            )}
            <ExportProfile value={app.profile} change={app.setProfile} disabled={locked} />
            <label className="check">
              <Input
                type="checkbox"
                checked={app.subtitles}
                disabled={locked}
                onChange={(event) => app.setSubtitles(event.target.checked)}
              />
              显示字幕
            </label>
          </>
        )}
      </div>
      <footer className="flow-footer">
        {panel === 'export' ? (
          <BusyButton
            className="button primary"
            disabled={locked || !ready || !isDesktop}
            onClick={() =>
              app.run(async () => {
                playback.command('pause');
                await app.startExport();
              })
            }
          >
            {exporting ? '正在导出…' : '导出视频'}
          </BusyButton>
        ) : (
          <Button
            variant="primary"
            disabled={locked}
            onClick={() => setPanel(panel === 'media' ? 'params' : 'export')}
          >
            {panel === 'media' ? '编辑参数' : '导出设置'}
          </Button>
        )}
      </footer>
    </aside>
  );
}
