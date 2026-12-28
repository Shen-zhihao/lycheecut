import {Badge} from './ui';
export const activeStates = ['queued', 'submitting', 'submitted', 'running', 'cancelling'];
export const reviewStates = ['unknown', 'uncertain', 'needs_review'];
const labels: Record<string, string> = { stopped:'已停止', queued: '排队中', submitting: '提交中', submitted: '已提交', running: '生成中', cancelling: '正在取消', unknown: '结果待核对', uncertain: '结果待核对', needs_review: '结果待核对', succeeded: '完成', completed: '完成', failed: '失败', canceled: '已取消', cancelled: '已取消', paused: '已暂停', pending: '待生成', outdated: '需更新', selected: '已选版本' };
export default function Status({ value }: {
  value: string;
}) {
  const tone = reviewStates.includes(value) || value === 'paused' ? 'warn' : value === 'failed' ? 'err' : ['succeeded', 'completed', 'selected'].includes(value) ? 'ok' : activeStates.includes(value) && value !== 'queued' ? 'run' : '';
  return <Badge variant={tone==='ok'?'success':tone==='err'?'error':tone==='warn'?'warning':tone==='run'?'info':'neutral'} label={labels[value]||'状态未知'}/>;
}
export function usageText(value?: {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cost?: number | null;
  currency?: string;
  units?: number | null;
  unit?: string;
}) {
  if (!value)
    return '用量未知';
  const parts: string[] = [];
  if (value.input_tokens != null)
    parts.push(`输入 ${value.input_tokens} Token`);
  if (value.output_tokens != null)
    parts.push(`输出 ${value.output_tokens} Token`);
  if (value.units != null)
    parts.push(`${value.units} ${value.unit || '单位'}`);
  if (value.cost != null)
    parts.push(`约 ${value.cost} ${value.currency || '（币种未提供）'}`);
  return parts.join(' · ') || '用量未知';
}
export function usageTotal(values: Parameters<typeof usageText>[0][]) {
  if (!values.length)
    return '用量未知';
  const records = values.filter((v): v is NonNullable<typeof v> => Boolean(v));
  const total: NonNullable<Parameters<typeof usageText>[0]> = {};
  for (const key of ['input_tokens', 'output_tokens', 'cost'] as const)
    if (records.length === values.length && records.every(v => typeof v[key] === 'number'))
      total[key] = records.reduce((sum, v) => sum + (v[key] || 0), 0);
  const currencies = new Set(records.map(v => v.currency).filter(Boolean));
  if (currencies.size === 1 && records.every(v => Boolean(v.currency)))
    total.currency = [...currencies][0];
  else
    delete total.cost;
  const text = usageText(total);
  return text !== '用量未知' && records.some(v => v.input_tokens == null || v.output_tokens == null || v.cost == null) ? `${text} · 部分用量未知` : text;
}
