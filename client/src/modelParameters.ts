export interface ModelParameter {
    type?: string;
    enum?: unknown[];
    default?: unknown;
    minimum?: number;
    maximum?: number;
    exclusiveMinimum?: number;
    exclusiveMaximum?: number;
    minLength?: number;
    maxLength?: number;
    description?: string;
}
export const projectInputParameters = new Set(['model', 'prompt', 'system', 'messages', 'files', 'images', 'videos', 'audios', 'first_image', 'last_image', 'stream']);
// 只补 Schema 明确给出的默认值，保留管理员已填的 0、false 和空字符串。
export function parameterDefaults(properties: Record<string, ModelParameter>, saved: Record<string, unknown> = {}) {
    const result = { ...saved };
    for (const [key, prop] of Object.entries(properties)) {
        if (!prop || projectInputParameters.has(key) || result[key] !== undefined || prop.default === undefined)
            continue;
        result[key] = key === 'watermark' ? false : prop.default;
    }
    return result;
}
export function parameterHelp(prop: ModelParameter) {
    const lines = prop.description ? [prop.description] : [];
    if (prop.enum?.length)
        lines.push('可选值：' + prop.enum.map(String).join('、'));
    if (typeof prop.minimum === 'number')
        lines.push('最小值：' + prop.minimum + '（含）');
    if (typeof prop.maximum === 'number')
        lines.push('最大值：' + prop.maximum + '（含）');
    if (typeof prop.exclusiveMinimum === 'number')
        lines.push('须大于：' + prop.exclusiveMinimum);
    if (typeof prop.exclusiveMaximum === 'number')
        lines.push('须小于：' + prop.exclusiveMaximum);
    if (prop.type === 'integer')
        lines.push('须填写整数');
    if (prop.minLength !== undefined || prop.maxLength !== undefined)
        lines.push(`文字长度：${prop.minLength ?? 0}～${prop.maxLength ?? '未声明上限'}`);
    lines.push(prop.default !== undefined ? '文档默认值：' + JSON.stringify(prop.default) : '文档未指定固定默认值；留空或选择默认时由平台决定。');
    return lines;
}
