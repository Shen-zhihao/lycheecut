/** 模板导出分块与续渲身份：纯函数，不访问文件、浏览器或媒体进程。 */
const DEFAULT_CHUNK_SECONDS = 15;
// 长片最多 40 块：块越小，失败重做的窗口越短，但进程启动和拼接开销也越多。
const MAX_CHUNKS = 40;

function planChunks({ frames, fps, seconds = DEFAULT_CHUNK_SECONDS } = {}) {
  if (!Number.isSafeInteger(frames) || frames < 1) throw new Error('帧数无效');
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('帧率无效');
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('分段时长无效');
  const bySeconds = Math.max(1, Math.round(seconds * fps));
  const byLimit = Math.ceil(frames / MAX_CHUNKS);
  const size = Math.max(bySeconds, byLimit);
  const chunks = [];
  for (let first = 0, index = 0; first < frames; first += size, index++)
    chunks.push({ index, first, endExclusive: Math.min(frames, first + size), count: Math.min(frames, first + size) - first });
  return chunks;
}

function laneChunks(chunks, lanes) {
  if (!Array.isArray(chunks) || !chunks.length) throw new Error('分段列表无效');
  if (!Number.isSafeInteger(lanes) || lanes < 1) throw new Error('编码通道无效');
  const lists = Array.from({ length: Math.min(lanes, chunks.length) }, () => []);
  chunks.forEach((chunk, index) => lists[index % lists.length].push(chunk));
  return lists;
}

// 只允许复用同一模板、参数、素材、画幅和编码格式的分段；
// 后端不同会让分段码流参数不一致，不能直接无重编码拼接。
function chunkIdentityMatches(previous, current) {
  if (!previous || typeof previous !== 'object' || !current) return false;
  for (const key of ['template', 'templateVersion', 'templateHash', 'format', 'jpegQuality', 'backend'])
    if (key in current && previous[key] !== current[key]) return false;
  if (!previous.canvas || JSON.stringify(previous.canvas) !== JSON.stringify(current.canvas)) return false;
  if (previous.paramsSha256 !== current.paramsSha256) return false;
  const before = previous.inputs || {}, after = current.inputs || {};
  const ids = Object.keys(after);
  if (Object.keys(before).length !== ids.length) return false;
  for (const id of ids) if (before[id]?.sourceSha256 !== after[id]?.sourceSha256) return false;
  return true;
}

module.exports = { DEFAULT_CHUNK_SECONDS, MAX_CHUNKS, planChunks, laneChunks, chunkIdentityMatches };
