import type { SmartEditSource } from '../smartEditResult';
import { matchesSource } from '../smartEditResult';
import type { LocalAsset } from '../native';
import { BusyButton } from './Loading';

export default function SmartEditSourcePanel({ source, assets, required, disabled, choose }: {
  source: SmartEditSource;
  assets: Record<string, LocalAsset>;
  required: string[];
  disabled: boolean;
  choose: (slot: string) => Promise<void>;
}) {
  const entries = Object.entries(source.assets);
  const matched = entries.filter(([slot, expected]) => matchesSource(assets[slot], expected)).length;
  return <section className="inspector-section source-panel" aria-label="方案素材关联">
    <div className="section-heading"><h2>方案素材关联</h2><span className="tag">{matched} / {entries.length} 已关联</span></div>
    <ul className="source-material-list">
      {entries.map(([slot, expected]) => {
        const bound = matchesSource(assets[slot], expected);
        const needed = required.includes(slot);
        return bound ? null : <li key={slot}>
          <div className="source-material-copy"><strong>{slot === 'main' ? '主视频' : slot}</strong>
            <span className={needed ? 'source-missing' : 'helper'}>{needed ? '请关联原始素材后预览' : '未关联 · 当前场景未引用'}</span>
          </div>
          {!bound && <BusyButton className="button small secondary" disabled={disabled} onClick={() => choose(slot)}>关联</BusyButton>}
        </li>;
      })}
    </ul>
  </section>;
}
