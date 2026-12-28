import {uploadForm} from './uploadState';
import type { BillingSource } from './communityBilling';
import { apiUrl } from '@/lib/apiRequest';
export { apiUrl, ApiError, request } from '@/lib/apiRequest';
export type { User } from '@/domain/user';
export interface Model {
  type?:string;functions?:string[];parameters?:{properties?:Record<string,any>};request_defaults?:Record<string,unknown>;
  id: string;
  name?: string;
  label?: string;
  model?: string;
  provider?: string;
  channel?: string;
  enabled?: boolean;
  capabilities?: Record<string, unknown> | string[];
}
export interface Asset {
  has_poster?:boolean;
  id: string;
  name: string;
  kind: string;
  description?: string;
  url?: string;
  duration?: number;
  size?: number;
  sha256?: string;
  metadata?: Record<string, unknown>;
  created_at?: string;
}
export interface Job {
  credential_mode?: 'personal' | 'project' | 'community' | 'community_direct';
  billing_source?: BillingSource;
  chapters?: { index: number; title?: string; start?: number; end?: number; status: string }[];
  platform_requests?: { request_id?: string; response_id?: string; task_id?: string; model: string; stage?: string }[];
  review_note?: string;
  id: string;
  kind: string;
  status: string;
  stage?: string;
  progress?: number;
  error?: string;
  result?: Record<string, unknown>;
  payload?: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
}
export interface UsageData {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cost?: number | null;
  currency?: string;
  units?: number | null;
  unit?: string;
}
export interface Usage {
  id: string;
  job_id: string;
  model_id: string;
  data?: UsageData;
}
export function safeMessage(value: unknown): string {
  const text = value instanceof Error ? value.message : String(value);
  return text.length > 240 || /(https?:\/\/|[a-z]:[\\/]|\/(data|home|Users|tmp|app)\/|bearer|api[_-]?key|sk-[a-z0-9]|system.prompt|stack.trace)/i.test(text) ? '操作未完成，请检查素材、参数或服务连接后重试。' : text;
}
export type DouyinBrowserSetting = {use_system_browser:boolean};
export interface PublicConfig {
  dev_auth?: boolean;
  sms_available?: boolean;
  sms_mode?: string;
  points_enabled?: boolean;
  ai_enabled?: boolean;
  server_media_available?: boolean;
}
/** 接口地址由构建环境决定；未注入时统一使用测试环境。 */
export const defaultApi = import.meta.env.VITE_API_BASE_URL || 'https://dev.likeai.video/likeai-talk-api';
export const modelName = (model: Model) => model.label || model.name || model.id;
export async function uploadAsset(base: string, token: string, file: File, libraryUpload = false, transferLabel = file.name, inlineID?: string, trainingPoster=false): Promise<Asset> {
  if (file.size > 100 * 1024 * 1024)
    throw new Error('单个上传文件不能超过 100 MiB。');
  const form = new FormData();
  form.append('file', file);
  if(libraryUpload)form.append('purpose','library-upload');
  if(trainingPoster)form.append('training_poster','1');
  return uploadForm<Asset>(apiUrl(base,'/assets/upload'),token,form,transferLabel,undefined,inlineID);
}
export async function parseCorpusFile(base:string,token:string,file:File):Promise<{title:string;raw_text:string;cleaned_text:string}> {
  if(file.size>5*1024*1024)throw new Error('语料文件最大 5 MiB。');const form=new FormData();form.append('file',file);
  return uploadForm(apiUrl(base,'/library/corpus/parse'),token,form,file.name,30000);
}
export async function downloadAsset(base: string, token: string, asset: Asset): Promise<void> {
  if(asset.url){const link=document.createElement('a');link.href=asset.url;link.target='_blank';link.rel='noopener';link.download=asset.name;link.click();return;}
  const response = await fetch(apiUrl(base, `/assets/${encodeURIComponent(asset.id)}/content`), { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(600000) });
  if (!response.ok)
    throw new Error('无法下载此素材，请刷新后重试。');
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = asset.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export function unwrapList<T>(value: T[] | {
  items?: T[];
  models?: T[];
  assets?: T[];
  jobs?: T[];
}): T[] {
  return Array.isArray(value) ? value : value.items ?? value.models ?? value.assets ?? value.jobs ?? [];
}

export function modelEnabledFor(m:Model,feature:string){return Boolean(m.enabled)&&(!m.functions||m.functions.includes(feature)||(feature==='general'&&m.functions.includes('characters')))}
