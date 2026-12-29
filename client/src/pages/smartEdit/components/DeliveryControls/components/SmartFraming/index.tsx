// 在导出取景滑块旁展示取样依据，原位和建议共用工作台的取景框。
import { useLayoutEffect, useRef } from 'react';
import { Spinner } from '@/components/Loading';
import { Button, Icon } from '@/components/ui';
import type { DeliveryProps } from '@/pages/smartEdit/components/DeliveryControls';

export function SmartFraming({ state, disabled }: DeliveryProps) {
  const panel = useRef<HTMLDivElement>(null);
  const { framing, value, options } = state;
  const { state: view, clear, previewReady } = framing;
  const locked = disabled || framing.blocked;
  const scope = options.rangeOnly ? '选区' : '全片';
  const result = view && 'result' in view ? view.result : undefined;
  const comparing = view?.phase === 'original';
  const applied = view?.phase === 'applied';
  const cancel = () => clear();
  const start = () => {
    if (!locked && value) void framing.start(value, options.offset);
  };

  // 切换属性标签会卸载面板，收起侧栏或进入专注预览时则只隐藏它。
  useLayoutEffect(() => () => clear(true), [clear]);
  useLayoutEffect(() => {
    if (view && !applied && panel.current?.closest('[hidden], [inert]')) clear();
  });
  useLayoutEffect(() => {
    if (view?.phase === 'preview' || view?.phase === 'failed' || view?.phase === 'uncertain') {
      panel.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [view?.phase]);

  return (
    <div ref={panel} className="smart-framing" data-phase={view?.phase} role="group" aria-label="智能取景">
      {!view ? (
        <div className="framing-row">
          <Button
            icon={<Icon name="spark" size={15} />}
            size="sm"
            variant="secondary"
            disabled={locked}
            onClick={start}
          >
            智能取景
          </Button>
          <span>分析{scope}主体位置</span>
        </div>
      ) : view.phase === 'running' ? (
        <div className="framing-row">
          <span role="status">
            <Spinner size={14} />
            {view.message}
          </span>
          <Button size="sm" variant="ghost" onClick={cancel}>
            取消分析
          </Button>
        </div>
      ) : view.phase === 'failed' || view.phase === 'uncertain' ? (
        <>
          <p role={view.phase === 'failed' ? 'alert' : 'status'}>
            {view.phase === 'failed'
              ? '取景分析未完成，已保留原位置。请检查素材后重试。'
              : (view.result.clipped ? '取景可能裁掉部分主体。' : '主体位置不够确定。') +
                '已保留原位置，请手动拖动取景框。'}
          </p>
          <div className="framing-row">
            <Button variant="ghost" size="sm" onClick={cancel} disabled={locked}>
              关闭提示
            </Button>
            <Button size="sm" icon={<Icon name="refresh" size={14} />} disabled={locked} onClick={start}>
              重试
            </Button>
          </div>
        </>
      ) : view.phase === 'waiting' ? (
        <div className="framing-row">
          <span role="status">已生成建议，等待画面预览就绪。</span>
          <Button size="sm" variant="ghost" disabled={locked} onClick={cancel}>
            放弃建议
          </Button>
        </div>
      ) : (
        result && (
          <>
            <div className="framing-row" role="status">
              <strong>{applied ? '已采用建议' : comparing ? '正在对比原取景' : '建议预览'}</strong>
              <span>
                {scope} · 采样 {result.samples} 帧
              </span>
            </div>
            <p>
              {comparing
                ? '原位置固定取景'
                : result.follow
                  ? '跟随人脸'
                  : result.method === 'face'
                    ? '固定取景，优先保留人脸'
                    : '固定取景，优先保留画面细节'}{' '}
              · {result.confidence >= 0.8 ? '采样较稳定' : '建议逐段检查'}
            </p>
            {result.follow && !comparing && (
              <p>单人连续移动，播放查看跟随效果。手动拖动取景框可改为固定取景。</p>
            )}
            {result.clipped ? (
              <p role="alert">
                建议位置仍可能裁掉部分主体，请检查画面边缘{state.subtitles && '和字幕遮挡'}。
              </p>
            ) : (
              <p>采样未发现明显裁切。{state.subtitles && '请留意字幕遮挡。'}</p>
            )}
            {applied ? (
              <Button
                variant="ghost"
                size="sm"
                icon={<Icon name="undo" size={14} />}
                onClick={framing.undo}
                disabled={locked}
              >
                撤销取景
              </Button>
            ) : (
              <>
                <div className="delivery-modes framing-compare" role="group" aria-label="对比取景">
                  <button
                    type="button"
                    aria-pressed={comparing}
                    disabled={locked || !previewReady}
                    onClick={() => framing.compare(true)}
                  >
                    原取景
                  </button>
                  <button
                    type="button"
                    aria-pressed={!comparing}
                    disabled={locked || !previewReady}
                    onClick={() => framing.compare(false)}
                  >
                    建议取景
                  </button>
                </div>
                <p>本次导出使用当前取景框。采用后可撤销。</p>
                <div className="framing-row">
                  <Button variant="ghost" size="sm" onClick={cancel} disabled={locked}>
                    放弃建议
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={framing.apply}
                    disabled={locked || !previewReady || comparing}
                  >
                    采用建议
                  </Button>
                </div>
              </>
            )}
          </>
        )
      )}
    </div>
  );
}
