// 从合成底片的选定区间抽样。灰度图只交给本机原生分析，不保存到工程。
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execute = promisify(execFile);

function sampleFrames(start, end) {
  const length = end - start;
  const count = Math.min(length, 30, Math.max(3, Math.ceil(length / 30)));
  return Array.from({ length: count }, (_, i) => start + Math.floor(((i + 0.5) * length) / count));
}

// 按裁切轴累计局部对比度和运动。扣掉全幅共有的纹理，避免把黑边、底栏或转场当成主体。
function detailFocus(data, width, height, axis, visible, previous) {
  const horizontal = axis === 'x';
  const size = horizontal ? width : height;
  const weights = new Float64Array(size);
  const padX = Math.max(1, Math.round(width * 0.04)),
    padY = Math.max(1, Math.round(height * 0.08));
  for (let y = padY; y < height - padY; y++) {
    for (let x = padX; x < width - padX; x++) {
      const i = y * width + x;
      const across = Math.abs(data[i + 1] - data[i - 1]);
      const along = Math.abs(data[i + width] - data[i - width]);
      const motion = previous ? Math.abs(data[i] - previous[i]) : 0;
      weights[horizontal ? x : y] +=
        Math.min(110, Math.max(0, across + along - 12)) + 0.65 * Math.min(90, Math.max(0, motion - 16));
    }
  }
  const baseline = weights.slice().sort()[Math.floor(size / 2)];
  let total = 0;
  for (let i = 0; i < size; i++) {
    weights[i] = Math.max(0, weights[i] - baseline);
    total += weights[i];
  }
  const none = { focus: 0.5, confidence: 0 };
  if (total < width * height * 0.12) return none;
  const window = Math.max(1, Math.min(size, Math.round(size * visible)));
  let best = 0,
    center = 0,
    weight = 0,
    position = 0;
  for (let i = 0; i < size; i++) {
    weight += weights[i];
    position += weights[i] * (i + 0.5);
    if (i >= window) {
      weight -= weights[i - window];
      position -= weights[i - window] * (i - window + 0.5);
    }
    if (i >= window - 1 && weight > best) {
      best = weight;
      center = position / weight / size;
    }
  }
  // 两个相距较远的重心没有可靠的单一取景位置。
  const confidence = Math.max(0, Math.min(1, (best / total - visible) / Math.max(1 - visible, 0.12)));
  return { focus: Math.max(0, Math.min(1, center)), confidence };
}

async function framingSamples(file, draft, job, signal) {
  const { axis, visible, coverage } = job;
  const { startFrame, endFrame } = coverage[0];
  const frames = sampleFrames(startFrame, endFrame);
  const scale = 320 / Math.max(draft.width, draft.height);
  const width = Math.max(16, Math.round(draft.width * scale));
  const height = Math.max(16, Math.round(draft.height * scale));
  const frameBytes = width * height;
  const select = frames.map((frame) => 'eq(n\\,' + frame + ')').join('+');
  const { stdout } = await execute(
    process.env.LIKEAI_FFMPEG || 'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-xerror',
      '-i',
      file,
      '-map',
      '0:v:0',
      '-vf',
      'select=' + select + ',scale=' + width + ':' + height + ':flags=area',
      '-fps_mode',
      'passthrough',
      '-frames:v',
      String(frames.length),
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    {
      signal,
      windowsHide: true,
      timeout: 180000,
      encoding: 'buffer',
      maxBuffer: frames.length * frameBytes + 65536,
    }
  );
  signal.throwIfAborted();
  if (stdout.length !== frames.length * frameBytes) throw Error('取景样本不完整。');
  let previous;
  const samples = frames.map((frame, index) => {
    const pixels = stdout.subarray(index * frameBytes, (index + 1) * frameBytes);
    const detail = detailFocus(pixels, width, height, axis, visible, previous);
    previous = pixels;
    return { frame, ...detail, image: pixels.toString('base64') };
  });
  return { width, height, samples };
}

module.exports = { detailFocus, sampleFrames, framingSamples };
