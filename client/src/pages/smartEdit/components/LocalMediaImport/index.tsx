// 只在当前桌面展示原始位置和文件名，授权与进度由两个入口共用。
import { Button, CheckboxInput, FormDialog, Icon, Input, ProgressBar } from '@/components/ui';
import { isDesktop } from '@/native';
import type { LocalMediaController } from '@/pages/smartEdit/hooks/useLocalMediaImport';
import { allKinds, kindLabels } from '@/pages/smartEdit/lib/localMediaImport';
import './style.css';

export function LocalMediaButton({ controller }: { controller: LocalMediaController }) {
  return <div className="local-media-trigger">
    <Button size="sm" variant="secondary" icon={<Icon name="plus" />} label="自动添加本地素材" onClick={controller.show} />
    {controller.externalGrant && <Button size="sm" variant="ghost" label="管理 MCP 素材授权" onClick={controller.showExternal} />}
    {controller.localGrant && !controller.externalView && <small>{controller.remaining ? '已授权 · 剩余 ' + controller.remaining + ' 秒' : '授权待核对'}</small>}
  </div>;
}

export function LocalMediaImport({ controller, projectName }: { controller: LocalMediaController; projectName: string }) {
  const { selection, grant, progress, result, blocked } = controller;
  if (!controller.open) return null;
  const source = selection ?? grant;
  const disabled = Boolean(blocked || progress);
  const { externalView, waiting } = controller;
  const dialogMode = progress ? 'is-progress' : selection ? 'is-selection' : 'is-setup';
  const hasProgressActions = controller.canStop || Boolean(grant);
  return <FormDialog title="自动添加本地素材" viewKey="local-media-import" className={`local-media-import-dialog ${dialogMode}`} size="compact" height="content"
    onClose={controller.close} closeDisabled={false} trackChanges={false}
    actions={progress ? hasProgressActions ? <>
      {controller.canStop && <Button label="停止本批" onClick={() => controller.stop(false)} />}
      {grant && <Button label="撤销授权" onClick={() => controller.stop(true)} />}
    </> : undefined : selection ? <>
      <Button label="拒绝" onClick={controller.close} />
      <Button label="授权手机远程导入" disabled={disabled || !controller.remoteAlias.trim()} onClick={() => void controller.authorizeRemote()} />
      <Button label="仅允许这一次" variant="primary" disabled={disabled} onClick={() => controller.approve('once')} />
      <Button label="允许本工程本次会话" disabled={disabled} onClick={() => controller.approve('session')} />
      <Button label="永久授权" disabled={disabled} onClick={() => controller.approve('permanent')} />
    </> : (grant || controller.canUndo || externalView && waiting) ? <>
      {grant && <Button label="撤销授权" onClick={() => controller.stop(true)} />}
      {controller.canUndo && <Button label="撤销本批" disabled={disabled} onClick={controller.undo} />}
      {grant && !externalView && <Button label="再次扫描" variant="primary" disabled={disabled || !grant.remaining} onClick={controller.rescan} />}
      {externalView && waiting && <Button label="拒绝" onClick={controller.close} />}
    </> : undefined}>
    <div className="local-media-import">
      <strong>{externalView ? '外部 MCP 工具 · 进程 ' + controller.peer : '本机操作'} · {projectName}</strong>
      {externalView && waiting && <p>申请导入{controller.kinds.map(kind => kindLabels[kind]).join('、')}，工具只能获得本次的数量统计。</p>}
      {externalView && waiting && !!controller.expanded.length && <p role="alert">本次增加了{controller.expanded.map(kind => kindLabels[kind]).join('、')}。请重新选择范围并确认，或拒绝本次请求。</p>}
      {!isDesktop ? <p>请在桌面应用中添加本地素材。</p> : <>
        <p>只读原文件，将副本加入工程素材库。{controller.autoAppend ? '导入后会自动加入对应轨道。' : '不会自动上轨。'}不会上传。关闭弹窗后自动保存工程。</p>
        {source ? <div className="local-media-scope">
          <strong>{source.directory ? '文件夹' : '已选文件'} · {source.kinds.map(kind => kindLabels[kind]).join('、')}</strong>
          <div className="local-media-locations">{source.locations.map((location, i) => <p key={i}>{location}</p>)}</div>
          {source.directory && <p>{source.recursive ? '包含最多 3 层子目录。' : '只扫描顶层。'}再次扫描会包含新放入的匹配素材。</p>}
          {selection && <Button size="sm" disabled={disabled} label="重新选择" onClick={controller.clearSelection} />}
          {selection && <label><span>手机目录别名</span><Input value={controller.remoteAlias} maxLength={40} disabled={disabled}
            placeholder="例如：拍摄素材" onChange={event => controller.setRemoteAlias(event.target.value)} /></label>}
          {grant && !controller.remaining && <p role="status">授权待核对，可随时撤销。</p>}
          {grant && grant.lifetime === 'permanent' && <p role="status">已永久授权 · 剩余 {grant.remaining} 个文件，{(grant.bytes / 1024 ** 3).toFixed(2)} GiB</p>}
          {grant && grant.lifetime !== 'permanent' && controller.remaining > 0 && <p role="status">已授权 · 剩余 {controller.remaining} 秒 · 剩余 {grant.remaining} 个文件，{(grant.bytes / 1024 ** 3).toFixed(2)} GiB</p>}
          {controller.remoteAlias && <p role="status">手机远程目录别名：{controller.remoteAlias}</p>}
        </div> : (!externalView || waiting) && <>
          <div className="local-media-options">
            {!externalView && allKinds.map(kind => <CheckboxInput key={kind} label={kindLabels[kind]}
              value={controller.kinds.includes(kind)} disabled={disabled} onChange={() => controller.toggle(kind)} />)}
            <CheckboxInput label="包含子目录" value={controller.recursive} disabled={disabled}
              onChange={controller.setRecursive} />
          </div>
          <div className="local-media-options">
            <Button label="选择文件夹" variant="primary" disabled={disabled || !controller.kinds.length} onClick={() => void controller.select(true)} />
            <Button label="选择文件" disabled={disabled || !controller.kinds.length} onClick={() => void controller.select(false)} />
          </div>
        </>}
        <small>每次授权累计最多 100 个文件、20 GiB，重复项和已读取的失败项也计入。永久授权会持续到手动撤销或工程、账号权限发生变化。</small>
        <small>原名仅在本机显示。之后主动使用 AI 剪辑时，会共享工程别名、类型和时长。</small>
        {progress && <ProgressBar label={progress.label + (progress.total ? ' · ' + progress.completed + '/' + progress.total : '')}
          value={progress.completed} max={progress.total || 1} isIndeterminate={!progress.total} />}
        {controller.message && <p role="status">{controller.message}</p>}
        {result && <div className="local-media-results">
          <strong role="status">{result.message}</strong>
          {result.aliases.map(item => <p key={item.alias}>{item.name} → {item.alias}</p>)}
          {grant && !externalView && result.failures.length > 0 && <Button label="仅重试失败项" onClick={controller.retry} disabled={disabled || !grant.remaining} />}
          {result.failures.map(item => <p key={item.candidateId}>{item.name} · {item.message}</p>)}
        </div>}
      </>}
    </div>
  </FormDialog>;
}
