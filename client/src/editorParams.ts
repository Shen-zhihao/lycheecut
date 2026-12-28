import { sceneTypes } from './sceneTypes.ts';
export function validateParams(text: string, duration?: number,sourceAnchored=false): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  }
  catch {
    throw Error('参数不是有效的 JSON，请重新导入参数文件。');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw Error('参数必须是 JSON 对象。');
  const params = parsed as Record<string, unknown>;
  let scenes = params.scenes;
  if (typeof scenes === 'string') {
    try {
      scenes = JSON.parse(scenes);
    }
    catch {
      throw Error('场景数组无法解析，请检查参数文件。');
    }
  }
  // A new project has no content cards yet; its main video can still be previewed.
  if (!Array.isArray(scenes))
    throw Error('场景必须为 JSON 数组；尚无内容卡时可使用空数组 []。');
  let lastEnd = 0;
  for (const [index, value] of scenes.entries()) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw Error(`第 ${index + 1} 个场景格式不正确。`);
    const s = value as Record<string, unknown>;
    if (typeof s.type !== 'string' || !Object.hasOwn(sceneTypes, s.type))
      throw Error(`第 ${index + 1} 个场景类型不受支持。`);
    if (typeof s.start !== 'number' || typeof s.end !== 'number' || !Number.isFinite(s.start) || !Number.isFinite(s.end) || s.start < 0 || s.end <= s.start)
      throw Error(`第 ${index + 1} 个场景需要有效起止秒数，结束须晚于开始。`);
    if (!sourceAnchored&&s.start < lastEnd)
      throw Error(`第 ${index + 1} 个场景与前一场景重叠或未按时间排序，请调整起止时间。`);
    if (s.end > (sourceAnchored?3600:(duration ?? 600)))
      throw Error(`第 ${index + 1} 个场景超出${duration ? '视频时长' : '10 分钟上限'}。`);
    lastEnd = s.end;
    if (s.at !== undefined && (!Array.isArray(s.at) || s.at.some(v => typeof v !== 'number' || !Number.isFinite(v))))
      throw Error(`第 ${index + 1} 个场景的元素时间必须为秒数数组。`);
    if (s.type === 'sketch' && s.paths !== undefined && (!Array.isArray(s.paths) || s.paths.some(v => typeof v !== 'string' || !/^[MmLlHhVvCcSsQqTtAaZz0-9.,+\-\s]*$/.test(v))))
      throw Error(`第 ${index + 1} 个线稿包含不支持的路径。`);
    if (s.media !== undefined && !/^m[1-6]$/.test(String(s.media)))
      throw Error(`第 ${index + 1} 个场景只能引用 m1～m6 素材。`);
  }
  for (const key of ['focus_x', 'focus_y'])
    if (params[key] !== undefined && (typeof params[key] !== 'number' || !Number.isFinite(params[key]) || Number(params[key]) < 0 || Number(params[key]) > 100))
      throw Error('人脸中心须为 0～100 的百分比。');
  if (params.intro_sec !== undefined && (typeof params.intro_sec !== 'number' || !Number.isFinite(params.intro_sec) || params.intro_sec < 0 || params.intro_sec > (sourceAnchored ? 3600 : duration ?? 600)))
    throw Error('开场秒数须在视频时长范围内。');
  return { ...params, scenes };
}
