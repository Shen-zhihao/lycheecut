import {useEffect,useState} from 'react';
import {request,safeMessage} from '../api';
import type {CharacterRecord} from '../library';
import type { SavedVoice } from '@/domain/voiceLibrary';
import {Button,FormDialog,Selector,Tabs} from './ui';
type Source='cloned'|'uploaded'|'builtin';
export const sourceNames={cloned:'自定义音色',builtin:'内置音色',uploaded:'上传录音'};
type Tone={name:string;voice_type:string;preview_url?:string};
type Choice={id:string;asset:string;name:string;speaker?:string};
export type ProjectVoiceSelection={source:Source;asset:string;library?:string;speaker?:string};
export function useVoiceName(base:string,token:string,role:CharacterRecord|undefined,asset:string,source?:string){
 const voice=role?.studio.voice,s=source||voice?.source||'uploaded',ref=voice?.references?.[s as Source],match=ref?.asset_id===asset;
 const id=s==='cloned'&&match?voice?.library_voice_id:undefined,speaker=s==='builtin'&&match?ref?.speaker_id:undefined;
 const [remote,setRemote]=useState<{key:string;name:string}>();
 const key=JSON.stringify([base,token,asset,s,id,speaker]);
 useEffect(()=>{let live=true;if(!token||!asset)return;
 const result=id?request<{name:string}>(base,token,'/voice/library/'+encodeURIComponent(id)).then(v=>v.name):s==='cloned'&&!id?request<{items:SavedVoice[]}>(base,token,'/voice/library?lookup=1&asset_id='+encodeURIComponent(asset)).then(v=>v.items.length===1?v.items[0].name:undefined):speaker?request<{items:Tone[]}>(base,token,'/voice/catalog').then(v=>v.items.find(x=>x.voice_type===speaker)?.name):null;
 void result?.then(name=>{if(live&&name)setRemote({key,name});}).catch(()=>{});return()=>{live=false};},[key]);
 if(!asset)return '尚未选择音色';
 const recorded=role?.reference_audios?.find(r=>r.asset_id===asset)?.name;
 const name=remote?.key===key?remote.name:s==='uploaded'?recorded:match?voice?.display_name:undefined;
 return (sourceNames[s as Source]||'参考音色')+' · '+(name||'未命名');
}
export default function ProjectVoiceChoice({base,token,role,asset,source,close,apply}:{base:string;token:string;role:CharacterRecord;asset:string;source?:string;close:()=>void;apply:(v:ProjectVoiceSelection)=>Promise<void>}){
 const [tab,setTab]=useState<Source>((source as Source)||role.studio.voice.source||'cloned'),[items,setItems]=useState<Choice[]>([]),[id,setId]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(''),[rev,reload]=useState(0);
 useEffect(()=>{let live=true;setLoading(true);setId('');setItems([]);setError('');
 (async()=>{let list:Choice[]=[];
 if(tab==='cloned'){let page=1;for(;;){const v=await request<{items:SavedVoice[];pages:number}>(base,token,'/voice/library?lookup=1&page_size=50&page='+page);if(!live)return;list.push(...v.items.filter(x=>x.reference.asset_id&&x.reference.speaker_id).map(x=>({id:x.id,asset:x.reference.asset_id,name:x.name})));if(page>=v.pages||!v.items.length)break;page++;}}
 else if(tab==='builtin'){const v=await request<{items:Tone[]}>(base,token,'/voice/catalog');list=v.items.filter(t=>t.preview_url).map(t=>({id:t.voice_type,asset:'',name:t.name,speaker:t.voice_type}));}
 else {list=(role.reference_audios||[]).map(r=>({id:r.asset_id,asset:r.asset_id,name:r.name||'未命名录音'}));const old=role.studio.voice.references?.uploaded?.asset_id;if(old&&!list.some(r=>r.asset===old))list.push({id:old,asset:old,name:'已保存的参考录音'})}
 if(live){setItems(list);const current=tab===source?list.find(x=>tab==='builtin'?x.speaker===role.studio.voice.speaker_id:x.asset===asset):undefined;setId(current?.id||'');}
 })().catch(e=>{if(live)setError(safeMessage(e))}).finally(()=>{if(live)setLoading(false)});return()=>{live=false};},[base,token,role,tab,rev,source,asset]);
 async function select(){const x=items.find(v=>v.id===id);if(!x||busy)return;setBusy(true);setError('');try{const a=tab==='builtin'?(await request<{asset_id:string}>(base,token,'/voice/project-builtin',{speaker:x.id})).asset_id:x.asset;await apply({source:tab,asset:a,library:tab==='cloned'?x.id:undefined,speaker:x.speaker});close()}catch(e){setError(safeMessage(e))}finally{setBusy(false)}}
 return <FormDialog title="切换本项目音色" size="compact" height="content" onClose={close} closeDisabled={busy} feedback={error} actions={<><Button label="取消" disabled={busy} onClick={close}/><Button label="选用此音色" variant="primary" loading={busy} disabled={loading||!id} onClick={()=>void select()}/></>}>
 <Tabs label="音色来源" panelId="project-voice-options" disabled={busy} value={tab} onChange={setTab} items={(['cloned','builtin','uploaded'] as Source[]).map(value=>({value,label:sourceNames[value]}))}/><div id="project-voice-options" role="tabpanel"><Selector label="音色" searchable value={id} options={items.map(v=>({value:v.id,label:v.name}))} disabled={busy||loading} placeholder={loading?'正在读取…':items.length?'选择音色':'没有可用音色'} onChange={setId}/>{error&&!loading&&<Button label="重新读取" onClick={()=>reload(v=>v+1)}/>}</div>
 </FormDialog>
}
