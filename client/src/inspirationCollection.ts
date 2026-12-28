export interface CollectionOperation {
 kind:string;input?:string;sec_user_id?:string;video_id?:string;keyword?:string;sort?:string;publish_period?:string;date?:string;cursor?:string;limit?:number;board?:string;
}
export interface CollectionResult {
 operations:{operation:string;idempotency_key:string;task_id:string;state:string;error_code?:string;error_message?:string}[];
 upstream_result?:{video_ids:string[];account_id?:string;board_id?:string;persisted:boolean;media_status:string;page?:{has_more:boolean;next_cursor?:string;date?:string}};
 next_operation?:CollectionOperation;
}
export const collectionOperationName=(kind:string)=>({'account.resolve':'解析达人','account.posts':'达人作品','video.detail':'单条作品','video.stats':'统计采样',search:'关键词搜索',trending:'话题榜'}[kind]||kind);
export const collectionStateName=(state:string)=>({queued:'排队中',running:'处理中',done:'保存已确认',failed:'失败',needs_review:'待核对'}[state]||'尚未受理确认');
