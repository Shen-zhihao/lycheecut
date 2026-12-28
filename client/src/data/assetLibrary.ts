export type AssetLibraryTab = 'characters' | 'scenes' | 'voices' | 'finished' | 'files';
export type AssetLibraryAudioTab = 'saved' | 'uploads';
export type AssetLibraryMediaKind = 'visual' | 'image' | 'video';

export const assetLibraryTabs: { value: AssetLibraryTab; label: string }[] = [
  { value: 'characters', label: '角色库' },
  { value: 'scenes', label: '场景库' },
  { value: 'voices', label: '自定义音色' },
  { value: 'finished', label: '成片' },
  { value: 'files', label: '素材' },
];

export const assetLibraryAudioTabs: { value: AssetLibraryAudioTab; label: string }[] = [
  { value: 'saved', label: '已制作音色' },
  { value: 'uploads', label: '上传音频' },
];

export const assetLibraryMediaKinds: { value: AssetLibraryMediaKind; label: string }[] = [
  { value: 'visual', label: '全部类型' },
  { value: 'image', label: '图片' },
  { value: 'video', label: '视频' },
];
