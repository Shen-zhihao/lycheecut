import {useInlineAssetUpload} from '../components/InlineUpload';
import {Input} from './ui';
import { useEffect, useRef, useState } from 'react';
import type { Asset } from '../api';
import { BusyButton } from './Loading';
import MediaPreview from './MediaPreview';
import SelectMenu from './SelectMenu';
interface Props {
    label: string;
    kind: string;
    value: string;
    assets: Asset[];
    base: string;
    token: string;
    disabled?: boolean;
    onChange: (id: string) => void;
    onUploaded: (asset: Asset) => void;
    run: (fn: () => Promise<void>) => Promise<void>;
    preview?: boolean;
}
export default function AssetSelect(p: Props) {
    const inlineUpload=useInlineAssetUpload();
    const file = useRef<HTMLInputElement>(null);
    const [pending, setPending] = useState(false);
    const epoch = useRef(0);
    useEffect(() => { epoch.current++; setPending(false); return () => { epoch.current++; }; }, [p.base, p.token]);
    const asset = p.assets.find(a => a.id === p.value);
    return <div className="library-asset-select">{inlineUpload.indicator}
    <label>{p.label}<SelectMenu label={p.label} searchable value={p.value} disabled={p.disabled || pending} onChange={p.onChange} options={[{ value: '', label: '未关联' }, ...p.assets.filter(a => a.kind === p.kind).map(a => ({ value: a.id, label: a.name, detail: a.duration ? `${a.duration.toFixed(2)} 秒` : undefined })), ...(p.value && !asset ? [{ value: p.value, label: '已保存的素材' }] : [])]}/></label>
    <BusyButton className="button secondary small" busy={pending} disabled={p.disabled || !p.token} onClick={() => file.current?.click()}>上传并关联</BusyButton>
    <Input ref={file} hidden type="file" accept={p.kind === 'image' ? 'image/png,image/jpeg,image/webp' : p.kind === 'video' ? '.mp4,.mov,.mkv,.webm' : '.mp3,.wav,.m4a,.aac'} onChange={e => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) {
                const current = epoch.current;
                void p.run(async () => {
                    setPending(true);
                    try {
                        const a = await inlineUpload.send(p.base, p.token, f);
                        if (a.kind !== p.kind)
                            throw new Error('文件类型与当前素材槽不匹配。');
                        if (current === epoch.current) {
                            p.onUploaded(a);
                            p.onChange(a.id);
                        }
                    }
                    finally {
                        if (current === epoch.current)
                            setPending(false);
                    }
                });
            }
        }}/>
    {p.preview && asset && <div className="library-reference-preview"><MediaPreview base={p.base} token={p.token} asset={asset} controls/></div>}
  </div>;
}
