import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { Ref } from 'react';
import type { TemplateSelection } from '../templates';
import { templatePresentation } from '../templates';
import { isDesktop } from '../native';
import { cancelOwnedRender, getMediaOwner, listenOwnedRender, startOwnedRender } from '../mediaTasks';
import { Spinner } from './Loading';

export interface TemplateDemoHandle { stop:()=>Promise<void> }
export default function TemplateDemo({ selection, demoRef }: { selection: TemplateSelection; demoRef?: Ref<TemplateDemoHandle> }) {
  const {name}=templatePresentation(selection.manifest);
  const [url, setUrl] = useState(''), [error, setError] = useState('');
  const chain = useRef(Promise.resolve());
  const shutdown = useRef<()=>Promise<void>>(async()=>{});
  useImperativeHandle(demoRef,()=>({stop:()=>shutdown.current()}),[]);
  useEffect(() => {
    let live = true;
    setUrl(''); setError('');
    const stop = listenOwnedRender('template-demo', event => {
      if (!live) return;
      if (event.type === 'preview' && event.url) { const u = new URL(event.url); u.searchParams.set('embedded','1'); setUrl(u.href); }
      if (event.type === 'error') setError('模板演示暂时无法打开，请重选模板或同步版本后重试。');
    });
    const timer = setTimeout(() => {
      chain.current = chain.current.catch(()=>{}).then(async () => {
        await cancelOwnedRender('template-demo');
        if (!live || !isDesktop) return;
        if (getMediaOwner()) throw Error('请先结束当前媒体任务，再浏览模板演示。');
        await startOwnedRender('template-demo', { preview: true, job: { schema_version:1,renderer_version:'0.1.0',template_id:selection.id,template_hash:selection.hash,preview_demo:true,assets:{},params:{},output:{},options:{profile:'light'} } });
        if (!live) await cancelOwnedRender('template-demo');
      }).catch(e => { if (live) setError(e instanceof Error ? e.message : '演示预览不可用'); });
    },180);
    let stopping:Promise<void>|undefined;
    const finish = () => {
      live = false; clearTimeout(timer); stop();
      stopping ??= chain.current = chain.current.catch(()=>{}).then(()=>cancelOwnedRender('template-demo'));
      return stopping;
    };
    shutdown.current = finish;
    return () => { void finish(); };
  },[selection.id, selection.hash]);
  return <div className="template-demo"><span className="demo-badge">快速模板演示 · 最长 12 秒 · 不会写入工程</span>{url ? <iframe title={`${name}演示`} src={url} sandbox="allow-scripts allow-same-origin" /> : <div className="preview-empty"><strong>{name}</strong>{error ? <p role="alert">{error}</p> : isDesktop ? <><Spinner /><p>正在准备模板演示</p></> : <p>动画演示请在桌面应用中查看。</p>}<small>使用中性文字与图形，不包含用户素材。</small></div>}</div>;
}
