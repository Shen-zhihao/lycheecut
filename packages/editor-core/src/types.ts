// 通用剪辑核心使用的素材与识别片段类型，不包含账号、云端任务或路径授权。
export interface EditorAsset {
  path: string;
  name: string;
  kind: 'video' | 'image' | 'audio';
  sha256?: string;
  duration?: number;
  has_audio?: boolean;
  asset_id?: string;
  missing?: boolean;
}

export interface TranscriptPart {
  start: number;
  end: number;
  text: string;
}
