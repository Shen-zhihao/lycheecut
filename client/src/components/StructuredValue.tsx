import {Button,Input} from './ui';
import type { FieldSchema } from '../templates';
import { schemaValue } from '../templates';
export default function StructuredValue({ schema, value, onChange, label, depth = 0 }: { schema: FieldSchema; value: unknown; onChange: (value: unknown) => void; label?: string; depth?: number }) {
  if (depth > 6) return <span className="helper">嵌套内容请在参数 JSON 中编辑。</span>;
  if (schema.type === 'array') {
    const rows = Array.isArray(value) ? value : [];
    return <div className="structured-array"><span>{label}</span>{rows.map((row, i) => <div className="structured-row" key={i}>
      <StructuredValue schema={schema.items || { type: 'string' }} value={row} depth={depth + 1} onChange={v => onChange(rows.map((x, n) => n === i ? v : x))} label={`第 ${i + 1} 项`} />
      <Button variant="bare" type="button" onClick={() => onChange(rows.filter((_, n) => n !== i))}>删除</Button>
    </div>)}<Button variant="bare" type="button" disabled={rows.length >= 2000} onClick={() => onChange([...rows, schemaValue(schema.items || { type: 'string' })])}>添加一项</Button></div>;
  }
  if (schema.type === 'object') {
    const row = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
    return <fieldset className="structured-object"><legend>{label}</legend>{Object.entries(schema.properties || {}).map(([key, s]) => <StructuredValue key={key} schema={s} depth={depth + 1} value={row[key]} label={key} onChange={v => onChange({ ...row, [key]: v })} />)}</fieldset>;
  }
  return <label>{label}{schema.type === 'boolean' ? <Input type="checkbox" checked={value === true} onChange={e => onChange(e.target.checked)} /> : <Input type={schema.type === 'number' ? 'number' : 'text'} step="any" value={value == null ? '' : String(value)} onChange={e => onChange(schema.type === 'number' ? Number(e.target.value) : e.target.value)} />}</label>;
}
