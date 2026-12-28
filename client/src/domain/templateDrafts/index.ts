import type { TemplateSelection } from '@/templates';
import type { MultitrackTimeline } from '@/domain/multitrack';
import type { LocalAsset } from '@/native';
import type { SmartEditSource } from '@/smartEditResult';
import { switchTemplateMedia } from '@/lib/editorMedia';

export interface TemplateDraft {
  template: TemplateSelection;
  params_text: string;
  bindings: Record<string, string>;
  ai_source?: SmartEditSource;
}
export const templateKey = (template: TemplateSelection) => `${template.id}:${template.hash || ''}`;
export function captureTemplate(template: TemplateSelection, params: string, assets: Record<string, LocalAsset>, source?: SmartEditSource): TemplateDraft {
  return { template, params_text: params, bindings: Object.fromEntries(template.manifest.slots.flatMap(slot => assets[slot.id]?.asset_id ? [[slot.id, assets[slot.id].asset_id!]] : [])), ai_source: source };
}
export function restoreTemplateAssets(assets: Record<string, LocalAsset>, previous: TemplateSelection, next: TemplateSelection, draft?: TemplateDraft, timeline?: MultitrackTimeline) {
  const result = switchTemplateMedia(assets, previous, next, timeline);
  if (draft) for (const slot of next.manifest.slots) {
    delete result[slot.id];
    const id = draft.bindings[slot.id];
    const asset = id && Object.values(assets).find(file => file.asset_id === id);
    if (asset) result[slot.id] = asset;
  }
  if (Object.keys(result).length > 256) throw Error('工程素材位置已满，请保存后新建工程。');
  return result;
}
