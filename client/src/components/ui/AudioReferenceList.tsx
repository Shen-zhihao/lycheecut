import { RadioChoice, RadioGroup } from './choices';
import { Icon, IconButton } from './primitives';
export type AudioReference = {
    id: string;
    name: string;
    duration?: number | null;
};
export type AudioReferenceListProps = {
    items: AudioReference[];
    value: string;
    onChange: (id: string) => void;
    onPlay: (item: AudioReference) => void;
    playingId?: string;
};
function time(seconds: number) { const n = Math.round(seconds); return `${Math.floor(n / 60).toString().padStart(2, '0')}:${(n % 60).toString().padStart(2, '0')}`; }
// Business component: the label, playback, duration and selection slot never resize on selection.
export function AudioReferenceList({ items, value, onChange, onPlay, playingId }: AudioReferenceListProps) {
    return <RadioGroup label="选用一条参考音频" hideLabel value={value} onChange={onChange}>{items.map(item => <RadioChoice key={item.id} value={item.id} label={<span className="audio-name">{item.name}</span>} startContent={<IconButton label={(playingId === item.id ? '暂停' : '试听') + item.name} icon={<Icon name={playingId === item.id ? 'pause' : 'play'} size={16}/>} variant="ghost" size="sm" onClick={() => onPlay(item)}/>} endContent={<div className="audio-end"><span className="timecode">{item.duration ? time(item.duration) : '待获取'}</span><span className="selection-slot" aria-hidden="true">{value === item.id && <Icon name="check" size={16}/>}</span></div>}/>)}</RadioGroup>;
}
