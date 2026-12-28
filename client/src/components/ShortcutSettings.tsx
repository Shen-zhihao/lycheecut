import {Button} from './ui';
import { useState } from 'react';
import { commands, defaults, recordedCombo, saveBindings, useBindings, validateBindings } from '../shortcuts/bindings';
import type { Command } from '../shortcuts/bindings';
import { formatCombo } from '../shortcuts/keyCombo';
import '../styles/shortcuts.css';
export default function ShortcutSettings(){
 const bindings=useBindings(),[recording,setRecording]=useState<Command|null>(null),[error,setError]=useState('');
 return <section className="card settings-card shortcut-settings" data-app-shortcuts="off"><div className="section-heading"><h2>快捷键</h2><Button className="button small secondary" onClick={()=>{try{saveBindings(defaults());setRecording(null);setError('');}catch{setError('快捷键未能保存，请检查本机存储。');}}}>恢复默认</Button></div>
  <p className="helper">点击按键后输入新组合，自动保存到本机；Esc 取消录入。应用通用快捷键在应用内跨页面可用，须包含 Ctrl/⌘ 或 Alt/Option；编辑输入、已有弹窗或录入快捷键时不触发。剪辑快捷键默认采用剪映常用操作习惯。</p>
  {(['app','editor','controller']as const).map(scope=><div key={scope}><h3>{scope==='app'?'应用通用':scope==='editor'?'剪辑工作区':'四向控制器选中时'}</h3><div className="shortcut-list">{commands.filter(c=>c.scope===scope).map(command=><div className="shortcut-row" key={command.id}><span>{command.label}</span><Button className={recording===command.id?'shortcut-key recording':'shortcut-key'} aria-label={`修改${command.label}快捷键`} onClick={()=>{setRecording(command.id);setError('');}} onBlur={()=>setRecording(null)} onKeyDown={e=>{
   if(recording!==command.id)return;e.preventDefault();e.stopPropagation();if(e.key==='Escape'){setRecording(null);return;}if(e.nativeEvent.isComposing)return;
   try{const combo=recordedCombo(e);if(!combo)return;const next={...bindings,[command.id]:combo};validateBindings(next);saveBindings(next);setRecording(null);setError('');}catch(error){setError((error as Error).message);}
  }}>{recording===command.id?'请按下快捷键…':formatCombo(bindings[command.id])}</Button></div>)}</div></div>)}
  {error&&<p className="notice err" role="alert">{error}</p>}
 </section>;
}
