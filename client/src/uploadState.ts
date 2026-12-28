export interface UploadState {
    id: string;
    inline?: boolean;
    name: string;
    stage: string;
    sent?: number;
    total?: number;
    started: number;
    ended?: number;
    error?: string;
    cancel?: () => void;
}
let items: UploadState[] = [];
const listeners = new Set<() => void>();
export const uploadSnapshot = () => items;
export const subscribeUploads = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
function emit() { listeners.forEach(fn => fn()); }
export function beginUpload(name: string, id: string = crypto.randomUUID(), cancel?: () => void, inline = false) { items = [...items, { id, name, inline, stage: '正在上传', started: Date.now(), cancel }]; emit(); return id; }
export function updateUpload(id: string, patch: Partial<UploadState>) { items = items.map(v => v.id === id && !v.ended ? { ...v, ...patch } : v); emit(); }
export function dismissUpload(id: string) { items = items.filter(v => v.id !== id); emit(); }
export function finishUpload(id: string, error?: string) { updateUpload(id, { ended: Date.now(), stage: error ? '上传未完成' : '上传完成', error, cancel: undefined }); if (!error)
    setTimeout(() => dismissUpload(id), 4000); }
export function uploadForm<T>(url: string, token: string, body: FormData, name: string, timeout = 1800000, inlineID?: string): Promise<T> {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const id = beginUpload(name, inlineID, () => xhr.abort(), Boolean(inlineID));
        const fail = (message: string) => { finishUpload(id, message); reject(Error(message)); };
        xhr.open('POST', url);
        xhr.timeout = timeout;
        xhr.setRequestHeader('Authorization', 'Bearer ' + token);
        xhr.upload.onprogress = e => updateUpload(id, { stage: '正在上传', sent: e.loaded, total: e.lengthComputable ? e.total : undefined });
        xhr.upload.onload = () => updateUpload(id, { stage: '上传完成，正在处理', cancel: () => xhr.abort() });
        xhr.onerror = () => fail('上传连接中断，请重试。');
        xhr.ontimeout = () => fail('上传超时，未自动重传。');
        xhr.onabort = () => fail('已取消上传。');
        xhr.onload = () => { let result: any; try {
            result = JSON.parse(xhr.responseText);
        }
        catch {
            fail('上传响应无法读取。');
            return;
        } if (xhr.status < 200 || xhr.status >= 300) {
            const message = typeof result.error === 'string' ? result.error : result.error?.message;
            fail(typeof message === 'string' ? message : '上传失败，请检查文件或服务连接。');
            return;
        } finishUpload(id); resolve(result as T); };
        xhr.send(body);
    });
}
