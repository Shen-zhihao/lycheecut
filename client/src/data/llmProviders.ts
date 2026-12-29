// 第三方模型目录。常规配置只需要选择供应商和模型，接口地址与模型标识由目录提供。
export type LlmProviderKind = 'cloud' | 'local';

export type LlmModelOption = {
  id: string;
  label: string;
  detail: string;
};

export type LlmProviderPreset = {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
  baseUrl: string;
  kind: LlmProviderKind;
  requiresApiKey: boolean;
  models: readonly LlmModelOption[];
};

export const llmProviderPresets: readonly LlmProviderPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    shortLabel: 'OpenAI',
    description: '官方模型，适合稳定的通用剪辑规划。',
    baseUrl: 'https://api.openai.com/v1',
    kind: 'cloud',
    requiresApiKey: true,
    models: [
      { id: 'gpt-5.4-mini', label: 'GPT-5.4 mini', detail: '日常剪辑' },
      { id: 'gpt-4.1', label: 'GPT-4.1', detail: '高质量通用规划' },
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini', detail: '速度和成本均衡' },
      { id: 'gpt-4o-mini', label: 'GPT-4o mini', detail: '轻量快速' },
      { id: 'o4-mini', label: 'o4-mini', detail: '复杂推理规划' },
    ],
  },
  {
    id: 'ollama',
    label: 'Ollama 本机',
    shortLabel: 'Ollama',
    description: '本机运行，默认不需要 API 密钥。',
    baseUrl: 'http://127.0.0.1:11434/v1',
    kind: 'local',
    requiresApiKey: false,
    models: [
      { id: 'qwen3', label: 'Qwen 3', detail: '中文和结构化任务' },
      { id: 'llama3.2', label: 'Llama 3.2', detail: '轻量通用' },
      { id: 'gemma3', label: 'Gemma 3', detail: '轻量多语言' },
      { id: 'deepseek-r1', label: 'DeepSeek R1', detail: '深度推理' },
      { id: 'mistral', label: 'Mistral', detail: '快速通用' },
    ],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    shortLabel: 'OpenRouter',
    description: '一个接口选择多家模型，模型名称使用供应商前缀。',
    baseUrl: 'https://openrouter.ai/api/v1',
    kind: 'cloud',
    requiresApiKey: true,
    models: [
      { id: 'openai/gpt-4o-mini', label: 'OpenAI GPT-4o mini', detail: '低成本快速' },
      { id: 'anthropic/claude-3.7-sonnet', label: 'Claude Sonnet', detail: '长上下文和规划' },
      { id: 'google/gemini-2.0-flash-001', label: 'Gemini Flash', detail: '快速处理' },
      { id: 'deepseek/deepseek-r1', label: 'DeepSeek R1', detail: '推理规划' },
      { id: 'openrouter/auto', label: 'Auto Router', detail: '由平台选择模型' },
    ],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    shortLabel: 'DeepSeek',
    description: '直接连接 DeepSeek API。',
    baseUrl: 'https://api.deepseek.com/v1',
    kind: 'cloud',
    requiresApiKey: true,
    models: [
      { id: 'deepseek-flash', label: 'DeepSeek Flash', detail: '快速剪辑' },
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', detail: '复杂规划' },
      { id: 'deepseek-chat', label: 'DeepSeek Chat', detail: '通用剪辑规划' },
      { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner', detail: '复杂推理规划' },
    ],
  },
  {
    id: 'groq',
    label: 'Groq',
    shortLabel: 'Groq',
    description: '高速推理服务，适合即时操作。',
    baseUrl: 'https://api.groq.com/openai/v1',
    kind: 'cloud',
    requiresApiKey: true,
    models: [
      { id: 'openai/gpt-oss-20b', label: 'GPT OSS 20B', detail: '快速剪辑' },
      { id: 'openai/gpt-oss-120b', label: 'GPT OSS 120B', detail: '复杂剪辑' },
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B', detail: '高质量通用' },
      { id: 'qwen/qwen3-32b', label: 'Qwen 3 32B', detail: '中文和结构化任务' },
      { id: 'deepseek-r1-distill-llama-70b', label: 'DeepSeek R1 Distill', detail: '推理规划' },
    ],
  },
  {
    id: 'together',
    label: 'Together AI',
    shortLabel: 'Together',
    description: '开源模型托管服务。',
    baseUrl: 'https://api.together.ai/v1',
    kind: 'cloud',
    requiresApiKey: true,
    models: [
      { id: 'Qwen/Qwen3.5-9B', label: 'Qwen 3.5 9B', detail: '日常剪辑' },
      { id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', label: 'Llama 3.3 70B', detail: '通用规划' },
      { id: 'Qwen/Qwen2.5-72B-Instruct-Turbo', label: 'Qwen 2.5 72B', detail: '中文和结构化任务' },
      { id: 'deepseek-ai/DeepSeek-R1', label: 'DeepSeek R1', detail: '推理规划' },
    ],
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    shortLabel: '硅基流动',
    description: '国内 OpenAI 兼容模型服务。',
    baseUrl: 'https://api.siliconflow.cn/v1',
    kind: 'cloud',
    requiresApiKey: true,
    models: [
      { id: 'Qwen/Qwen3-8B', label: 'Qwen 3 8B', detail: '轻量中文' },
      { id: 'deepseek-ai/DeepSeek-R1', label: 'DeepSeek R1', detail: '推理规划' },
      { id: 'Pro/deepseek-ai/DeepSeek-V3', label: 'DeepSeek V3', detail: '通用规划' },
    ],
  },
  {
    id: 'lmstudio',
    label: 'LM Studio 本机',
    shortLabel: 'LM Studio',
    description: '连接本机 LM Studio 服务。',
    baseUrl: 'http://127.0.0.1:1234/v1',
    kind: 'local',
    requiresApiKey: false,
    models: [{ id: 'local-model', label: '当前加载模型', detail: '由 LM Studio 提供' }],
  },
  {
    id: 'custom',
    label: '自定义 OpenAI 兼容',
    shortLabel: '自定义',
    description: '用于其他兼容 Chat Completions 的服务。',
    baseUrl: '',
    kind: 'cloud',
    requiresApiKey: true,
    models: [{ id: 'custom-model', label: '自定义模型', detail: '在高级设置中填写模型标识' }],
  },
];

export function findLlmProviderPreset(id: string | undefined) {
  return llmProviderPresets.find((preset) => preset.id === id);
}
