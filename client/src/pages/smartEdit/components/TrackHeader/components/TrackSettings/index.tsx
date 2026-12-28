// 轨道设置先在表单内编辑，确认后仅提交变动字段。
import { useState } from 'react';
import { Button, Icon, Input, Selector, type SelectOption } from '@/components/ui';
import type { TimelineTrack } from '@/domain/timeline';
import { markerColors } from '@/pages/smartEdit/lib/timelineInteraction';
import {
  duckLevels,
  settingsPatch,
  type TrackDraft,
  type TrackPatch,
} from '@/pages/smartEdit/components/TrackHeader/lib/trackMenu';
import './style.css';

interface TrackSettingsProps {
  panel: TrackDraft['panel'];
  track: TimelineTrack;
  sources: SelectOption[];
  onSave: (changes: TrackPatch) => void;
  onCancel: () => void;
}

export default function TrackSettings({ panel, track, sources, onSave, onCancel }: TrackSettingsProps) {
  const [draft, setDraft] = useState<TrackDraft>(() => {
    if (panel === 'name') return { panel, name: track.name };
    if (panel === 'appearance') return { panel, height: String(track.height ?? ''), color: track.color };
    return {
      panel,
      gainDb: String(track.gainDb ?? 0),
      duckUnder: sources.find(({ value }) => value === track.duckUnder)?.value ?? '',
      duckDb: track.duckDb ?? 12,
    };
  });
  const changes = settingsPatch(track, draft, sources);
  const unavailable =
    draft.panel === 'sound' && draft.duckUnder && !sources.some(({ value }) => value === draft.duckUnder);
  return (
    <form
      className="track-settings"
      onSubmit={(event) => {
        event.preventDefault();
        if (changes) onSave(changes);
      }}
    >
      {draft.panel === 'name' && (
        <label>
          轨道名称
          <Input
            value={draft.name}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            required
          />
        </label>
      )}
      {draft.panel === 'appearance' && (
        <>
          <label>
            轨道高度（48～132 px）
            <Input
              type="number"
              min={48}
              max={132}
              step={1}
              placeholder="留空使用默认轨高"
              value={draft.height}
              onChange={(event) => setDraft({ ...draft, height: event.target.value })}
            />
          </label>
          <div className="track-colors" role="group" aria-label="轨道色标">
            <span>色标</span>
            {markerColors.map(({ color, name }) => (
              <Button
                key={color}
                variant="bare"
                aria-label={name + '色'}
                title={name + '色'}
                style={{ backgroundColor: color }}
                aria-pressed={draft.color === color}
                onClick={() => setDraft({ ...draft, color })}
              >
                {draft.color === color && <Icon name="check" size={14} />}
              </Button>
            ))}
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={!draft.color}
              onClick={() => setDraft({ ...draft, color: undefined })}
            >
              无
            </Button>
          </div>
        </>
      )}
      {draft.panel === 'sound' && (
        <>
          <label>
            轨道增益（−60～+12 dB）
            <Input
              type="number"
              min={-60}
              max={12}
              step="any"
              value={draft.gainDb}
              onChange={(event) => setDraft({ ...draft, gainDb: event.target.value })}
              required
            />
          </label>
          <Selector
            label="自动压低来源"
            size="sm"
            value={unavailable ? '' : draft.duckUnder}
            options={[{ value: '', label: '关闭' }, ...sources]}
            disabled={!sources.length}
            onChange={(duckUnder) => setDraft({ ...draft, duckUnder })}
          />
          {unavailable && (
            <Button variant="ghost" size="sm" onClick={() => setDraft({ ...draft, duckUnder: '' })}>
              来源已不可用，关闭自动压低
            </Button>
          )}
          {draft.duckUnder && !unavailable && (
            <Selector
              label="来源有声时，本轨压低"
              size="sm"
              value={String(draft.duckDb)}
              options={duckLevels.map((level) => ({ label: level + ' dB', value: String(level) }))}
              onChange={(value) => setDraft({ ...draft, duckDb: Number(value) })}
            />
          )}
          {!sources.length && <small>没有其他可用的有声轨道。</small>}
          {track.duckUnder && !draft.duckUnder && <small>保存后将关闭本轨的自动压低。</small>}
        </>
      )}
      <footer>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          取消
        </Button>
        <Button variant="primary" size="sm" type="submit" disabled={!changes}>
          保存
        </Button>
      </footer>
    </form>
  );
}
