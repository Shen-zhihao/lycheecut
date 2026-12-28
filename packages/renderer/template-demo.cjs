// Neutral preview-only parameters. Never merge these into an editable project.
const presets = {
  'gemini-lineart': { topic: '从想法到行动', scenes: [{
    start: 1.0, end: 10, title: '把零散灵感连成清晰路线', note: '先收集要点，再梳理因果与推进节奏',
    layout: 'flow',
    nodes: [
      { id: 'idea', label: '记录想法', value: '捕捉重点', icon: 'document', tone: 'ink', size: 0.95 },
      { id: 'link', label: '梳理关系', value: '分清主次', icon: 'layers', tone: 'ink', size: 1 },
      { id: 'action', label: '落地执行', value: '清晰呈现', icon: 'rocket', tone: 'accent', size: 1.08, emphasis: true },
    ],
    links: [
      { from: 'idea', to: 'link', label: '整理', tone: 'accent', style: 'straight' },
      { from: 'link', to: 'action', label: '推进', tone: 'accent', style: 'straight' },
    ],
  }] },
  'pip-lineart': { topic: '让重点清晰呈现', scenes: [{type:'single',start:2,end:7,title:'内容要点',keyword:'清晰表达',desc:'用画面整理你的观点',icon:'idea'},{type:'steps',start:8,end:14,title:'表达顺序',items:[{icon:'idea',label:'提出观点'},{icon:'check',label:'展开说明'}]}] },
  'talking-card': {title:'你的内容主题',typing_text:'让表达更清晰，让重点被看见',hl_1:'表达',hl_2:'重点'},
  'talking-chapters': {chapters:'2 8 | 内容开场 | idea\n10 18 | 展开说明 | check\n20 28 | 总结重点 | arrow',key_lines:'4 7 清晰表达\n12 16 重点呈现'},
  'talking-notes': {chapters:'2 9 | 01 | 内容主题 | 清晰表达\n10 18 | 02 | 展开说明 | 突出重点',labels:'3 8 | 核心要点\n11 17 | 进一步说明'},
  'word-captions': {words:'0 1.2 让\n1.2 2.4 重点\n2.4 3.8 被看见 *',question:'你的内容主题',question_sec:1.5,subtitles_enabled:true},
  'multicam-talk': {cuts:'0 main\n4 punch\n8 main',cards:'2 5 | center | 内容要点 | 清晰表达\n7 10 | center | 观点说明 | 突出重点'},
  'kinetic-poster': {poster:'清晰\n表达\n让重点\n被看见',hook_glyph:'重点',attribution:'模板风格预览'},
  'whiteboard': {title:'梳理你的思路',steps:JSON.stringify([{text:'提出问题',icon:'idea',note:'找到主题'},{text:'展开说明',icon:'check',note:'突出重点'},{text:'总结观点',icon:'arrow',note:'清晰表达'}])},
  'papercut': {channel:'模板预览',episode:'01',title:'故事从这里开始',tag:'纸艺动画',layers:JSON.stringify([{kind:'sky'},{kind:'moon'},{kind:'hill'}])},
  'flat-science': {scenes:JSON.stringify([{dur:8,bg:'#FFF7E8',zoom:[1,1.12],parts:[{kind:'cloud',x:380,y:260,s:1.5}]}])},
  'data-steps': {points:'0 | 10\n100 | 30\n200 | 60',label:'变化趋势',intro_kicker:'图形演示',intro_sub:'示意数据，仅用于模板预览',unit_long:'示意单位',unit_short:'项',conclusion:'让变化一目了然',footnote:'仅为风格演示，不代表真实数据'},
  'dark-launch': {brand:'模板预览',nav:'内容\n结构\n重点',list_title:'组织你的内容',rows:'内容开场\n展开说明\n总结观点',active_row:1,prompt:'让重点被看见',doc_title:'清晰表达',doc_body:'将内容整理为易读的结构。',closing:'开始你的创作'},
  'terminal-launch': {hook:'从想法\n到表达',product:'模板预览',tagline:'让重点被看见',welcome:'准备你的内容',command:'开始创作',log:'整理内容\n组织结构\n呈现重点',result_title:'你的内容',result_sub:'模板风格演示',grid_done:'创作完成',install:'开始新的表达'},
  'motion-showreel': {chapters:'bounce | 图形节奏 | 8\nkinetic | 文字表达 | 8',kinetic_word:'表达',wordmark:'你的主题',tagline:'让重点被看见',reel_label:'模板风格预览'},
};
function demoParams(manifest) { return {...Object.fromEntries(manifest.params.map(p=>[p.key,p.default])),...(presets[manifest.id]||{}),subtitles_enabled:manifest.id==='word-captions'}; }
module.exports = {demoParams};
