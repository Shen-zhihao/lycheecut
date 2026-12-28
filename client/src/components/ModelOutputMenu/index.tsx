import { useId, useRef, useState } from 'react';
import { modelName, type Model } from '@/api';
import ModelOutputFields, { outputDefault, type OutputSettings } from '@/components/ModelOutputFields';
import { Button, Field, Icon, Popover } from '@/components/ui';

type Props = {
  label: string;
  models: Model[];
  modelID: string;
  value: OutputSettings;
  fields: ('resolution' | 'size')[];
  disabled: boolean;
  onChange: (id: string, value: OutputSettings) => void;
};

export default function ModelOutputMenu({ label, models, modelID, value, fields, disabled, onChange }: Props) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const current = models.find(model => model.id === modelID);
  const selected = current ?? models[0];
  const settings = current ? value : {};
  const output = current && fields.map(field => value[field] || outputDefault(current, field)).filter(Boolean).join(' · ');

  function selectModel(model: Model) {
    const defaults: OutputSettings = {};
    for (const field of fields) {
      const setting = outputDefault(model, field, model.id === modelID ? value[field] : undefined);
      if (setting !== undefined) defaults[field] = setting;
    }
    onChange(model.id, defaults);
  }

  function close() {
    setOpen(false);
    anchor.current?.focus({ preventScroll: true });
  }

  return <Field id={id} label={label}>
    <Button id={id} ref={anchor} variant="bare" className="ui-select-trigger" title={current ? modelName(current) : label}
      aria-label={label} aria-haspopup="dialog" aria-expanded={open && !disabled} disabled={disabled}
      onClick={() => setOpen(!open)}>
      <span>{current ? modelName(current) : label}{output ? ' · ' + output : ''}</span><Icon name="chevD" size={15} />
    </Button>
    <Popover anchor={anchor} open={open && !disabled} onClose={() => setOpen(false)} label={label} width={460} maxHeight={420}>
      {selected ? <div className="model-output-menu">
        <div className="model-output-models" aria-label={label}>
          {models.map(model => <Button key={model.id} variant={modelID === model.id ? 'primary' : 'secondary'}
            aria-pressed={modelID === model.id} onClick={() => selectModel(model)}>
            <span>{modelName(model)}</span><Icon name="chevR" size={14} />
          </Button>)}
        </div>
        <div className="model-output-options">
          <strong>{modelName(selected)}</strong>
          {current && <ModelOutputFields model={current} fields={fields} value={settings}
            change={patch => onChange(current.id, { ...settings, ...patch })} />}
          <Button label="完成" variant="primary" onClick={close} />
        </div>
      </div> : <p className="helper">暂无可用模型</p>}
    </Popover>
  </Field>;
}
