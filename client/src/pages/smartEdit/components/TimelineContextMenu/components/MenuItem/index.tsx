// 右键菜单单项，快捷提示和禁用原因不改变操作的无障碍名称。
import { Button, Icon } from '@/components/ui';
type Props = {
  label: string;
  run: () => void;
  hint?: string;
  reason?: string;
  disabled?: boolean;
  next?: boolean;
  danger?: boolean;
  checked?: boolean;
};
export default function MenuItem({ label, run, hint, reason, disabled, next, danger, checked }: Props) {
  return (
    <Button
      type="button"
      role="menuitem"
      variant="ghost"
      size="sm"
      className="context-command"
      aria-label={label}
      title={reason || label}
      data-next={next || undefined}
      data-danger={danger || undefined}
      disabled={disabled || !!reason}
      onClick={run}
    >
      <span>{label}</span>
      {hint && <small aria-hidden="true">{hint}</small>}
      {checked && <Icon name="check" size={14} />}
      {next && <Icon name="chevR" size={14} />}
    </Button>
  );
}
