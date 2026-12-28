import { useEffect, useRef, useState } from 'react';
import { Icon, IconButton } from './primitives';
let active: HTMLAudioElement | null = null;
export function AudioPlayer({ url, name, duration }: {
    url: string;
    name: string;
    duration?: number;
}) {
    const ref = useRef<HTMLAudioElement>(null), [playing, setPlaying] = useState(false), [failed, setFailed] = useState(false);
    useEffect(() => { const node = ref.current; setFailed(false); setPlaying(false); return () => { node?.pause(); if (active === node)
        active = null; }; }, [url]);
    return <div className="ui-audio-player"><audio ref={ref} src={url} preload="metadata" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}/><IconButton label={(playing ? '暂停' : '播放') + name} icon={<Icon name={playing ? 'pause' : 'play'} size={16}/>} variant="ghost" size="sm" onClick={() => { const node = ref.current; if (!node)
        return; if (playing)
        node.pause();
    else {
        active?.pause();
        active = node;
        setFailed(false);
        void node.play().catch(() => { setPlaying(false); setFailed(true); });
    } }}/><span className="ui-audio-name" title={name}>{name}</span>{duration != null && duration > 0 && <span className="ui-audio-time">{Math.floor(duration / 60).toString().padStart(2, '0')}:{Math.floor(duration % 60).toString().padStart(2, '0')}</span>}{failed && <span className="ui-field-error" role="status">暂无法播放</span>}</div>;
}
