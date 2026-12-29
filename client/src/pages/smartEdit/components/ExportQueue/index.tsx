// 主窗口的多轨后台导出队列与历史，仅根据快照展示并发送用户操作。
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button, EmptyState, Icon, IconButton, RadioChoice, RadioGroup, Tabs } from '@/components/ui';
import type { QueueAction, QueueSnapshot } from '@/domain/exportQueue';
import { QueueDialog } from '@/pages/smartEdit/components/ExportQueue/components/QueueDialog';
import { QueueRow } from '@/pages/smartEdit/components/ExportQueue/components/QueueRow';
import './style.css';

type ExportQueueProps = {
  snapshot: QueueSnapshot;
  loading: boolean;
  busy: boolean;
  error: string;
  onAction: (action: QueueAction, id?: string) => void;
  onClose: () => void;
  onRefresh: () => void;
  history: boolean;
};

type View = 'queue' | 'history';
const tabs: { value: View; label: string }[] = [
  { value: 'queue', label: '队列' },
  { value: 'history', label: '历史' },
];
const finished = new Set(['completed', 'failed', 'cancelled', 'interrupted']);

function navigateRows(event: KeyboardEvent<HTMLOListElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !(event.target instanceof Element))
    return;
  const item = event.target.closest('li');
  if (!item) return;
  const list = event.currentTarget;
  const next =
    event.key === 'Home'
      ? list.firstElementChild
      : event.key === 'End'
        ? list.lastElementChild
        : event.key === 'ArrowDown'
          ? item.nextElementSibling
          : event.key === 'ArrowUp'
            ? item.previousElementSibling
            : undefined;
  if (next === undefined) return;
  event.preventDefault();
  if (next instanceof HTMLElement) next.focus();
}

export function ExportQueue({
  snapshot,
  loading,
  busy,
  error,
  onAction,
  onClose,
  onRefresh,
  history,
}: ExportQueueProps) {
  const [view, setView] = useState<View>(history ? 'history' : 'queue');
  const [confirmClear, setConfirmClear] = useState(false);
  const panelId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const focused = useRef<{ target: HTMLElement; index: number } | undefined>(undefined);
  const { items, paused, parallelism, warning } = snapshot;
  const showHistory = view === 'history';
  const rows = items.filter((item) => finished.has(item.status) === showHistory);
  if (showHistory)
    rows.sort((left, right) => (right.finishedAt ?? right.createdAt) - (left.finishedAt ?? left.createdAt));
  const completed = items.filter((item) => item.status === 'completed').length;
  const failed = items.filter((item) => item.status === 'failed').length;
  const active = showHistory ? items.length - rows.length : rows.length;
  const summary = [
    '队列中 ' + active + ' 项',
    '已完成 ' + completed + ' 项',
    failed > 0 && '失败 ' + failed + ' 项',
  ]
    .filter(Boolean)
    .join(' · ');
  const disabled = busy || loading;
  const clearDisabled = disabled || rows.length === 0;

  // 轮询可能让正在操作的行转入历史。焦点落到邻近任务，列表空时回到当前页签。
  useLayoutEffect(() => {
    const previous = focused.current;
    const container = panel.current;
    if (!container || !previous || (previous.target.isConnected && !previous.target.matches(':disabled')))
      return;
    focused.current = undefined;
    if (container.ownerDocument.activeElement !== container.ownerDocument.body) return;
    const tasks = container.querySelectorAll('li');
    const next =
      tasks[Math.min(previous.index, tasks.length - 1)] ??
      container.closest('dialog')?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    next?.focus();
  });

  return (
    <>
      <QueueDialog
        title="导出任务"
        onClose={onClose}
        controls={
          <IconButton
            label="刷新导出任务"
            size="sm"
            variant="ghost"
            icon={<Icon name="refresh" />}
            disabled={disabled}
            onClick={onRefresh}
          />
        }
      >
        <div className="ui-dialog-nav">
          <Tabs label="导出任务视图" value={view} items={tabs} panelId={panelId} onChange={setView} />
          <span className="export-queue-summary" role="status">
            {loading ? '正在加载…' : busy ? '正在处理…' : items.length > 0 && summary}
          </span>
        </div>
        <div
          key={view}
          ref={panel}
          id={panelId}
          role="tabpanel"
          aria-label={showHistory ? '历史' : '队列'}
          className="ui-dialog-body"
          aria-busy={disabled}
        >
          {error && (
            <p className="export-queue-feedback" role="alert">
              {error}
            </p>
          )}
          {warning && (
            <p className="export-queue-feedback" role="status">
              {warning}
            </p>
          )}
          {showHistory ? (
            <div className="export-queue-tools">
              <span>清空记录会保留已导出的文件。</span>
              <Button
                size="sm"
                variant="secondary"
                icon={<Icon name="trash" />}
                disabled={clearDisabled}
                onClick={() => setConfirmClear(true)}
              >
                清空记录
              </Button>
            </div>
          ) : (
            <div className="export-queue-tools">
              <div className="export-queue-scheduling">
                <Button
                  size="sm"
                  disabled={disabled}
                  icon={<Icon name={paused ? 'play' : 'pause'} />}
                  onClick={() => onAction(paused ? 'resumeAll' : 'pauseAll')}
                >
                  {paused ? '恢复队列' : '暂停队列'}
                </Button>
                <span>
                  {paused ? '队列已暂停，运行中的任务将继续。' : '关闭此面板可继续剪辑，退出应用会中断任务。'}
                </span>
              </div>
              <RadioGroup
                label="并行度"
                hideLabel
                orientation="horizontal"
                disabled={disabled}
                value={String(parallelism)}
                onChange={(value) => onAction(value === '2' ? 'parallel' : 'serial')}
              >
                <RadioChoice value="1" label="串行（1）" />
                <RadioChoice value="2" label="并行（2）" />
              </RadioGroup>
            </div>
          )}
          {rows.length ? (
            <ol
              className="export-queue-list"
              role="list"
              aria-label={showHistory ? '导出历史' : '导出队列'}
              onKeyDown={navigateRows}
              onFocusCapture={(event) => {
                const row = event.target.closest('li');
                if (row)
                  focused.current = {
                    target: event.target,
                    index: Array.from(event.currentTarget.children).indexOf(row),
                  };
              }}
            >
              {rows.map((item) => (
                <QueueRow
                  key={item.id}
                  item={item}
                  history={showHistory}
                  disabled={disabled}
                  onAction={onAction}
                />
              ))}
            </ol>
          ) : (
            !loading &&
            !error && (
              <EmptyState
                message={
                  showHistory
                    ? '暂无导出记录'
                    : items.length > 0
                      ? '当前队列已空，可在历史中查看导出结果。'
                      : '暂无待处理的导出任务'
                }
              />
            )
          )}
        </div>
      </QueueDialog>
      {confirmClear && (
        <QueueDialog title="清空导出记录" confirm onClose={() => setConfirmClear(false)}>
          <div className="ui-dialog-body">
            确定清空全部导出历史吗？已保存的成片、音频和字幕文件都会保留，队列中的任务不受影响。
          </div>
          <footer className="ui-dialog-footer ui-dialog-actions">
            <Button onClick={() => setConfirmClear(false)}>取消</Button>
            <Button
              variant="destructive"
              disabled={clearDisabled}
              onClick={() => {
                setConfirmClear(false);
                onAction('clear');
              }}
            >
              确认清空
            </Button>
          </footer>
        </QueueDialog>
      )}
    </>
  );
}
