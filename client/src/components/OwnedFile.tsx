import {Toolbar} from './ui';
import {Input,Button} from './ui';
import { useRef, useState } from 'react';
import type { Asset } from '../api';
import ImageViewer from './ImageViewer';
import { BusyButton } from './Loading';
export default function OwnedFile({ kind, asset, onFile, remove, disabled = false, label, base = '', token = '' }: {
    kind: 'image' | 'video' | 'audio';
    asset?: Asset;
    onFile: (file: File) => Promise<void>;
    remove?: () => Promise<void>;
    disabled?: boolean;
    label?: string;
    base?: string;
    token?: string;
}) {
    const input = useRef<HTMLInputElement>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [large, setLarge] = useState(false);
    async function act(fn: () => Promise<void>) { if (busy)
        return; setBusy(true); setError(''); try {
        await fn();
    }
    catch (e) {
        setError(e instanceof Error ? e.message : '文件操作失败');
    }
    finally {
        setBusy(false);
    } }
    return <div className="owned-file"><Input ref={input} hidden type="file" accept={kind === 'image' ? 'image/png,image/jpeg,image/webp' : kind === 'video' ? '.mp4,.mov,.mkv,.webm' : '.mp3,.wav,.m4a,.aac'} onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file)
        void act(() => onFile(file)); }}/>{label && <span className="owned-file-label">{label}</span>}<div className="owned-file-row">{asset && <span title={asset.name} className="owned-file-name">{asset.name || '已上传文件'}{asset.duration ? ` · ${asset.duration.toFixed(1)} 秒` : ''}</span>}<Toolbar className="button-row"><BusyButton className="button small secondary" busy={busy} disabled={disabled} onClick={() => input.current?.click()}>{asset ? '替换' : '上传' + (kind === 'image' ? '图片' : kind === 'video' ? '视频' : '录音')}</BusyButton>{asset && remove && <BusyButton className="button small ghost" disabled={disabled || busy} onClick={() => act(remove)}>移除</BusyButton>}{asset && kind === 'image' && <Button className="button small ghost" onClick={() => setLarge(true)}>查看大图</Button>}</Toolbar></div>{error && <p className="inline-error">{error}</p>}{large && asset && <ImageViewer base={base} token={token} asset={asset} close={() => setLarge(false)}/>}</div>;
}
