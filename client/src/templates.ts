import bundled from '../../packages/templates/catalog.json' with {type:'json'};
import { normalizeTemplateTimes } from '../../packages/renderer/runtime/time-values.js';
import { checkedScenes, GEMINI_LINEART_ID } from '../../packages/templates/gemini-lineart/assets/scene-data.js';
export interface FieldSchema { type: string; default?: unknown; properties?: Record<string, FieldSchema>; items?: FieldSchema }
export interface TemplateParam { key: string; label: string; group?: string; type: string; default?: unknown; min?: number; max?: number; max_length?: number; hint?: string; options?: (string | { value: string; label: string })[]; editor_schema?: FieldSchema }
export interface TemplateManifest {
  package_hash?: string;
  id: string; name: string; version: string; description?: string;
  canvas: { width: number; height: number; fps: number };
  duration: { mode: string; slot?: string; default_sec: number; max_sec: number };
  slots: { id: string; label: string; kind: 'video' | 'image' | 'audio' | 'media'; optional?: boolean }[];
  params: TemplateParam[];
}
export interface TemplateSelection { id: string; hash?: string; manifest: TemplateManifest }
export interface CatalogTemplate { id: string; name: string; enabled: boolean; active_hash: string; manifest: TemplateManifest; version: string; versions?: { hash: string; version: string; created_at: string }[] }
export const bundledTemplates = bundled.templates as unknown as TemplateManifest[];
export function templatePresentation(manifest: TemplateManifest): Pick<TemplateManifest, 'name' | 'description'> {
  const { id, name, description } = manifest;
  if (id !== GEMINI_LINEART_ID || name !== 'AI 线稿讲解 · Gemini') return { name, description };
  // Rename the bundled template in the UI without changing the hash saved by existing projects.
  return { name: 'AI 线稿讲解', description: '根据口播内容绘制矢量场景，渲染为纸面线稿画中画。' };
}
export const defaultTemplate = (): TemplateSelection => { const manifest = bundledTemplates.find(m => m.id === 'pip-lineart')!; return { id: manifest.id, hash: manifest.package_hash, manifest }; };
export function templateDefaults(m: TemplateManifest) { return Object.fromEntries(m.params.map(p => [p.key, p.default ?? (p.type === 'boolean' ? false : p.type === 'scenes' ? [] : '')])); }
export function schemaValue(schema: FieldSchema): unknown {
  if (schema.type === 'array') return [];
  if (schema.type === 'object') return Object.fromEntries(Object.entries(schema.properties || {}).map(([key, value]) => [key, schemaValue(value)]));
  return schema.default ?? (schema.type === 'number' ? 0 : schema.type === 'boolean' ? false : '');
}
export function genericParams(text: string, m: TemplateManifest) {
  const input: unknown = JSON.parse(text);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('模板参数必须为 JSON 对象。');
  const out = normalizeTemplateTimes(m, input as Record<string, unknown>);
  if (m.id === GEMINI_LINEART_ID && Object.hasOwn(out, 'scenes')) out.scenes = checkedScenes(out.scenes);
  for (const p of m.params) {
    const v = out[p.key]; if (v === undefined) continue;
    if (['number', 'time'].includes(p.type) && (typeof v !== 'number' || !Number.isFinite(v) || p.min !== undefined && v < p.min || p.max !== undefined && v > p.max)) throw Error(`${p.label}超出允许范围。`);
    if (p.editor_schema) { let value = v; if (typeof value === 'string') value = JSON.parse(value); if (p.editor_schema.type === 'array' && !Array.isArray(value)) throw Error(`${p.label}须为数组。`); }
  }
  return out;
}
