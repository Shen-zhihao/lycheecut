// 导出面板可选的成片尺寸与目标响度。
import type { Delivery } from '@/domain/delivery';

export const deliverySizes = [
  { label: '竖屏 9:16', width: 1080, height: 1920 },
  { label: '竖屏 3:4', width: 1080, height: 1440 },
  { label: '竖屏 4:5', width: 1080, height: 1350 },
  { label: '方形 1:1', width: 1080, height: 1080 },
  { label: '横屏 4:3', width: 1440, height: 1080 },
  { label: '横屏 16:9', width: 1920, height: 1080 },
  { label: '720p 横屏', width: 1280, height: 720 },
  { label: '1440p 横屏', width: 2560, height: 1440 },
  { label: '4K 横屏 16:9', width: 3840, height: 2160 },
  { label: '4K 竖屏 9:16', width: 2160, height: 3840 },
];

export const loudnessTargets = [
  { label: '−14 LUFS · 网络', value: -14 },
  { label: '−16 LUFS · 播客', value: -16 },
  { label: '−23 LUFS · 广播', value: -23 },
] satisfies { label: string; value: NonNullable<Delivery['loudness']> }[];
