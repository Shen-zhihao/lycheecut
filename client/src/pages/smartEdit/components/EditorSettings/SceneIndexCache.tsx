// 只管理语义索引缓存，清理沿用本次统计返回的工作区范围。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useConfirm } from '@/components/Confirm';
import { Button } from '@/components/ui';
import {
  parseCacheClearResult,
  parseCacheInventory,
  sceneIndexResource,
  type CacheInventory,
} from '@/domain/cacheCleanup';
import { invoke, isDesktop } from '@/native';
import './sceneIndexCache.css';

type CacheActivity = 'refresh' | 'clear';
type Statistics = { inventory?: CacheInventory; stale?: 'read' | 'clear' };
type Feedback = { role: 'alert' | 'status'; text: string };

function formatBytes(bytes: number) {
  if (bytes >= 1_000_000_000) return (bytes / 1_000_000_000).toFixed(1) + ' GB';
  if (bytes >= 1_000_000) return (bytes / 1_000_000).toFixed(1) + ' MB';
  if (bytes >= 1_000) return (bytes / 1_000).toFixed(1) + ' KB';
  return bytes + ' B';
}

export default function SceneIndexCache({
  busy,
  setBusy,
}: {
  busy: boolean;
  setBusy: (value: boolean) => void;
}) {
  const confirm = useConfirm();
  const request = useRef<AbortController | undefined>(undefined);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const [activity, setActivity] = useState<CacheActivity | undefined>(isDesktop ? 'refresh' : undefined);
  const [statistics, setStatistics] = useState<Statistics>({});
  const [feedback, setFeedback] = useState<Feedback>();
  const { inventory, stale } = statistics;
  const usage = inventory?.resources.find((item) => item.resource === sceneIndexResource);
  const bytes = usage?.bytes;
  const disabled = busy || Boolean(activity);
  const canClear = !disabled && !stale && !!inventory?.scope && !!bytes;

  // 只在用户操作结束后定位结果，初次统计不改变组件列表的滚动位置。
  useLayoutEffect(() => {
    const button = trigger.current;
    if (activity || !button) return;
    trigger.current = null;
    const { activeElement, body } = button.ownerDocument;
    if (activeElement !== body && activeElement !== button && activeElement !== button.closest('dialog'))
      return;
    (button.disabled ? refreshButton.current : button)?.focus({ preventScroll: true });
    button.closest('section')?.scrollIntoView({ block: 'nearest' });
  }, [activity, statistics]);

  const readUsage = useCallback(async (signal: AbortSignal) => {
    try {
      const result = parseCacheInventory(await invoke<unknown>('cache_info'));
      if (signal.aborted) return;
      const failed = result.resources.some(
        (item) => item.resource === sceneIndexResource && item.bytes === null
      );
      setStatistics((previous) => {
        if (!failed) return { inventory: result };
        // 只在同一范围内保留上次占用，旧值不能授权新的清理。
        const sameScope =
          previous.inventory?.scope === result.scope && previous.inventory?.root === result.root;
        return { inventory: sameScope ? previous.inventory : undefined, stale: 'read' };
      });
    } catch {
      if (!signal.aborted) setStatistics((previous) => ({ ...previous, stale: 'read' }));
    }
  }, []);

  const refreshUsage = useCallback(
    async (button: HTMLButtonElement | null = null) => {
      if (request.current) return;
      const controller = new AbortController();
      request.current = controller;
      trigger.current = button;
      setActivity('refresh');
      setFeedback(undefined);
      try {
        await readUsage(controller.signal);
      } finally {
        if (request.current === controller) {
          request.current = undefined;
          setActivity(undefined);
        }
      }
    },
    [readUsage]
  );

  useEffect(() => {
    let active = true;
    // 跳过开发模式中紧接着被卸载的首次挂载，避免重复统计争用原生锁。
    if (isDesktop)
      queueMicrotask(() => {
        if (active) void refreshUsage();
      });
    return () => {
      active = false;
      request.current?.abort();
      request.current = undefined;
    };
  }, [refreshUsage]);

  async function clearIndex(button: HTMLButtonElement) {
    if (!canClear || request.current) return;
    const { root, scope } = inventory;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    let accepted = false;
    try {
      accepted = await confirm(
        '清理当前工作区的语义索引缓存（' +
          formatBytes(bytes) +
          '）？源素材、工程、已安装模型和授权都会保留。下次分析素材画面时会重新生成索引。',
        undefined,
        signal
      );
      if (!accepted || signal.aborted) return;
      trigger.current = button;
      setBusy(true);
      setActivity('clear');
      setFeedback(undefined);
      const result = parseCacheClearResult(
        await invoke<unknown>('clear_cache', {
          resource: sceneIndexResource,
          expectedRoot: root,
          expectedScope: scope,
        })
      );
      if (signal.aborted) return;
      const released = formatBytes(result.removed_bytes);
      setFeedback(
        result.failed_entries > 0
          ? { role: 'alert', text: `已释放 ${released}，仍有 ${result.failed_entries} 项未能清理。` }
          : { role: 'status', text: `清理完成，已释放 ${released}。` }
      );
      setActivity('refresh');
      await readUsage(signal);
    } catch {
      if (!signal.aborted) {
        setStatistics((previous) => ({ ...previous, stale: 'clear' }));
        setFeedback({ role: 'alert', text: '未能确认清理结果，请刷新占用后再试。' });
      }
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setActivity(undefined);
        if (accepted) setBusy(false);
      }
    }
  }

  if (!isDesktop) return null;

  const usageText =
    activity === 'refresh'
      ? '正在统计占用…'
      : activity === 'clear'
        ? '正在清理…'
        : inventory && !usage
          ? '当前版本暂不支持单独清理语义索引缓存。'
          : bytes == null
            ? '占用暂不可用'
            : (stale ? '上次统计 ' : '占用 ') + formatBytes(bytes);

  return (
    <section className="scene-index-cache" aria-label="语义索引缓存">
      <div className="scene-index-cache-header">
        <strong>语义索引缓存</strong>
        <div className="scene-index-cache-actions">
          <Button
            ref={refreshButton}
            size="sm"
            variant="ghost"
            label="刷新占用"
            disabled={disabled}
            onClick={(event) => void refreshUsage(event.currentTarget)}
          />
          <Button
            size="sm"
            variant="destructive"
            label="清理索引缓存"
            disabled={!canClear}
            onClick={(event) => void clearIndex(event.currentTarget)}
          />
        </div>
      </div>
      <p>仅清理当前工作区的本地索引，下次分析素材画面时会重新生成。</p>
      <p role="status">{usageText}</p>
      {stale === 'read' && (
        <p className="notice err" role="alert">
          无法统计语义索引占用，请刷新后重试。
        </p>
      )}
      {feedback && (
        <p className={feedback.role === 'alert' ? 'notice err' : undefined} role={feedback.role}>
          {feedback.text}
        </p>
      )}
    </section>
  );
}
