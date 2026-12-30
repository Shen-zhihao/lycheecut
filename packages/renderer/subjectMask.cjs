// 只在本次渲染目录内展开当前片段用到的灰度帧，按解码画面的顺序写入。
const { randomUUID } = require('node:crypto');
const { closeSync, openSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { decodeSubjectFrame, validateSubjectMask } = require('./runtime/subjectMask.js');

function appendSubjectMaskInput(inputs, raw, { work, index, clip, projectFps, preparedReverse }) {
  if (typeof work !== 'string' || !work) throw Error('主体蒙版缺少渲染工作目录。');
  const mask = validateSubjectMask(raw, clip, projectFps);
  const { width, height, feather, inverted, mode } = mask;
  const offset = clip.in - mask.start;
  const count = clip.sourceDuration ?? clip.duration;
  const file = resolve(work, `subject-${randomUUID()}.gray`);
  const fd = openSync(file, 'wx', 0o600);
  try {
    // 普通倒放在合成后统一处理。已分块倒放的素材只需反向读取对应灰度帧。
    for (let frame = 0; frame < count; frame++) {
      const source = offset + (preparedReverse ? count - 1 - frame : frame);
      const bytes = decodeSubjectFrame(mask.frames[source], width, height);
      writeFileSync(fd, bytes);
    }
  } finally {
    closeSync(fd);
  }
  inputs.push(
    '-protocol_whitelist',
    'file',
    '-threads',
    '1',
    '-f',
    'rawvideo',
    '-pixel_format',
    'gray',
    '-video_size',
    `${width}x${height}`,
    '-framerate',
    String(projectFps),
    '-i',
    file
  );
  return { input: `[${index}:v:0]`, width, height, feather, inverted, mode };
}

// 以解码后的实际帧为尺寸参考，包含素材方向校正。主体与原画随后一起变速和变换。
function appendSubjectMask(graph, input, subject, index) {
  const { width, height, feather, inverted, mode } = subject;
  const base = `[subjectBase${index}]`;
  const copy = `[subjectCopy${index}]`;
  const reference = `[subjectSize${index}]`;
  const matte = `[subjectMatte${index}]`;
  const effect = `[subjectEffect${index}]`;
  const output = `[subjectOut${index}]`;
  graph.push(`${input}split=3${base}${copy}${reference}`);
  let gray = subject.input;
  if (feather) {
    gray = `[subjectSoft${index}]`;
    graph.push(`${subject.input}gblur=sigma=${(Math.min(width, height) * feather) / 1200}:steps=3${gray}`);
  }
  const filters = ['scale=rw:rh:flags=bilinear:shortest=1', 'format=gray'];
  if (inverted) filters.push('negate');
  if (mode === 'blur') filters.push('format=gbrap');
  graph.push(gray + reference + filters.join(',') + matte);
  if (mode === 'cutout') {
    const alpha = `[subjectAlpha${index}]`;
    graph.push(
      `${copy}alphaextract${alpha}`,
      `${alpha}${matte}lut2=c0='round(x*y/255)':shortest=1${effect}`,
      `${base}${effect}alphamerge=shortest=1,format=rgba${output}`
    );
  } else {
    // 预乘后模糊，避免不可见像素染色。只替换 RGB，透明度沿用原片。
    graph.push(
      `${copy}format=gbrap16le,premultiply=inplace=1,gblur=sigma=8:steps=3,unpremultiply=inplace=1,format=gbrap${effect}`,
      `${base}${effect}${matte}maskedmerge=planes=7,format=rgba${output}`
    );
  }
  return output;
}

module.exports = { appendSubjectMaskInput, appendSubjectMask };
