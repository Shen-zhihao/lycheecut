// 只读取用户选择的 SRT 文件，将成片时码还原为工程源时码，保留原文与显式换行。
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { TimeMap } from '@/pages/smartEdit/lib/timelineInteraction/runtime';

type Caption = EditorController['editing']['captions'][number];

function parseTimestamp(stamp: string, position: string) {
  const match = /^(\d{2}):([0-5]\d):([0-5]\d)[,.](\d{3})$/.exec(stamp);
  if (!match) throw Error(position + '时码应为 00:00:00,000 格式。');
  const [, hours, minutes, seconds, millis] = match;
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) + Number(millis) / 1000;
}

export async function readSrtFile(file: File, timeMap: TimeMap, fps: number): Promise<Caption[]> {
  if (!/\.srt$/i.test(file.name)) throw Error('请选择扩展名为 .srt 的 SRT 字幕文件。');
  if (file.size > 16 * 1024 * 1024) throw Error('SRT 文件不能超过 16 MB，请拆分后再导入。');
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw Error('无法读取字幕文件，请确认文件可用后重新选择。');
  }
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8';
  const encodingError = '字幕编码无效，请另存为 UTF-8 或带 BOM 的 UTF-16 文件。';
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw Error(encodingError);
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFD]/.test(text)) throw Error(encodingError);
  const captions: Caption[] = [];
  // 与 timelineProjection 一致，成片片尾按整帧取近，字幕起止按首个可显示帧向上取整。
  const totalFrames = Math.max(1, Math.round(timeMap.duration * fps));
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let cursor = 0;
  let previousFrame = -1;
  while (cursor < lines.length) {
    if (!lines[cursor].trim()) {
      cursor++;
      continue;
    }
    if (captions.length === 2000) throw Error('每条语言轨最多 2000 句，请拆分文件后再导入。');
    const position = '第 ' + (captions.length + 1) + ' 句字幕';
    if (/^\d+$/.test(lines[cursor].trim())) cursor++;
    const range = lines[cursor++]?.split('-->').map((stamp) => stamp.trim());
    if (range?.length !== 2) throw Error(position + '缺少起止时码。');
    const start = parseTimestamp(range[0], position);
    const end = parseTimestamp(range[1], position);
    if (end > timeMap.duration + 1e-6) throw Error(position + '超出当前成片片尾，请核对时间。');
    const firstFrame = Math.ceil(start * fps - 1e-6);
    if (Math.min(totalFrames, Math.ceil(end * fps - 1e-6)) <= firstFrame)
      throw Error(position + '结束须晚于开始，并至少显示一帧。');
    if (firstFrame <= previousFrame) throw Error(position + '须按时间顺序排列，不能在同一帧同时起句。');
    previousFrame = firstFrame;
    const first = cursor;
    while (cursor < lines.length && lines[cursor].trim()) {
      if (/^\s*\d+:\d+:[^\s]*\s*-->/.test(lines[cursor])) throw Error(position + '与下一句之间缺少空行。');
      cursor++;
    }
    const content = lines.slice(first, cursor).join('\n');
    if (!content) throw Error(position + '缺少正文。');
    if (content.length > 2000) throw Error(position + '正文超过 2000 个字符，请拆成多句。');
    captions.push({
      id: 'srt_' + (captions.length + 1),
      start: timeMap.toSource(start),
      end: timeMap.toSource(end),
      text: content,
    });
  }
  if (!captions.length) throw Error('文件中没有可导入的字幕。');
  return captions;
}
