import type { TemplateManifest } from './templates';
import { templateLanes, templateDuration } from './templateTimeline.ts';
import { inspectTemplateTimes, normalizeTemplateTimes, timeSeconds } from '../../packages/renderer/runtime/time-values.js';

export type Parameters = Record<string, unknown>;
export interface ItemField { key: string; label: string; value: string | number; type?: 'text' | 'number' | 'select'; options?: string[] }
export interface TemplateTarget {
  id: string; title: string; parameter: string; fields: ItemField[]; formParams?: string[];
  start: number; end: number; mode?: 'range' | 'point' | 'duration' | 'beats' | 'frames';
  min?: number; max?: number; hint?: string; scene?: number;
  update: (patch: Record<string, string | number>) => Parameters;
}
const rows = (v: unknown) => String(v ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
const objects = (v: unknown): Record<string, unknown>[] => { try { const a = typeof v === 'string' ? JSON.parse(v) : v; return Array.isArray(a) ? a : []; } catch { return []; } };
const n = (v: unknown, fallback = 0) => Number.isFinite(Number(v)) ? Number(v) : fallback;
const fmt = (v: number) => String(Math.round(v * 1e6) / 1e6);
export function timeText(value: number) {
  const ms = Math.max(0, Math.round(value * 1000));
  return `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}
export function parseTime(value: string) {
  return timeSeconds(value);
}
export function templateTargets(m: TemplateManifest, p: Parameters, total: number): TemplateTarget[] {
  p = inspectTemplateTimes(m,p).params;
  const targets: TemplateTarget[] = [], fps = m.canvas.fps;
  const set = (key: string, value: unknown) => ({ ...p, [key]: value });
  const replaceLine = (key: string, i: number, value: string) => { const a = rows(p[key]); a[i] = value; return set(key, a.join('\n')); };
  const storeObjects = (key: string, a: unknown[]) => set(key, typeof p[key] === 'string' ? JSON.stringify(a) : a);
  const spans = templateLanes(m, p, total).flatMap(l => l.items);
  function fixed(id: string, keys: string[], hint = '时序由模板固定') {
    const span = spans.find(s => s.id === id); if (!span) return;
    targets.push({ ...span, title: span.name || m.params.find(p=>keys.includes(p.key))?.label.split('（')[0] || '模板内容', parameter: keys[0]||id, formParams: keys, fields: [], hint, update: () => p });
  }
  function ranged(key: string, labels: string[], pipe: boolean, prefix = key, mode: 'range' | 'point' = 'range') {
    rows(p[key]).forEach((line, i) => {
      const cells = line.split('|').map(s => s.trim());
      const match = (pipe ? cells[0] : line).match(mode === 'point' ? /^(\d+(?:\.\d+)?)\s+(.+)$/ : /^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?:\s+([\s\S]*))?$/);
      if (!match) return;
      const start = +match[1], end = mode === 'point' ? total : +match[2];
      const texts = pipe ? cells.slice(1) : (mode === 'point' ? [match[2]] : [match[3] || '']);
      // Bilingual subtitle text stays separate without changing its wire format.
      if (!pipe && key === 'cues' && texts[0].includes('|')) texts.splice(0, 1, ...texts[0].split('|').map(s => s.trim()));
      const emphasis=key==='words'&&/\s+\*$/.test(texts[0]);
      if(emphasis)texts[0]=texts[0].replace(/\s+\*$/,'');
      targets.push({ id: `${prefix}_${i}`, title: texts.filter(Boolean).join(' · ') || m.params.find(f => f.key === key)?.label || key, parameter: key, start, end, mode,
        fields: [...labels.map((label, j) => ({ key: `text${j}`, label, value: texts[j] || '' })),...(key==='words'?[{key:'emphasis',label:'强调',value:emphasis?'强调':'普通',type:'select' as const,options:['普通','强调']}]:[])],
        update: patch => {
          const parts = [...texts]; labels.forEach((_, j) => { if (`text${j}` in patch) parts[j] = String(patch[`text${j}`]); });
          if(parts.some(text=>/[\r\n|]/.test(text)))throw Error('此字段不能包含换行或分隔符 |');
          if(key==='words'&&(patch.emphasis??(emphasis?'强调':'普通'))==='强调')parts[0]+=' *';
          const head = fmt(n(patch.start, start)) + (mode === 'range' ? ' ' + fmt(n(patch.end, end)) : '');
          return replaceLine(key, i, head + (pipe ? ' | ' + parts.join(' | ') : (parts.some(Boolean) ? ' ' + parts.join(key === 'cues' ? ' | ' : ' ') : '')));
        } });
    });
  }
  function point(key: string, label?: string) {
    const span = spans.find(s => s.id === key); if (!span) return;
    targets.push({ id: key, title: label || m.params.find(f => f.key === key)?.label || key, parameter: key, fields: [], start: n(p[key]), end: n(p[key]), mode: 'point', update: patch => set(key, n(patch.start, n(p[key]))) });
  }
  if (m.id === 'pip-lineart') {
    const a = objects(p.scenes);
    a.forEach((s, i) => targets.push({ id: `scene_${i}`, title: String(s.title || s.type), parameter: 'scenes', fields: [], start: n(s.start), end: n(s.end), mode: 'range', scene: i,
      min: i ? n(a[i - 1].end) : 0, max: i + 1 < a.length ? n(a[i + 1].start) : total,
      update: patch => storeObjects('scenes', a.map((item, j) => j === i ? { ...item, start: n(patch.start, n(s.start)), end: n(patch.end, n(s.end)) } : item)) }));
    if (n(p.intro_sec) > 0) targets.push({ id: 'intro', title: '开场', parameter: 'intro_sec', formParams: ['topic'], fields: [], start: 0, end: n(p.intro_sec), mode: 'duration', update: patch => set('intro_sec', n(patch.end, n(p.intro_sec))) });
  } else if (m.id === 'talking-notes') {
    ranged('chapters', ['序号', '小标题', '大标题'], true); ranged('labels', ['主文字', '副文字'], true);
  } else if (m.id === 'talking-chapters') {
    ranged('chapters', ['标题', '涂鸦图标'], true); ranged('key_lines', ['关键句'], false);
  } else if (m.id === 'word-captions') {
    ranged('words', ['文字'], false);
    if (String(p.question || '').trim()) targets.push({ id: 'question', title: '问题卡', parameter: 'question_sec', formParams: ['question'], fields: [], start: 0, end: n(p.question_sec), mode: 'duration', update: patch => set('question_sec', n(patch.end, n(p.question_sec))) });
  } else if (m.id === 'multicam-talk') {
    ranged('cards', ['版式', '小字 / 副标题', '大字'], true);
    const cuts=rows(p.cuts).flatMap((line,i)=>{const a=line.match(/^(\d+(?:\.\d+)?)\s+(main|punch|close|wide)$/);return a?[{i,at:+a[1],cam:a[2]}]:[];}).sort((a,b)=>a.at-b.at);
    if(cuts.length&&cuts[0].at>0)fixed('cut_0',[],'默认正面机位，从 0 秒开始');
    cuts.forEach((cut,index)=>{
      const implicit=cuts[0].at>0,span=spans.find(s=>s.id===`cut_${index+(implicit?1:0)}`);
      if (span) targets.push({ id: span.id, title: '机位切换', parameter: 'cuts', start:cut.at,end:cut.at, mode: 'point',min:index?cuts[index-1].at+1/fps:implicit?1/fps:0,max:index===0&&!implicit?0:index+1<cuts.length?cuts[index+1].at-1/fps:total,fields: [{ key: 'camera', label: '机位', value: cut.cam, type: 'select', options: ['main', 'punch', 'close', 'wide'] }], update: patch => {
        const at = n(patch.start,cut.at);
        const next = rows(p.cuts); next[cut.i] = `${fmt(at)} ${patch.camera ?? cut.cam}`; return set('cuts', next.join('\n'));
      } }); });
    // Automatic switching stays derived until users explicitly edit its source configuration.
    if (!rows(p.cuts).length) spans.filter(s => s.id.startsWith('cut_')).forEach(s => fixed(s.id, ['cut_every'], '自动切换：在属性中调整切换间隔'));
  } else if (m.id === 'talking-card') {
    ranged('focus_ranges', [], false);
    ['typing_start', 'bars_start', 'fall_at', 'highlight_start'].forEach(key => { if (!spans.some(s=>s.id===key)&&key==='highlight_start') {
      targets.push({id:'highlight',title:'结尾大字',parameter:key,formParams:['hl_1','hl_2'],fields:[],start:n(p[key]),end:n(p[key]),mode:'point',update:patch=>set(key,n(patch.start,n(p[key])))});
    } else point(key); });
    fixed('typing', ['typing_text', 'typing_cps'], '逐字动画长度随文案和打字速度变化');
  } else if (m.id === 'flat-science') {
    const a = objects(p.scenes); let start = 0;
    a.forEach((s,i)=>{const end=start+(n(s.dur)||6),at=start;start=end;targets.push({id:`scenes_${i}`,title:String(s.title||s.type||`场景 ${i+1}`),parameter:'scenes',start:at,end,mode:'duration',fields:[{key:'title',label:'标题',value:String(s.title||'')}],hint:'修改时长后，后续场景顺延',update:patch=>storeObjects('scenes',a.map((v,j)=>j===i?{...v,...('title'in patch?{title:patch.title}:{}),dur:n(patch.end,end)-at}:v))});});
  } else if (m.id === 'dark-launch') {
    let start=0;['list','prompt','doc','wide','end'].forEach((key,i)=>{const param=`shot_${key}`,end=start+Math.max(1,n(p[param])||1),at=start;start=end;targets.push({id:`shots_${i}`,title:['列表镜头','打字镜头','文档镜头','全景镜头','收尾镜头'][i],parameter:param,formParams:key==='prompt'?['prompt']:key==='doc'?['doc_title']:[],fields:[],start:at,end,mode:'duration',hint:'修改时长后，后续镜头顺延',update:patch=>set(param,n(patch.end,end)-at)});});
  } else if (m.id === 'motion-showreel') {
    let start=0;rows(p.chapters).forEach((line,i)=>{const a=line.split('|').map(s=>s.trim());if(!['bounce','kinetic','morph','grid','path','tunnel','shards'].includes(a[0]))return;const beats=Number(a[2])||4,end=start+beats*60/(Number(p.bpm)||128),at=start;start=end;targets.push({id:`chapters_${i}`,title:a[1]||a[0],parameter:'chapters',start:at,end,mode:'beats',fields:[{key:'text',label:'章节名称',value:a[1]||''},{key:'beats',label:'拍数',value:beats,type:'number'}],hint:'按整拍调整时长，后续章节顺延',update:patch=>{const count='end'in patch?Math.max(1,Math.round((n(patch.end)-at)*(Number(p.bpm)||128)/60)):n(patch.beats,beats);if(!Number.isInteger(count)||count<1||count>128)throw Error('拍数须为 1～128 的整数');return replaceLine('chapters',i,[a[0],patch.text??a[1],count].join(' | '));}});});
  } else if (m.id === 'kinetic-poster') {
    let index=0;rows(p.poster).forEach((line,lineIndex)=>{const a=line.split('|'),text=a[0].trim(),delimiter=text.includes('/')?' / ':' ',words=text.includes('/')?text.split('/').map(s=>s.trim()).filter(Boolean):text.split(/\s+/);words.forEach((word,wordIndex)=>{const i=index++,frames=Number(p.beat_frames)||23;targets.push({id:`beat_${i}`,title:word,parameter:'poster',start:i*frames/fps,end:(i+1)*frames/fps,mode:'frames',fields:[{key:'word',label:'文字',value:word},{key:'frames',label:'每词帧数（全局）',value:frames,type:'number'}],hint:'每词时长是全局节奏，修改后所有词同步调整',update:patch=>{const nextWords=[...words];nextWords[wordIndex]=String(patch.word??word);const next=rows(p.poster);next[lineIndex]=[nextWords.join(delimiter),...a.slice(1).map(s=>s.trim())].join(' | ');const count='end'in patch?Math.max(1,Math.round((n(patch.end)-i*frames/fps)*fps)):n(patch.frames,frames);if(!Number.isInteger(count)||count<1||count>300)throw Error('每词帧数须为 1～300');return {...p,poster:next.join('\n'),beat_frames:count};}});});});fixed('poster',['poster']);
  } else if (m.id === 'data-steps') {
    const a=Array.isArray(p.points)?p.points:rows(p.points).map(s=>s.split('|').map(Number));
    const sorted=a.map((v,i)=>({v,i,x:Array.isArray(v)?+v[0]:n((v as Parameters).x),y:Array.isArray(v)?+v[1]:n((v as Parameters).v)})).sort((a,b)=>a.x-b.x);
    sorted.forEach((point,i)=>{const span=spans.find(s=>s.id===`point_${i}`);if(!span)return;targets.push({...span,title:'数据点',parameter:'points',hint:'时间由横轴数据和播放速度计算',fields:[{key:'x',label:'横轴值',value:point.x,type:'number'},{key:'v',label:'数值',value:point.y,type:'number'}],update:patch=>{const x=n(patch.x,point.x),v=n(patch.v,point.y);if(sorted.some(t=>t.i!==point.i&&t.x===x))throw Error('横轴值不能重复');const next=[...a];next[point.i]=Array.isArray(point.v)?[x,v]:{...(point.v as Parameters),x,v};return set('points',typeof p.points==='string'?next.map(v=>Array.isArray(v)?v.join(' | '):`${(v as Parameters).x} | ${(v as Parameters).v}`).join('\n'):next);}});});
  } else if (m.id === 'terminal-launch') {
    fixed('hook',['hook']);fixed('command',['command']);fixed('result_title',['result_title']);fixed('end',['tagline']);fixed('grid',m.params.filter(f=>!['hook','command','result_title','tagline'].includes(f.key)&&f.type!=='color').map(f=>f.key));
  } else if (m.id === 'papercut') { fixed('content',['channel','episode','title','hero']);fixed('tag',['tag']);
  } else if (m.id === 'whiteboard') fixed('steps',['steps'],'绘制时间由笔迹计算');
  if(m.id!=='word-captions')ranged('cues',['中文','English'],false);
  return targets;
}

export function editTarget(m: TemplateManifest, p: Parameters, id: string, patch: Record<string, string | number>, total: number): Parameters {
  p=normalizeTemplateTimes(m,p);
  const target=templateTargets(m,p,total).find(t=>t.id===id);if(!target)throw Error('条目已变化，请重新选择');
  if('start'in patch||'end'in patch){
    if(!target.mode)throw Error('该条目的时间由模板计算');
    const start=n(patch.start,target.start),end=target.mode==='point'?start:n(patch.end,target.end),min=target.min??0;
    const max=target.max??(m.duration.mode==='slot'?total:m.duration.max_sec);
    if(!Number.isFinite(Number(patch.start??start))||!Number.isFinite(Number(patch.end??end))||start<min||end>max||end<start||target.mode!=='point'&&end-start<1/m.canvas.fps-1e-6)throw Error('时间超出允许范围或与相邻场景重叠');
    if(target.mode!=='range'&&target.mode!=='point'&&'start'in patch&&start!==target.start)throw Error('顺序场景只能修改时长');
  }
  const result=target.update(patch);
  const durationTarget=['duration','beats','frames'].includes(target.mode||'');
  if(durationTarget&&m.duration.mode==='template'&&templateDuration(m,result,0)>m.duration.max_sec)throw Error('调整后超出模板时长上限');
  return result;
}
