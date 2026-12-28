import type {TemplateManifest} from './templates';
import { inspectTemplateTimes } from '../../packages/renderer/runtime/time-values.js';
export interface TemplateSpan {id:string;name:string;start:number;end:number;scene?:number;parameter?:string}
export interface TemplateLane {id:string;name:string;items:TemplateSpan[];readonly:true;kind:'scene'|'captions'}
type Params=Record<string,unknown>;
const number=(v:unknown,fallback=0)=>Number.isFinite(Number(v))?Number(v):fallback;
const lines=(v:unknown)=>String(v??'').split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
const array=(v:unknown):Record<string,unknown>[]=>{try{const a=typeof v==='string'?JSON.parse(v):v;return Array.isArray(a)?a.filter(x=>x&&typeof x==='object'):[];}catch{return [];}};
const text=(v:unknown)=>String(v??'').slice(0,100);
function ranges(v:unknown,key:string,piped=false):TemplateSpan[]{return lines(v).flatMap((line,i)=>{const cells=line.split('|').map(s=>s.trim()),m=(piped?cells[0]:line).match(/^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?:\s+(.+))?$/);return m?[{id:`${key}_${i}`,start:+m[1],end:+m[2],name:text(piped?cells.slice(1).join(' · '):m[3]||key),parameter:key}]:[];});}
function points(p:Params){const rows=Array.isArray(p.points)?p.points:lines(p.points).map(line=>line.split('|').map(Number));return rows.map(v=>Array.isArray(v)?{x:+v[0],v:+v[1]}:v as {x:number;v:number}).filter(v=>Number.isFinite(v.x)&&Number.isFinite(v.v)).sort((a,b)=>a.x-b.x);}
export function templateDuration(m:TemplateManifest,p:Params,known:number):number {
 if(m.duration.mode==='fixed')return m.duration.default_sec;if(m.duration.mode==='slot')return Math.max(0,known);
 if(m.id==='flat-science')return Math.max(1,array(p.scenes).reduce((s,v)=>s+(number(v.dur)||6),0));
 if(m.id==='dark-launch')return ['shot_list','shot_prompt','shot_doc','shot_wide','shot_end'].reduce((s,k)=>s+Math.max(1,number(p[k])||1),0);
 if(m.id==='kinetic-poster'){const words=lines(p.poster).reduce((s,line)=>{const txt=line.split('|')[0].trim();return s+(txt.includes('/')?txt.split('/').map(s=>s.trim()).filter(Boolean):txt.split(/\s+/)).length;},0);return (words*(number(p.beat_frames)||23)+18+45+Array.from(String(p.attribution||'')).length+45)/30;}
 if(m.id==='motion-showreel')return showreel(p).reduce((s,c)=>s+c.duration,0)+.1;
 if(m.id==='data-steps'){const a=points(p);return 2+(a.length>1?(a.at(-1)!.x-a[0].x)/Math.max(1,number(p.speed)||28):0)+159/30;}
 // Whiteboard's pen geometry requires the renderer's measured duration, never an estimate.
 return Math.max(0,known);
}
function showreel(p:Params){return lines(p.chapters).flatMap(line=>{const[tech,name,beats]=line.split('|').map(s=>s.trim());return ['bounce','kinetic','morph','grid','path','tunnel','shards'].includes(tech)?[{name:name||tech,duration:(Number(beats)||4)*60/(Number(p.bpm)||128)}]:[];});}
export function templateLanes(m:TemplateManifest,p:Params,duration:number):TemplateLane[]{
 p=inspectTemplateTimes(m,p).params;
 if(!Number.isFinite(duration)||duration<=0)return [];
 const rows:TemplateLane[]=[];
 const lane=(key:string,name:string,items:TemplateSpan[],kind:TemplateLane['kind']='scene')=>{
  const packed:TemplateSpan[][]=[];
  for(const item of items.map(item=>({...item,start:Math.max(0,item.start),end:Math.min(duration,item.end)})).filter(item=>Number.isFinite(item.start)&&Number.isFinite(item.end)&&item.end>item.start).sort((a,b)=>a.start-b.start)){
   let row=packed.find(row=>row.at(-1)!.end<=item.start);if(!row){row=[];packed.push(row);}row.push(item);
  }
  packed.forEach((items,i)=>rows.push({id:`template_${key}_${i}`,name:name+(i?' '+(i+1):''),items,kind,readonly:true}));
 };
 const span=(key:string,name:unknown,start:number,end=duration):TemplateSpan=>({id:key,name:text(name),start,end,parameter:key});
 const sequence=(key:string,name:string,entries:{name:string;duration:number}[])=>{let time=0;lane(key,name,entries.map((entry,i)=>{const item=span(`${key}_${i}`,entry.name,time,time+entry.duration);time=item.end;return item;}));};
 const global=m.params.filter(v=>p[v.key]!==undefined&&(v.key.startsWith('color_')||['focus_x','focus_y','pip_side','uppercase','scale_bar','layers','hero_color'].includes(v.key))).map(v=>`${v.label.replace(/（%）/g,'')} ${typeof p[v.key]==='boolean'?(p[v.key]?'开':'关'):String(p[v.key])}${['focus_x','focus_y'].includes(v.key)?'%':''}`);
 if(global.length)lane('global','全局参数',[span('global','全片：'+global.join('、'),0)]);
 if(m.id==='pip-lineart'){
  const scenes=array(p.scenes);lane('scenes','模板场景',scenes.map((s,i)=>({...span(`scene_${i}`,s.title||s.type,number(s.start),number(s.end)),scene:i})));
  if(number(p.intro_sec)>0)lane('intro','模板开场',[span('intro',p.topic||'开场布局',0,number(p.intro_sec))]);
 }else if(m.id==='gemini-lineart'){
  lane('scenes','线稿场景',array(p.scenes).map((scene,index)=>span(`drawing_${index}`,scene.title,number(scene.start),number(scene.end))));
 }else if(m.id==='talking-card'){
  lane('card','内容卡',[span('typing',p.typing_text||'打字内容',0,number(p.highlight_start)),span('highlight',[p.hl_1,p.hl_2].filter(Boolean).join(' · '),number(p.highlight_start))]);
  lane('effects','卡片动效',[span('typing_start','打字入场',number(p.typing_start),number(p.typing_start)+Array.from(String(p.typing_text||'')).length/Math.max(1,number(p.typing_cps))),span('bars_start','数据柱出现',number(p.bars_start),number(p.highlight_start)),span('fall_at','文字下落',number(p.fall_at),number(p.highlight_start))]);
  lane('focus','画面聚焦',ranges(p.focus_ranges,'focus_ranges'));
 }else if(m.id==='talking-chapters'||m.id==='talking-notes'){
  lane('chapters','章节内容',ranges(p.chapters,'chapters',true));
  lane('labels',m.id==='talking-notes'?'要点标注':'重点句',ranges(p[m.id==='talking-notes'?'labels':'key_lines'],m.id==='talking-notes'?'labels':'key_lines',m.id==='talking-notes'));
 }else if(m.id==='multicam-talk'){
  lane('cards','内容卡',ranges(p.cards,'cards',true));
  const explicit=lines(p.cuts).flatMap(line=>{const m=line.match(/^(\d+(?:\.\d+)?)\s+(main|punch|close|wide)$/);return m?[{at:+m[1],cam:m[2]}]:[];}).sort((a,b)=>a.at-b.at);
  const every=Math.max(2,number(p.cut_every)||8),auto=['main','close','main','punch','main','wide'];
  const cuts=explicit.length?[{at:0,cam:explicit[0].at>0?'main':explicit[0].cam},...explicit.filter(c=>c.at>0)]:Array.from({length:Math.ceil(duration/every)},(_,i)=>({at:i*every,cam:auto[i%auto.length]}));
  lane('cuts','机位变化',cuts.map((c,i)=>span(`cut_${i}`,c.cam,c.at,cuts[i+1]?.at??duration)));
 }else if(m.id==='word-captions'){
  const words=ranges(p.words,'words');lane('words',p.subtitles_enabled===false?'逐词字幕（关闭）':'逐词字幕',words,'captions');
  if(String(p.question||'').trim())lane('question','问题卡',[span('question',p.question,0,number(p.question_sec))]);
 }else if(m.id==='flat-science'){
  sequence('scenes','科普场景',array(p.scenes).map(v=>({name:text(v.title||v.type),duration:number(v.dur)||6})));
 }else if(m.id==='dark-launch'){
  sequence('shots','演示场景',['list','prompt','doc','wide','end'].map((key,i)=>({name:['内容列表','提示词 · '+text(p.prompt),'正文 · '+text(p.doc_title),'整体画面','结尾 · '+text(p.closing)][i],duration:Math.max(1,number(p['shot_'+key])||1)})));
 }else if(m.id==='terminal-launch'){
  lane('sections','发布内容',[span('hook',p.hook,0,3.5),span('command',p.command,3.5,21),span('result_title',p.result_title,21,27),span('grid','安装展示',27,35),span('end',p.tagline,35)]);
 }else if(m.id==='kinetic-poster'){
  const beats=lines(p.poster).flatMap(line=>{const t=line.split('|')[0].trim();return t.includes('/')?t.split('/').map(s=>s.trim()).filter(Boolean):t.split(/\s+/);}),step=(number(p.beat_frames)||23)/30;
  lane('beats','文字入场',beats.map((word,i)=>span(`beat_${i}`,word,i*step,(i+1)*step)));
  lane('poster','海报内容',[span('poster',p.poster,0)]);
 }else if(m.id==='motion-showreel'){
  sequence('chapters','动效章节',showreel(p));
 }else if(m.id==='data-steps'){
  const a=points(p),speed=Math.max(1,number(p.speed)||28);
  lane('points','数据变化',a.map((v,i)=>span(`point_${i}`,`${v.x} · ${v.v}`,2+(v.x-a[0].x)/speed,i+1<a.length?2+(a[i+1].x-a[0].x)/speed:duration)));
 }else if(m.id==='whiteboard'){
  lane('content','白板内容',[span('steps','全片绘制配置：'+array(p.steps).map(s=>text(s.text||s.title||s.type)).join(' · '),0)]);
 }else if(m.id==='papercut'){
  lane('content','绘本内容',[span('content',[p.channel,p.episode,p.title,p.hero].filter(Boolean).join(' · '),0)]);
  if(p.tag)lane('tag','结尾标签',[span('tag',p.tag,132/12)]);
 }
 if(m.id!=='word-captions')lane('cues',p.subtitles_enabled===true?'模板字幕':'模板字幕（关闭）',ranges(p.cues,'cues'),'captions');
 return rows;
}
