// 只允许轨道送入一级分组，删除总线时轨道回到主输出。
import { useState } from 'react';
import { Button, Icon, IconButton, Input, Selector } from '@/components/ui';
import { useConfirm } from '@/components/Confirm';
import type { MultitrackTimeline } from '@/domain/multitrack';
import {
  createBus,
  removeBus,
  renameBus,
  type Channel,
  type MixChange,
} from '@/pages/smartEdit/components/AudioMixer/lib/mixer';

type Props = {
  channel: Channel;
  timeline: MultitrackTimeline;
  disabled: boolean;
  change: (patch: MixChange) => void;
  select: (id: string | null) => void;
  commit: (timeline: MultitrackTimeline) => void;
};
export default function Routing({ channel, timeline, disabled, change, select, commit }: Props) {
  const confirm = useConfirm();
  const [name, setName] = useState(channel.bus?.name ?? '');
  const [error, setError] = useState('');
  const buses = timeline.master?.buses ?? [];
  function submit() {
    if (disabled) return;
    try {
      const bus = channel.bus;
      const next = bus ? renameBus(timeline, bus.id, name) : createBus(timeline, name, channel.track?.id);
      commit(next);
      select(bus?.id ?? next.master.buses.at(-1)?.id ?? null);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法保存总线。');
    }
  }
  async function remove() {
    const bus = channel.bus;
    if (!bus || disabled || !(await confirm('删除总线「' + bus.name + '」？接入的轨道将直接送到主输出。')))
      return;
    try {
      commit(removeBus(timeline, bus.id));
      select(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '总线删除失败。');
    }
  }
  return (
    <div className="mix-tool">
      {channel.track && (
        <Selector
          label="输出至"
          size="sm"
          value={channel.track.busId ?? 'master'}
          options={[
            { value: 'master', label: '主输出' },
            ...buses.map((bus) => ({ value: bus.id, label: bus.name })),
          ]}
          disabled={disabled}
          onChange={(id) => change({ busId: id === 'master' ? undefined : id })}
        />
      )}
      <form
        className="mix-tool-line"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Input
          aria-label="总线名称"
          maxLength={48}
          placeholder="总线名称"
          disabled={disabled}
          value={name}
          onChange={(event) => {
            setName(event.currentTarget.value);
            setError('');
          }}
        />
        <IconButton
          type="submit"
          label={channel.bus ? '保存总线名称' : '创建总线'}
          variant="primary"
          icon={<Icon name={channel.bus ? 'check' : 'plus'} />}
          size="sm"
          disabled={disabled || !name.trim() || (!channel.bus && buses.length >= 8)}
        />
        {channel.bus && (
          <IconButton
            label="删除总线"
            icon={<Icon name="trash" />}
            variant="ghost"
            disabled={disabled}
            size="sm"
            onClick={() => void remove()}
          />
        )}
      </form>
      {error && <p role="alert">{error}</p>}
      <div className="mix-tool-line">
        <strong>分组总线</strong>
        <small>{buses.length} / 8</small>
      </div>
      {buses.map((bus, index) => {
        const members = timeline.tracks.filter((item) => item.busId === bus.id);
        return (
          <Button
            variant="bare"
            className="mix-bus-link"
            key={bus.id}
            aria-pressed={bus.id === channel.id}
            onClick={() => select(bus.id)}
          >
            <strong>B{index + 1}</strong>
            <span>
              {bus.name}
              <small>{members.map((member) => member.name).join('、') || '未接入轨道'}</small>
            </span>
            <Icon name="chevR" size={14} />
          </Button>
        );
      })}
      {channel.bus && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => select(null)}
          label="主输出"
          icon={<Icon name="mixer" size={14} />}
        />
      )}
    </div>
  );
}
