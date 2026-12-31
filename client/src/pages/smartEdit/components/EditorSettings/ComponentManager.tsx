// 组件状态来自原生校验结果，变更失败时保留最后一次成功的清单。
import { useEffect, useState } from 'react';
import { invoke } from '@/native';
import { Button, Icon, ProgressBar } from '@/components/ui';
import { useConfirm } from '@/components/Confirm';
import { safeMessage } from '@/api';
import SceneIndexCache from './SceneIndexCache';

const description = {
  'whisper-small': { title: 'Whisper Small', summary: '适合日常口播，识别更快', icon: 'mic' },
  'whisper-medium': { title: 'Whisper Medium', summary: '适合方言和复杂口音，处理较慢', icon: 'mic' },
  'vision-portrait': { title: '精细人像', summary: '本地人像抠图、跟踪与人物取景', icon: 'film' },
  'vision-object': { title: '前景物体', summary: '本地框选、跟踪与前景取景', icon: 'layers' },
  'vision-scenes': { title: '中文图文检索', summary: '识别场景，用自然语言查找镜头', icon: 'spark' },
  chromium: { title: '模板渲染引擎', summary: 'Chromium · 导出网页模板时下载', icon: 'film' },
  mono: { title: '中文等宽字体', summary: '用于代码、终端和口播卡片', icon: 'layers' },
  emoji: { title: '彩色表情字体', summary: '用于口播卡片中的彩色表情', icon: 'spark' },
};
const states = { ready: '已安装', missing: '未安装', damaged: '需要修复', update: '可更新' };
type Resource = {
  id: keyof typeof description;
  state: keyof typeof states;
  selected?: boolean;
  version: string;
  bytes: number;
  downloadBytes: number;
};
type Operation = 'list' | 'install' | 'remove' | 'select';
const size = (bytes: number) => (bytes / 1000000).toFixed(1) + ' MB';
function valid(row: unknown): row is Resource {
  if (!row || typeof row !== 'object') return false;
  const entry = row as Record<string, unknown>;
  return (
    typeof entry.id === 'string' &&
    Object.hasOwn(description, entry.id) &&
    (entry.id.startsWith('whisper-') ? typeof entry.selected === 'boolean' : entry.selected === undefined) &&
    typeof entry.state === 'string' &&
    Object.hasOwn(states, entry.state) &&
    typeof entry.version === 'string' &&
    [entry.bytes, entry.downloadBytes].every(
      (value) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    )
  );
}
async function manage(action: Operation, id?: string) {
  const result = await invoke<unknown>('manage_render_components', { action, id });
  if (
    !Array.isArray(result) ||
    !result.every(valid) ||
    ![0, 2, 3, 5].includes(result.filter((item) => !item.id.startsWith('vision-')).length) ||
    ![0, 3].includes(result.filter((item) => item.id.startsWith('vision-')).length) ||
    (result.some((item) => item.id.startsWith('whisper-')) &&
      (result.filter((item) => item.id.startsWith('whisper-')).length !== 2 ||
        result.filter((item) => item.selected).length !== 1)) ||
    new Set(result.map((item) => item.id)).size !== result.length
  )
    throw Error('组件清单无效。');
  return result;
}
export default function ComponentManager({
  busy,
  setBusy,
}: {
  busy: boolean;
  setBusy: (value: boolean) => void;
}) {
  const confirm = useConfirm();
  const [items, setItems] = useState<Resource[]>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState('list');
  const [notice, setNotice] = useState('');
  const [progress, setProgress] = useState<number>();
  useEffect(() => {
    let active = true;
    void manage('list')
      .then((rows) => {
        if (active) setItems(rows);
      })
      .catch((reason) => {
        if (active) setError(safeMessage(reason));
      })
      .finally(() => {
        if (active) setPending('');
      });
    return () => {
      active = false;
    };
  }, []);
  async function run(action: Operation, item?: Resource) {
    if (pending || busy) return;
    if (
      action === 'remove' &&
      item &&
      !(await confirm(
        '移除「' +
          description[item.id].title +
          '」？' +
          (item.id.startsWith('whisper-')
            ? '已有字幕会保留。下次用此模型转写时需重新下载。'
            : item.id.startsWith('vision-')
              ? '已有蒙版和构图保留。再次分析时需重新下载。'
              : '下次使用相关模板时会重新下载。')
      ))
    )
      return;
    setBusy(true);
    setPending(item?.id ?? action);
    setNotice('');
    setError('');
    setProgress(undefined);
    let stop: (() => void) | undefined;
    try {
      if (action === 'install' && item && (item.id.startsWith('whisper-') || item.id.startsWith('vision-'))) {
        stop = await window.__TAURI__?.event.listen<unknown>(
          item.id.startsWith('vision-') ? 'vision-download-progress' : 'whisper-download-progress',
          ({ payload }) => {
            if (
              payload &&
              typeof payload === 'object' &&
              'id' in payload &&
              payload.id === item.id &&
              'percent' in payload &&
              typeof payload.percent === 'number' &&
              Number.isInteger(payload.percent) &&
              payload.percent >= 0 &&
              payload.percent <= 100
            )
              setProgress(payload.percent);
          }
        );
      }
      const result = await manage(action, item?.id);
      setItems(result);
      setNotice(
        action === 'select'
          ? '新转写将使用所选模型。'
          : action === 'remove'
            ? '组件已移除。'
            : action === 'install'
              ? '组件已安装并通过校验。'
              : '已检查所有组件。'
      );
    } catch (reason) {
      setError(safeMessage(reason));
    } finally {
      stop?.();
      setProgress(undefined);
      setPending('');
      setBusy(false);
    }
  }
  const total =
    items?.filter((item) => item.state === 'ready').reduce((sum, item) => sum + item.bytes, 0) ?? 0;
  const disabled = busy || Boolean(pending);
  return (
    <section className="editor-settings-section" aria-label="可选组件">
      <div className="editor-settings-line">
        <strong>{items?.length ? '已安装 ' + size(total) : '按需安装'}</strong>
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled}
          label={pending === 'list' ? '正在校验…' : '重新检查'}
          onClick={() => void run('list')}
        />
      </div>
      {items?.some((item) => item.id.startsWith('whisper-')) && (
        <>
          <label>
            本地转写模型
            <select
              aria-label="本地转写模型"
              value={items.find((item) => item.selected)?.id}
              disabled={disabled}
              onChange={(event) =>
                void run(
                  'select',
                  items.find((item) => item.id === event.target.value)
                )
              }
            >
              {items
                .filter((item) => item.id.startsWith('whisper-'))
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {description[item.id].title} · {states[item.state]}
                  </option>
                ))}
            </select>
          </label>
          <p>首次本地转写只下载所选模型。也可提前下载供离线使用。已有字幕、普通剪辑和导出不需要语音模型。</p>
        </>
      )}
      {items?.some((item) => item.id.startsWith('vision-')) && (
        <p>
          视觉模型可单独下载，也可首次分析时按需获取。打开工程、预览和导出已存效果无需模型。MCP
          只使用已安装的权重。
        </p>
      )}
      {items?.length === 0 && <p role="status">当前版本使用随包或开发环境资源，无需另装。</p>}
      <div className="editor-settings-list">
        {items
          ?.slice()
          .sort((a, b) => Number(b.selected !== undefined) - Number(a.selected !== undefined))
          .map((item) => {
            const meta = description[item.id];
            const ready = item.state === 'ready';
            return (
              <div className="editor-resource" key={item.id}>
                <span className="editor-resource-icon">
                  <Icon name={meta.icon} />
                </span>
                <div>
                  <strong>{meta.title}</strong>
                  {item.selected && <span className="speech-default">默认模型</span>}
                  <small>{meta.summary}</small>
                  <small>
                    {states[item.state]} · {size(item.bytes)} · {item.version}
                  </small>
                  {pending === item.id && progress !== undefined && (
                    <ProgressBar label={meta.title + ' 下载进度'} value={progress} hasValueLabel />
                  )}
                </div>
                <Button
                  variant={ready ? 'ghost' : 'secondary'}
                  size="sm"
                  disabled={disabled}
                  loading={item.id === pending}
                  label={
                    ready
                      ? '卸载'
                      : item.state === 'update'
                        ? '更新'
                        : item.state === 'damaged'
                          ? '修复'
                          : '下载 ' + size(item.downloadBytes)
                  }
                  aria-label={
                    meta.title +
                    (ready
                      ? '卸载'
                      : item.state === 'damaged'
                        ? '修复'
                        : item.state === 'update'
                          ? '更新'
                          : '下载')
                  }
                  onClick={() => void run(ready ? 'remove' : 'install', item)}
                />
              </div>
            );
          })}
      </div>
      {pending && pending !== 'list' && <p role="status">正在处理组件，请稍候…</p>}
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p className="notice err" role="alert">
          {error}
        </p>
      )}
      <SceneIndexCache busy={disabled} setBusy={setBusy} />
    </section>
  );
}
