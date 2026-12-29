// 把图文栅格化为单帧透明图层，再按工程时钟合成。所有文件名均由渲染器指定。
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { toolIdentity } = require('./media-encoding.cjs');
const { validateGraphics, graphicMotionFrames } = require('./runtime/graphics.js');

const fontFile = path.resolve(__dirname, '../templates/_shared/fonts/NotoSansSC-Variable.ttf');
const fontName = 'graphic-font.ttf';
let font;
let checkedTool;

function notReady(message) {
  return Object.assign(Error(message), { code: 'not_ready' });
}

// 随包 Noto Sans SC 的 Unicode 全字符映射使用 OpenType cmap 格式 12。
// 直接检查覆盖范围，避免 drawtext 对缺字静默绘制方框或换用系统字体。
function graphicFont() {
  const stat = fs.statSync(fontFile, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw notReady('缺少图文配套字体，请修复本机运行组件。');
  if (font?.mtime === stat.mtimeMs && font.size === stat.size) return font;
  const bytes = fs.readFileSync(fontFile);
  for (let index = 0; index < bytes.readUInt16BE(4); index++) {
    const entry = 12 + index * 16;
    if (bytes.toString('ascii', entry, entry + 4) !== 'cmap') continue;
    const table = bytes.readUInt32BE(entry + 8);
    for (let record = 0; record < bytes.readUInt16BE(table + 2); record++) {
      const offset = table + 4 + record * 8;
      const map = table + bytes.readUInt32BE(offset + 4);
      if (bytes.readUInt16BE(offset) !== 0 || bytes.readUInt16BE(map) !== 12) continue;
      const count = bytes.readUInt32BE(map + 12);
      const ranges = bytes.subarray(map + 16, map + 16 + count * 12);
      font = {
        mtime: stat.mtimeMs,
        size: stat.size,
        digest: createHash('sha256').update(bytes).digest('hex'),
        ranges: Buffer.from(ranges),
      };
      return font;
    }
  }
  throw notReady('图文字体缺少字符映射，请修复本机运行组件。');
}

function checkText(text, ranges) {
  for (const character of text) {
    if (character === '\n') continue;
    const code = character.codePointAt(0);
    let first = 0;
    let last = ranges.length / 12;
    while (first < last) {
      const middle = (first + last) >> 1;
      if (ranges.readUInt32BE(middle * 12 + 4) < code) first = middle + 1;
      else last = middle;
    }
    const offset = first * 12;
    if (
      offset === ranges.length ||
      ranges.readUInt32BE(offset) > code ||
      ranges.readUInt32BE(offset + 8) + code - ranges.readUInt32BE(offset) === 0
    )
      throw Error(
        '图文配套字体缺少字符 U+' + code.toString(16).toUpperCase().padStart(4, '0') + '，请更换该字符。'
      );
  }
}

function graphicIdentity(graphics) {
  if (!graphics?.length) return;
  return graphics.some(visibleText) ? 'graphics-2:' + graphicFont().digest : 'graphics-1';
}

function visibleText(graphic) {
  return graphic.kind === 'text' && !graphic.disabled && graphic.opacity > 0;
}

// 预览分窗会延后真正的编码。提前报告组件和缺字问题，避免开始播放才无提示断流。
function requireGraphicText(graphics) {
  const titles = graphics?.filter(visibleText);
  if (!titles?.length) return;
  const { ranges } = graphicFont();
  for (const title of titles) checkText(title.text, ranges);
  const program = process.env.LIKEAI_FFMPEG || 'ffmpeg';
  const identity = toolIdentity(program);
  if (checkedTool !== identity) {
    const filters = spawnSync(program, ['-nostdin', '-hide_banner', '-filters'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    if (filters.status !== 0 || !/^\s*\S+\s+drawtext\s+V->V\b/m.test(filters.stdout))
      throw notReady('本机缺少图文文字合成组件，请检查运行组件后重试。');
    checkedTool = identity;
  }
}

function imagePath(assets, slot) {
  const asset = Object.hasOwn(assets, slot) && assets[slot];
  if (
    asset?.kind !== 'image' ||
    typeof asset.path !== 'string' ||
    !path.isAbsolute(asset.path) ||
    /^[\\/]{2}|[\r\n\0]/.test(asset.path) ||
    !fs.statSync(asset.path, { throwIfNoEntry: false })?.isFile()
  )
    throw Error('图文引用的图片素材无效或已丢失，请重新选择。');
  return asset.path;
}

// 在输出帧上做分段插值。输入已经通过图文校验，表达式不接受文件名或用户文本。
function trackedPosition(layer, axis, origin, length, toFrame) {
  if (!layer.motionPath) return String(origin);
  const samples = [];
  for (const key of layer.motionPath) {
    const tick = toFrame(layer.start + key.frame);
    const point = { tick, value: +(origin + (key[axis] * length) / 100).toFixed(6) };
    if (samples.at(-1)?.tick === tick) samples.pop();
    samples.push(point);
  }
  const parts = [];
  for (let i = 1; i < samples.length; i++) {
    const left = samples[i - 1],
      right = samples[i];
    const slope = (right.value - left.value) / (right.tick - left.tick);
    if (slope) parts.push(`(${+slope.toFixed(8)})*clip(n-${left.tick},0,${right.tick - left.tick})`);
  }
  return `round(${[samples[0].value, ...parts].join('+')})`;
}

function appendGraphics(job, options) {
  const { graph, inputs, width, height, fps, projectFps, map, total, work } = options;
  let { inputIndex, background } = options;
  const graphics = validateGraphics(job.timeline.graphics, projectFps);
  const frame = (source) =>
    source / projectFps >= map.sourceDuration ? total : Math.round(map.toOutput(source / projectFps) * fps);
  if (graphics.some(visibleText)) {
    requireGraphicText(graphics);
    const local = path.join(work, fontName);
    if (!fs.existsSync(local))
      fs.copyFileSync(fontFile, local, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
  }
  for (const [index, graphic] of graphics.entries()) {
    if (graphic.disabled || !graphic.opacity) continue;
    const start = frame(graphic.start);
    const finish = graphic.start + graphic.duration;
    const end = frame(finish);
    if (end <= start) continue;
    const boxWidth = Math.max(1, Math.round((width * graphic.width) / 100));
    const boxHeight = Math.max(1, Math.round((height * graphic.height) / 100));
    const left = Math.round((width * graphic.x) / 100 - boxWidth / 2);
    const top = Math.round((height * graphic.y) / 100 - boxHeight / 2);
    const filters = [];
    if (graphic.kind === 'image') {
      const file = imagePath(job.assets, graphic.asset);
      inputs.push(
        '-protocol_whitelist',
        'file',
        '-threads',
        '1',
        '-f',
        'image2',
        '-pattern_type',
        'none',
        '-framerate',
        String(fps),
        '-i',
        file
      );
      // 极宽或极高的静图缩入小预览时，等比缩放的短边可能舍入为零。
      const fitWidth = `max(1,min(${boxWidth},round(${boxHeight}*iw/ih)))`;
      const fitHeight = `max(1,min(${boxHeight},round(${boxWidth}*ih/iw)))`;
      filters.push(
        `[${inputIndex++}:v:0]trim=end_frame=1`,
        `scale='${fitWidth}':'${fitHeight}'`,
        'format=rgba',
        'setsar=1',
        `pad=${boxWidth}:${boxHeight}:(ow-iw)/2:(oh-ih)/2:color=black@0`
      );
    } else {
      const fill = graphic.kind === 'text' ? (graphic.background ?? 'black@0') : graphic.color;
      // 低清预览先按工程尺寸描字再缩成目标图层，避免最小一像素描边放大后显得过粗。
      const drawWidth =
        graphic.kind === 'text'
          ? Math.max(1, Math.round((job.timeline.width * graphic.width) / 100))
          : boxWidth;
      const drawHeight =
        graphic.kind === 'text'
          ? Math.max(1, Math.round((job.timeline.height * graphic.height) / 100))
          : boxHeight;
      filters.push(
        `color=c=${fill}:s=${drawWidth}x${drawHeight}:r=${fps}`,
        'format=rgba',
        'trim=end_frame=1'
      );
      if (graphic.kind === 'text') {
        // 不同切片的图层下标会重复，内容相同的文字才可共用同一个只读输入。
        const file = 'graphic-' + createHash('sha256').update(graphic.text).digest('hex') + '.txt';
        const local = path.join(work, file);
        if (!fs.existsSync(local)) fs.writeFileSync(local, graphic.text, { flag: 'wx', mode: 0o600 });
        const size = Math.max(1, Math.round((job.timeline.height * graphic.fontSize) / 100));
        const align = { left: 'L', center: 'C', right: 'R' }[graphic.align];
        // 可变字体的默认字重很细，小画幅经 4:2:0 采样后需要同色描边保留笔画。
        const stroke = size < 9 ? 0 : Math.max(1, Math.round(size / 40));
        filters.push(
          `drawtext=fontfile=${fontName}:textfile=${file}:expansion=none` +
            `:fontcolor=${graphic.color}:fontsize=${size}:boxw=${drawWidth}:boxh=${drawHeight}` +
            `:text_align=${align}+M:borderw=${stroke}:bordercolor=${graphic.color}`
        );
        if (drawWidth !== boxWidth || drawHeight !== boxHeight)
          filters.push(`scale=${boxWidth}:${boxHeight}:flags=area`, 'format=rgba');
      } else if (graphic.shape === 'ellipse') {
        filters.push(
          "geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='255*lte(((2*X+1-W)/W)^2+((2*Y+1-H)/H)^2,1)':interpolation=nearest",
          'format=rgba'
        );
      }
    }
    if (graphic.opacity < 100) filters.push('colorchannelmixer=aa=' + graphic.opacity / 100);
    const motion = graphicMotionFrames(graphic);
    const head = graphic.entrance ? frame(graphic.start + motion) - start : 0;
    const tail = graphic.exit ? end - frame(finish - motion) : 0;
    const x = trackedPosition(graphic, 'x', left, width, frame);
    let y = trackedPosition(graphic, 'y', top, height, frame);
    if (head > 1 || tail > 1) {
      filters.push(`tpad=stop_mode=clone:stop=${end - start - 1}`);
      const distance = Math.max(1, Math.round(height * 0.08));
      if (head > 1) {
        filters.push(`fade=in:s=0:n=${head - 1}:alpha=1`);
        if (graphic.entrance === 'rise')
          y += `+round(${distance}*clip((${start + head - 1}-n)/${head - 1},0,1))`;
      }
      if (tail > 1) {
        filters.push(`fade=out:s=${end - start - tail}:n=${tail - 1}:alpha=1`);
        if (graphic.exit === 'rise') y += `-round(${distance}*clip((n-${end - tail})/${tail - 1},0,1))`;
      }
    }
    filters.push(`settb=1/${fps}`, `setpts=N+${start}`);
    const layer = `[graphic${index}]`;
    const output = `[composed${index}]`;
    graph.push(filters.join(',') + layer);
    // 静态内容只解码/绘制一帧，后续复用该帧。主画面的 n 控制严格半开区间。
    const gate = `enable='between(n,${start},${end - 1})'`;
    graph.push(`${background}${layer}overlay=x='${x}':y='${y}':format=rgb:alpha=straight:${gate}${output}`);
    background = output;
  }
  return background;
}

module.exports = { appendGraphics, graphicIdentity, imagePath, requireGraphicText };
