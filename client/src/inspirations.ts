export interface InspirationImage { image_id:string;order:number;sha256:string;size_bytes:number;content_type:string;url?:string;url_expires_at?:string }
export interface InspirationItem {
 article_id:string;source_id:string;platform:string;topic:string;excerpt:string;
 author:{source_id:string;name:string};collected_at:string;published_at?:string;
 import_status:'pending'|'partial'|'complete';image_count:number;uploaded_image_count:number;cover?:InspirationImage;
}
export interface InspirationArticle {
 content_sha256?:string;
 article_id:string;source_id:string;platform:string;import_status:InspirationItem['import_status'];images:InspirationImage[];
 metadata:{topic:string;body_text:string;body_markdown:string;author:InspirationItem['author'];source_url:string;collected_at:string;published_at?:string;images:{image_id:string;order:number}[]};
}
export interface InspirationPage {items:InspirationItem[];has_more:boolean;next_cursor:string}
export function mergeInspirations(previous:InspirationItem[],incoming:InspirationItem[]){const map=new Map(previous.map(v=>[v.article_id,v]));for(const item of incoming)map.set(item.article_id,item);return [...map.values()];}
export function imageAddress(value?:string){try{const u=new URL(value||'');return u.protocol==='https:'&&!u.username&&!u.password?u.href:undefined;}catch{return undefined;}}
export function sourceLabel(platform?:string){return platform==='douyin'?'抖音':platform==='zhihu'?'知乎':platform==='weibo'?'微博':platform==='toutiao'?'今日头条':platform?.trim()||'图文';}
export function articleParts(article:InspirationArticle){
 const body=article.metadata.body_markdown||article.metadata.body_text,parts:({type:'text';text:string}|{type:'image';id:string})[]=[],seen=new Set<string>();
 const pattern=/\{\{image:([a-zA-Z0-9_-]{1,80})\}\}/g;let start=0;
 for(const match of body.matchAll(pattern)){if(match.index!>start)parts.push({type:'text',text:body.slice(start,match.index)});parts.push({type:'image',id:match[1]});seen.add(match[1]);start=match.index!+match[0].length;}
 if(start<body.length)parts.push({type:'text',text:body.slice(start)});
 for(const image of [...(article.metadata.images||[])].sort((a,b)=>a.order-b.order))if(!seen.has(image.image_id))parts.push({type:'image',id:image.image_id});
 return parts;
}
