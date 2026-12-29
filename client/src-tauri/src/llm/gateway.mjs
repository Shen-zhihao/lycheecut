// 内嵌在桌面程序中。密钥只从标准输入读取，错误与响应字段采用白名单。
import { stdin } from 'node:process';

const chunks = [];
for await (const part of stdin) chunks.push(part);
const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const root = input.baseUrl.replace(/\/+$/, '').replace(/\/(?:chat\/completions|models)$/, '');
const service = new URL(root);
const auth = input.apiKey ? { Authorization: 'Bearer ' + input.apiKey } : {};
const fail = (code) => {
  throw Object.assign(Error(), { reason: code });
};
const signal = AbortSignal.timeout(input.mode === 'models' ? 18000 : 115000);
async function call(suffix, body) {
  const response = await fetch(root + suffix, {
    redirect: 'error',
    signal,
    method: body ? 'POST' : 'GET',
    headers: { ...auth, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok)
    fail(
      {
        400: 'invalid',
        401: 'unauthorized',
        402: 'balance',
        403: 'forbidden',
        404: 'missing',
        429: 'limited',
      }[response.status] ?? 'service'
    );
  const parts = [];
  let length = 0;
  for await (const part of response.body) {
    length += part.length;
    if (length > 8 * 1024 * 1024) fail('oversized');
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    fail('malformed');
  }
}
const safeId = (id) =>
  typeof id === 'string' &&
  id.trim() === id &&
  id.length > 0 &&
  id.length <= 200 &&
  !/[\p{Cc}\s]|^sk-|bearer|https?:\/\//iu.test(id) &&
  (!input.apiKey || !id.includes(input.apiKey));
function isTextModel(row) {
  if (row?.active === false || !safeId(row?.id)) return false;
  if (
    row.type &&
    typeof row.type === 'string' &&
    !['chat', 'text', 'language', 'llm', 'model', 'completion', 'text-generation'].includes(
      row.type.toLowerCase()
    )
  )
    return false;
  if (
    Array.isArray(row.architecture?.output_modalities) &&
    !row.architecture.output_modalities.includes('text')
  )
    return false;
  return !/(?:^|[/:._-])(?:dall-e|guard|safeguard|orpheus|whisper|tts|asr|embedding[s]?|embed|moderation|audio|realtime|image|images|diffusion|reranker?|video|sora|transcribe|transcription|speech|search|codex|instruct-0914|babbage|davinci|deep-research|computer-use|nano-banana)(?:[/:._-]|\d|$)/iu.test(
    row.id
  );
}
async function models() {
  const router = service.hostname === 'openrouter.ai';
  const silicon = service.hostname === 'api.siliconflow.cn';
  const data = await call(router ? '/models/user' : silicon ? '/models?type=text&sub_type=chat' : '/models');
  const list = Array.isArray(data) ? data : data?.data;
  if (!Array.isArray(list)) fail('malformed');
  const ids = Array.from(new Set(list.filter(isTextModel).map((row) => row.id))).slice(0, 1000);
  if (!ids.length) fail('empty');
  return { models: ids };
}
async function chat() {
  const body = { model: input.model, messages: input.messages };
  if (input.mode === 'probe') {
    if (service.hostname === 'api.deepseek.com') body.thinking = { type: 'disabled' };
    body.messages = [{ role: 'user', content: 'Reply with just OK.' }];
    if (service.hostname === 'api.openai.com') body.max_completion_tokens = 64;
    else body.max_tokens = 64;
  }
  const data = await call('/chat/completions', body);
  const content = data?.choices?.[0]?.message?.content;
  const usage = data?.usage;
  const result = {};
  for (const key of [
    'input_tokens',
    'output_tokens',
    'prompt_tokens',
    'completion_tokens',
    'total_tokens',
    'prompt_cache_hit_tokens',
    'cost',
    'cost_currency',
  ]) {
    const value = usage?.[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) result[key] = value;
    if (key === 'cost_currency' && ['USD', 'CNY'].includes(value)) result[key] = value;
  }
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? usage?.input_tokens_details?.cached_tokens;
  if (Number.isSafeInteger(cached) && cached >= 0) result.cached_tokens = cached;
  const text =
    typeof content === 'string' && content.trim() && (!input.apiKey || !content.includes(input.apiKey))
      ? content
      : null;
  return { content: input.mode === 'probe' && text ? 'OK' : text, usage: result };
}
try {
  const result = await (input.mode === 'models' ? models() : chat());
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  process.stdout.write(JSON.stringify({ error: signal.aborted ? 'timeout' : (error.reason ?? 'network') }));
}
