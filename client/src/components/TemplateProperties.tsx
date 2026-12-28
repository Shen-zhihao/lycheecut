import { Toolbar } from './ui';
import { Input, OptionSelect, Textarea, Button } from './ui';
import { useRef, useState } from 'react';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { TemplateParam } from '../templates';
import SceneForm, { sceneTypes } from './SceneForm';
import type { Scene } from './SceneForm';
import StructuredValue from './StructuredValue';
import { newScene } from '../sceneDraft';
import { BusyButton } from './Loading';
import { useConfirm } from './Confirm';
import { templateDuration } from '../templateTimeline';
import { templateTargets, editTarget, timeText } from '../templateEditing';
import { inspectTemplateTimes } from '../../../packages/renderer/runtime/time-values.js';
import { GEMINI_LINEART_ID } from '../../../packages/templates/gemini-lineart/assets/scene-data.js';
import TemplateItemProperties, { PositionControls, TimeInput } from './TemplateItemProperties';

export function readParams(text: string): Record<string, unknown> {
  try { const value = JSON.parse(text); return value && !Array.isArray(value) && typeof value === 'object' ? value : {}; } catch { return {}; }
}
export function readScenes(params: Record<string, unknown>): Scene[] {
  try { const value = typeof params.scenes === 'string' ? JSON.parse(params.scenes) : params.scenes; return Array.isArray(value) ? value.filter(s => s && typeof s.type === 'string' && Number.isFinite(s.start) && Number.isFinite(s.end)) : []; } catch { return []; }
}
export default function TemplateProperties({ app, selected, select, locked, targetId, onTarget, previewDuration = 0 }: { app: EditorController; selected: number | null; select: (index: number | null) => void; locked: boolean; targetId?: string; onTarget?: (id: string | null) => void; previewDuration?: number }) {
  const confirm = useConfirm(), file = useRef<HTMLInputElement>(null), [addType, setAddType] = useState('single');
  let view = readParams(app.paramsText); try { view = app.viewParams(); } catch { }
  const timing = inspectTemplateTimes(app.template.manifest, view);
  const params = timing.params, scenes = readScenes(params), scene = selected === null ? undefined : scenes[selected];
  const duration = templateDuration(app.template.manifest, params, app.timeMap.duration || previewDuration);
  const targets = templateTargets(app.template.manifest, params, duration).filter(t => !app.editing.captions.length || !['cues', 'words'].includes(t.parameter));
  const target = targets.find(t => t.id === (targetId || selected !== null && `scene_${selected}`));
  const represented = new Set(targets.flatMap(t => [t.parameter, ...t.formParams || []]));
  let invalid = false; try { const value = JSON.parse(app.paramsText); invalid = !value || typeof value !== 'object' || Array.isArray(value); } catch { invalid = true; }
  const change = (patch: Record<string, unknown>) => app.setViewParams({ ...params, ...patch });
  function parameter(p: TemplateParam) {
    if (['subtitles_enabled', 'materials'].includes(p.key) || app.editing.captions.length > 0 && ['cues', 'words'].includes(p.key)) return null;
    if (app.template.id === GEMINI_LINEART_ID && p.key === 'scenes') return null;
    const value = params[p.key] ?? p.default;
    if (p.key === 'focus_y' && app.template.manifest.params.some(p => p.key === 'focus_x')) return null;
    if (p.key === 'focus_x') return <PositionControls key={p.key} x={Number(value ?? 50)} y={Number(params.focus_y ?? 30)} change={change} />;
    if (p.type === 'time') return <TimeInput key={p.key} label={p.label} value={Number(value || 0)} fps={app.template.manifest.canvas.fps} change={value => change({ [p.key]: value })} />;
    if (p.editor_schema) {
      let parsed = value; try { if (typeof value === 'string') parsed = JSON.parse(value); } catch { return <p key={p.key} className="notice err">{p.label} JSON 无效，请在下方修正。</p>; }
      return <StructuredValue key={p.key} schema={p.editor_schema} label={p.label} value={parsed} onChange={v => change({ [p.key]: p.type === 'textarea' ? JSON.stringify(v) : v })} />;
    }
    return <label key={p.key}>{p.label}{p.type === 'boolean' ? <Input type="checkbox" checked={value === true} onChange={e => change({ [p.key]: e.target.checked })} /> : p.type === 'select' ? <OptionSelect value={String(value ?? '')} onChange={selectedValue => change({ [p.key]: selectedValue })}>{p.options?.map(o => <option key={typeof o === 'string' ? o : o.value} value={typeof o === 'string' ? o : o.value}>{typeof o === 'string' ? o : o.label}</option>)}</OptionSelect> : ['textarea', 'cues', 'ranges'].includes(p.type) ? <Textarea rows={4} value={String(value ?? '')} onChange={e => change({ [p.key]: e.target.value })} /> : <Input type={['number', 'time'].includes(p.type) ? 'number' : p.type === 'color' ? 'color' : 'text'} min={p.min} max={p.max} maxLength={p.max_length} step="any" value={String(value ?? '')} onChange={e => change({ [p.key]: ['number', 'time'].includes(p.type) ? Number(e.target.value) : e.target.value })} />}{p.hint && <small className="helper">{p.hint}</small>}</label>;
  }
  function groups(definitions: TemplateParam[]) {
    const grouped = Object.entries(definitions.filter(p => !['subtitles_enabled', 'materials'].includes(p.key)).reduce<Record<string, TemplateParam[]>>((all, p) => { (all[p.group || '基础设置'] ??= []).push(p); return all; }, {}));
    return grouped.map(([name, fields]) => <details className="property-group" key={name} open><summary>{name}</summary><div>{fields.map(parameter)}</div></details>);
  }
  if (target) return <>
    <Button className="button small secondary" disabled={locked} onClick={() => { select(null); onTarget?.(null); }}>← 全局与内容列表</Button>
    <TemplateItemProperties key={target.id} target={target} fps={app.template.manifest.canvas.fps} locked={locked || invalid} change={patch => app.setViewParams(editTarget(app.template.manifest, params, target.id, patch, duration))} />
    {target.scene !== undefined && scene && <fieldset disabled={locked}><SceneForm hideTiming scene={scene} onChange={value => change({ scenes: scenes.map((s, i) => i === target.scene ? value : s) })} onDelete={() => void app.run(async () => { if (await confirm('删除当前场景？')) { change({ scenes: scenes.filter((_, i) => i !== target.scene) }); select(null); onTarget?.(null); } })} /></fieldset>}
    {app.template.id === 'flat-science' && target.parameter === 'scenes' && (() => {
      const definition = app.template.manifest.params.find(p => p.key === 'scenes'), schema = definition?.editor_schema?.items;
      let values: unknown[] = []; try { values = typeof params.scenes === 'string' ? JSON.parse(params.scenes) : params.scenes as unknown[]; } catch { }
      const index = Number(target.id.slice('scenes_'.length)); if (!schema || !Array.isArray(values) || !values[index]) return null;
      const properties = { ...schema.properties }; delete properties.dur; delete properties.title;
      return <fieldset disabled={locked}><StructuredValue schema={{ ...schema, properties }} label="场景内容" value={values[index]} onChange={value => { const next = values.map((s, i) => i === index ? value : s); change({ scenes: typeof params.scenes === 'string' ? JSON.stringify(next) : next }); }} /></fieldset>;
    })()}
    {!!target.formParams?.length && <fieldset disabled={locked}>{groups(app.template.manifest.params.filter(p => target.formParams!.includes(p.key)))}</fieldset>}
  </>;
  return <>
    {invalid && <p className="notice err">参数 JSON 尚未完整，预览保留上次有效画面。请在下方 JSON 编辑区修正。</p>}
    {timing.errors.length > 0 && <p className="notice err" role="alert">{timing.errors.join('；')}。请修正对应内容，预览保留上次有效画面。</p>}
    <fieldset disabled={locked || invalid}>
      <h2>参数设置</h2>
      {onTarget && targets.length > 0 && <section className="template-content-list">{[...new Set(targets.map(t => t.parameter))].map(key => <details key={key}><summary>{app.template.manifest.params.find(p => p.key === key)?.label.split('（')[0] || '模板内容'} · {targets.filter(t => t.parameter === key).length}</summary>{targets.filter(t => t.parameter === key).map(t => <Button className="template-content-item" key={t.id} onClick={() => { select(t.scene ?? null); onTarget(t.id); }}><span>{t.title}</span><small>{timeText(t.start)}{t.mode !== 'point' && ' — ' + timeText(t.end)}</small></Button>)}</details>)}</section>}
      {app.template.id === 'pip-lineart' ? <>
        {scene && <Button className="button small secondary" onClick={() => select(null)}>← 返回场景列表</Button>}
        {!scene && <div className="scene-cards">{!onTarget && scenes.map((s, i) => <Button className="scene-card" key={i} onClick={() => select(i)}><strong>{i + 1}. {String(s.title || sceneTypes[s.type] || s.type)}</strong><small>{sceneTypes[s.type] || s.type} · {s.start}–{s.end} 秒</small></Button>)}
          <div className="property-add"><OptionSelect aria-label="新增场景类型" value={addType} onChange={selectedValue => setAddType(selectedValue)}>{Object.entries(sceneTypes).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</OptionSelect><BusyButton className="button small secondary" onClick={() => app.run(async () => { app.parsedParams(); const next = newScene(addType, scenes, Number(params.intro_sec || 0), app.timeMap.duration); change({ scenes: [...scenes, next] }); select(scenes.length); })}>添加场景</BusyButton></div>
        </div>}
        {!scenes.length && <p className="helper">没有内容卡也可预览原视频与模板基础布局。AI 方案可自动带入场景。</p>}
        {scene ? <SceneForm key={selected} scene={scene} onChange={value => change({ scenes: scenes.map((s, i) => i === selected ? value : s) })} onDelete={() => void app.run(async () => { if (await confirm('删除当前场景？')) { change({ scenes: scenes.filter((_, i) => i !== selected) }); select(null); } })} /> : <>{groups(app.template.manifest.params.filter(p => p.key !== 'scenes' && (!onTarget || !represented.has(p.key))))}</>}
      </> : <>
        {app.template.id === 'word-captions' && <p className="helper">导入真实逐词时间轴；字幕开关在导出设置中。</p>}
        {app.template.id === 'multicam-talk' && <p className="helper">机位素材须时间对齐，人物抠像须使用已制作的透明视频。</p>}
        {groups(app.template.manifest.params.filter(p => !onTarget || !represented.has(p.key)))}
      </>}
    </fieldset>
    <details className="parameter-json"><summary>参数文件与 JSON</summary><Textarea aria-label="参数 JSON" rows={12} disabled={locked} value={app.paramsText} onChange={e => app.setParamsText(e.target.value)} />
      <Toolbar className="button-row"><Button className="button small secondary" disabled={locked} onClick={() => file.current?.click()}>导入</Button><BusyButton className="button small secondary" disabled={locked} onClick={() => app.run(app.downloadParams)}>保存参数</BusyButton><BusyButton className="button small secondary" disabled={locked} onClick={() => app.run(async () => { app.parsedParams(); app.setNotice('参数格式检查通过，未运行预览或导出。'); })}>检查格式</BusyButton></Toolbar>
      <Input hidden type="file" accept=".json" ref={file} onChange={e => { const target = e.currentTarget; void app.run(async () => { if (app.editorProject.dirty && !await confirm('导入将替换当前模板参数，工程素材和文案会保留。继续？')) { target.value = ''; return; } await app.importParams({ target } as React.ChangeEvent<HTMLInputElement>); select(null); }); }} />
    </details>
  </>;
}
