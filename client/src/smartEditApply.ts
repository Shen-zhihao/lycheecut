import type {Job} from './api';
import type { BillingSource } from './communityBilling';
export interface ApplicationReceipt {jobId:string;revision:string;status:'waiting'|'applying'|'applied'|'failed';error?:string}
export interface AnalysisActivity {active:boolean;local:boolean;stage:string;startedAt:number|null;finishedAt:number|null;percent?:number;progressKind?:'preparation'|'upload'}
export function hasParameters(job:Job|undefined){const p=job?.result?.params;return Boolean(p&&typeof p==='object'&&!Array.isArray(p)&&Object.keys(p).length);}
export function canApply(receipt:ApplicationReceipt|undefined,job:Job|undefined){return Boolean(receipt?.status==='waiting'&&job?.id===receipt.jobId&&job.status==='completed'&&hasParameters(job));}
export function elapsedText(start:number,end:number){const seconds=Math.max(0,Math.floor((end-start)/1000));return `${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`;}
export const analysisStages:Record<string,string>={'checking-encoder':'正在选择可用编码器','encoder-fallback':'正在切换兼容编码方式','cache-hit':'已复用准备好的分析副本','waiting-media':'等待当前本地媒体处理结束','retiming-source':'正在生成变速分析副本',validating:'正在校验素材',preparing:'正在压缩视频分析副本','uploading-video':'视频上传中','uploading-image':'图片上传中','upload-confirming':'文件已发送，等待平台确认'};
export function preparationPercent(value:unknown):number|undefined{return typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=100?Math.floor(value):undefined;}
export function transferPercent(sent:unknown,total:unknown):number|undefined{return typeof sent==='number'&&typeof total==='number'&&Number.isSafeInteger(sent)&&Number.isSafeInteger(total)&&total>0&&total<=100000000&&sent>=0&&sent<=total?Math.floor(sent/total*100):undefined;}

export function createAnalysisUploadCache() {
  const uploads = new Map<string, string>();
  let source: BillingSource | undefined;
  let revision = 0;
  return {
    observe(next?: BillingSource) {
      if (next && next === source) return;
      source = next;
      revision++;
      uploads.clear();
    },
    revision: () => revision,
    get: (key: string) => uploads.get(key),
    store(key: string, assetId: string, expectedRevision: number) {
      if (revision !== expectedRevision) return false;
      uploads.set(key, assetId);
      return true;
    },
  };
}
