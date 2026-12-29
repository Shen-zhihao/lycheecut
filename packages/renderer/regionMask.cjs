// 在全画幅 RGBA 图层上栅格化钢笔路径，只在选区内调整颜色或裁切原透明度。
const { randomUUID } = require('node:crypto');
const { openSync, closeSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { gradeFilters } = require('./clipGrade.cjs');
const { sampleMask, validateRegionMask } = require('./runtime/regionMask.js');

// ASS 以百分之一秒计时。把切换点放在相邻两帧之间，避免 24/60 fps 的毫秒取整误差。
function time(tick, fps) {
  const units = Math.max(0, Math.round(((tick - 0.5) * 100) / fps));
  const digits = (n) => String(Math.floor(n) % 60).padStart(2, '0');
  return `${Math.floor(units / 360000)}:${digits(units / 6000)}:${digits(units / 100)}.${String(units % 100).padStart(2, '0')}`;
}

function vectorMask(mask, { width, height, clock, map, clip, fps, work, index }) {
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
YCbCr Matrix: None
[V4+ Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding
Style: Default,Arial,10,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
[Events]
Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
`;
  // 只用数值绘制矢量，不读取素材路径。p5 的单位是 1/16 像素。
  function pathAt(tick) {
    // 从实际输出帧还原工程源帧，再以片头为零。素材入点、倒放与变换关键帧偏移均不参与。
    const local = map.toSource((clock.first + tick) / fps) * clock.projectFps - clip.start;
    if (!Number.isFinite(local)) throw Error('蒙版源帧映射无效。');
    // 消除秒与帧互转的浮点尾数，否则移动片段会让临界坐标落到相邻的子像素。
    const frame = Math.abs(local - Math.round(local)) < 1e-7 ? Math.round(local) : local;
    const localFrame = Math.max(0, Math.min(clip.duration - 1, frame));
    const [start, ...rest] = sampleMask(mask, localFrame).map(
      ({ x, y }) => `${Math.round((x * width * 16) / 100)} ${Math.round((y * height * 16) / 100)}`
    );
    return `m ${start} l ${rest.join(' ')}`;
  }

  // 同一目录中预览、分段与成片可分别构图，不能覆盖尚未消费的路径。
  const file = `region-${index}-${randomUUID()}.ass`;
  let start = 0;
  let current = pathAt(0);
  const animated = mask.keyframes?.length > 1;
  const descriptor = openSync(join(work, file), 'wx', 0o600);
  try {
    // 相邻相同路径只写一次，长动画分批落盘，不在内存中保留全片逐帧指令。
    let rows = header;
    for (let tick = animated ? 1 : clock.frames; tick <= clock.frames; tick++) {
      const next = tick === clock.frames ? undefined : pathAt(tick);
      if (next === current) continue;
      rows += `Dialogue: 0,${time(start, fps)},${time(tick, fps)},Default,,0,0,0,,{\\pos(0,0)\\p5}${current}\n`;
      if (rows.length >= 65536 || tick === clock.frames) {
        writeFileSync(descriptor, rows);
        rows = '';
      }
      start = tick;
      current = next;
    }
  } finally {
    closeSync(descriptor);
  }
  return file;
}

function appendRegionMask(options) {
  const { graph, input, width, height, index, clip, clock, fps, work } = options;
  const mask = validateRegionMask(options.mask);
  if (
    typeof input !== 'string' ||
    !/^\[[a-zA-Z0-9_:-]+\]$/.test(input) ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    ![width, height, clock.frames, clock.projectFps, fps, clip.duration].every(
      (n) => Number.isSafeInteger(n) && n > 0
    ) ||
    ![clip.start, clock.first].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    fps > 60 ||
    typeof work !== 'string' ||
    !work
  )
    throw Error('蒙版渲染尺寸、时钟或图层无效。');
  if (mask.keyframes?.some((key) => key.frame >= clip.duration)) throw Error('蒙版关键帧须位于片段内。');

  const blur = mask.blur ?? 16;
  const grade =
    mask.mode === 'grade' ? gradeFilters({ exposure: mask.exposure, saturation: mask.saturation }) : [];
  if ((mask.mode === 'blur' && !blur) || (mask.mode === 'grade' && !grade.length)) return input;

  const file = vectorMask(mask, options);
  // 复用输入的每一帧及其 PTS，即使上游已裁短也不会延长图层。清空原 Alpha 后只画矢量。
  const source = `[regionSource${index}]`;
  const short = Math.min(width, height);
  const filters = [
    'lutrgb=a=0',
    `ass=${file}:alpha=1`,
    'alphaextract',
    // 抗锯齿保留斜边的部分覆盖，整像素边界消除矢量栅格化带来的细缝。
    "lut=y='if(gte(val,220),255,val)'",
  ];
  if (mask.feather) filters.push(`gblur=sigma=${(short * mask.feather) / 1200}:steps=3`);
  if (mask.inverted) filters.push('negate');
  const matte = `[regionMatte${index}]`;
  const base = `[regionBase${index}]`;
  const copy = `[regionCopy${index}]`;
  const effect = `[regionEffect${index}]`;
  const out = `[regionOut${index}]`;
  graph.push(`${input}split=3${base}${copy}${source}`);

  if (mask.mode === 'cutout') {
    const alpha = `[regionAlpha${index}]`;
    graph.push(
      source + filters.join(',') + matte,
      `${copy}alphaextract${alpha}`,
      `${alpha}${matte}blend=all_mode=multiply:shortest=1${effect}`,
      `${base}${effect}alphamerge=shortest=1,format=rgba${out}`
    );
  } else {
    // 先预乘再模糊，防止透明区的隐藏颜色污染边缘。只合并 RGB，Alpha 始终取原图。
    const adjustments =
      mask.mode === 'grade'
        ? grade
        : [
            'format=gbrap16le',
            'premultiply=inplace=1',
            `gblur=sigma=${(short * blur) / 1080}:steps=3`,
            'unpremultiply=inplace=1',
          ];
    graph.push(
      source + filters.join(',') + ',format=gbrap' + matte,
      `${copy}${adjustments.join(',')},format=gbrap${effect}`,
      `${base}${effect}${matte}maskedmerge=planes=7,format=rgba${out}`
    );
  }
  return out;
}

module.exports = { appendRegionMask };
