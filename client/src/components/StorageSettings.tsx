import { Toolbar } from './ui';
import { Input, Button } from './ui';
import { useState } from 'react';
import type { AppController } from '@/hooks/useAppController';
import { invoke, isDesktop } from '../native';
import { useMediaOwner } from '../mediaTasks';
import { useConfirm } from './Confirm';
import { BusyButton, ProgressBar } from './Loading';

export default function StorageSettings({ app }: { app: AppController }) {
  const [selected, setSelected] = useState('');
  const [migrate, setMigrate] = useState(false);
  const owner = useMediaOwner();
  const confirm = useConfirm();
  const { storage } = app;
  const locked = app.busy || storage.changing || Boolean(owner);
  const progress = storage.progress;
  return <section className="card settings-card storage-settings">
    <h2>工作目录</h2>
    <p className="helper">统一存放导入素材的副本、剪辑工程，以及制作和上传处理中由应用创建的临时文件。素材与工程会保留，任务临时文件在任务结束后释放。</p>
    {isDesktop ? <>
      <label className="form-label">当前目录<Input value={storage.config?.active_root ?? ''} readOnly aria-label="当前工作目录" placeholder={storage.error ? '目录暂不可用' : '正在读取目录'} /></label>
      {storage.error && <p className="notice err" role="alert">{storage.error}</p>}
      <Toolbar className="button-row"><BusyButton className="button secondary" disabled={locked} onClick={() => app.run(async () => {
        const path = await app.withLocalFiles(() => invoke<string | null>('choose_work_directory'));
        if (path) setSelected(path);
      })}>选择新位置</BusyButton>
        <BusyButton className="button ghost" disabled={locked} onClick={storage.refresh}>重新读取</BusyButton></Toolbar>
      {owner && <p className="helper">请先停止本地预览或导出，再更改目录。</p>}
      {selected && <div className="storage-change">
        <label className="form-label">新目录<Input value={selected} readOnly /></label>
        <fieldset disabled={locked} className="storage-options"><legend>已有资源如何处理</legend>
          <label><Input type="radio" name="storage-mode" checked={!migrate} onChange={() => setMigrate(false)} />
            <span><strong>仅后续新文件使用新目录</strong><small>已有工程和素材继续从旧目录读取，请保留旧磁盘。</small></span></label>
          <label><Input type="radio" name="storage-mode" checked={migrate} onChange={() => setMigrate(true)} />
            <span><strong>迁移已有工程与素材</strong><small>先复制并校验，成功后切换目录并清理对应旧副本。请确保新磁盘有足够空间。</small></span></label>
        </fieldset>
        <Toolbar className="button-row"><BusyButton className="button primary" disabled={locked} onClick={() => app.run(async () => {
          if (!await confirm(`将工作目录改为 ${selected}。${migrate ? '迁移已登记目录中的工程和素材；校验成功后清理对应旧副本。' : '已有文件留在旧目录，后续新文件写入新目录。'}用户导入的原文件保持不变。确认继续？`)) return;
          const result = await storage.change(selected, migrate);
          setSelected('');
          app.setNotice(result.retained_files ? `目录已切换。${result.retained_files} 个旧副本未能清理，已保留；新副本已校验。` : migrate ? '工程与素材已迁移，工作目录已切换。' : '工作目录已切换，旧工程与素材仍可读取。');
        })}>应用目录设置</BusyButton><Button className="button ghost" disabled={locked} onClick={() => setSelected('')}>放弃更改</Button></Toolbar>
      </div>}
      {storage.changing && <div className="storage-progress" role="status"><p>{progress?.operation || '正在更改工作目录'}</p><ProgressBar value={progress && progress.total > 0 ? progress.completed / progress.total * 100 : undefined} /><p className="helper">复制与校验可能需要一些时间，请保持应用打开。进度仅对应当前文件。</p></div>}
      {Boolean(storage.config?.previous_roots.length) && <details><summary>仍登记的旧目录（{storage.config!.previous_roots.length}）</summary><ul className="storage-roots">{storage.config!.previous_roots.map(root => <li key={root}><span>{root}</span><Button className="button ghost" size="sm" disabled={locked} onClick={() => app.run(async () => {
        if (!await confirm(`从已登记目录中移除 ${root}？移除后客户端不再从该目录读取旧工程和素材，不会删除磁盘上的文件。`)) return;
        await storage.remove(root);
        app.setNotice('已移除旧目录登记。');
      })}>移除</Button></li>)}</ul><p className="helper">用于继续读取旧资源或保留未完成清理的文件，不会自动删除整个目录；不再使用的登记可以移除。</p></details>}
    </> : <p className="notice">请在桌面版设置工作目录。浏览器模式不读写本机工作目录。</p>}
    <p className="helper">安装位置、登录设置和系统浏览器缓存不随此设置移动。最终成片仍保存到导出时选择的位置。旧任务缓存不随资源迁移复制。</p>
  </section>;
}
