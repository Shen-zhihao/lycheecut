import {OptionSelect,Textarea,Input,Button} from './ui';
import { templateIcons } from '../templateIcons';
import type { Scene } from '../sceneTypes';
import { sceneTypes } from '../sceneTypes';
export type { Scene } from '../sceneTypes';
export { sceneTypes } from '../sceneTypes';
const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
export default function SceneForm({ scene, onChange, onDelete, hideTiming = false }: {
  scene: Scene;
  onChange: (value: Scene) => void;
  onDelete: () => void;
  hideTiming?: boolean;
}) {
  function update(key: string, value: unknown) { onChange({ ...scene, [key]: value }); }
  function field(key: string, label: string, kind = 'text', options?: Record<string, string>) {
    const value = scene[key]; return <label key={key}>
      {label}
      {options ? <OptionSelect
        value={String(value ?? '')}
        onChange={selectedValue => update(key, selectedValue)}>
        <option value="">使用默认值</option>
        {Object.entries(options).map(([k, v]) => <option
          key={k}
          value={k}>
          {v}
        </option>)}
      </OptionSelect> : kind === 'textarea' ? <Textarea
        rows={3}
        value={String(value ?? '')}
        onChange={e => update(key, e.target.value)} /> : <Input
        type={kind}
        step={kind === 'number' ? 0.1 : undefined}
        value={String(value ?? '')}
        onChange={e => update(key, kind === 'number' ? Number(e.target.value) : e.target.value)} />}
    </label>;
  }
  function pair(key: string, label: string) {
    const item = object(scene[key]); return <fieldset key={key}>
      <legend>
        {label}
      </legend>
      <label>图标
        <OptionSelect
          value={String(item.icon || '')}
          onChange={selectedValue => update(key, { ...item, icon: selectedValue })}>
          <option value="">默认图标</option>
          {Object.entries(templateIcons).map(([k, v]) => <option
            key={k}
            value={k}>
            {v}
          </option>)}
        </OptionSelect>
      </label>
      <label>文字
        <Input
          value={String(item.label || '')}
          onChange={e => update(key, { ...item, label: e.target.value })} />
      </label>
    </fieldset>;
  }
  const items = Array.isArray(scene.items) ? scene.items : [];
  return <section className="inspector-section">
    <div className="section-heading">
      <h2>
        {sceneTypes[scene.type] || '场景'}
        属性</h2>
      <Button
        className="text-button"
        onClick={onDelete}>删除场景</Button>
    </div>
    <div className="form-grid">
      {!hideTiming && field('start', '开始秒数', 'number')}
      {!hideTiming && field('end', '结束秒数', 'number')}
    </div>
    {field('title', '标题')}
    {field('pip', '人物位置', 'text', { br: '右下圆形', bl: '左下圆形', split: '下半屏', full: '全屏' })}


    {scene.type === 'single' && <>
      {field('icon', '图标', 'text', templateIcons)}
      {field('keyword', '关键词')}
      {field('desc', '正文', 'textarea')}
    </>}


    {scene.type === 'compare' && <>
      {pair('left', '左侧')}
      {pair('right', '右侧')}
      {field('vs', '对比文字')}
      {field('desc', '正文', 'textarea')}
    </>}


    {scene.type === 'cause' && <>
      {pair('from', '原因')}
      {pair('to', '结果')}
      {field('arrow_label', '箭头文字')}
      {field('desc', '正文', 'textarea')}
    </>}


    {['steps', 'list'].includes(scene.type) && <fieldset>
      <legend>
        {scene.type === 'steps' ? '步骤' : '列表项'}
      </legend>
      {items.map((item, i) => <div
        className="array-field"
        key={i}>
        {scene.type === 'steps' && <OptionSelect
          aria-label={`第 ${i + 1} 项图标`}
          value={String(object(item).icon || '')}
          onChange={selectedValue => update('items', items.map((v, n) => n === i ? { ...object(v), icon: selectedValue } : v))}>
          <option value="">默认图标</option>
          {Object.entries(templateIcons).map(([k, v]) => <option
            key={k}
            value={k}>
            {v}
          </option>)}
        </OptionSelect>}
        <Input
          aria-label={`第 ${i + 1} 项文字`}
          value={String(scene.type === 'steps' ? object(item).label || '' : item)}
          onChange={e => update('items', items.map((v, n) => n === i ? scene.type === 'steps' ? { ...object(v), label: e.target.value } : e.target.value : v))} />
        <Button
          className="text-button"
          aria-label={`移除第 ${i + 1} 项`}
          onClick={() => update('items', items.filter((_, n) => n !== i))}>移除</Button>
      </div>)}
      <Button
        className="button small secondary"
        onClick={() => update('items', [...items, scene.type === 'steps' ? { label: '', icon: '' } : ''])}>添加一项</Button>
    </fieldset>}


    {scene.type === 'stat' && <>
      {field('value', '数值文字')}
      {field('unit', '单位')}
      {field('prefix', '前缀')}
      {field('label', '说明')}
      {field('chart', '图表', 'text', { bar: '柱状', line: '折线', none: '无图表' })}
      {field('trend', '趋势', 'text', { up: '上升', down: '下降' })}
    </>}


    {scene.type === 'quote' && <>
      {field('text', '金句正文', 'textarea')}
      {field('highlight', '高亮文字')}
      {field('author', '作者')}
    </>}


    {scene.type === 'opinion' && <>
      {field('text', '观点正文', 'textarea')}
      {field('label', '标签')}
    </>}


    {scene.type === 'sketch' && <>
      {field('keyword', '关键词')}
      {field('desc', '正文', 'textarea')}
      <label>线稿路径（每行一条 SVG 路径）
        <Textarea
          spellCheck={false}
          rows={5}
          value={Array.isArray(scene.paths) ? scene.paths.join('\n') : ''}
          onChange={e => update('paths', e.target.value.split('\n'))} />
      </label>
    </>}


    {scene.type === 'chapter' && <>
      {field('index', '章节序号', 'number')}
      {field('subtitle', '副标题')}
      <p className="helper">结束秒数是章节卡的结束，章节内容延续到下一章。</p>
    </>}


    {scene.type === 'headline' && <>
      {field('source', '新闻来源')}
      {field('tag', '标签')}
      {field('date', '日期')}
    </>}


    {['media', 'headline'].includes(scene.type) && <>
      {field('media', '素材槽位', 'text', Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`m${i + 1}`, `m${i + 1}`])))}
      {scene.type === 'media' && <>
        {field('frame', '边框', 'text', { card: '卡片', browser: '浏览器', phone: '手机' })}
        {field('caption', '说明', 'textarea')}
        {field('source', '来源')}
        {field('media_start', '素材起始秒数', 'number')}
      </>}
      <details>
        <summary>素材关注区域（百分比）</summary>
        <div className="form-grid">
          {(['x', 'y', 'w', 'h'] as const).map(key => <label key={key}>
            {({ x: '横坐标', y: '纵坐标', w: '宽度', h: '高度' })[key]}
            <Input
              type="number"
              min={0}
              max={100}
              value={String(object(scene.focus)[key] ?? '')}
              onChange={e => update('focus', { ...object(scene.focus), [key]: Number(e.target.value) })} />
          </label>)}
        </div>
        <Button
          className="text-button"
          onClick={() => { const next = { ...scene }; delete next.focus; onChange(next); }}>清除关注区域</Button>
      </details>
    </>}


    <details>
      <summary>元素出现时间</summary>
      <label>绝对秒数（逗号分隔）
        <Input
          defaultValue={Array.isArray(scene.at) ? scene.at.join(', ') : ''}
          key={JSON.stringify(scene.at)}
          onBlur={e => {
            const text = e.target.value.trim(); const numbers = text.split(/[,，]/).map(Number); if (!text || numbers.every(Number.isFinite))
              update('at', text ? numbers : []);
            else
              e.target.setCustomValidity('请填写逗号分隔的秒数。');
          }}
          onInput={e => e.currentTarget.setCustomValidity('')} />
      </label>
      <p className="helper">留空使用模板动画节奏。仅在有真实时间对齐时填写。</p>
    </details>

  </section>;
}
