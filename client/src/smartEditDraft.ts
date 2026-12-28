import type { Job } from './api';
import type {ApplicationReceipt} from './smartEditApply';
export interface SmartEditDraft { video:string;model:string;mode:string;timeline:string;materials:{id:string;asset_id:string;description:string;source:string}[];created:Job|null;application?:ApplicationReceipt;startedAt?:number|null;finishedAt?:number|null }
