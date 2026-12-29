// 只读本轮 16 kHz 单声道 PCM，按 10 毫秒测量能量。声学锚点和可安全下刀的静音分开记录。
'use strict';
const fs = require('node:fs');
const { quietThreshold } = require('./stereoLevels.cjs');

function speechEnergy(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, header, 0, header.length, 0);
    if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE')
      throw Error('转写音频头无效');
    let offset = 12,
      pcm = false;
    while (offset + 8 <= bytes) {
      const type = header.toString('ascii', offset, offset + 4),
        size = header.readUInt32LE(offset + 4);
      offset += 8;
      if (type === 'fmt ' && size >= 16 && offset + 16 <= bytes) {
        pcm =
          header.readUInt16LE(offset) === 1 &&
          header.readUInt16LE(offset + 2) === 1 &&
          header.readUInt32LE(offset + 4) === 16000 &&
          header.readUInt16LE(offset + 14) === 16;
      }
      if (
        type === 'data' &&
        pcm &&
        size > 0 &&
        size <= 3600 * 32000 &&
        size + offset <= fs.fstatSync(fd).size
      ) {
        const levels = [];
        const block = Buffer.alloc(320 * 100);
        for (let pos = 0; pos + 320 <= size; pos += block.length) {
          const length = Math.min(block.length, size - pos);
          if (fs.readSync(fd, block, 0, length, offset + pos) !== length) throw Error('转写音频不完整');
          for (let start = 0; start + 320 <= length; start += 320) {
            let power = 0;
            for (let i = start; i < start + 320; i += 2) power += block.readInt16LE(i) ** 2;
            levels.push(Math.sqrt(power / 160) / 32768);
          }
        }
        const quiet = quietThreshold(levels);
        const silence = [];
        let from = 0;
        for (let i = 0; i <= levels.length; i++) {
          if (i < levels.length && levels[i] < quiet) continue;
          if (i - from >= 7) silence.push({ start: from / 100, end: i / 100 });
          from = i + 1;
        }
        return { levels, quiet, silence };
      }
      offset += size + (size % 2);
    }
    throw Error('本地转写音频格式不支持');
  } finally {
    fs.closeSync(fd);
  }
}

// 连续发音在相邻 DTW 点间找能量谷，长停顿的两侧分别保留尾音和起音。
function boundary(left, right, energy) {
  const { levels, quiet } = energy;
  const middle = (left + right) / 2;
  let best = Infinity,
    split = Math.round(middle);
  const padding = Math.max(1, Math.min(5, Math.floor((right - left) / 4)));
  for (let i = left + padding; i <= right - padding; i++) {
    const level = (levels[i - 1] + levels[i] + levels[i + 1]) / 3;
    const score =
      level * (1 + Math.abs(i - middle) / (right - left)) + (quiet * Math.abs(i - middle)) / (right - left);
    if (score < best) {
      best = score;
      split = i;
    }
  }
  let from = split,
    to = split;
  while (from > left + padding && levels[from - 1] < quiet) from--;
  while (to < right - padding && levels[to] < quiet) to++;
  return to - from >= 10 ? [from + 3, to - 3] : [split, split];
}

function alignTokens(tokens, text, previousEnd, energy) {
  if (!energy || tokens.length < 2 || !Number.isFinite(previousEnd)) return;
  const units = [];
  for (const token of tokens) {
    const previous = units.at(-1);
    if (previous && /^[\p{P}\s]+$/u.test(token.text)) {
      previous.text += token.text.trim();
      continue;
    }
    const point = token.t_dtw;
    if (
      !Number.isSafeInteger(point) ||
      point < 0 ||
      point >= energy.levels.length ||
      !Number.isFinite(token.p) ||
      token.p < 0 ||
      token.p > 1
    )
      return;
    if (previous && point < previous.point) return;
    const latin =
      previous && !/^\s/u.test(token.text) && /[a-z]$/i.test(previous.text) && /^[a-z]/i.test(token.text);
    if (previous && (latin || point - previous.point < 5)) {
      previous.text += token.text;
      previous.p = Math.min(previous.p, token.p);
      if (!latin) previous.unresolved = true;
    } else {
      units.push({ text: token.text.trim(), point, p: token.p });
    }
  }
  const normalized = (value) => value.replace(/\s/gu, '');
  if (
    units.length < 2 ||
    normalized(units.map((u) => u.text).join('')) !== normalized(text) ||
    units[0].point < previousEnd * 100 - 16 ||
    units.some((u, i) => i && u.point - units[i - 1].point < 5)
  )
    return;
  const start = Math.max(Math.ceil(previousEnd * 100 - 1e-7), units[0].point - 12);
  const end = Math.min(energy.levels.length, units.at(-1).point + 16);
  const bounds = units.slice(1).map((u, i) => boundary(units[i].point, u.point, energy));
  const result = [];
  for (const [index, unit] of units.entries()) {
    const from = bounds[index - 1]?.[1] ?? start,
      to = bounds[index]?.[0] ?? end;
    if (to <= from || unit.point >= to) return;
    if (unit.point < from) unit.unresolved = true;
    // 轻声尾字可能没有明显峰值，要求连续可听的帧和高置信声学点同时存在。
    let voiced = 0;
    const audible = energy.levels.slice(from, to).some((level) => {
      voiced = level > energy.quiet ? voiced + 1 : 0;
      return voiced >= 3 && (unit.p >= 0.9 || level > energy.quiet * 2);
    });
    result.push({
      start: from / 100,
      end: to / 100,
      text: unit.text,
      level:
        !unit.unresolved && audible && unit.p >= 0.15 && to - from >= 5 && to - from <= 150
          ? 'token'
          : 'segment',
    });
  }
  return result;
}
module.exports = { speechEnergy, alignTokens };
