import { useState, useSyncExternalStore } from 'react';
import { uploadAsset, type Asset } from '@/api';
import { ProgressBar } from '@/components/ui';
import { dismissUpload, subscribeUploads, uploadSnapshot, type UploadState } from '@/uploadState';

type Upload = (base: string, token: string, file: File, transferLabel: string, transferId: string) => Promise<Asset>;

export function UploadMask({ transfer }: { transfer: UploadState }) {
  const percent = transfer.total && transfer.sent != null
    ? Math.min(100, Math.floor(transfer.sent * 100 / transfer.total))
    : undefined;
  const label = transfer.stage.includes('处理') ? '上传完成，正在处理' : '上传中';
  return <div className="media-upload-mask" role="status">
    <strong>{label}</strong>
    <ProgressBar label="" value={percent} isIndeterminate={percent === undefined} hasValueLabel={percent !== undefined} />
  </div>;
}

export function useInlineAssetUpload(upload?: Upload) {
  const [id, setId] = useState('');
  const rows = useSyncExternalStore(subscribeUploads, uploadSnapshot);
  const transfer = rows.find(row => row.id === id && !row.ended);

  async function send(base: string, token: string, file: File, library = false, name = file.name) {
    const operation = crypto.randomUUID();
    setId(operation);
    try {
      return await (upload ? upload(base, token, file, name, operation) : uploadAsset(base, token, file, library, name, operation));
    } finally {
      dismissUpload(operation);
    }
  }

  return { send, indicator: transfer ? <div className="inline-upload-slot"><UploadMask transfer={transfer} /></div> : null };
}
