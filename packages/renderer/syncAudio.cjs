// 在两个素材选段内做归一化 PCM 互相关。正时差表示目标应放在参考片段起点之后。
const { spawn } = require('node:child_process');
const { isAbsolute } = require('node:path');
const { endianness } = require('node:os');
const timers = require('node:timers/promises');

// 3000 Hz 可整除所有支持的工程帧率，相关计算的采样量只随录音秒数增长。
const RATE = 3000;

function checkRange(clip, fps) {
  if (
    typeof clip?.path !== 'string' ||
    !isAbsolute(clip.path) ||
    clip.path.includes('\0') ||
    !Number.isSafeInteger(clip.in) ||
    clip.in < 0 ||
    !Number.isSafeInteger(clip.duration) ||
    clip.duration < 1 ||
    clip.in + clip.duration > 3600 * fps
  )
    throw Error('invalid');
  if (clip.duration < fps) throw Error('short');
}

function decode(ffmpeg, clip, signal, fps) {
  signal?.throwIfAborted();
  const perFrame = RATE / fps;
  const samples = clip.duration * perFrame;
  const data = Buffer.alloc(samples * 4);
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      [
        '-nostdin',
        '-v',
        'error',
        '-xerror',
        '-threads',
        '1',
        '-filter_threads',
        '1',
        '-protocol_whitelist',
        'file,pipe',
        '-ss',
        String(clip.in / fps),
        '-i',
        clip.path,
        '-map',
        '0:a:0',
        '-vn',
        '-t',
        String(clip.duration / fps),
        '-af',
        `aresample=${RATE}:async=1:first_pts=0,highpass=f=60,atrim=end_sample=${samples}`,
        '-ac',
        '1',
        '-ar',
        String(RATE),
        '-f',
        'f32le',
        'pipe:1',
      ],
      {
        windowsHide: true,
        signal,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 45000,
        killSignal: 'SIGKILL',
      }
    );
    let size = 0;
    let failed = false;
    child.stdout.on('data', (chunk) => {
      if (size + chunk.length > data.length) {
        failed = true;
        child.kill('SIGKILL');
        return;
      }
      size += chunk.copy(data, size);
    });
    child.once('error', () => {
      failed = true;
    });
    child.once('close', (code) => {
      if (signal?.aborted) return reject(signal.reason);
      if (failed || code !== 0 || size % 4) return reject(Error('unsupported'));
      if (size < data.length - perFrame * 4) return reject(Error('short'));
      if (endianness() === 'BE') data.swap32();
      resolve(new Float32Array(data.buffer, data.byteOffset, size / 4));
    });
  });
}

// 迭代基二变换。每一层归还事件循环，长片段计算期间也可取消。
async function fft(real, imaginary, inverse, signal) {
  const size = real.length;
  for (let index = 1, reversed = 0; index < size; index++) {
    let bit = size >> 1;
    for (; reversed & bit; bit >>= 1) reversed ^= bit;
    reversed ^= bit;
    if (index < reversed) {
      const re = real[index],
        im = imaginary[index];
      real[index] = real[reversed];
      imaginary[index] = imaginary[reversed];
      real[reversed] = re;
      imaginary[reversed] = im;
    }
  }
  for (let width = 2; width <= size; width *= 2) {
    await timers.setImmediate();
    signal?.throwIfAborted();
    const angle = ((inverse ? 2 : -2) * Math.PI) / width;
    const cosine = Math.cos(angle),
      sine = Math.sin(angle);
    const half = width / 2;
    for (let base = 0; base < size; base += width) {
      let wr = 1,
        wi = 0;
      for (let left = base; left < base + half; left++) {
        const right = left + half;
        const re = wr * real[right] - wi * imaginary[right];
        const im = wr * imaginary[right] + wi * real[right];
        real[right] = real[left] - re;
        imaginary[right] = imaginary[left] - im;
        real[left] += re;
        imaginary[left] += im;
        const next = wr * cosine - wi * sine;
        wi = wr * sine + wi * cosine;
        wr = next;
      }
    }
  }
}

function energy(samples, prefix) {
  let sum = 0,
    peak = 0;
  for (let index = 0; index < samples.length; index++) {
    const power = samples[index] ** 2;
    peak = Math.max(peak, power);
    sum += power;
    prefix[index + 1] = sum;
  }
  if (!Number.isFinite(sum)) throw Error('unsupported');
  if (peak < 1e-9) throw Error('mismatch');
  return peak;
}

async function correlate(reference, target, signal, fps) {
  // 把参考和反转的目标分别放入实部和虚部，平方后虚部恰好是两倍线性卷积。
  const size = 2 ** Math.ceil(Math.log2(reference.length + target.length + 2));
  const real = new Float64Array(size);
  const imaginary = new Float64Array(size);
  real.set(reference);
  for (let i = 0; i < target.length; i++) imaginary[i] = target[target.length - 1 - i];
  await fft(real, imaginary, false, signal);
  for (let i = 0; i < size; i++) {
    const re = real[i],
      im = imaginary[i];
    real[i] = re * re - im * im;
    imaginary[i] = 2 * re * im;
  }
  await fft(real, imaginary, true, signal);

  // 实部不再使用，复用为能量前缀和。每个延时都只对实际交集归一化。
  real.fill(0);
  const first = real.subarray(0, reference.length + 1);
  const second = real.subarray(reference.length + 1, reference.length + target.length + 2);
  const refPeak = energy(reference, first);
  const targetPeak = energy(target, second);
  const minimum = RATE;
  const perFrame = RATE / fps;
  // 峰值按四分之一帧归档，只合并主峰附近的采样点，不能忽略相差整帧的回声。
  const stride = perFrame / 4;
  const peaks = new Float64Array(Math.ceil((reference.length + target.length) / stride));
  let best = 0,
    lag = 0;
  for (let shift = minimum / 2 - target.length; shift <= reference.length - minimum / 2; shift++) {
    const left = Math.max(0, shift),
      right = Math.max(0, -shift);
    const count = Math.min(reference.length - left, target.length - right);
    const refPower = first[left + count] - first[left];
    const targetPower = second[right + count] - second[right];
    if (refPower < refPeak || targetPower < targetPeak) continue;
    const index = target.length - 1 + shift;
    const score = imaginary[index] / (2 * size * Math.sqrt(refPower * targetPower));
    const bucket = Math.floor(index / stride);
    peaks[bucket] = Math.max(peaks[bucket], Math.abs(score));
    if (count >= minimum && Math.abs(score) > Math.abs(best)) {
      best = score;
      lag = shift;
    }
  }
  const confidence = Math.min(1, Math.abs(best));
  if (confidence < 0.5) throw Error('mismatch');
  const winner = Math.floor((target.length - 1 + lag) / stride);
  if (peaks.some((value, index) => Math.abs(index - winner) > 1 && value >= confidence * 0.85))
    throw Error('ambiguous');

  // 同一极性及同一延时必须在多个有效帧成立，不能用一次撞峰或片首对齐掩盖后半段错时。
  const left = Math.max(0, lag),
    right = Math.max(0, -lag);
  const count = Math.min(reference.length - left, target.length - right);
  const average =
    Math.sqrt((first[left + count] - first[left]) * (second[right + count] - second[right])) / count;
  // 25 fps 的半秒不是整帧，窗口按整帧连续推进，不能在每个窗口尾部丢半帧。
  const window = Math.ceil(fps / 2) * perFrame;
  let matchedFrames = 0,
    weight = 0,
    supported = 0;
  let begin = -1,
    finish = 0;
  for (let start = 0; start < count; start += window) {
    const end = Math.min(count, start + window);
    let energy = 0,
      matching = 0;
    for (let offset = start; offset + perFrame <= end; offset += perFrame) {
      const refPower = first[left + offset + perFrame] - first[left + offset];
      const targetPower = second[right + offset + perFrame] - second[right + offset];
      // 忽略相对峰值低于约 -60 dB 的静音底。
      if (refPower < refPeak * 0.0001 || targetPower < targetPeak * 0.0001) continue;
      let dot = 0;
      for (let i = offset; i < offset + perFrame; i++) dot += reference[left + i] * target[right + i];
      const scale = Math.sqrt(refPower * targetPower);
      energy += scale;
      if (dot * Math.sign(best) < 0.38 * scale) continue;
      if (begin < 0) begin = offset;
      finish = offset + perFrame;
      matching += scale;
      matchedFrames++;
    }
    // 两侧都有明显声音但连续半秒无法复现同一时差，通常是错剪或录音时钟漂移。
    if (energy > average * window * 0.25 && matching < energy * 0.2) throw Error('mismatch');
    weight += energy;
    supported += matching;
  }
  if (matchedFrames < fps / 2 || finish - begin < minimum * 0.8) throw Error('short');
  if (supported < weight * 0.8) throw Error('mismatch');
  return { offsetFrames: Math.round(lag / perFrame) || 0, confidence, matchedFrames };
}

async function syncAudio(ffmpeg, reference, target, signal, fps = 30) {
  signal?.throwIfAborted();
  if (typeof ffmpeg !== 'string' || !ffmpeg.trim() || ffmpeg.includes('\0')) throw Error('invalid');
  if (![24, 25, 30, 50, 60].includes(fps)) throw Error('invalid');
  checkRange(reference, fps);
  checkRange(target, fps);
  const first = await decode(ffmpeg, reference, signal, fps);
  const second = await decode(ffmpeg, target, signal, fps);
  signal?.throwIfAborted();
  const match = await correlate(first, second, signal, fps);
  await timers.setImmediate();
  signal?.throwIfAborted();
  return match;
}

module.exports = { syncAudio };
