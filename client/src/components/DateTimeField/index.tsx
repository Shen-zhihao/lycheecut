// 日期时间选择：第三方月历（react-day-picker）加时分输入，替代原生 date／datetime-local，值仍是本地字面量。
import { useId, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { DayPicker } from 'react-day-picker';
import { zhCN } from 'react-day-picker/locale';
import 'react-day-picker/style.css';
import { Button, Field, Icon, Popover } from '@/components/ui';
import type { DateMode, DateParts } from '@/lib/dateTime';
import { clampInteger, displayDateParts, formatDateParts, nowParts, parseDateParts, todayParts } from '@/lib/dateTime';
import './style.css';

export interface DateTimeFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  mode?: DateMode;
  width?: CSSProperties['width'];
  placeholder?: string;
  description?: string;
  clearable?: boolean;
  disabled?: boolean;
}

export default function DateTimeField({ label, value, onChange, mode = 'datetime', width, placeholder, description, clearable = false, disabled = false }: DateTimeFieldProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DateParts>(() => nowParts());
  const [month, setMonth] = useState(() => new Date());
  const [hourText, setHourText] = useState('00');
  const [minuteText, setMinuteText] = useState('00');

  function loadDraft() {
    const parts = parseDateParts(value) ?? nowParts();
    setDraft(parts);
    setMonth(new Date(parts.year, parts.month, 1));
    setHourText(String(parts.hour).padStart(2, '0'));
    setMinuteText(String(parts.minute).padStart(2, '0'));
  }

  function close(returnFocus = false) {
    setOpen(false);
    if (returnFocus)
      trigger.current?.focus({ preventScroll: true });
  }

  function commit(parts: DateParts) {
    onChange(formatDateParts(parts, mode));
    close(true);
  }

  function applyTime(field: 'hour' | 'minute', text: string) {
    const digits = text.replace(/\D/g, '').slice(0, 2);
    if (field === 'hour')
      setHourText(digits);
    else
      setMinuteText(digits);
    if (digits === '')
      return;
    const limit = field === 'hour' ? 23 : 59;
    setDraft(current => ({ ...current, [field]: clampInteger(Number(digits), 0, limit) }));
  }

  function blurTime(field: 'hour' | 'minute') {
    const part = field === 'hour' ? draft.hour : draft.minute;
    const text = String(part).padStart(2, '0');
    if (field === 'hour')
      setHourText(text);
    else
      setMinuteText(text);
  }

  const caption = displayDateParts(parseDateParts(value), mode);
  const selected = new Date(draft.year, draft.month, draft.day);
  return <Field id={id} label={label} description={description} width={width}>
    <button
      id={id}
      ref={trigger}
      type="button"
      className="ui-input date-field"
      disabled={disabled}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={label + '：' + (caption || '未选择')}
      onClick={() => {
        if (!open)
          loadDraft();
        setOpen(!open);
      }}>
      <span className={caption ? undefined : 'date-field-empty'}>{caption || placeholder || (mode === 'date' ? '选择日期' : '选择日期和时间')}</span>
      <Icon name="calendar" size={16} />
    </button>
    <Popover open={open} anchor={trigger} onClose={() => setOpen(false)} label={label} width={356} maxHeight={520}>
      <div className="date-panel">
        <DayPicker
          mode="single"
          locale={zhCN}
          weekStartsOn={0}
          showOutsideDays
          captionLayout="dropdown"
          navLayout="after"
          startMonth={new Date(1970, 0)}
          endMonth={new Date(2100, 11)}
          month={month}
          onMonthChange={setMonth}
          selected={selected}
          onSelect={date => {
            if (!date)
              return;
            setDraft(current => ({ ...current, year: date.getFullYear(), month: date.getMonth(), day: date.getDate() }));
          }} />
        <div className="date-panel-footer">
          {mode === 'datetime' && <div className="date-time-row">
            <span>时间</span>
            <input className="ui-input" aria-label="小时" inputMode="numeric" maxLength={2} value={hourText}
              onChange={event => applyTime('hour', event.target.value)} onBlur={() => blurTime('hour')} onKeyDown={event => { if (event.key === 'Enter') commit(draft); }} />
            <span>:</span>
            <input className="ui-input" aria-label="分钟" inputMode="numeric" maxLength={2} value={minuteText}
              onChange={event => applyTime('minute', event.target.value)} onBlur={() => blurTime('minute')} onKeyDown={event => { if (event.key === 'Enter') commit(draft); }} />
            <Button variant="ghost" size="sm" className="date-quick" onClick={() => {
              const now = nowParts();
              setDraft(current => ({ ...current, hour: now.hour, minute: now.minute }));
              setHourText(String(now.hour).padStart(2, '0'));
              setMinuteText(String(now.minute).padStart(2, '0'));
            }}>现在</Button>
          </div>}
          <div className="date-panel-actions">
            <Button size="sm" variant="ghost" className="date-quick" onClick={() => {
              const today = todayParts();
              setDraft(current => ({ ...current, ...today }));
              setMonth(new Date(today.year, today.month, 1));
            }}>今天</Button>
            {clearable && <Button size="sm" variant="ghost" className="date-quick" onClick={() => { onChange(''); close(true); }}>清除</Button>}
            <Button size="sm" variant="ghost" className="date-quick" onClick={() => close(true)}>取消</Button>
            <Button size="sm" variant="primary" className="date-apply" onClick={() => commit(draft)}>{mode === 'date' ? '应用日期' : '应用'}</Button>
          </div>
        </div>
      </div>
    </Popover>
  </Field>;
}
