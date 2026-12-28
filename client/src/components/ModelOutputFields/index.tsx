import type { Model } from '@/api';
import { Selector } from '@/components/ui';
import { DEFAULT_ASPECT_RATIO, PORTRAIT_FALLBACK_ASPECT_RATIO } from '@/lib/aspectRatio';

export interface OutputSettings { aspect_ratio?: string; resolution?: string; size?: string; }
type Field = keyof OutputSettings;
export function outputDefault(model: Model | undefined, key: Field, preferred?: string): string | undefined {
  const prop = model?.parameters?.properties?.[key];
  const choices = prop?.enum;
  if (typeof prop?.const === 'string') return prop.const;
  if (Array.isArray(choices) && choices.length === 1) return choices[0];
  const aspectFallbacks = key === 'aspect_ratio' && Array.isArray(choices) ? [PORTRAIT_FALLBACK_ASPECT_RATIO, ...choices] : [];
  const candidates = [preferred ?? (key === 'aspect_ratio' ? DEFAULT_ASPECT_RATIO : undefined),
    model?.request_defaults?.[key], prop?.default, ...aspectFallbacks];
  return candidates.find((v): v is string => typeof v === 'string' && (!Array.isArray(choices) || choices.includes(v)));
}
export default function ModelOutputFields({ model, value, change, fields = ['aspect_ratio', 'resolution', 'size'], disabled = false, ratioDefault }: { model?: Model; value: OutputSettings; change: (patch: OutputSettings) => void; fields?: Field[]; disabled?: boolean; ratioDefault?: string; }) {
  return <>{fields.map(key => {
    const prop = model?.parameters?.properties?.[key]; if (!prop) return null;
    const raw = prop.const != null ? [prop.const] : prop.enum;
    if (!Array.isArray(raw)) return null;
    const choices = raw.filter((x: unknown): x is string => typeof x === 'string');
    if (!choices.length) return null;
    const fixed = choices.length === 1, fallback = outputDefault(model, key, key === 'aspect_ratio' ? ratioDefault : undefined);
    const label = ({ aspect_ratio: '画幅', resolution: '清晰度', size: '图像尺寸' })[key];
    return <Selector key={key} label={label} value={fixed ? choices[0] : value[key] || ''} disabled={disabled || fixed} options={[...(fixed ? [] : [{ value: '', label: fallback ? '默认 · ' + fallback : '模型默认' }]), ...choices.map(x => ({ value: x, label: fixed ? x + '（固定）' : x }))]} onChange={x => change({ [key]: x || undefined })} />;
  })}</>;
}
