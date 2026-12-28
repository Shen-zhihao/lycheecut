// 音量输入只在用户确认后应用到所选片段。
import { useState } from 'react';
import { Input } from '@/components/ui';
import MenuItem from '@/pages/smartEdit/components/TimelineContextMenu/components/MenuItem';
export default function ClipVolume({
  gain,
  count,
  linked,
  locked,
  onApply,
}: {
  gain: number;
  count: number;
  linked: boolean;
  locked: boolean;
  onApply: (value: number) => void;
}) {
  const [volume, setVolume] = useState(String(gain));
  const multiple = count > 1;
  const db = Number(volume);
  const invalid = !volume.trim() || !Number.isFinite(db) || db < -60 || db > 12;
  return (
    <div className="context-peak">
      <label>
        片段增益（dB）
        <Input
          aria-label="片段增益"
          type="number"
          min={-60}
          max={12}
          step={0.1}
          value={volume}
          onChange={(e) => setVolume(e.target.value)}
        />
      </label>
      <small>
        {linked
          ? '仅调整所选原声，不改变视频。'
          : multiple
            ? '统一设置 ' + count + ' 个片段的增益。'
            : '0 dB 保留原音量。'}
      </small>
      {invalid && <small role="alert">请输入 −60 至 +12 dB。</small>}
      <MenuItem label="恢复 0 dB" disabled={locked} run={() => onApply(0)} />
      <MenuItem label="应用音量" disabled={invalid || locked} run={() => onApply(db)} />
    </div>
  );
}
