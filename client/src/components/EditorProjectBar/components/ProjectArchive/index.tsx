// 把已保存工程和素材导出为独立归档，或把选中的归档复制到当前工作区。
import { useRef, useState } from 'react';
import { Button, FormDialog } from '@/components/ui';
import { invoke } from '@/native';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { safeMessage } from '@/api';

type ArchiveResult = { name: string; assets: number; bytes: number };
type ImportedArchive = ArchiveResult & { project_id: string; revision: string };

function archiveResult(value: unknown): value is Record<string, unknown> & ArchiveResult {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'name' in value &&
    typeof value.name === 'string' &&
    value.name.trim() &&
    'assets' in value &&
    typeof value.assets === 'number' &&
    Number.isSafeInteger(value.assets) &&
    value.assets >= 0 &&
    'bytes' in value &&
    typeof value.bytes === 'number' &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes >= 0
  );
}

function importedArchive(value: unknown): value is ImportedArchive {
  return (
    archiveResult(value) &&
    typeof value.project_id === 'string' &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.project_id) &&
    typeof value.revision === 'string' &&
    /^[a-f0-9]{64}$/.test(value.revision)
  );
}

export default function ProjectArchive({
  app,
  disabled,
  offline,
  canOpen,
  stopPreview,
  onClose,
}: {
  app: EditorController;
  disabled: boolean;
  offline: boolean;
  canOpen: () => boolean;
  stopPreview: () => Promise<void>;
  onClose: () => void;
}) {
  const project = app.editorProject;
  const [pending, setPending] = useState<'import' | 'export'>();
  const [feedback, setFeedback] = useState<{ kind: 'warning' | 'success'; message: string }>();
  const running = useRef(false);
  const latest = useRef(canOpen);
  latest.current = canOpen;
  async function archive(action: 'import' | 'export') {
    if (running.current || disabled || (action === 'export' && offline)) return;
    running.current = true;
    setPending(action);
    setFeedback(undefined);
    const { workspaceId } = project;
    try {
      await app.withLocalFiles(async () => {
        if (action === 'export') {
          // save() returns the revision just written, even before React has rendered the new state.
          const saved = project.dirty || !project.id || !project.revision ? await project.save() : undefined;
          const projectId = saved?.id ?? project.id;
          const expectedRevision = saved?.revision ?? project.revision;
          if (!projectId || !expectedRevision) throw Error('请先保存当前工程。');
          const result = await invoke<unknown>('export_editor_archive', {
            workspaceId,
            projectId,
            expectedRevision,
          });
          if (result === null) return;
          if (!archiveResult(result)) throw Error('归档结果无法核对，请检查所选文件夹。');
          setFeedback({
            kind: 'success',
            message: '已归档 ' + result.assets + ' 个素材。迁移时请保留整个归档文件夹。',
          });
          return;
        }
        const safeToOpen = () => latest.current();
        const openWhenReady = safeToOpen();
        const result = await invoke<unknown>('import_editor_archive', { workspaceId });
        if (result === null) return;
        if (!importedArchive(result) || result.project_id === project.id)
          throw Error('归档结果无法核对，当前工程保持原样。');
        if (openWhenReady && safeToOpen()) {
          try {
            await stopPreview();
            if (!safeToOpen()) throw Error('当前工程已变化。');
            await project.open(
              result.project_id,
              () => {
                if (!safeToOpen()) throw Error('当前工程已变化。');
              },
              result.revision
            );
            app.setNotice('归档已复制为新工程，可以继续编辑。');
            onClose();
            return;
          } catch (reason) {
            setFeedback({
              kind: 'warning',
              message: '新工程已导入，当前工作区未切换。' + safeMessage(reason),
            });
            return;
          }
        }
        setFeedback({ kind: 'success', message: '新工程已导入，当前编辑保留。可从工程列表打开副本。' });
      });
    } catch (reason) {
      setFeedback({ kind: 'warning', message: safeMessage(reason) });
    } finally {
      running.current = false;
      setPending(undefined);
    }
  }
  return (
    <FormDialog
      title="工程归档与迁移"
      subtitle="在本机选取文件夹，带上工程与引用素材。"
      closeDisabled={Boolean(pending)}
      onClose={onClose}
      trackChanges={false}
      actions={<Button label="关闭" onClick={onClose} disabled={Boolean(pending)} />}
    >
      <div className="editor-archive-options">
        <section>
          <h3>带走当前工程</h3>
          <p>先保存当前修改，再生成包含校验清单的独立文件夹。素材缺失时请先找回。</p>
          <Button
            label="导出归档文件夹"
            variant="primary"
            disabled={disabled || !!pending || offline || !project.name.trim()}
            onClick={() => void archive('export')}
          />
        </section>
        <section>
          <h3>从另一台电脑恢复</h3>
          <p>选择包含清单的归档文件夹。校验后复制为独立工程，原有工程和原文件会保留。</p>
          <Button
            label="导入为新工程"
            disabled={disabled || !!pending}
            onClick={() => void archive('import')}
          />
        </section>
        {pending && (
          <p className="helper" role="status">
            正在核对和复制文件，素材较大时需要一些时间。
          </p>
        )}
        {feedback && (
          <p
            className={feedback.kind === 'warning' ? 'notice warn' : 'notice'}
            role={feedback.kind === 'warning' ? 'alert' : 'status'}
          >
            {feedback.message}
          </p>
        )}
      </div>
    </FormDialog>
  );
}
