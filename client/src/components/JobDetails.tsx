import { TaskDetailActions } from './TaskDetailActions';
import { Textarea, Input } from './ui';
import { useState } from 'react';
import { request } from '../api';
import type { Job } from '../api';
import type { AppController } from '@/hooks/useAppController';
import { BusyButton } from './Loading';
import { communityDirectLabel } from '../communityBilling';
export default function JobDetails({ job, app, expanded = false, suppressRequests = false, onRecorded }: { job: Job; app: AppController; expanded?: boolean; suppressRequests?: boolean; onRecorded?: () => void }) {
  const [note, setNote] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const channel = job.billing_source === 'community' ? (suppressRequests ? '' : communityDirectLabel) :
    job.credential_mode === 'community' ? (suppressRequests ? '' : '社区 API（旧代理）') :
      job.credential_mode === 'personal' ? '个人 Key' : job.credential_mode === 'project' ? '项目 Key' : '';
  return <details open={expanded}><summary>{job.kind === 'smart-edit' ? '章节与平台记录' : '平台请求记录'}</summary>
    {channel && <p className="helper">本次调用：{channel}</p>}
    {job.chapters?.map(c => <p key={c.index}>第 {c.index} 章 · {c.title || '章节'} · {c.status === 'completed' ? '已完成' : '待完成'}</p>)}
    {!suppressRequests && (job.platform_requests?.length ? job.platform_requests.map((r, i) => <p key={i}><strong>{r.model}</strong><br />{r.request_id && <>请求：{r.request_id}<br /></>}{r.response_id && <>响应：{r.response_id}<br /></>}{r.task_id && <>平台任务：{r.task_id}</>}</p>) : <p className="helper">平台尚未返回请求标识</p>)}
    {job.review_note && <p>核对记录：{job.review_note}</p>}
    {job.status === 'needs_review' && app.user?.role === 'admin' && <div>
      <p className="helper">仅在平台已明确失败或未受理时解除拦截。不要根据等待时长判断失败。</p>
      <Textarea aria-label="平台核对依据" value={note} onChange={e => { setNote(e.target.value); setConfirmed(false); }} placeholder="填写平台核对结果和依据" />
      <label className="check"><Input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />已核对平台，确认原请求失败或未受理</label>
      <TaskDetailActions><BusyButton disabled={app.busy || !confirmed || note.trim().length < 6} onClick={() => app.run(async () => { await request(app.apiBase, app.token, `/jobs/${job.id}/reconcile`, { confirmed_failed: true, note: note.trim() }); await app.refresh(); onRecorded?.(); })}>记录核对结果</BusyButton></TaskDetailActions>
    </div>}
  </details>;
}
