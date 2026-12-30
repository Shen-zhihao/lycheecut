// 在当前工程内组合时间线与导出预设，由主窗口统一选择文件夹并提交队列。
import { useMemo, useState } from 'react';
import { Button, FormDialog, Input } from '@/components/ui';
import type { QueueInput } from '@/domain/exportQueue';
import { frameTime } from '@/hooks/useEditorPlayback';
import {
  batchPresets,
  composeBatch,
  planBatch,
  taskLimit,
} from '@/pages/smartEdit/components/BatchExport/lib/batchPlan';
import { codecLabels } from '@/pages/smartEdit/components/DeliveryControls/data/encoding';
import type { useDelivery } from '@/pages/smartEdit/components/DeliveryControls/hooks/useDelivery';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import './style.css';

type BatchExportProps = {
  app: EditorController;
  state: ReturnType<typeof useDelivery>;
  busy: boolean;
  error: string;
  onSubmit: (items: QueueInput[]) => void;
  onClose: () => void;
};

function toggle(selected: string[], id: string) {
  return selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id];
}

export function BatchExport({ app, state, busy, error, onSubmit, onClose }: BatchExportProps) {
  const { timelineBook, timelineActive, timeline, editing, subtitles, timeMap, assets, captionProblem } = app;
  const { settings, options } = state;
  const [tabIds, setTabIds] = useState(() =>
    timeline?.clips.length || timeline?.nested?.length || timeline?.graphics?.length
      ? [timelineBook.activeId]
      : []
  );
  const [presetIds, setPresetIds] = useState(['current']);
  const [issue, setIssue] = useState('');
  const plan = useMemo(
    () =>
      planBatch(
        { timelineBook, timelineActive, timeline, editing, subtitles, timeMap, assets, captionProblem },
        { settings, options },
        tabIds,
        presetIds
      ),
    [
      timelineBook,
      timelineActive,
      timeline,
      editing,
      subtitles,
      timeMap,
      assets,
      captionProblem,
      settings,
      options,
      tabIds,
      presetIds,
    ]
  );
  const count = tabIds.length * presetIds.length;
  const size = settings.custom || options.size ? state.width + ' × ' + state.height : '原画幅';
  const codec = codecLabels[settings.codec];
  const description = state.video
    ? size + ' · ' + settings.fps + ' fps · ' + codec + ' ' + state.extension.toUpperCase()
    : (settings.kind === 'audio' ? '仅音频' : '仅字幕') + ' · ' + state.extension.toUpperCase();
  function submit() {
    if (busy || plan.problem) return;
    let items: QueueInput[];
    try {
      items = composeBatch(app, plan.tasks);
    } catch {
      setIssue('无法生成本批任务，请检查所选时间线的片段、叠化和素材关联。');
      return;
    }
    setIssue('');
    onSubmit(items);
  }
  return (
    <FormDialog
      title="批量导出"
      className="batch-export"
      height="content"
      trackChanges={false}
      closeDisabled={busy}
      onClose={onClose}
      subtitle="每条时间线按所选预设分别导出，最多并发 2 路。"
      feedback={plan.problem || issue || error}
      actions={
        <>
          <div className="batch-export-count" role="status">
            {tabIds.length} 条时间线 × {presetIds.length} 个预设{' '}
            <strong>
              {count} / {taskLimit} 项
            </strong>
          </div>
          <Button disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={busy}
            showLoadingLabel
            disabled={busy || Boolean(plan.problem)}
            onClick={submit}
          >
            选择文件夹并加入队列
          </Button>
        </>
      }
    >
      <div className="batch-export-body" data-editor-shortcuts="off">
        <section aria-label="时间线">
          <h3>
            时间线 <span>{options.rangeOnly ? '各自的入点到出点' : '全片'}</span>
          </h3>
          <div className="batch-export-tabs">
            {timelineBook.tabs.map((tab) => {
              const active = tab.id === timelineBook.activeId;
              const source = active ? timeline : tab.draft?.timeline;
              const count =
                (source?.clips.length ?? 0) + (source?.nested?.length ?? 0) + (source?.graphics?.length ?? 0);
              const empty = !source || !count;
              const range = options.rangeOnly && plan.tasks.find((task) => task.tab.id === tab.id)?.frames;
              return (
                <label key={tab.id} className="batch-export-option">
                  <Input
                    type="checkbox"
                    aria-label={tab.name}
                    checked={tabIds.includes(tab.id)}
                    disabled={busy || empty}
                    onChange={() => {
                      setIssue('');
                      setTabIds(toggle(tabIds, tab.id));
                    }}
                  />
                  <span>
                    <strong>
                      {tab.name}
                      {active && <small>当前</small>}
                    </strong>
                    <span>
                      {empty
                        ? '空白时间线'
                        : range
                          ? 'I ' +
                            frameTime(range.start, source.fps) +
                            ' – O ' +
                            frameTime(range.end - 1, source.fps)
                          : count + ' 个片段 · ' + source.width + ' × ' + source.height}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </section>
        <section aria-label="导出预设">
          <h3>
            导出预设 <span>可多选</span>
          </h3>
          <div className="batch-export-presets">
            {batchPresets.map((preset) => (
              <label key={preset.value} className="batch-export-option">
                <Input
                  type="checkbox"
                  aria-label={preset.label}
                  checked={presetIds.includes(preset.value)}
                  disabled={busy}
                  onChange={() => {
                    setIssue('');
                    setPresetIds(toggle(presetIds, preset.value));
                  }}
                />
                <span>
                  <strong>{preset.label}</strong>
                  <span>{preset.value === 'current' ? description : preset.description}</span>
                </span>
              </label>
            ))}
          </div>
          <p>平台预设居中取景，沿用各时间线的字幕开关。选一次文件夹，系统自动命名。</p>
        </section>
      </div>
    </FormDialog>
  );
}
