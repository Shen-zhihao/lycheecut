// 本地解析 LUT，切换片段、折叠调色面板或锁定期间取消尚未完成的导入。
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Button, Icon, Input } from '@/components/ui';
import { parseCube } from '@/pages/smartEdit/components/MultitrackProperties/lib/cubeLut';
import type { EffectEditor } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';

export function LutImport({ editor }: { editor: EffectEditor }) {
  const { disabled, change, clip } = editor;
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [error, setError] = useState('');
  const lut = clip.effects?.lut;
  const apply = useEffectEvent((data: ReturnType<typeof parseCube>) => {
    if (!disabled) change({ look: 'custom', lut: data });
  });

  useEffect(() => {
    if (!file) return;
    if (disabled) {
      setFile(undefined);
      return;
    }
    let cancelled = false;
    async function read(selected: File) {
      try {
        if (!/\.cube$/i.test(selected.name)) throw Error('请选择 .cube 文件。');
        if (selected.size > 128 * 1024 * 1024) throw Error('请选择不超过 128 MB 的 LUT 文件。');
        const text = await selected.text().catch(() => {
          throw Error('无法读取 LUT，请重新选择文件。');
        });
        if (!cancelled) apply(parseCube(selected.name, text));
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : '无法读取 LUT，请重新选择文件。');
      } finally {
        if (!cancelled) setFile(undefined);
      }
    }
    void read(file);
    return () => {
      cancelled = true;
    };
  }, [file, disabled]);

  return (
    <div className="clip-lut">
      <Input
        type="file"
        hidden
        ref={input}
        accept=".cube"
        aria-label="选择三维 LUT"
        disabled={disabled || !!file}
        onChange={(event) => {
          const selected = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!selected) return;
          setError('');
          setFile(selected);
        }}
      />
      {lut && (
        <p className="clip-note">
          {lut.name} · {lut.size}³{clip.effects?.look !== 'custom' && ' · 切至自定义后生效'}
        </p>
      )}
      <div className="clip-actions">
        <Button
          size="sm"
          icon={<Icon name="upload" />}
          disabled={disabled || !!file}
          onClick={() => input.current?.click()}
        >
          {file ? '读取中…' : lut ? '替换 LUT' : '导入 LUT'}
        </Button>
        {lut && (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || !!file}
            onClick={() => {
              setError('');
              change({
                lut: undefined,
                look: clip.effects?.look === 'custom' ? undefined : clip.effects?.look,
              });
            }}
          >
            移除 LUT
          </Button>
        )}
      </div>
      {error ? (
        <p className="clip-warning" role="alert">
          {error}
        </p>
      ) : (
        <p className="clip-note">本地 .cube 文件，超过 17 阶自动降采样。</p>
      )}
    </div>
  );
}
