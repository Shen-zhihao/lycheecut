// 底部 Dock 导航：macOS 风格悬浮图标栏，支持档位大小与自动隐藏，只接收展示状态和回调。
import { useEffect, useRef, useState } from 'react';
import Icon from '@/components/Icon';
import type { DockSettings } from '@/lib/dockSettings';
import './styles.css';

export interface DockItem {
  id: string;
  label: string;
  icon: string;
  selected: boolean;
}

/** 自动隐藏时，鼠标移出 Dock 后再等多久收起。 */
const HIDE_DELAY_MS = 5000;

export default function Dock({ items, settings, onSelect }: {
  items: readonly DockItem[];
  settings: DockSettings;
  onSelect: (id: string) => void;
}) {
  const [revealed, setRevealed] = useState(false);
  // 指针点击后释放焦点，自动隐藏才能在鼠标离开时真正收起；键盘操作仍保留焦点和可见状态。
  const pointerPress = useRef(false);
  // 鼠标移出后延迟收起，留出回到图标栏的时间，也避免移入图标时闪回。
  const hideTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(hideTimer.current), []);
  function reveal() {
    window.clearTimeout(hideTimer.current);
    setRevealed(true);
  }
  function scheduleHide() {
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setRevealed(false), HIDE_DELAY_MS);
  }
  function dropPointerFocus(event: React.MouseEvent<HTMLButtonElement>) {
    if (!pointerPress.current)
      return;
    pointerPress.current = false;
    event.currentTarget.blur();
  }
  return <div
    className="dock-area"
    data-dock-size={settings.size}
    data-auto-hide={settings.autoHide ? 'true' : undefined}
    data-revealed={settings.autoHide && revealed ? 'true' : undefined}>
    {settings.autoHide && <button
      type="button"
      className="dock-handle"
      aria-label="显示底部导航"
      onPointerDown={() => { pointerPress.current = true; }}
      onPointerEnter={reveal}
      onPointerLeave={scheduleHide}
      onClick={event => {
        dropPointerFocus(event);
        reveal();
      }}>
      <span />
    </button>}
    <nav
      className="dock"
      aria-label="工作区"
      onPointerEnter={reveal}
      onPointerLeave={scheduleHide}>
      {items.map(item => <button
        key={item.id}
        type="button"
        className="dock-item"
        data-selected={item.selected ? 'true' : undefined}
        aria-current={item.selected ? 'page' : undefined}
        aria-label={item.label}
        onPointerDown={() => { pointerPress.current = true; }}
        onClick={event => {
          dropPointerFocus(event);
          onSelect(item.id);
        }}>
        <Icon
          name={item.icon}
          size={24} />
        <span
          className="dock-tip"
          aria-hidden="true">{item.label}</span>
      </button>)}
    </nav>
  </div>;
}
