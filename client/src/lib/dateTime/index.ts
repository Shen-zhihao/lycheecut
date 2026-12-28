// 日期时间值解析与月历计算：只处理本地字面值，时区转换仍由调用方负责。
export type DateMode = 'date' | 'datetime';

export interface DateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export interface DayCell {
  year: number;
  month: number;
  day: number;
  inMonth: boolean;
}

export const weekdays = ['日', '一', '二', '三', '四', '五', '六'];

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

export function parseDateParts(value: string | undefined): DateParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec((value || '').trim());
  if (!match)
    return null;
  const parts = { year: Number(match[1]), month: Number(match[2]) - 1, day: Number(match[3]), hour: Number(match[4] || 0), minute: Number(match[5] || 0) };
  if (parts.month < 0 || parts.month > 11 || parts.day < 1 || parts.day > daysInMonth(parts.year, parts.month) || parts.hour > 23 || parts.minute > 59)
    return null;
  return parts;
}

export function formatDateParts(parts: DateParts, mode: DateMode): string {
  const date = `${parts.year}-${pad(parts.month + 1)}-${pad(parts.day)}`;
  return mode === 'date' ? date : `${date}T${pad(parts.hour)}:${pad(parts.minute)}`;
}

export function displayDateParts(parts: DateParts | null, mode: DateMode): string {
  if (!parts)
    return '';
  return mode === 'date' ? formatDateParts(parts, 'date') : `${formatDateParts(parts, 'date')} ${pad(parts.hour)}:${pad(parts.minute)}`;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

export function addMonths(year: number, month: number, delta: number): { year: number; month: number; } {
  const total = year * 12 + month + delta;
  return { year: Math.floor(total / 12), month: ((total % 12) + 12) % 12 };
}

export function shiftDays(parts: DateParts, delta: number): DateParts {
  const date = new Date(parts.year, parts.month, parts.day + delta, parts.hour, parts.minute);
  return { year: date.getFullYear(), month: date.getMonth(), day: date.getDate(), hour: parts.hour, minute: parts.minute };
}

export function partsToDate(parts: DateParts): Date {
  return new Date(parts.year, parts.month, parts.day, parts.hour, parts.minute);
}

/** 固定 6 行 42 格，周日开头，首尾补齐相邻月份。 */
export function monthGrid(year: number, month: number): DayCell[] {
  const first = new Date(year, month, 1);
  const offset = first.getDay();
  const cells: DayCell[] = [];
  for (let index = 0; index < 42; index += 1) {
    const date = new Date(year, month, 1 - offset + index);
    cells.push({ year: date.getFullYear(), month: date.getMonth(), day: date.getDate(), inMonth: date.getMonth() === month });
  }
  return cells;
}

export function todayParts(now = new Date()): DateParts {
  return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate(), hour: 0, minute: 0 };
}

export function nowParts(now = new Date()): DateParts {
  return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate(), hour: now.getHours(), minute: now.getMinutes() };
}

export function clampInteger(value: number, min: number, max: number): number {
  if (!Number.isFinite(value))
    return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function sameDay(left: DateParts | null, year: number, month: number, day: number): boolean {
  return Boolean(left && left.year === year && left.month === month && left.day === day);
}
