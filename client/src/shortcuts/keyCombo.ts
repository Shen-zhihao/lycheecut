// Adapted from OpenReel Video (MIT), commit 367d7e90b61b5181f9861b852bb8b9d7a7d2954a.
// Copyright (c) 2024-2026 Augustus Otu and Contributors. See LICENSE.OpenReel.txt.
export interface KeyEvent { key:string; code?:string;metaKey:boolean;ctrlKey:boolean;shiftKey:boolean;altKey:boolean }
function normalizeKey(key:string) {
  if(key===' '||key==='spacebar')return 'space';
  if(key==='esc')return 'escape';
  return key.toLowerCase();
}
function shiftedSymbol(key:string) {return key.length===1&&/[~!@#$%^&*()_+{}|:"<>?]/.test(key);}
const punctuation:Record<string,string>={BracketLeft:'[',BracketRight:']',Backslash:'\\',Equal:'=',Minus:'-',Semicolon:';',Quote:"'",Comma:',',Period:'.',Slash:'/',Backquote:'`'};
export function captureKeyCombo(event:KeyEvent):string {
  const parts:string[]=[];
  if(event.metaKey||event.ctrlKey)parts.push('cmd');
  const key=event.altKey&&event.code&&punctuation[event.code]?punctuation[event.code]:event.key;
  if(event.shiftKey&&!shiftedSymbol(key))parts.push('shift');
  if(event.altKey)parts.push('alt');
  parts.push(normalizeKey(key));return parts.join('+');
}
export function comboIdentity(value:string) {
  const parts=value.toLowerCase().split('+'),key=normalizeKey(value.endsWith('+')?'+':parts.at(-1)||'');
  return `${parts.some(p=>['cmd','meta','ctrl'].includes(p))}:${parts.includes('shift')&&!shiftedSymbol(key)}:${parts.includes('alt')||parts.includes('option')}:${key==='backspace'?'delete':key}`;
}
export function matchesKey(value:string,event:KeyEvent) {return Boolean(value)&&comboIdentity(value)===comboIdentity(captureKeyCombo(event));}
export function formatCombo(value:string,mac=typeof navigator!=='undefined'&&/Mac|iPhone|iPad/i.test(navigator.platform)) {
  const names:Record<string,string>={cmd:mac?'⌘':'Ctrl',ctrl:mac?'⌘':'Ctrl',meta:mac?'⌘':'Ctrl',shift:'Shift',alt:mac?'Option':'Alt',space:'Space',arrowleft:'←',arrowright:'→',arrowup:'↑',arrowdown:'↓',delete:'Delete',backspace:'Backspace'};
  return value.split('+').map(v=>names[v]||v.toUpperCase()).join('+');
}
