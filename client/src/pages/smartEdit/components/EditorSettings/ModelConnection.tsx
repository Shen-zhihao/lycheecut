// 一键读取当前服务商的可用模型，校验成功后再替换连接。对话测试只由用户单独发起。
import { useEffect, useState, type FormEvent } from 'react';
import { invoke } from '@/native';
import { llmProviderPresets } from '@/data/llmProviders';
import { safeMessage } from '@/api';
import { Button, Icon, Input } from '@/components/ui';
import { useConfirm } from '@/components/Confirm';
import {
  readModels,
  readProviders,
  readProvider,
  selectAvailable,
  usageRow,
  costText,
  type ProviderSummary,
} from '@/domain/modelConnection';

const services = llmProviderPresets.filter(
  (item) => item.kind === 'cloud' && item.baseUrl.startsWith('https://') && item.models.length
);
type Operation = 'connect' | 'refresh' | 'probe' | 'switch';
export default function ModelConnection({
  busy,
  setBusy,
}: {
  busy: boolean;
  setBusy: (value: boolean) => void;
}) {
  const confirm = useConfirm();
  const [service, setService] = useState(services[0]);
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [saved, setSaved] = useState<ProviderSummary[]>();
  const [available, setAvailable] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [operation, setOperation] = useState<Operation>();
  const id = 'quick-' + service.id;
  const existing = saved?.find((item) => item.id === id);
  const linked = existing?.has_api_key && existing.base_url === service.baseUrl;
  const current = linked && existing.enabled && saved?.find((item) => item.enabled)?.id === id;
  const selected = model || existing?.model || '';
  const choices = available.length ? available : linked ? [existing.model] : [];
  useEffect(() => {
    let active = true;
    void invoke<unknown>('list_llm_providers')
      .then(readProviders)
      .then((rows) => {
        if (!active) return;
        setSaved(rows);
        const latest = rows.find((row) => row.enabled && row.id.startsWith('quick-'));
        const preset = services.find((item) => 'quick-' + item.id === latest?.id);
        if (preset) setService(preset);
      })
      .catch((reason) => {
        if (active) setError(safeMessage(reason));
      });
    return () => {
      active = false;
    };
  }, [reload]);
  async function run(action: Operation) {
    if (!saved || busy || operation) return;
    const secret = key.trim();
    if (action === 'connect' && !secret) return;
    if (action !== 'connect' && (!linked || secret)) return;
    if (
      action === 'probe' &&
      !(await confirm('将向所选服务发送一条简短测试消息，不含工程内容。服务商可能收取少量费用。继续测试？'))
    )
      return;
    setBusy(true);
    setOperation(action);
    setMessage('');
    setError('');
    try {
      if (action === 'probe') {
        const reply = await invoke<unknown>('test_llm_provider', { providerId: id, model: existing?.model });
        if (!reply || typeof reply !== 'object' || !('ok' in reply) || reply.ok !== true)
          throw Error('未能确认对话可用。');
        const amount = 'usage' in reply && usageRow(reply.usage) ? costText(reply.usage) : '费用未知';
        setMessage(
          '对话测试通过 · ' +
            existing?.model +
            ' · ' +
            amount +
            ('usageSaved' in reply && !reply.usageSaved ? '。本次统计未保存。' : '')
        );
        return;
      }
      let next = selected;
      let models = available;
      if (action === 'connect' || action === 'refresh') {
        models = readModels(
          await invoke<unknown>('list_llm_models', {
            providerId: id,
            baseUrl: service.baseUrl,
            ...(secret ? { apiKey: secret } : {}),
          })
        );
        next = selectAvailable(
          models,
          service.models.map((item) => item.id),
          existing?.model
        );
        if (action === 'refresh') {
          setAvailable(models);
          setModel(next);
          setMessage(
            '已读取 ' +
              models.length +
              ' 个模型。' +
              (next === existing?.model ? '可用「测试对话」确认生成权限。' : '原模型未列出，请选择后切换。')
          );
          return;
        }
      }
      if (!next || (!models.includes(next) && next !== existing?.model)) throw Error('请先选择可用模型。');
      const result = readProvider(
        await invoke<unknown>('save_llm_provider', {
          makeDefault: true,
          input: {
            id,
            name: (service.label + ' · ' + next).slice(0, 100),
            base_url: service.baseUrl,
            model: next,
            provider_type: service.kind,
            preset_id: service.id,
            enabled: true,
            api_key: secret || null,
          },
        })
      );
      if (!result.has_api_key || result.id !== id || result.model !== next || !result.enabled)
        throw Error('未能确认保存结果，请重新打开设置核对。');
      setKey('');
      setSaved([result, ...saved.filter((row) => row.id !== id)]);
      setModel(next);
      setAvailable(models);
      setMessage(
        '已设为 AI 剪辑默认模型 · ' +
          next +
          '。' +
          (action === 'connect' ? '已读取模型列表，尚未测试对话。' : '下次发送时生效。')
      );
      window.dispatchEvent(new Event('lycheecut-model-saved'));
    } catch (reason) {
      setError(safeMessage(reason));
    } finally {
      setBusy(false);
      setOperation(undefined);
    }
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (key.trim()) void run('connect');
    else if (linked && (!current || selected !== existing.model)) void run('switch');
  }
  return (
    <form className="editor-settings-section" onSubmit={save} autoComplete="off">
      <div className="editor-settings-line">
        <strong>连接云端大模型</strong>
        {linked && (
          <small>
            {current ? '当前默认' : '已保存'} · {existing.model}
          </small>
        )}
      </div>
      <p>选好服务商，填入密钥即可。首次连接会读取模型列表，自动选择对话模型，不发送工程内容。</p>
      <label>
        服务商
        <select
          value={service.id}
          disabled={!saved || busy}
          onChange={(event) => {
            const next = services.find((item) => item.id === event.target.value);
            if (!next) return;
            setService(next);
            setKey('');
            setModel('');
            setAvailable([]);
            setMessage('');
            setError('');
          }}
        >
          {services.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        API Key
        <Input
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          disabled={!saved || busy}
          maxLength={4096}
          placeholder={linked ? '已保存，切换模型无需重新填写' : '粘贴 ' + service.label + ' 的密钥'}
          value={key}
          onChange={(event) => {
            setKey(event.target.value);
            setError('');
            setMessage('');
          }}
        />
      </label>
      {linked && !key.trim() && (
        <>
          <div className="model-chooser">
            <label>
              对话模型
              <select
                aria-label="对话模型"
                disabled={busy}
                value={selected}
                onChange={(event) => {
                  setModel(event.target.value);
                  setMessage('');
                  setError('');
                }}
              >
                {choices.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
            <Button
              variant="secondary"
              label={operation === 'refresh' ? '读取中…' : available.length ? '刷新模型' : '获取模型'}
              disabled={busy}
              onClick={() => void run('refresh')}
            />
          </div>
          {available.length > 0 && (
            <small>已发现 {available.length} 个模型，列表权限与实际生成权限可能不同。</small>
          )}
        </>
      )}
      <small>
        密钥只保存在本机应用配置目录。使用 AI 剪辑时，相关文稿会发送给 {service.label}
        。本机服务和自定义地址可在「AI 剪辑 → 模型配置」中设置。
      </small>
      {message && <p role="status">{message}</p>}
      {error && (
        <p className="notice err" role="alert">
          {error}
        </p>
      )}
      <div className="editor-settings-footer">
        {error && !saved && (
          <Button
            label="重新读取"
            variant="ghost"
            onClick={() => {
              setError('');
              setReload((value) => value + 1);
            }}
          />
        )}
        {linked && !key.trim() && existing.enabled && (
          <Button
            label={operation === 'probe' ? '测试中…' : '测试对话'}
            disabled={busy || selected !== existing.model}
            variant="secondary"
            onClick={() => void run('probe')}
          />
        )}
        {(!linked || key.trim() || !current || selected !== existing.model) && (
          <Button
            label={
              operation === 'connect'
                ? '检测并读取模型…'
                : key.trim() || !linked
                  ? '检测并使用'
                  : '切换并设为默认'
            }
            icon={<Icon name="check" size={15} />}
            type="submit"
            variant="primary"
            loading={busy && operation !== 'probe' && operation !== 'refresh'}
            disabled={busy || !saved || (!key.trim() && !linked)}
          />
        )}
      </div>
    </form>
  );
}
