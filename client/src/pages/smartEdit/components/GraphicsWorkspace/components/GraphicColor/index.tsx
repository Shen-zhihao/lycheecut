// 用本地草稿同步取色器和色号，确认后只提交一次六位 HEX。
import { useState } from 'react';
import { Button, FormDialog, Input, TextInput } from '@/components/ui';

interface GraphicColorProps {
  label: string;
  value: string;
  disabled: boolean;
  onCommit: (color: string) => void;
}

export default function GraphicColor({ label, value, disabled, onCommit }: GraphicColorProps) {
  const [draft, setDraft] = useState<string>();
  const valid = draft !== undefined && /^#[0-9a-f]{6}$/i.test(draft);
  const close = () => setDraft(undefined);
  return (
    <>
      <Button
        variant="bare"
        className="graphic-color"
        aria-label={label}
        disabled={disabled}
        onClick={() => setDraft(value)}
      >
        <span className="graphic-swatch" style={{ backgroundColor: value }} />
        <span>{label}</span>
        <code>{value}</code>
      </Button>
      {!disabled && draft !== undefined && (
        <FormDialog
          title={label}
          onClose={close}
          size="compact"
          height="content"
          trackChanges={false}
          actions={
            <>
              <Button onClick={close}>取消</Button>
              <Button
                variant="primary"
                disabled={!valid}
                onClick={() => {
                  if (!valid) return;
                  if (value.toLowerCase() !== draft.toLowerCase()) onCommit(draft);
                  close();
                }}
              >
                应用颜色
              </Button>
            </>
          }
        >
          <div className="graphic-color-form">
            <Input
              aria-label="选取颜色"
              type="color"
              value={valid ? draft : value}
              onChange={(event) => setDraft(event.currentTarget.value)}
            />
            <TextInput
              label="十六进制颜色"
              value={draft}
              onChange={setDraft}
              error={valid ? undefined : '请输入 # 加六位十六进制色号。'}
            />
          </div>
        </FormDialog>
      )}
    </>
  );
}
