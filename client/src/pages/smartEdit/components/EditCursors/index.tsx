// 编辑动作的只读回放层。光标、跳过、演示和回收均不调用工程写入或媒体命令。
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { Button, Icon } from '@/components/ui';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { useEditCursors } from '@/pages/smartEdit/hooks/useEditCursors';
import { labels, scheduleCursors } from '@/pages/smartEdit/lib/editCursors';
import { measureStage, type Point } from '@/pages/smartEdit/lib/editCursors/anchors';
import { paintFrame, paintParked } from '@/pages/smartEdit/lib/editCursors/paint';
import './style.css';

type Props = {
  controller: ReturnType<typeof useEditCursors>;
  workspace: RefObject<HTMLElement | null>;
  timeMap: EditorController['timeMap'];
};
export default function EditCursors({ controller, workspace, timeMap }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const agentLogo = useRef<HTMLImageElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const progress = useRef<HTMLSpanElement>(null);
  const parked = useRef<{ agent: string; point: Point; until: number } | undefined>(undefined);
  const { run, settings, stop } = controller;
  const latest = useRef({ stop, timeMap, speed: settings.speed });
  useLayoutEffect(() => {
    latest.current = { stop, timeMap, speed: settings.speed };
  });
  useLayoutEffect(() => {
    if (!run) {
      parked.current = undefined;
      return;
    }
    const surface = canvas.current,
      overlay = layer.current,
      root = workspace.current;
    const context = surface?.getContext('2d');
    const doc = root?.ownerDocument,
      view = doc?.defaultView;
    if (!root || !surface || !overlay || !context || !view || !doc || doc.hidden) {
      latest.current.stop();
      return;
    }
    const { steps, agent, example } = run;
    const schedule = scheduleCursors(steps, !!agent);
    const previous = parked.current;
    const from =
      previous && agent === previous.agent && performance.now() < previous.until ? previous.point : undefined;
    parked.current = undefined;
    let pending = 0,
      timer = 0,
      dirty = true,
      live = true,
      elapsed = 0,
      previousTime = performance.now();
    let stage: ReturnType<typeof measureStage>;
    delete overlay.dataset.parked;
    const resize = () => {
      dirty = true;
    };
    function end() {
      if (!live) return;
      live = false;
      latest.current.stop();
    }
    function escape(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        end();
        return;
      }
      if (parked.current) return;
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        doc?.querySelector('dialog[open],[data-popup-layer]')
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      end();
    }
    const obscure = () => {
      if (doc.hidden) end();
    };
    const draw = (now: number) => {
      if (!live) return;
      if (dirty) {
        stage = measureStage(root, schedule.slots, latest.current.timeMap, example, agent);
        if (!stage.width || !stage.height) {
          end();
          return;
        }
        const ratio = Math.min(view.devicePixelRatio || 1, 2);
        surface.width = Math.ceil(stage.width * ratio);
        surface.height = Math.ceil(stage.height * ratio);
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        dirty = false;
      }
      elapsed = Math.min(schedule.duration, elapsed + Math.max(0, now - previousTime) * latest.current.speed);
      previousTime = now;
      const count = paintFrame(context, stage, schedule.slots, elapsed, agent, from, agentLogo.current);
      if (overlay.dataset.cursors !== String(count)) overlay.dataset.cursors = String(count);
      if (progress.current) progress.current.style.transform = `scaleX(${elapsed / schedule.duration})`;
      if (elapsed < schedule.duration) {
        pending = view.requestAnimationFrame(draw);
        return;
      }
      if (!agent) {
        end();
        return;
      }
      const point = stage.anchors.at(-1)?.drop;
      if (!point) {
        end();
        return;
      }
      point.x = Math.max(2, Math.min(point.x, stage.width - 22));
      point.y = Math.max(2, Math.min(point.y, stage.height - 28));
      parked.current = { agent, point, until: now + 12000 };
      paintParked(context, stage, point, agent, agentLogo.current);
      overlay.dataset.parked = 'true';
      timer = view.setTimeout(end, 12000);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    for (const target of root.querySelectorAll(
      '.studio-timeline,.workbench-panels,.transcript-lines,.editor-time-scroll'
    ))
      observer.observe(target);
    const reflow = () => {
      if (parked.current) end();
      else resize();
    };
    const interact = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        !event.target.closest('.cursor-status,.cursor-preferences,.workspace-menu')
      )
        end();
    };
    root.addEventListener('pointerdown', interact, true);
    view.addEventListener('resize', reflow);
    doc.addEventListener('scroll', reflow, true);
    doc.addEventListener('visibilitychange', obscure);
    doc.addEventListener('keydown', escape, true);
    pending = view.requestAnimationFrame(draw);
    return () => {
      live = false;
      view.cancelAnimationFrame(pending);
      view.clearTimeout(timer);
      observer.disconnect();
      root.removeEventListener('pointerdown', interact, true);
      view.removeEventListener('resize', reflow);
      doc.removeEventListener('scroll', reflow, true);
      doc.removeEventListener('visibilitychange', obscure);
      doc.removeEventListener('keydown', escape, true);
    };
  }, [run, workspace]);
  if (!run) return null;
  const description = run.example ? '动效示例 · 不修改工程' : (run.agent ?? '剪辑助手') + ' · 已应用';
  return (
    <div className="edit-cursor-layer" data-example={run.example} data-agent={run.agent} ref={layer}>
      <div className="cursor-guide" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </div>
      <canvas ref={canvas} aria-hidden="true" />
      <div className="cursor-status">
        {run.agent ? (
          <img ref={agentLogo} src="/lycheecut.png" width={16} height={16} alt="" />
        ) : (
          <Icon name="spark" size={15} />
        )}
        <span role="status" aria-live="polite">
          {description} · {run.steps.length} 项
          <span className="ui-sr-only">
            {[...new Set(run.steps.map((step) => labels[step.kind]))].join('，')}
          </span>
        </span>
        <Button
          variant="ghost"
          size="sm"
          label="跳过"
          aria-keyshortcuts="Escape"
          title="跳过动效（Esc）"
          onClick={stop}
        />
        <span className="cursor-meter" aria-hidden="true" ref={progress} />
      </div>
    </div>
  );
}
