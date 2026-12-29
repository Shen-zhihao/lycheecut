// 预设写入本机存储，应用时只通过一次片段变更进入既有撤销历史。
import { useState } from 'react';
import { Button, Input, OptionSelect } from '@/components/ui';
import type { EffectEditor } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import { gradePresets } from '@/pages/smartEdit/components/MultitrackProperties/components/ColorGrade/data/presets';
import {
  maxPresetName,
  maxPresets,
  presetKey,
  presetValues,
  readPresets,
  validName,
  type GradePreset,
} from '@/pages/smartEdit/components/MultitrackProperties/components/ColorGrade/lib/gradePresets';

function loadPresets() {
  try {
    return readPresets(localStorage.getItem(presetKey));
  } catch {
    return null;
  }
}

export default function GradePresets({ editor }: { editor: EffectEditor }) {
  const { clip, disabled, change } = editor;
  const [presets, setPresets] = useState(loadPresets);
  const [selection, setSelection] = useState('');
  const [name, setName] = useState('');
  const [pending, setPending] = useState<'删除' | '更新'>();
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const selected = presets?.find((item) => item.name === selection) ?? presets?.[0];
  const values = presetValues(clip.effects);
  const empty = Object.values(values).every((value) => value === undefined);

  function apply(preset: GradePreset) {
    if (disabled) return;
    change(structuredClone(presetValues(preset.values)));
    setStatus('已应用「' + preset.name + '」');
    setError('');
  }

  function save(action: '保存' | '更新' | '删除') {
    if (disabled || !presets) return;
    const key = action === '保存' ? name.trim() : selected?.name;
    if (!validName(key)) return setError('请输入有效的预设名称。');
    if (action === '保存') {
      if (presets.some((item) => item.name === key)) return setError('已有同名预设，请改名或选中后更新。');
      if (presets.length >= maxPresets)
        return setError(`最多保存 ${maxPresets} 个预设，请先删除不用的预设。`);
    }
    const next =
      action === '删除'
        ? presets.filter((item) => item.name !== key)
        : action === '更新'
          ? presets.map((item) => (item.name === key ? { name: key, values } : item))
          : [...presets, { name: key, values }];
    try {
      localStorage.setItem(presetKey, JSON.stringify(next));
    } catch {
      setError('无法写入本机预设，请检查可用空间后重试。');
      return;
    }
    setPresets(next);
    setSelection(action === '删除' ? '' : key);
    if (action === '保存') setName('');
    setPending(undefined);
    setError('');
    setStatus(`已${action}「${key}」`);
  }

  return (
    <div
      className="grade-presets"
      onKeyDown={(event) => {
        if (pending && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setPending(undefined);
        }
      }}
    >
      <p className="clip-note">预设替换曲线、HSL 和三段色轮，保留基础调节和 LUT。</p>
      <div className="clip-actions">
        {gradePresets.map((preset) => (
          <Button key={preset.name} size="sm" disabled={disabled || !!pending} onClick={() => apply(preset)}>
            {preset.name}
          </Button>
        ))}
      </div>
      <div className="clip-subtitle">本机预设</div>
      {presets === null ? (
        <>
          <p className="clip-warning" role="alert">
            无法读取本机预设，原数据已保留。
          </p>
          <Button size="sm" onClick={() => setPresets(loadPresets())}>
            重新读取
          </Button>
        </>
      ) : (
        <>
          {selected && (
            <>
              <OptionSelect
                aria-label="本机调色预设"
                value={selected.name}
                disabled={disabled || !!pending}
                onChange={(value) => {
                  setSelection(value);
                  setStatus('');
                  setError('');
                }}
              >
                {presets.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name}
                  </option>
                ))}
              </OptionSelect>
              {pending && (
                <p className="clip-note">
                  确定{pending}「{selected.name}」？此操作会更改本机预设。
                </p>
              )}
              <div className="clip-actions">
                {pending ? (
                  <>
                    <Button
                      size="sm"
                      disabled={disabled || (pending === '更新' && empty)}
                      variant={pending === '删除' ? 'destructive' : 'primary'}
                      onClick={() => save(pending)}
                    >
                      确认{pending}
                    </Button>
                    <Button
                      key="cancel"
                      autoFocus
                      size="sm"
                      onClick={() => {
                        setPending(undefined);
                        setError('');
                      }}
                    >
                      取消
                    </Button>
                  </>
                ) : (
                  <>
                    <Button size="sm" variant="primary" disabled={disabled} onClick={() => apply(selected)}>
                      应用预设
                    </Button>
                    <Button size="sm" disabled={disabled || empty} onClick={() => setPending('更新')}>
                      更新预设
                    </Button>
                    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setPending('删除')}>
                      删除预设
                    </Button>
                  </>
                )}
              </div>
            </>
          )}
          <div className="grade-save">
            <Input
              aria-label="预设名称"
              placeholder="新预设名称"
              maxLength={maxPresetName}
              disabled={disabled || !!pending}
              value={name}
              onChange={(event) => {
                setName(event.currentTarget.value);
                setError('');
                setStatus('');
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && !empty && !pending) {
                  event.preventDefault();
                  save('保存');
                }
              }}
            />
            <Button
              size="sm"
              disabled={disabled || !!pending || empty || !name.trim()}
              onClick={() => save('保存')}
            >
              保存预设
            </Button>
          </div>
          {empty && <p className="clip-note">调整曲线、HSL 或色轮后即可保存。</p>}
        </>
      )}
      {error ? (
        <p role="alert" className="clip-warning">
          {error}
        </p>
      ) : (
        !pending &&
        status && (
          <p className="clip-note" role="status">
            {status}
          </p>
        )
      )}
    </div>
  );
}
