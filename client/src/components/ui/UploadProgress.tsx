import { Button, ProgressBar } from './primitives';
import ElapsedTime from '../ElapsedTime';
import { dismissUpload, type UploadState } from '../../uploadState';
export function UploadProgress({ upload }: {
    upload: UploadState;
}) { const known = typeof upload.total === 'number' && upload.total > 0 && typeof upload.sent === 'number'; const percent = known ? Math.max(0, Math.min(100, Math.floor(upload.sent! / upload.total! * 100))) : undefined; return <div className="ui-upload-progress" role="status"><div className="ui-upload-heading"><strong>{upload.name}</strong><ElapsedTime start={upload.started} end={upload.ended ?? null}/>{upload.ended ? <Button size="sm" onClick={() => dismissUpload(upload.id)}>关闭</Button> : upload.cancel && <Button size="sm" onClick={upload.cancel}>取消</Button>}</div><span>{upload.error || upload.stage}{percent !== undefined && !upload.ended ? ' · ' + percent + '%' : ''}</span>{!upload.ended && <ProgressBar label={upload.stage} value={percent} isIndeterminate={percent === undefined} hasValueLabel={false}/>}</div>; }
