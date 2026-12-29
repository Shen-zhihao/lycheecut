// 校验模型目录与用量回执。缺失的用量和金额不能当作零消耗。
export type ModelUsage = {
  timestamp: number;
  providerId: string;
  model: string;
  probe: boolean;
  succeeded: boolean;
  input: number | null;
  output: number | null;
  cached: number | null;
  total: number | null;
  currency: 'USD' | 'CNY' | null;
  cost: number | null;
  estimated: boolean;
};
export type ProviderSummary = {
  id: string;
  name: string;
  base_url: string;
  model: string;
  provider_type: string;
  preset_id?: string | null;
  enabled: boolean;
  has_api_key: boolean;
};
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
export function readProvider(row: unknown): ProviderSummary {
  if (
    !record(row) ||
    typeof row.id !== 'string' ||
    !row.id ||
    typeof row.name !== 'string' ||
    typeof row.base_url !== 'string' ||
    typeof row.model !== 'string' ||
    typeof row.provider_type !== 'string' ||
    (row.preset_id != null && typeof row.preset_id !== 'string') ||
    typeof row.enabled !== 'boolean' ||
    typeof row.has_api_key !== 'boolean'
  )
    throw Error('无法读取已保存的模型。');
  return {
    id: row.id,
    name: row.name,
    base_url: row.base_url,
    model: row.model,
    provider_type: row.provider_type,
    preset_id: row.preset_id ?? undefined,
    enabled: row.enabled,
    has_api_key: row.has_api_key,
  };
}
export function readProviders(rows: unknown) {
  if (!Array.isArray(rows)) throw Error('连接列表不可用。');
  return rows.map(readProvider);
}
export function readModels(input: unknown): string[] {
  if (
    !Array.isArray(input) ||
    !input.length ||
    input.length > 1000 ||
    !input.every(
      (item): item is string =>
        typeof item === 'string' && item.length > 0 && item.length <= 200 && !/[\s\p{Cc}]/u.test(item)
    )
  )
    throw Error('没有可用的对话模型。');
  return [...new Set(input)];
}
export function selectAvailable(models: string[], preferred: string[], saved?: string) {
  const candidates = saved ? [saved, ...preferred] : preferred;
  return (
    candidates.find((id) => models.includes(id)) ??
    models.find((id) => /chat|instruct|mini|flash/i.test(id)) ??
    models[0]
  );
}
export function usageRow(value: unknown): value is ModelUsage {
  return (
    record(value) &&
    typeof value.timestamp === 'number' &&
    Number.isSafeInteger(value.timestamp) &&
    value.timestamp >= 0 &&
    value.timestamp <= 8640000000000 &&
    typeof value.providerId === 'string' &&
    typeof value.model === 'string' &&
    typeof value.probe === 'boolean' &&
    typeof value.succeeded === 'boolean' &&
    [value.input, value.output, value.cached, value.total].every(
      (n) => n === null || (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
    ) &&
    typeof value.estimated === 'boolean' &&
    (value.cost === null
      ? value.currency === null
      : typeof value.cost === 'number' &&
        Number.isFinite(value.cost) &&
        value.cost >= 0 &&
        (value.currency === 'USD' || value.currency === 'CNY'))
  );
}
export function usageRows(value: unknown): ModelUsage[] {
  if (!Array.isArray(value) || !value.every(usageRow)) throw Error('调用记录格式无效。');
  return value;
}
export function money(value: number, currency: NonNullable<ModelUsage['currency']>) {
  const symbol = currency === 'CNY' ? '¥' : '$';
  if (value > 0 && value < 0.000001) return '<' + symbol + '0.000001';
  return symbol + value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
}
export function costText(row: ModelUsage) {
  return row.cost === null || row.currency === null
    ? '费用未知'
    : (row.estimated ? '估算 ' : '回传 ') + money(row.cost, row.currency);
}
export function usageSummary(rows: ModelUsage[]) {
  const amounts = new Map<'USD' | 'CNY', number>();
  let total = 0,
    input = 0,
    output = 0,
    failed = 0,
    unknown = 0,
    unmetered = 0,
    estimated = 0;
  for (const row of rows) {
    if (!row.succeeded) failed++;
    if (row.total === null) unmetered++;
    total += row.total ?? 0;
    input += row.input ?? 0;
    output += row.output ?? 0;
    if (row.cost === null || !row.currency) {
      unknown++;
      continue;
    }
    if (row.estimated) estimated++;
    amounts.set(row.currency, (amounts.get(row.currency) ?? 0) + row.cost);
  }
  return { requests: rows.length, total, input, output, failed, unknown, unmetered, estimated, amounts };
}
