import {Input,OptionSelect} from './ui';
import { useEffect, useState } from 'react';
import type { TemplateTarget } from '../templateEditing';
import { parseTime, timeText } from '../templateEditing';

export function TimeInput({ label, value, fps, disabled, change }: { label: string; value: number; fps: number; disabled?: boolean; change: (value: number) => void }) {
  const [draft,setDraft]=useState(timeText(value)),[error,setError]=useState('');
  useEffect(()=>{setDraft(timeText(value));setError('');},[value]);
  return <label>{label}<Input value={draft} disabled={disabled} aria-invalid={Boolean(error)} placeholder="00:00.000" inputMode="decimal" onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}} onBlur={()=>{if(draft===timeText(value))return;try{change(Math.round(parseTime(draft)*fps)/fps);setError('');}catch(e){setError(e instanceof Error?e.message:'时间无效');}}}/>{error&&<small role="alert" className="field-error">{error}</small>}</label>;
}
function NumberField({ label,value,change }: { label:string;value:number;change:(v:number)=>void }) {
  const [draft,setDraft]=useState(String(value)),[error,setError]=useState('');useEffect(()=>setDraft(String(value)),[value]);
  return <label>{label}<Input type="number" value={draft} onChange={e=>setDraft(e.target.value)} onBlur={()=>{try{if(!draft.trim()||!Number.isFinite(Number(draft)))throw Error('请输入有效数字');change(Number(draft));setError('');}catch(e){setError((e as Error).message);}}}/>{error&&<small className="field-error" role="alert">{error}</small>}</label>;
}
export default function TemplateItemProperties({ target, fps, locked, change }: { target:TemplateTarget;fps:number;locked:boolean;change:(patch:Record<string,string|number>)=>void }) {
  const [error,setError]=useState('');useEffect(()=>setError(''),[target.id]);
  function apply(patch:Record<string,string|number>){change(patch);setError('');}
  return <fieldset disabled={locked} className="template-item-properties">
    <h3>{target.title}</h3>
    {target.mode ? <div className="item-time-fields">
      {target.mode==='range'||target.mode==='point'?<TimeInput label={target.mode==='point'?'出现时间':'开始时间'} value={target.start} fps={fps} change={start=>apply({start})}/>:<label>开始时间<output>{timeText(target.start)}</output></label>}
      {target.mode!=='point'&&<TimeInput label="结束时间" value={target.end} fps={fps} change={end=>apply({end})}/>}
    </div>:<p className="helper">{timeText(target.start)} — {timeText(target.end)}</p>}
    {target.hint&&<p className="helper">{target.hint}</p>}
    {target.fields.map(field=>field.type==='number'?<NumberField key={field.key} label={field.label} value={Number(field.value)} change={value=>apply({[field.key]:value})}/>:<label key={field.key}>{field.label}{field.type==='select'?<OptionSelect value={field.value} onChange={selectedValue=>{try{apply({[field.key]:selectedValue});}catch(e){setError((e as Error).message);}}}>{field.options?.map(o=><option key={o} value={o}>{field.key==='camera'?({main:'正面机位',punch:'放大机位',close:'特写机位',wide:'全景机位'} as Record<string,string>)[o]||o:o}</option>)}</OptionSelect>:<Input value={field.value} onChange={e=>{try{apply({[field.key]:e.target.value});}catch(e){setError((e as Error).message);}}}/>}</label>)}
    {error&&<p className="field-error" role="alert">{error}</p>}
  </fieldset>;
}

export function PositionControls({ x,y,change }: {x:number;y:number;change:(p:Record<string,number>)=>void}) {
  return <section className="position-controls" aria-label="画面取景位置">{([['focus_x','水平位置',x],['focus_y','垂直位置',y]] as const).map(([key,label,value])=><label key={key}>{label}<div className="range-number"><Input aria-label={label+'滑杆'} type="range" min="0" max="100" step="1" value={value} onChange={e=>change({[key]:Number(e.target.value)})}/><Input aria-label={label+'百分比'} type="number" min="0" max="100" step="1" value={value} onChange={e=>{if(e.target.value!==''&&Number.isFinite(e.target.valueAsNumber))change({[key]:Math.max(0,Math.min(100,e.target.valueAsNumber))});}}/><span>%</span></div></label>)}</section>;
}
