import {Button} from './ui';
import { useState } from 'react';
import type { Asset } from '../api';
import Dialog from './Dialog';
import MediaPreview from './MediaPreview';
export default function ImageViewer({ base, token, asset, close }: {
    base: string;
    token: string;
    asset: Asset;
    close: () => void;
}) { const [zoom, setZoom] = useState(1); return <Dialog title={asset.name || '查看图片'} wide onClose={close} actions={<><Button className="button secondary" disabled={zoom <= .5} onClick={() => setZoom(x => Math.max(.5, x - .25))}>−</Button><Button className="button secondary" onClick={() => setZoom(1)}>适应窗口</Button><Button className="button secondary" disabled={zoom >= 3} onClick={() => setZoom(x => Math.min(3, x + .25))}>＋</Button></>}><div className="image-viewer"><div style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%`, minWidth: `${zoom * 100}%`, flexShrink: 0 }}><MediaPreview {...{ base, token, asset }}/></div></div></Dialog>; }
