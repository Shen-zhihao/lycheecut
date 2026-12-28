import type { Asset } from './api';
// 训练候选只来自所选角色的原片ID，不能从全账号视频列表推断。
export function roleTrainingSources(ids: string[] | null | undefined, assets: Asset[]) {
    return [...new Set(ids || [])].filter(Boolean).map((id, i) => assets.find(a => a.id === id) || { id, name: `角色训练视频 ${i + 1}`, kind: 'video' }).filter(a => a.kind === 'video');
}
