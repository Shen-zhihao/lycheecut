import {OptionSelect} from './ui';
export default function ExportProfile({ value, change, disabled, multitrack = false }: { value: 'light' | 'balanced' | 'fast'; change: (value: 'light' | 'balanced' | 'fast') => void; disabled: boolean; multitrack?: boolean }) {
  if (multitrack) return <p className="helper">在本机使用 MLT 导出，当前采用固定资源限制。</p>;
  return <><label>本机渲染并行<OptionSelect value={value} disabled={disabled} onChange={selectedValue => change(selectedValue as typeof value)}><option value="light">轻量 · 1 路</option><option value="balanced">均衡 · 2 路</option><option value="fast">快速 · 4 路</option></OptionSelect></label><p className="helper">控制同时渲染的数量，不改变画质。并行越多通常占用更多内存与 CPU，不保证更快。</p></>;
}
