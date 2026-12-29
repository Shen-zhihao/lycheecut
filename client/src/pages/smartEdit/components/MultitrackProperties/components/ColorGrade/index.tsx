// 在检查器现有调色分组内编辑三段色轮、通道曲线、分区 HSL 和本机预设。
import { useId, useState } from 'react';
import { Tabs } from '@/components/ui';
import type { AdvancedGrade } from '@/domain/timeline';
import ToneWheel from '@/pages/smartEdit/components/CameraPalette/components/ToneWheel';
import type { EffectEditor } from '@/pages/smartEdit/components/MultitrackProperties/components/InspectorSection';
import CurveEditor from '@/pages/smartEdit/components/MultitrackProperties/components/ColorGrade/components/CurveEditor';
import HslEditor from '@/pages/smartEdit/components/MultitrackProperties/components/ColorGrade/components/HslEditor';
import GradePresets from '@/pages/smartEdit/components/MultitrackProperties/components/ColorGrade/components/GradePresets';
import './style.css';

type Panel = 'curves' | 'hsl' | 'presets';

export default function ColorGrade({ editor }: { editor: EffectEditor }) {
  const { clip, disabled, change } = editor;
  const grade = clip.effects?.colorGrade;
  const [panel, setPanel] = useState<Panel>('curves');
  const id = useId();

  function update<Group extends keyof AdvancedGrade>(
    group: Group,
    values: NonNullable<AdvancedGrade[Group]>
  ) {
    if (disabled) return;
    const next = { ...grade, [group]: values };
    if (!Object.keys(values).length) delete next[group];
    change({ colorGrade: next.curves || next.hsl ? next : undefined });
  }

  return (
    <div className="clip-grade" key={clip.id}>
      <div className="clip-colors">
        {(
          [
            ['shadows', '阴影'],
            ['midtones', '中间调'],
            ['highlights', '高光'],
          ] as const
        ).map(([key, label]) => (
          <ToneWheel
            key={key}
            label={label}
            value={clip.effects?.[key]}
            disabled={disabled}
            change={(value) => change({ [key]: value })}
          />
        ))}
      </div>
      <Tabs<Panel>
        label="高级调色"
        size="sm"
        value={panel}
        onChange={setPanel}
        panelId={id}
        items={[
          { value: 'curves', label: '曲线' },
          { value: 'hsl', label: 'HSL' },
          { value: 'presets', label: '预设' },
        ]}
      />
      <div
        role="tabpanel"
        id={id}
        aria-label={panel === 'curves' ? '曲线' : panel === 'hsl' ? 'HSL' : '预设'}
      >
        {panel === 'curves' && (
          <CurveEditor
            curves={grade?.curves}
            disabled={disabled}
            change={(curves) => update('curves', curves)}
          />
        )}
        {panel === 'hsl' && (
          <HslEditor hsl={grade?.hsl} disabled={disabled} change={(hsl) => update('hsl', hsl)} />
        )}
        {panel === 'presets' && <GradePresets editor={editor} />}
      </div>
    </div>
  );
}
