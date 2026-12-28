export type EpisodeRange = { first: number; last: number; parent: boolean; sameFolder?: boolean; source?: string };
export type EpisodeAccess = { generation: string; source: string; output: string; phone?: string };
export type EpisodeResult = { id: string; revision: string; name: string; path: string; frames: number; width: number; height: number; fullDecode: true };

export function episodeIntent(input: string): EpisodeRange | string | undefined {
  const normalized = input.trim().normalize('NFKC');
  const source = normalized.match(/《([^》]+)》/u)?.[1] ?? normalized.match(/\/[^，,。；;\n]*?(?=里面|里的|下的|中的|[，,。；;\s]|$)/u)?.[0];
  const text = source ? normalized.replace(source, '') : normalized;
  const invalid = '请明确要拼接的连续集数，例如「把第4到8集拼接，输出到上层目录」。';
  if (!/(拼接|合并|连播|接起来|拼成|合成)/u.test(normalized) || !/\d\s*集/u.test(normalized)) return;
  if (normalized.includes('/') && !/\d\s*集/u.test(text)) return invalid;
  if (!/(拼接|合并|连播|接起来|拼成|合成)/u.test(text)) return;
  if (/怎么|如何|什么|能否|可否|是否|可以吗|[吗呢?]$|不要拼|别拼|暂不|不想|取消|脚本|教程|示例|预告|混剪|花絮|精剪|解说/u.test(text)) return;
  const ranges = [...text.matchAll(/第?\s*(\d+)\s*集?\s*[-~—–至到]\s*第?\s*(\d+)\s*集/gu)];
  if (ranges.length !== 1) return invalid;
  const [range, start, end] = ranges[0];
  const first = Number(start), last = Number(end);
  if (first < 1 || last <= first || last > 9999 || last - first >= 100) return invalid;
  const rest = text.replace(range, '').replace(/[《》\s,。!、]/gu, '').replace('里的', '');
  const extra = rest.replace(/再走一遍测试|还是那个目录|还是原目录|麻烦|请|帮我|给我|直接|将|把|按顺序|顺序|依次|完整|视频|里面的?|中的|下的|这个目录|当前目录|本地|本机|拼接|合并|合成|连播|拼成|接起来|成一条|成一个|一条|一个|一下|起来|并|然后|输出|导出|保存|到|上层目录|上一级目录|上级目录|父目录|授权目录|上层文件夹|的/gu, '');
  const parent = /上层|上一级|上级|父目录/u.test(rest);
  const sameFolder = /(?:到|导出|输出|保存)(?:当前|这个)目录/u.test(rest);
  if (extra || (source && /(?:导出|输出|保存)到?\s*\//u.test(normalized)) || (parent && sameFolder)) return invalid;
  return { first, last, parent, ...(sameFolder ? { sameFolder } : {}), ...(source ? { source } : {}) };
}

export function parseEpisodeAccess(value: unknown): EpisodeAccess | undefined {
  if (value === null) return;
  if (!value || typeof value !== 'object' || !('generation' in value) || typeof value.generation !== 'string' || !value.generation ||
    !('source' in value) || typeof value.source !== 'string' || !value.source.startsWith('/') ||
    !('output' in value) || typeof value.output !== 'string' || !value.output.startsWith('/')) throw Error('目录授权状态无法核对。');
  const phone = 'phone' in value && typeof value.phone === 'string' ? value.phone : undefined;
  return { generation: value.generation, source: value.source, output: value.output, phone };
}

export function parseEpisodeResult(value: unknown): EpisodeResult {
  if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string' || !value.id ||
    !('revision' in value) || typeof value.revision !== 'string' || !value.revision ||
    !('name' in value) || typeof value.name !== 'string' || !value.name ||
    !('path' in value) || typeof value.path !== 'string' || !value.path.startsWith('/') || !value.path.endsWith('.mp4') ||
    !('frames' in value) || typeof value.frames !== 'number' || !Number.isSafeInteger(value.frames) || value.frames < 1 ||
    !('width' in value) || typeof value.width !== 'number' || !Number.isSafeInteger(value.width) || value.width < 1 ||
    !('height' in value) || typeof value.height !== 'number' || !Number.isSafeInteger(value.height) || value.height < 1 ||
    !('fullDecode' in value) || value.fullDecode !== true) throw Error('拼接结果待核对，请检查工程和目标目录。');
  const { id, revision, name, path, frames, width, height } = value;
  return { id, revision, name, path, frames, width, height, fullDecode: true };
}
