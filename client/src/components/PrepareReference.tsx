import {OptionSelect,Input} from './ui';
import { useEffect, useRef, useState } from 'react';
import { apiUrl } from '../api';
import type { Asset } from '../api';
import { BusyButton } from './Loading';
export default function PrepareReference({ base, token, assets, operation, onPrepared, run, sourceId }: {
    base: string;
    token: string;
    assets: Asset[];
    operation: 'audio' | 'frame';
    onPrepared: (asset: Asset) => void;
    run: (fn: () => Promise<void>) => Promise<void>;
    sourceId?: string;
}) {
    const [source, setSource] = useState(''), [seconds, setSeconds] = useState(0), [pending, setPending] = useState(false);
    const epoch=useRef(0);useEffect(()=>{epoch.current++;setPending(false);return()=>{epoch.current++;};},[base,token]);
    const id = sourceId || source;
    return <details><summary>{operation === 'audio' ? '从已有视频抽取参考录音' : '从视频抽取景别参考帧'}</summary><div className="form-section">
    {!sourceId && <label>来源素材<OptionSelect value={source} disabled={pending} onChange={selectedValue => setSource(selectedValue)}><option value="">选择已上传的视频或音频</option>{assets.filter(a => a.kind === 'video' || operation === 'audio' && a.kind === 'audio').map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</OptionSelect></label>}
    {operation === 'frame' && <label>取帧位置（秒）<Input type="number" min={0} step={.1} disabled={pending} value={seconds} onChange={e => setSeconds(Number(e.target.value))}/></label>}
    <BusyButton className="button secondary" busy={pending} disabled={!id || !token} onClick={() => run(async () => { const current=epoch.current;setPending(true); try {
        const response = await fetch(apiUrl(base, '/library/media/prepare'), { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ asset_id: id, operation, seconds: operation === 'frame' ? seconds : 0 }), signal: AbortSignal.timeout(150000) });
        const body = await response.json().catch(() => ({}));
        if (!response.ok)
            throw new Error(body.error?.message || '参考素材处理失败。');
        if(current===epoch.current)onPrepared(body as Asset);
    }
    finally {
        if(current===epoch.current)setPending(false);
    } })}>{operation === 'audio' ? '抽取并关联录音' : '抽帧并关联照片'}</BusyButton>
    <p className="helper">仅处理已上传的原文件副本，不调用模型。{operation === 'audio' ? '最多抽取前 300 秒，原视频保留。' : ''}</p>
  </div></details>;
}
