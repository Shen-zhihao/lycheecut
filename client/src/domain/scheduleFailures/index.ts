// 定时计划失败分类：把接口、供应商和本机拼接错误归一为稳定业务码。
const balanceCodes = new Set(['insufficient_balance', 'insufficient_credits', 'insufficient_funds']);

/** 只读取安全错误文案，不把供应商原始报文或凭据带进步骤结果。 */
export function failureCodeFromText(value: unknown): string | null {
  const text = typeof value === 'string' ? value.toLowerCase() : '';
  if (!text) return null;
  if (/余额不足|额度不足|积分不足|insufficient_(balance|credits|funds)/.test(text)) return 'insufficient_balance';
  if (/计费|billing|凭据|credential|计费通道/.test(text)) return 'billing_unavailable';
  if (/审核|敏感|content[_ ]?(moderation|policy)|safety[_ ]?rejected/.test(text)) return 'content_rejected';
  if (/模型/.test(text) && /不可用|未配置|不存在|无法使用|暂无可用渠道|unavailable|not found/.test(text)) return 'model_unavailable';
  if (/参数不符合|invalid_(parameter|parameters|argument|request)/.test(text)) return 'provider_failed';
  if (/供应商|provider|生成失败|生成未完成|任务失败/.test(text)) return 'provider_failed';
  return null;
}

/** 接口错误优先使用稳定 code；缺失时再看状态码和安全文案。 */
export function failureCodeFromApi(codeValue: string | undefined, status: number | undefined, message: unknown): string {
  const code = (codeValue ?? '').toLowerCase();
  if (balanceCodes.has(code) || status === 402) return 'insufficient_balance';
  if (code === 'billing_unavailable' || code === 'credentials_unavailable') return 'billing_unavailable';
  if (code === 'model_unavailable' || code === 'model_not_found' || code === 'no_available_channel') return 'model_unavailable';
  if (['content_moderation_rejected', 'content_policy_violation', 'safety_rejected'].includes(code)) return 'content_rejected';
  if (code === 'tool_conflict' || status === 409) return 'tool_conflict';
  if (status === 401) return 'auth_expired';
  return failureCodeFromText(message) ?? 'submission_failed';
}
