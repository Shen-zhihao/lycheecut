import type { Asset, Job } from './api';
import type { LocalAsset } from './native';
import type { TemplateManifest } from './templates';
import {bundledTemplates} from './templates.ts';
import {normalizeEditing,normalizeCaptions,reanchorTemplate,remapCaptions} from '../../packages/renderer/runtime/editing.js';
import {createTimeMap} from '../../packages/renderer/runtime/automation.js';
import {checkedScenes,GEMINI_LINEART_ID} from '../../packages/templates/gemini-lineart/assets/scene-data.js';

export interface SmartEditSourceAsset {
  cloud_asset_id: string;
  name: string;
  kind: 'video' | 'image' | 'audio';
  sha256: string;
}
export interface SmartEditSource {
  job_id: string;
  api_base: string;
  assets: Record<string, SmartEditSourceAsset>;
}
const hashPattern = /^[a-f0-9]{64}$/i;
const slotPattern = /^m[1-6]$/;
function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
export function matchesSource(file: LocalAsset | undefined, expected: SmartEditSourceAsset): boolean {
  return Boolean(file && !file.missing && file.path && file.asset_id && file.kind === expected.kind &&
    hashPattern.test(file.sha256 || '') && file.sha256!.toLowerCase() === expected.sha256);
}
export function requiredSourceSlots(params: Record<string, unknown>, manifest?: TemplateManifest): string[] {
  if (manifest && manifest.id !== 'pip-lineart') return manifest.slots.filter(s=>!s.optional).map(s=>s.id);
  let scenes = params.scenes;
  if (typeof scenes === 'string') {
    try { scenes = JSON.parse(scenes); } catch { return ['main']; }
  }
  return [...new Set(['main', ...(Array.isArray(scenes) ? scenes.flatMap(scene => {
    const media = record(scene)?.media;
    return typeof media === 'string' && slotPattern.test(media) ? [media] : [];
  }) : [])])];
}
export function missingSourceSlots(source: SmartEditSource | undefined, assets: Record<string, LocalAsset>, slots?: string[]): string[] {
  if (!source) return [];
  return Object.entries(source.assets)
    .filter(([slot, expected]) => (!slots || slots.includes(slot)) && !matchesSource(assets[slot], expected))
    .map(([slot]) => slot);
}

// Read only public fields. Provider diagnostics, credentials and remote URLs never become project data.
export function prepareSmartEditResult(job: Job, remoteAssets: Asset[], localAssets: Record<string, LocalAsset>, base: string, manifest?: TemplateManifest) {
  if (job.kind !== 'smart-edit' || job.status !== 'completed') throw Error('只有已完成的智能剪辑方案可以载入工程。');
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(job.id)) throw Error('方案任务标识无效。');
  const result = record(job.result), payload = record(job.payload);
  const params = record(result?.params);
  if ((result?.template_id !== 'pip-lineart' && result?.template_id !== manifest?.id) || !params) throw Error('此任务缺少当前客户端支持的模板参数。');
  const script = typeof payload?.script === 'string' && payload.script.trim() ? payload.script
    : result?.script_source === 'model-video-transcript' && typeof result.script === 'string' ? result.script : '';
  if (!script.trim() || script.length > 100000) throw Error('方案缺少原始文案或有效的视频口播转写，无法完整载入工程。');
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error('方案服务地址无效。');
  const source: SmartEditSource = { job_id: job.id, api_base: url.toString().replace(/\/$/, '').replace(/\/api\/v1$/, ''), assets: {} };
  const bindings: Record<string, string> = {};
  const main = record(payload?.video)?.asset_id;
  const textOnlyLineart = manifest?.id === GEMINI_LINEART_ID && !main;
  if (typeof main === 'string' && main) bindings.main = main;
  else if (!textOnlyLineart && (!manifest || manifest.duration.mode === 'slot')) throw Error('方案缺少主视频关联。');
  const materials = payload?.materials ?? [];
  if (!Array.isArray(materials) || materials.length > 15) throw Error('方案的辅助素材列表无效。');
  for (const value of materials) {
    const item = record(value);
    if (!item || typeof item.id !== 'string' || !(manifest ? manifest.slots.some(s=>s.id===item.id) : slotPattern.test(item.id)) || Object.hasOwn(bindings, item.id) || typeof item.asset_id !== 'string' || !item.asset_id) {
      throw Error('方案的辅助素材槽位无效或重复。');
    }
    bindings[item.id] = item.asset_id;
  }
  const assets: Record<string, LocalAsset> = {};
  for (const [slot, id] of Object.entries(bindings)) {
    const remote = remoteAssets.find(asset => asset.id === id);
    if (!remote || !hashPattern.test(remote.sha256 || '')) throw Error(`${slot === 'main' ? '主视频' : slot} 的服务端素材或文件摘要缺失，请刷新素材后重试。`);
    if (!['image', 'video', 'audio'].includes(remote.kind) || (slot === 'main' && remote.kind !== 'video')) throw Error('方案素材类型与槽位不匹配。');
    const expected: SmartEditSourceAsset = {
      cloud_asset_id: id, name: remote.name, kind: remote.kind as 'video' | 'image' | 'audio', sha256: remote.sha256!.toLowerCase(),
    };
    source.assets[slot] = expected;
    const matched = [localAssets[slot], ...Object.values(localAssets)].find(file => matchesSource(file, expected));
    // Match content, not file names or the slot in the previous project. Clear unrelated old material.
    if (matched) assets[slot] = { ...matched };
  }
  if (textOnlyLineart && localAssets.main && !localAssets.main.missing) {
    assets.main = { ...localAssets.main };
  }
  for (const slot of requiredSourceSlots(params, manifest)) {
    if (textOnlyLineart && slot === 'main') continue;
    if (!Object.hasOwn(bindings, slot)) throw Error(`方案引用的 ${slot} 缺少原始素材关联。`);
  }
  const analysis = record(payload?.analysis_settings);
  const fallbackDuration = typeof payload?.video_duration === 'number' ? payload.video_duration
    : typeof analysis?.source_duration === 'number' ? analysis.source_duration
    : assets.main?.duration;
  const duration = main ? remoteAssets.find(asset => asset.id === main)?.duration : fallbackDuration;
  if (main && (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 || duration > 600)) throw Error('方案主视频缺少有效时长。');
  if (manifest?.id === GEMINI_LINEART_ID && !checkedScenes(params.scenes, duration).length) throw Error('方案缺少可用的线稿场景。');
  const originalDuration=typeof analysis?.source_duration==='number'?analysis.source_duration:assets.main?.duration||duration||0;
  const basis=createTimeMap(analysis?.automation,originalDuration),identity=createTimeMap(undefined,originalDuration);
  if(analysis&&duration&&Math.abs(basis.duration-duration)>.3)throw Error('分析视频与调速快照时长不一致，请核对任务来源。');
  const editing=normalizeEditing({automation:analysis?.automation,captions:remapCaptions(normalizeCaptions(result?.captions||record(result?.timeline)?.entries||[],duration||3600),basis,identity)});
  const originalParams=reanchorTemplate(manifest||bundledTemplates.find(m=>m.id==='pip-lineart')!,params,basis,identity,{clip:false});
  return {
    ...(manifest ? { template: { id: manifest.id, manifest, hash: typeof result?.template_hash === 'string' ? result.template_hash : undefined } } : {}),
    assets, aiSource: source, transcript: script,
    editing,paramsText: JSON.stringify(originalParams, null, 2), subtitles: params.subtitles_enabled === true, duration:originalDuration||duration,
  };
}
