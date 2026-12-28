// 相对时间：列表统一用「刚刚／N 分钟前／昨天 15:20」这类短文案，完整时间留给悬停提示。
export function relativeTime(value: string | undefined, now: number = Date.now()): string {
  if (!value)
    return '';
  const time = Date.parse(value);
  if (Number.isNaN(time))
    return '';
  const diff = now - time;
  if (diff < 60000)
    return '刚刚';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 60)
    return `${minutes} 分钟前`;
  const date = new Date(time), today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (time >= startOfToday)
    return `${Math.floor(diff / 3600000)} 小时前`;
  if (time >= startOfToday - 86400000)
    return `昨天 ${clock(time)}`;
  if (date.getFullYear() === today.getFullYear())
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

export function clock(value: string | number): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime()))
    return '';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** 当天只显示时分，更早补上日期，用于区分同名草稿。 */
export function shortStamp(value?: string, now: number = Date.now()): string {
  if (!value)
    return '';
  const time = Date.parse(value);
  if (Number.isNaN(time))
    return '';
  const date = new Date(time), today = new Date(now);
  const sameDay = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
  return sameDay ? clock(time) : `${date.getMonth() + 1}月${date.getDate()}日 ${clock(time)}`;
}

/** 没有真实标题的口播项目补上创建时间，避免列表里出现多条同名「未命名口播」。 */
export function titleWithTime(title: string | undefined, timestamp?: string, now: number = Date.now()): string {
  const name = (title || '').trim();
  if (name && name !== '未命名口播')
    return name;
  const stamp = shortStamp(timestamp, now);
  return stamp ? `未命名口播 · ${stamp}` : '未命名口播';
}

export function fullTime(value?: string): string {
  if (!value)
    return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN');
}

/** 数据新鲜度：始终用「N 分钟前／N 小时前／N 天前」表示距今多久，不切换成日期。 */
export function ageLabel(value: string | undefined, now: number = Date.now()): string {
  const time = value ? Date.parse(value) : NaN;
  if (Number.isNaN(time))
    return '';
  const minutes = Math.max(0, Math.floor((now - time) / 60000));
  if (minutes < 1)
    return '刚刚';
  if (minutes < 60)
    return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} 小时前` : `${Math.floor(hours / 24)} 天前`;
}
