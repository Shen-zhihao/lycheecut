// 以素材帧存储无损八位遮罩。连续区段用游程，发丝等细节用原始字节。
const limit = 8 * 1024 * 1024;
const fields = ['version', 'width', 'height', 'start', 'frames', 'feather', 'inverted', 'mode'];
const invalid = '主体遮罩数据无效，请重新分析原片段。';
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;

function size(width, height) {
  if (!integer(width, 16, 512) || !integer(height, 16, 512)) throw Error(invalid);
  return width * height;
}

export function encodeSubjectFrame(bytes) {
  if (!(bytes instanceof Uint8Array) || !integer(bytes.length, 1, 512 * 512)) throw Error(invalid);
  const packed = [];
  let start = 0;
  function literal(end) {
    while (start < end) {
      const count = Math.min(128, end - start);
      packed.push(count - 1, ...bytes.subarray(start, start + count));
      start += count;
    }
  }
  for (let index = 0; index < bytes.length;) {
    const value = bytes[index];
    let end = index + 1;
    while (end < bytes.length && bytes[end] === value) end++;
    const count = end - index;
    if (count >= 3) {
      literal(index);
      if (count < 130) packed.push(count + 125, value);
      else packed.push(255, count & 255, (count >> 8) & 255, count >> 16, value);
      start = end;
    }
    index = end;
  }
  literal(bytes.length);
  let binary = '';
  for (let index = 0; index < packed.length; index += 8192)
    binary += String.fromCharCode(...packed.slice(index, index + 8192));
  // 归档会拒绝以斜线开头的外部资源引用，遮罩只使用 URL 安全的 Base64 字母表。
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_');
}

function unpack(value, count, pixels) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > count * 2 ||
    value.length % 4 !== 0 ||
    /[^A-Za-z0-9_=-]/.test(value)
  )
    throw Error(invalid);
  const encoded = value.replaceAll('-', '+').replaceAll('_', '/');
  let data;
  try {
    data = atob(encoded);
  } catch {
    throw Error(invalid);
  }
  if (btoa(data) !== encoded) throw Error(invalid);
  let position = 0;
  for (let i = 0; i < data.length;) {
    const op = data.charCodeAt(i++);
    if (op < 128) {
      const end = i + op + 1;
      if (end > data.length || position + op + 1 > count) throw Error(invalid);
      if (pixels) for (; i < end; i++) pixels[position++] = data.charCodeAt(i);
      else {
        position += op + 1;
        i = end;
      }
    } else {
      let run = op - 125;
      if (op === 255) {
        run = data.charCodeAt(i++) + data.charCodeAt(i++) * 256 + data.charCodeAt(i++) * 65536;
        if (run < 130) throw Error(invalid);
      }
      if (i >= data.length || position + run > count) throw Error(invalid);
      pixels?.fill(data.charCodeAt(i), position, position + run);
      i++;
      position += run;
    }
  }
  if (position !== count) throw Error(invalid);
}

export function decodeSubjectFrame(encoded, width, height) {
  const pixels = new Uint8Array(size(width, height));
  unpack(encoded, pixels.length, pixels);
  return pixels;
}

export function subjectCovers(mask, clip) {
  const used = clip.sourceDuration ?? clip.duration;
  return (
    integer(clip.in, mask.start, 216000) &&
    integer(used, 1, mask.frames.length) &&
    clip.in + used <= mask.start + mask.frames.length
  );
}

export function validateSubjectMask(raw, clip, fps = 60) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(raw)) ||
    Object.keys(raw).length !== fields.length ||
    !fields.every((key) => Object.hasOwn(raw, key)) ||
    raw.version !== 1 ||
    ![24, 25, 30, 50, 60].includes(fps) ||
    !integer(raw.start, 0, 3600 * fps) ||
    !Number.isFinite(raw.feather) ||
    raw.feather < 0 ||
    raw.feather > 100 ||
    typeof raw.inverted !== 'boolean' ||
    !['cutout', 'blur'].includes(raw.mode) ||
    !Array.isArray(raw.frames) ||
    !integer(raw.frames.length, 1, 12 * fps) ||
    raw.start + raw.frames.length > 3600 * fps
  )
    throw Error(invalid);
  const count = size(raw.width, raw.height);
  let remaining = limit;
  for (const frame of raw.frames) {
    if (typeof frame !== 'string' || frame.length > remaining) throw Error(invalid);
    remaining -= frame.length;
    unpack(frame, count);
  }
  if (clip && !subjectCovers(raw, clip)) throw Error('素材超出主体遮罩的分析范围，请先移除遮罩或缩短片段。');
  return raw;
}

export function trimSubjectMask(mask, start, duration) {
  if (!subjectCovers(mask, { in: start, duration })) throw Error(invalid);
  const offset = start - mask.start;
  return { ...mask, start, frames: mask.frames.slice(offset, offset + duration) };
}
