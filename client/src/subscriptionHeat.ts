type HeatRecord = Record<string, unknown>;
type HeatBadgeVariant = 'neutral' | 'success' | 'warning';

export type KeywordHeatTime = {
  label: string;
  value: string;
};

export type KeywordHeatItem = {
  word: string;
  metrics: {label: string; value: string}[];
  times: KeywordHeatTime[];
};

export type KeywordHeatFeed = {
  id: string;
  label: string;
  stateLabel: string;
  variant: HeatBadgeVariant;
  description: string;
  observedCount: number | null;
  times: KeywordHeatTime[];
  items: KeywordHeatItem[];
};

const feedLabels: Record<string, string> = {
  'xxapi-douyin': '抖音 XXAPI',
  '60s-douyin': '抖音 60s',
  'xxapi-weibo': '微博 XXAPI',
  '60s-weibo': '微博 60s',
  '60s-toutiao': '今日头条 60s',
  '60s-zhihu': '知乎 60s',
};

const states: Record<string, Pick<KeywordHeatFeed, 'stateLabel' | 'variant' | 'description'>> = {
  observed: {
    stateLabel: '在榜',
    variant: 'success',
    description: '关键词出现在本次榜单采样中。',
  },
  absent: {
    stateLabel: '完整榜未出现',
    variant: 'neutral',
    description: '本次完整榜未出现该关键词。',
  },
  outside_observed_range: {
    stateLabel: '观察范围有限',
    variant: 'warning',
    description: '本次只覆盖已观察范围，无法判断完整榜中的位置。',
  },
  missing: {
    stateLabel: '缺少有效采样',
    variant: 'warning',
    description: '缺样、最近采样失败或快照过旧，暂不能判断热度。',
  },
};

function isRecord(value: unknown): value is HeatRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function sampleTime(value: unknown, label: string): KeywordHeatTime[] {
  if (typeof value !== 'string' || !value.trim() || !Number.isFinite(Date.parse(value))) return [];
  return [{label, value}];
}

function heatItem(item: HeatRecord): KeywordHeatItem {
  const metrics: KeywordHeatItem['metrics'] = [];
  if (Object.hasOwn(item, 'rank')) {
    metrics.push({label: '排名', value: isNumber(item.rank) ? `第 ${item.rank} 名` : '未提供'});
  }
  if (Object.hasOwn(item, 'heat')) {
    metrics.push({label: '热度', value: isNumber(item.heat) ? String(item.heat) : '未提供'});
  }

  const rankGain = item.rank_gain;
  const rankChange = !isNumber(rankGain) ? '不可比'
    : rankGain > 0 ? `升 ${rankGain} 名`
    : rankGain < 0 ? `降 ${Math.abs(rankGain)} 名`
    : '持平';
  const heatChange = item.heat_change;
  metrics.push(
    {label: '排名变化', value: rankChange},
    {label: '热度变化', value: isNumber(heatChange) ? `${heatChange > 0 ? '+' : ''}${heatChange}` : '不可比'},
  );

  return {
    word: typeof item.word === 'string' && item.word.trim() ? item.word : '关键词未提供',
    metrics,
    times: sampleTime(item.previous_at, '对比采样时间'),
  };
}

/** Each feed keeps its own observation and comparison evidence. */
export function keywordHeatFeeds(value: unknown): KeywordHeatFeed[] {
  if (!isRecord(value)) return [];

  return Object.entries(value).map(([id, raw]) => {
    const sample = isRecord(raw) ? raw : {};
    const state = typeof sample.state === 'string' ? sample.state : '';
    const knownState = Object.hasOwn(states, state) ? states[state] : undefined;

    return {
      id,
      label: Object.hasOwn(feedLabels, id) ? feedLabels[id] : id,
      stateLabel: knownState?.stateLabel ?? (state ? `未知状态（${state}）` : '未知状态'),
      variant: knownState?.variant ?? 'neutral',
      description: knownState?.description ?? '来源未提供可识别的观测状态。',
      observedCount: isNumber(sample.observed_count) ? sample.observed_count : null,
      times: sampleTime(sample.observed_at, '采样时间'),
      items: Array.isArray(sample.items) ? sample.items.filter(isRecord).map(heatItem) : [],
    };
  });
}
