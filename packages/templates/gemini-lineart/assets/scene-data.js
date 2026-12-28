import { ICON_NAMES, LAYOUTS } from './hand-drawn.js';

export const GEMINI_LINEART_ID = 'gemini-lineart';

function requireValue(condition, message) {
  if (!condition) throw Error(message);
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function bounded(value, min, max) {
  return Number.isFinite(value) && value >= min && value <= max;
}

function cleanText(value, limit) {
  if (typeof value !== 'string') return '';
  const collapsed = value.replace(/[\r\n\t]+/g, ' ').trim();
  const chars = [...collapsed];
  return chars.length <= limit ? collapsed : chars.slice(0, limit).join('');
}

function validPathString(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 600) return false;
  if (!/^[Mm]\s*[-.\d]/.test(path) || !/^[MLHVCQSTAZmlhvcqstaz0-9.,\s-]+$/.test(path)) return false;
  return (path.match(/-?(?:\d+\.?\d*|\.\d+)/g) || []).every(n => Math.abs(Number(n)) <= 1000);
}

function normalizeNode(raw, idx, warnings, label) {
  if (!object(raw)) return null;
  const text = cleanText(raw.label ?? raw.title ?? raw.text ?? '', 14);
  if (!text) return null;
  const id = typeof raw.id === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(raw.id.trim()) ? raw.id.trim() : `n${idx + 1}`;
  const value = cleanText(raw.value ?? raw.sublabel ?? raw.metric ?? '', 14);
  const rawIcon = typeof raw.icon === 'string' ? raw.icon.trim().toLowerCase() : '';
  const icon = ICON_NAMES.includes(rawIcon) ? rawIcon : 'spark';
  if (rawIcon && !ICON_NAMES.includes(rawIcon)) {
    warnings.push(`${label}节点「${text}」的符号 ${rawIcon} 已回退为默认手绘符号`);
  }
  const tone = raw.tone === 'accent' ? 'accent' : 'ink';
  const size = Number.isFinite(raw.size) ? Math.max(0.65, Math.min(1.45, Number(raw.size))) : 1;
  const score = Number.isFinite(raw.score) ? Math.max(5, Math.min(100, Number(raw.score))) : undefined;
  const emphasis = raw.emphasis === true;

  let custom_paths;
  if (Array.isArray(raw.custom_paths) && raw.custom_paths.length) {
    const valid = raw.custom_paths.slice(0, 6).filter(validPathString);
    if (valid.length === raw.custom_paths.slice(0, 6).length) {
      custom_paths = valid;
    } else {
      warnings.push(`${label}节点「${text}」的自定义线稿路径格式不规范，已改用内置手绘符号`);
    }
  }

  return {
    id,
    label: text,
    ...(value ? { value } : {}),
    icon,
    tone,
    size,
    ...(score !== undefined ? { score } : {}),
    ...(emphasis ? { emphasis: true } : {}),
    ...(custom_paths ? { custom_paths } : {}),
  };
}

/**
 * 容错标准化路线 A 线稿分镜：
 * 个别越界时间或异常节点路径安全降级并写入 warnings，避免整单报废。
 */
export function normalizeLineartDrawing(raw, maxEnd = 600, warnings = []) {
  requireValue(object(raw), '绘图结果须为 JSON 对象。');
  const rawTopic = typeof raw.topic === 'string' ? raw.topic.replace(/[\r\n]+/g, ' ').trim() : '';
  const topic = cleanText(rawTopic, 20);
  if ([...rawTopic].length > 20) warnings.push('主题超过 20 字，已自动截断');
  requireValue(Array.isArray(raw.scenes) && raw.scenes.length > 0, '绘图结果至少需要一场有效分镜。');

  const limit = Number.isFinite(maxEnd) && maxEnd > 0 ? Math.min(600, maxEnd) : 600;
  const sorted = raw.scenes
    .slice(0, 16)
    .filter(object)
    .sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0));

  const scenes = [];
  let cursor = 0;
  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i];
    const label = `第 ${i + 1} 场`;
    let start = Number(item.start);
    let end = Number(item.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      warnings.push(`${label}缺少有效起止时间，已跳过`);
      continue;
    }
    if (start < cursor) {
      warnings.push(`${label}起点与前场重叠，已自动顺延`);
      start = cursor;
    }
    if (end > limit) {
      warnings.push(`${label}终点超过视频时长，已自动裁齐`);
      end = limit;
    }
    if (end - start < 0.25) {
      warnings.push(`${label}时长短于 0.25 秒，已跳过`);
      continue;
    }
    const title = cleanText(item.title ?? '', 16);
    if (!title) {
      warnings.push(`${label}缺少标题，已跳过`);
      continue;
    }
    const note = cleanText(item.note ?? '', 34);
    const rawNodes = Array.isArray(item.nodes) ? item.nodes.slice(0, 5) : [];
    const nodes = rawNodes.map((n, idx) => normalizeNode(n, idx, warnings, label)).filter(Boolean);
    if (!nodes.length) {
      warnings.push(`${label}缺少有效图形节点，已跳过`);
      continue;
    }
    // 保证节点 id 唯一
    const usedIds = new Set();
    for (let idx = 0; idx < nodes.length; idx++) {
      if (usedIds.has(nodes[idx].id)) nodes[idx].id = `n${idx + 1}_${i + 1}`;
      usedIds.add(nodes[idx].id);
    }

    let layout = typeof item.layout === 'string' ? item.layout.trim().toLowerCase() : '';
    if (!LAYOUTS.includes(layout)) {
      layout = nodes.length === 2 ? 'compare' : 'flow';
      if (item.layout) warnings.push(`${label}版式 ${item.layout} 不受支持，已自动匹配 ${layout}`);
    }

    const rawLinks = Array.isArray(item.links) ? item.links.slice(0, 6) : [];
    const links = [];
    for (const rawLink of rawLinks) {
      if (!object(rawLink)) continue;
      const from = typeof rawLink.from === 'string' ? rawLink.from.trim() : '';
      const to = typeof rawLink.to === 'string' ? rawLink.to.trim() : '';
      if (!usedIds.has(from) || !usedIds.has(to) || from === to) {
        warnings.push(`${label}存在指向无效节点的连线，已忽略`);
        continue;
      }
      const linkLabel = cleanText(rawLink.label ?? '', 8);
      const tone = rawLink.tone === 'ink' ? 'ink' : 'accent';
      const style = ['straight', 'curve', 'dashed'].includes(rawLink.style) ? rawLink.style : 'curve';
      links.push({ from, to, ...(linkLabel ? { label: linkLabel } : {}), tone, style });
    }

    cursor = end;
    scenes.push({
      start: Number(start.toFixed(3)),
      end: Number(end.toFixed(3)),
      title,
      note,
      layout,
      nodes,
      links,
    });
  }

  requireValue(scenes.length > 0, '模型返回的线稿分镜均不可用，请重试。');
  return { topic, scenes };
}

export function checkedScenes(scenes, maxEnd = 600) {
  requireValue(Array.isArray(scenes) && scenes.length <= 16, '绘图场景须为数组，最多 16 场。');
  let previousEnd = 0;
  return scenes.map((scene, index) => {
    const label = `场景 ${index + 1}`;
    requireValue(object(scene) && bounded(scene.start, previousEnd, maxEnd) && bounded(scene.end, scene.start + 0.2, maxEnd), `${label}时间越界、重叠或短于 0.2 秒。`);
    requireValue(typeof scene.title === 'string' && scene.title.trim() && [...scene.title.trim()].length <= 16 && !/[\r\n]/.test(scene.title), `${label}标题须为 1～16 字。`);
    requireValue(typeof (scene.note ?? '') === 'string' && [...(scene.note ?? '')].length <= 34 && !/[\r\n]/.test(scene.note ?? ''), `${label}说明最多 34 字。`);
    requireValue(LAYOUTS.includes(scene.layout), `${label}版式须为 ${LAYOUTS.join(' / ')}。`);
    requireValue(Array.isArray(scene.nodes) && scene.nodes.length >= 1 && scene.nodes.length <= 5, `${label}需要 1～5 个图形节点。`);
    previousEnd = scene.end;
    const ids = new Set();
    const nodes = scene.nodes.map((node, nodeIdx) => {
      const item = `${label}的节点 ${nodeIdx + 1}`;
      requireValue(object(node) && typeof node.id === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(node.id) && !ids.has(node.id), `${item}缺少唯一标识。`);
      ids.add(node.id);
      requireValue(typeof node.label === 'string' && node.label.trim() && [...node.label.trim()].length <= 14 && !/[\r\n]/.test(node.label), `${item}名称须为 1～14 字。`);
      const value = node.value ?? '';
      requireValue(typeof value === 'string' && [...value].length <= 14 && !/[\r\n]/.test(value), `${item}数值标注最多 14 字。`);
      const icon = node.icon ?? 'spark';
      requireValue(ICON_NAMES.includes(icon), `${item}符号不受支持。`);
      const tone = node.tone ?? 'ink';
      requireValue(['ink', 'accent'].includes(tone), `${item}颜色须为 ink 或 accent。`);
      const size = node.size ?? 1;
      requireValue(bounded(size, 0.65, 1.45), `${item}比例须在 0.65～1.45 内。`);
      if (node.score !== undefined) requireValue(bounded(node.score, 5, 100), `${item}柱高分值须在 5～100 内。`);
      if (node.custom_paths !== undefined) {
        requireValue(Array.isArray(node.custom_paths) && node.custom_paths.length <= 6 && node.custom_paths.every(validPathString), `${item}含有无效的自定义 SVG 路径。`);
      }
      return {
        id: node.id,
        label: node.label.trim(),
        ...(value.trim() ? { value: value.trim() } : {}),
        icon,
        tone,
        size,
        ...(node.score !== undefined ? { score: node.score } : {}),
        ...(node.emphasis === true ? { emphasis: true } : {}),
        ...(node.custom_paths?.length ? { custom_paths: node.custom_paths } : {}),
      };
    });
    const rawLinks = scene.links ?? [];
    requireValue(Array.isArray(rawLinks) && rawLinks.length <= 6, `${label}最多 6 条连接箭头。`);
    const links = rawLinks.map((link, linkIdx) => {
      const item = `${label}的箭头 ${linkIdx + 1}`;
      requireValue(object(link) && ids.has(link.from) && ids.has(link.to) && link.from !== link.to, `${item}起止节点无效。`);
      const text = link.label ?? '';
      requireValue(typeof text === 'string' && [...text].length <= 8 && !/[\r\n]/.test(text), `${item}标注最多 8 字。`);
      const tone = link.tone ?? 'accent';
      requireValue(['ink', 'accent'].includes(tone), `${item}颜色须为 ink 或 accent。`);
      const style = link.style ?? 'curve';
      requireValue(['straight', 'curve', 'dashed'].includes(style), `${item}线型须为 straight、curve 或 dashed。`);
      return { from: link.from, to: link.to, ...(text.trim() ? { label: text.trim() } : {}), tone, style };
    });
    return {
      start: scene.start,
      end: scene.end,
      title: scene.title.trim(),
      note: (scene.note ?? '').trim(),
      layout: scene.layout,
      nodes,
      links,
    };
  });
}

export function readGeminiDrawing(text, duration, warnings = []) {
  requireValue(typeof text === 'string' && text.length <= 250000, '线稿分镜 JSON 过长。');
  const source = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  let result;
  try { result = JSON.parse(source); } catch { throw Error('模型返回的线稿分镜不是有效 JSON。'); }
  return normalizeLineartDrawing(result, duration, warnings);
}
