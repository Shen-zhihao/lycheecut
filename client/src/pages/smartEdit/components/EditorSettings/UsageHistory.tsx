// 按当前日期与模型筛选本机剪辑调用，对话测试和正式剪辑分开显示。
import { useState, useEffect } from 'react';
import { invoke } from '@/native';
import { safeMessage } from '@/api';
import { Button } from '@/components/ui';
import { usageRows, usageSummary, money, costText, type ModelUsage } from '@/domain/modelConnection';

export default function UsageHistory() {
  const [rows, setRows] = useState<ModelUsage[]>();
  const [filter, setFilter] = useState('');
  const [period, setPeriod] = useState('all');
  const [page, setPage] = useState(0);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    const reload = () => setRefresh((n) => n + 1);
    window.addEventListener('lycheecut-usage-updated', reload);
    setLoading(true);
    void invoke<unknown>('get_llm_usage')
      .then(usageRows)
      .then((result) => {
        if (active) {
          setRows(result);
          setError('');
          setPage(0);
        }
      })
      .catch((reason) => {
        if (active) setError(safeMessage(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      window.removeEventListener('lycheecut-usage-updated', reload);
    };
  }, [refresh]);
  const modelKey = (row: ModelUsage) => row.providerId + ' / ' + row.model;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (period === 'month') today.setDate(1);
  const filtered = (rows ?? []).filter(
    (row) =>
      (!filter || modelKey(row) === filter) && (period === 'all' || row.timestamp * 1000 >= today.getTime())
  );
  const summary = usageSummary(filtered);
  const charged = [...summary.amounts].map(([unit, amount]) => money(amount, unit)).join(' · ');
  return (
    <section className="editor-settings-section" aria-label="调用统计">
      <div className="editor-settings-line">
        <strong>用量与费用</strong>
        <Button
          variant="ghost"
          size="sm"
          disabled={loading}
          label={loading ? '正在读取…' : '刷新记录'}
          onClick={() => setRefresh((n) => n + 1)}
        />
      </div>
      {error && (
        <p className="notice err" role="alert">
          {error}
        </p>
      )}
      {rows && (
        <>
          <div className="usage-filters">
            <select
              aria-label="时间范围"
              value={period}
              onChange={(e) => {
                setPeriod(e.target.value);
                setPage(0);
              }}
            >
              <option value="all">全部记录</option>
              <option value="today">今天</option>
              <option value="month">本月</option>
            </select>
            <select
              aria-label="筛选模型"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setPage(0);
              }}
            >
              <option value="">全部模型</option>
              {[...new Set(rows.map(modelKey))].map((id) => (
                <option key={id}>{id}</option>
              ))}
            </select>
          </div>
          {!filtered.length ? (
            <p className="usage-empty">
              {rows.length
                ? '这段时间没有匹配的调用。'
                : '暂无调用。发起 AI 剪辑或测试对话后，可在这里查看消耗。'}
            </p>
          ) : (
            <>
              <div className="usage-totals">
                <div>
                  <small>调用次数</small>
                  <strong>{summary.requests}</strong>
                  <small>{summary.failed} 次失败</small>
                </div>
                <div>
                  <small>已知 Token</small>
                  <strong>{summary.total.toLocaleString()}</strong>
                  <small>
                    输入 {summary.input.toLocaleString()} · 输出 {summary.output.toLocaleString()}
                  </small>
                </div>
                <div>
                  <small>已知金额{summary.estimated ? '（含估算）' : ''}</small>
                  <strong>{charged || '未知'}</strong>
                  <small>{summary.unknown} 次费用未知</small>
                </div>
              </div>
              <div className="usage-list">
                {filtered.slice(page * 5, page * 5 + 5).map((row, index) => (
                  <div key={index} className="usage-row">
                    <div>
                      <strong>{row.model}</strong>
                      <small>
                        {new Date(row.timestamp * 1000).toLocaleString('zh-CN', { hour12: false })} ·{' '}
                        {row.probe ? '对话测试' : 'AI 剪辑'}
                        {row.succeeded ? '' : ' · 失败'}
                      </small>
                      <small>
                        输入 {row.input ?? '—'} · 输出 {row.output ?? '—'}
                        {row.cached !== null ? ' · 缓存命中 ' + row.cached : ''}
                      </small>
                    </div>
                    <span>{costText(row)}</span>
                  </div>
                ))}
              </div>
              {filtered.length > 5 && (
                <div className="editor-settings-line">
                  <Button size="sm" label="上一页" disabled={!page} onClick={() => setPage(page - 1)} />
                  <small>
                    {page + 1} / {Math.ceil(filtered.length / 5)}
                  </small>
                  <Button
                    size="sm"
                    label="下一页"
                    disabled={(page + 1) * 5 >= filtered.length}
                    onClick={() => setPage(page + 1)}
                  />
                </div>
              )}
              {summary.unmetered > 0 && (
                <small>{summary.unmetered} 次未返回完整用量，未计入 Token 总数。</small>
              )}
            </>
          )}
        </>
      )}
      <small>
        仅统计本机剪辑助手最近 2,000 次请求，不含外部 MCP
        或其他应用。优先采用接口回传金额，部分模型按标准文本单价估算。不同币种分别合计，未知费用不计入总额。实际扣费以服务商账单为准。
      </small>
    </section>
  );
}
