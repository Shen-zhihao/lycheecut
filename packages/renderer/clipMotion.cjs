// 把片段局部关键帧映射到输出时钟，供画面变换、透明度和音频增益共用。
const { sampleKeyframes } = require('./runtime/clipKeyframes.js');
const { number, MAX_TIMELINE_SECONDS } = require('./clipClock.cjs');

const ranges = {
  x: [-100, 100],
  y: [-100, 100],
  scale: [10, 300],
  opacity: [0, 100],
  rotation: [-360, 360],
  volume: [-60, 12],
};

function checkPoints(channel, points, maxFrames) {
  if (!Object.hasOwn(ranges, channel) || !Array.isArray(points) || points.length > 32)
    throw Error('关键帧通道无效或数量超过 32 个。');
  const [min, max] = ranges[channel];
  let previous = -Infinity;
  for (const point of points) {
    if (
      !Number.isSafeInteger(point?.frame) ||
      point.frame <= previous ||
      Math.abs(point.frame) > maxFrames ||
      !Number.isFinite(point.value) ||
      point.value < min ||
      point.value > max ||
      (point.curve !== undefined && !['linear', 'hold', 'bezier'].includes(point.curve))
    )
      throw Error('关键帧时间、数值或插值方式无效。');
    const { ease } = point;
    if (
      ease !== undefined &&
      (!Array.isArray(ease) ||
        ease.length !== 4 ||
        !Array.from(ease).every((value) => Number.isFinite(value) && value >= 0 && value <= 1) ||
        ease[0] > ease[2])
    )
      throw Error('关键帧缓动控制点无效。');
    previous = point.frame;
  }
}

// 只在实际输出帧或音频块上采样。局部变速只改变素材进度，关键帧跟随工程播放头。
function expression(points, offset, clip, clock, map, fps, channel) {
  const rate = channel === 'volume' ? clock.volumeRate : fps;
  const ticks = clock.frames * (rate / fps);
  const origin = clock.first * (rate / fps);
  // perspective 的 on 从 1 开始。声音和透明度均已归零片内时间戳。
  const axis = channel === 'volume' ? `round(t*${rate})` : channel === 'opacity' ? `round(T*${fps})` : 'on-1';
  const cuts = [0];
  for (const point of points) {
    const frame = point.frame - offset;
    if (frame <= 0 || frame >= clip.duration) continue;
    const tick = Math.ceil(map.toOutput((clip.start + frame) / clock.projectFps) * rate - 1e-7) - origin;
    if (tick > cuts.at(-1) && tick < ticks) cuts.push(tick);
  }
  cuts.push(ticks);
  function sample(tick) {
    const local = map.toSource((origin + tick) / rate) * clock.projectFps - clip.start;
    // 时间互转的尾数不能让保持段跨过切点后再多留一帧。
    const frame = Math.abs(local - Math.round(local)) < 1e-7 ? Math.round(local) : local;
    return sampleKeyframes(points, offset + Math.max(0, Math.min(clip.duration, frame)), 0);
  }
  const parts = [];
  function segment(first, last, depth) {
    const start = sample(first);
    const slope = first === last ? 0 : (sample(last) - start) / (last - first);
    if (
      slope &&
      depth < 6 &&
      last - first > 1 &&
      [0.25, 0.5, 0.75].some((fraction) => {
        const step = Math.round((last - first) * fraction);
        return Math.abs(start + step * slope - sample(first + step)) > 0.05;
      })
    ) {
      const mid = (first + last) >> 1;
      segment(first, mid, depth + 1);
      segment(mid + 1, last, depth + 1);
      return;
    }
    const text = slope ? `(${number(start)}+(${axis}-${first})*(${number(slope)}))` : String(number(start));
    if (text !== parts.at(-1)?.text) parts.push({ at: first, text });
  }
  for (let i = 1; i < cuts.length; i++) segment(cuts[i - 1], cuts[i] - 1, 0);
  // 平衡分支避免 32 个缓动段叠成过深的 FFmpeg 表达式。
  function choose(start, end) {
    if (end - start === 1) return parts[start].text;
    const mid = (start + end) >> 1;
    return `if(lt(${axis},${parts[mid].at}),${choose(start, mid)},${choose(mid, end)})`;
  }
  return choose(0, parts.length);
}

function keyframeExpressions(clip, effects, clock, map, fps) {
  const { keyframes, keyframeOffset = 0 } = effects;
  const result = {};
  if (keyframes === undefined) return result;
  const maxFrames = MAX_TIMELINE_SECONDS * clock.projectFps;
  if (
    !keyframes ||
    typeof keyframes !== 'object' ||
    Array.isArray(keyframes) ||
    !Number.isSafeInteger(keyframeOffset) ||
    Math.abs(keyframeOffset) > maxFrames
  )
    throw Error('关键帧或起始偏移无效。');
  for (const [channel, points] of Object.entries(keyframes)) {
    checkPoints(channel, points, maxFrames);
    if (points.length) result[channel] = expression(points, keyframeOffset, clip, clock, map, fps, channel);
  }
  return result;
}

// 一次仿射重采样完成缩放、旋转与位移，保持输出尺寸不变，避免逐像素解算缓动曲线。
function transformFilters(keys, effects, zoom, width, height) {
  const scale = keys.scale ? `(${keys.scale})/100` : zoom;
  const rotation = keys.rotation ?? effects.rotation ?? 0;
  const angle = `(${rotation})*PI/180`;
  const centerX = (width + 3) / 2,
    centerY = (height + 3) / 2;
  // 位置关键帧相对画幅中心平移，±100 对应半个画幅。未打点的轴保留原有缩放焦点。
  const x = keys.x ? `(${keys.x})*${width / 200}` : `(1-ld(0))*(${number(((effects.x ?? 0) * width) / 200)})`;
  const y = keys.y
    ? `(${keys.y})*${height / 200}`
    : `(1-ld(0))*(${number(((effects.y ?? 0) * height) / 200)})`;
  const setup = `st(0,${scale});st(1,${angle});`;
  const coordinates = [];
  for (let corner = 0; corner < 4; corner++) {
    const dx = (corner % 2 ? width + 4 : 0) - centerX;
    const dy = (corner > 1 ? height + 4 : 0) - centerY;
    coordinates.push(
      `x${corner}='${setup}${centerX}+${x}+ld(0)*(${dx}*cos(ld(1))-(${dy})*sin(ld(1)))'`,
      `y${corner}='${setup}${centerY}+${y}+ld(0)*(${dx}*sin(ld(1))+(${dy})*cos(ld(1)))'`
    );
  }
  // 透明外圈让画幅外的采样延伸透明像素，避免边缘颜色被拉满整屏。
  return [
    'format=gbrap',
    'pad=iw+4:ih+4:2:2:color=black@0',
    `perspective=sense=destination:eval=frame:${coordinates.join(':')}`,
    'crop=iw-4:ih-4:2:2',
    'format=rgba',
  ];
}

module.exports = { keyframeExpressions, transformFilters };
