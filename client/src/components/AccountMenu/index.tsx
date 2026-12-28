import { useEffect, useId, useRef, useState } from 'react';
import { Button, Icon, OptionList, Popover } from '@/components/ui';
import './style.css';

export default function AccountMenu({ phone, signedIn, restoring, busy, isAdmin = false, activePage, onSettings, onAdmin, onLogin, onLogout }: {
  phone?: string;
  signedIn: boolean;
  restoring: boolean;
  busy: boolean;
  isAdmin?: boolean;
  activePage?: 'settings' | 'admin';
  onSettings: () => void;
  onAdmin: () => void;
  onLogin: () => void;
  onLogout: () => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const menuId = useId();
  const [mode, setMode] = useState<'hover' | 'interactive' | null>(null);
  const lastDigits = phone?.slice(-4);
  const accountLabel = lastDigits ? '尾号' + lastDigits : signedIn || restoring ? '账户' : '未登录';
  const actionLabel = signedIn ? '退出登录' : '手机号登录';

  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  function close() {
    window.clearTimeout(closeTimer.current);
    setMode(null);
  }

  function activate(action: () => void) {
    close();
    anchor.current?.focus({ preventScroll: true });
    action();
  }

  return <span className="account-menu-anchor"
    onPointerEnter={event => {
      if (event.pointerType !== 'mouse') return;
      window.clearTimeout(closeTimer.current);
      setMode(current => current ?? 'hover');
    }}
    onPointerLeave={event => {
      if (event.pointerType !== 'mouse') return;
      // Keep the menu open while the pointer crosses the gap below the trigger.
      closeTimer.current = window.setTimeout(() => setMode(current => current === 'hover' ? null : current), 180);
    }}>
    <Button ref={anchor} className="account-button"
      aria-label={lastDigits ? '账户，' + accountLabel : undefined}
      aria-haspopup="menu" aria-expanded={mode !== null} aria-controls={mode ? menuId : undefined}
      onClick={() => mode === 'interactive' ? close() : setMode('interactive')}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown') return;
        event.preventDefault();
        setMode('interactive');
      }}>
      <Icon name="user" size={16} />
      <span>{accountLabel}</span>
      <Icon name="chevD" size={12} />
    </Button>
    <Popover open={mode !== null} anchor={anchor} onClose={close} label="账户操作"
      className="account-menu" placement="bottom" initialFocus={mode === 'hover' ? false : undefined}>
      <OptionList id={menuId} role="menu" label="账户菜单" className="ui-menu-items">
        {signedIn && isAdmin && <Button role="menuitem" variant="ghost" label="后台管理" icon={<Icon name="shield" size={16} />}
          aria-current={activePage === 'admin' ? 'page' : undefined} onClick={() => activate(onAdmin)} />}
        <Button role="menuitem" variant="ghost" label="应用设置" icon={<Icon name="gear" size={16} />}
          aria-current={activePage === 'settings' ? 'page' : undefined} onClick={() => activate(onSettings)} />
        <div role="separator" className="account-menu-divider" />
        <Button role="menuitem" className="account-session-action" variant="ghost" label={restoring ? '恢复登录中…' : actionLabel}
          icon={<Icon name={signedIn ? 'logout' : 'login'} size={16} />}
          disabled={restoring || (signedIn && busy)} onClick={() => activate(signedIn ? onLogout : onLogin)} />
      </OptionList>
    </Popover>
  </span>;
}
