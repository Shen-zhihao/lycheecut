import {useState} from 'react';
import {Button,Input,Textarea} from '@/components/ui';
import MediaPreview from '@/components/MediaPreview';
import Dialog from '@/components/Dialog';
import {BusyButton} from '@/components/Loading';
import {request,safeMessage} from '@/api';
import type {Job} from '@/api';
import type {LookRecord,TrainingRecord} from '@/library';
import '@/styles/training.css';
export function TrainingResultEditor({ base, token, record, look, ensureProject, close, saved }: {
    base: string;
    token: string;
    record: TrainingRecord;
    look: LookRecord;
    ensureProject?: () => Promise<{
        id: string;
        revision: number;
    } | undefined>;
    close: () => void;
    saved: (j: Job) => void;
}) {
    const [value, setValue] = useState(()=>({...structuredClone(record),frames:record.frames||[],motions:record.motions||[],voices:record.voices||[],uncertainties:record.uncertainties||[],scene_frames:record.scene_frames||[]})), [busy, setBusy] = useState(false), [error, setError] = useState('');
    async function save() { if (busy)
        return; setBusy(true); setError(''); try {
        const project = await ensureProject?.();
        const plan = { scene_frames:value.scene_frames.map(({seconds,name,prompt})=>({seconds,name,prompt})), summary: value.summary, character_observations: value.character_observations, look_observations: value.look_observations, primary_seconds: value.primary_seconds, frames: value.frames.map(({ seconds, text, emotion, shot, prompt }) => ({ seconds, text, emotion, shot: shot || '', prompt: prompt || '' })), motions: value.motions.map(({ start, end, description, emotion, shot }) => ({ start, end, description, emotion, shot })), voices: value.voices.map(({ start, end, name }) => ({ start, end, name })), uncertainties: value.uncertainties };
        saved(await request<Job>(base, token, `/library/looks/${look.id}/training-corrections`, { version: look.version, record_id: record.id, plan, project_id: project?.id, revision: project?.revision }, 'POST', crypto.randomUUID()));
    }
    catch (e) {
        setError(safeMessage(e));
    }
    finally {
        setBusy(false);
    } }
    return <Dialog wide title="训练参考资料" closeDisabled={busy} onClose={close} actions={<BusyButton className="button primary" busy={busy} disabled={!record.source_asset_id} onClick={() => void save()}>保存并重新截取</BusyButton>}><div className="form-section">{error && <p role="alert" className="notice err">{error}</p>}<details><summary>分析说明</summary><p>{record.summary}</p></details>{record.source_asset_id&&<div className="training-source-preview"><MediaPreview base={base} token={token} asset={{id:record.source_asset_id,kind:'video',name:'参考原片'}} controls/></div>}{(record.uncertainties||[]).length > 0 && <details><summary>待核对内容</summary>{(record.uncertainties||[]).map((s, i) => <p key={i}>{s}</p>)}</details>}<fieldset className="editor-fields" disabled={busy || !record.source_asset_id}><label>主参考画面时间（秒）<Input type="number" min={0} max={record.source_duration} step={0.1} value={value.primary_seconds} onChange={e => setValue(v => ({ ...v, primary_seconds: Number(e.target.value) }))}/></label><h3>表情参考</h3><div className="training-frame-grid">{value.frames.map((f, i) => <article className="training-reference" key={f.asset_id}><MediaPreview base={base} token={token} asset={{ id: f.asset_id, kind: 'image', name: '表情参考' }}/><label>时间（秒）<Input type="number" step={0.1} value={f.seconds} onChange={e => setValue(v => ({ ...v, frames: v.frames.map((f, n) => n === i ? { ...f, seconds: Number(e.target.value) } : f) }))}/></label><label>表情<Input value={f.emotion} onChange={e => setValue(v => ({ ...v, frames: v.frames.map((f, n) => n === i ? { ...f, emotion: e.target.value } : f) }))}/></label><Button label="移除" onClick={() => setValue(v => ({ ...v, frames: v.frames.filter((_, n) => n !== i) }))}/></article>)}</div><h3>动作参考</h3>{value.motions.map((m, i) => <article className="training-motion-row" key={m.asset_id}><div className="training-source-preview"><MediaPreview base={base} token={token} controls lazy asset={{ id: m.asset_id, kind: 'video', name: `动作 ${i + 1}` }}/></div><div className="form-section"><div className="form-grid"><label>开始（秒）<Input type="number" step={0.1} value={m.start} onChange={e => setValue(v => ({ ...v, motions: v.motions.map((m, n) => n === i ? { ...m, start: Number(e.target.value) } : m) }))}/></label><label>结束（秒）<Input type="number" step={0.1} value={m.end} onChange={e => setValue(v => ({ ...v, motions: v.motions.map((m, n) => n === i ? { ...m, end: Number(e.target.value) } : m) }))}/></label></div><label>动作说明<Input value={m.description} onChange={e => setValue(v => ({ ...v, motions: v.motions.map((m, n) => n === i ? { ...m, description: e.target.value } : m) }))}/></label><Button label="移除" onClick={() => setValue(v => ({ ...v, motions: v.motions.filter((_, n) => n !== i) }))}/></div></article>)}<h3>参考录音</h3>{value.voices.map((a, i) => <div className="form-grid" key={a.asset_id}><MediaPreview base={base} token={token} asset={{ id: a.asset_id, kind: 'audio', name: a.name, duration: a.duration }}/><label>开始（秒）<Input type="number" step={0.1} value={a.start} onChange={e => setValue(v => ({ ...v, voices: v.voices.map((a, n) => n === i ? { ...a, start: Number(e.target.value) } : a) }))}/></label><label>结束（秒）<Input type="number" step={0.1} value={a.end} onChange={e => setValue(v => ({ ...v, voices: v.voices.map((a, n) => n === i ? { ...a, end: Number(e.target.value) } : a) }))}/></label></div>)}<h3>场景截图</h3><div className="training-frame-grid">{value.scene_frames.map((frame,index)=><article className="training-reference" key={frame.asset_id}><MediaPreview base={base} token={token} asset={{id:frame.asset_id,kind:'image',name:frame.name}}/><label>时间（秒）<Input type="number" min={0} max={record.source_duration} step={0.1} value={frame.seconds} onChange={e=>setValue(v=>({...v,scene_frames:v.scene_frames.map((f,i)=>i===index?{...f,seconds:Number(e.target.value)}:f)}))}/></label><label>名称<Input maxLength={100} value={frame.name} onChange={e=>setValue(v=>({...v,scene_frames:v.scene_frames.map((f,i)=>i===index?{...f,name:e.target.value}:f)}))}/></label><label>场景描述<Textarea rows={3} maxLength={4000} value={frame.prompt} onChange={e=>setValue(v=>({...v,scene_frames:v.scene_frames.map((f,i)=>i===index?{...f,prompt:e.target.value}:f)}))}/></label></article>)}</div></fieldset></div></Dialog>;
}
