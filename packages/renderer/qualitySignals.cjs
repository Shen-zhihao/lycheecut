// 只保留短窗口灰度帧和逐帧电平。时间范围统一使用成片帧号，结束帧不含在内。
const pixels = 16 * 16;
const sampleRate = 48000;

function similar(left, right) {
  let difference = 0;
  for (let i = 0; i < pixels; i++) {
    difference += Math.abs(left[i] - right[i]);
    if (difference > pixels * 1.5) return false;
  }
  return true;
}

// 比较相隔 0.2 至 2 秒的画面。先用稀疏采样筛选，再核对整帧和周期内的运动。
function loopDetector(fps, flag) {
  const longest = 2 * fps;
  const history = Array.from({ length: longest }, () => Buffer.alloc(pixels));
  const runs = new Uint16Array(longest + 1);
  const motion = new Uint16Array(longest + 1);
  let active = 0;
  let start = 0;
  let stillFrames = 0;
  return (frame, index, delta) => {
    stillFrames = delta < 64 ? stillFrames + 1 : 0;
    if (frame && stillFrames > fps / 4) {
      if (active) flag('repeat_picture', start, index);
      active = 0;
      runs.fill(0);
      motion.fill(0);
      frame.copy(history[index % longest]);
      return;
    }
    if (active) {
      if (frame && similar(frame, history[(index - active) % longest])) {
        frame.copy(history[index % longest]);
        return;
      }
      flag('repeat_picture', start, index);
      active = 0;
      runs.fill(0);
      motion.fill(0);
    }
    if (!frame) return;
    for (let gap = Math.ceil(fps / 5); gap <= Math.min(index, longest); gap++) {
      const past = history[(index - gap) % longest];
      if (
        Math.abs(frame[34] - past[34]) + Math.abs(frame[120] - past[120]) + Math.abs(frame[221] - past[221]) >
          18 ||
        !similar(frame, past)
      ) {
        runs[gap] = 0;
        motion[gap] = 0;
        continue;
      }
      runs[gap]++;
      if (delta >= pixels * 2) motion[gap]++;
      if (runs[gap] >= Math.max(gap, Math.ceil(fps / 2)) && motion[gap] >= Math.max(4, Math.ceil(gap / 5))) {
        active = gap;
        start = index + 1 - runs[gap];
        break;
      }
      if (runs[gap] > longest) {
        runs[gap] = 0;
        motion[gap] = 0;
      }
    }
    frame.copy(history[index % longest]);
  };
}

// 在 16×16 灰度图上比较边缘。没有参照时检查页面自身的细节；有参照时只算布局变化，
// 避免把整屏亮度改变、指针抖动或一行字幕的更新算成翻页。
function distinctLayout(frame, previous) {
  const difference = (index) => frame[index] - (previous?.[index] ?? 0);
  let edges = 0;
  let rows = 0;
  for (let row = 0; row < pixels; row += 16) {
    const before = edges;
    for (let index = row; index < row + 16; index++) {
      const value = difference(index);
      if (
        (index > row && Math.abs(value - difference(index - 1)) >= 8) ||
        (row > 0 && Math.abs(value - difference(index - 16)) >= 8)
      )
        edges++;
    }
    if (edges > before) rows++;
  }
  return edges >= 12 && rows >= 4;
}

function longestFirst(left, right) {
  return right.endFrame - right.startFrame - (left.endFrame - left.startFrame);
}

// 成片摘要和剪点复核共用同一取舍顺序。静态画面靠后，同类中长冻结优先。
function compareStaticPriority(left, right) {
  const a = left.kind === 'static_picture';
  const b = right.kind === 'static_picture';
  return a && b ? longestFirst(left, right) : Number(a) - Number(b);
}

// 解码音画可能先后到达。只留最近三个不同的参照和每段的统计量，最后按实测电平判断。
function createStaticReview(fps) {
  const holds = [];
  const recent = [];
  function add(startFrame, endFrame, reference) {
    if (endFrame - startFrame < fps * 2) return;
    const detailed = distinctLayout(reference);
    const changed = detailed && recent.every((frame) => distinctLayout(reference, frame));
    if (changed) {
      recent.push(reference);
      if (recent.length > 3) recent.shift();
    }
    holds.push({ startFrame, endFrame, detailed, changed });
  }

  function review(frames, levels, include = () => true) {
    const selected = holds
      .filter(({ startFrame, endFrame }) => include(startFrame, endFrame))
      .sort(longestFirst);
    if (holds.length < 5 || !levels.length || selected.length < 2) return selected;
    const pages = holds.filter(({ startFrame, endFrame, detailed }) => {
      if (!detailed || endFrame > levels.length || endFrame - startFrame > fps * 30) return false;
      // 电平仅证明有声。至少一半时间有活动，连续两秒过静的画面仍需逐段检查。
      let active = 0;
      let quiet = 0;
      for (let index = startFrame; index < endFrame; index++) {
        if (levels[index] > 0.003 && levels[index] <= 1) {
          active++;
          quiet = 0;
        } else if (++quiet >= fps * 2) return false;
      }
      return active * 2 >= endFrame - startFrame;
    });
    const lengths = pages.map((page) => page.endFrame - page.startFrame).sort((a, b) => a - b);
    if (
      pages.length < 5 ||
      pages.filter((page) => page.changed).length < 4 ||
      lengths.reduce((total, length) => total + length, 0) < frames * 0.3
    )
      return selected;

    // 保留离群的长停留、与连续翻页相隔较远的孤立定格。常规页面中留最长的实际区间供人工复核。
    const limit = Math.max(10 * fps, 3 * lengths[Math.floor(lengths.length / 2)]);
    const typical = new Set(
      pages.filter(
        (page, index) =>
          page.endFrame - page.startFrame <= limit &&
          ((index > 0 && page.startFrame - pages[index - 1].endFrame <= fps * 5) ||
            (index + 1 < pages.length && pages[index + 1].startFrame - page.endFrame <= fps * 5))
      )
    );
    let sample;
    const findings = [];
    for (const hold of selected) {
      if (!typical.has(hold)) findings.push(hold);
      else sample ??= hold;
    }
    if (sample) findings.push(sample);
    return findings;
  }
  return { add, review };
}

function qualitySignals({ frames, fps, picture, sound, samples, stills = createStaticReview(fps) }) {
  const levels = [];
  const issues = [];
  let truncated = false;
  const checks = ['picture', 'repeat'];
  function flag(kind, startFrame, endFrame, severity = 'review') {
    if (startFrame >= frames || endFrame <= startFrame) return;
    if (issues.length >= 40) {
      truncated = true;
      return;
    }
    issues.push({ kind, startFrame, endFrame: Math.min(frames, endFrame), severity });
  }
  let delay = 0;
  if (sound) {
    checks.push('audio');
    const first = Number(sound.start_time) - Number(picture.start_time);
    const length = Number(sound.duration) - Number(picture.duration);
    if (Number.isFinite(first) && Number.isFinite(length)) {
      checks.push('sync');
      delay = Math.round(first * sampleRate);
      // 轨道时间戳只反映封装起止，允许换帧率时的半帧取整和 AAC 包边界误差。
      const tolerance = Math.max(1024 / sampleRate, 0.5 / fps) + 0.001;
      if (Math.abs(first) > tolerance)
        flag('av_offset', 0, Math.max(1, Math.ceil(Math.abs(first) * fps)), 'warning');
      else if (Math.abs(first + length) > tolerance)
        flag('av_offset', Math.max(0, frames - Math.ceil(Math.abs(first + length) * fps)), frames, 'warning');
    }
  }
  const loop = loopDetector(fps, flag);
  let previous,
    reference,
    black = -1,
    still = -1,
    jump = false,
    decoded = 0;
  function closeRanges(isBlack, isStill) {
    if (!isBlack && black >= 0) {
      if (decoded - black >= Math.ceil(fps / 10)) flag('black_frames', black, decoded, 'warning');
      black = -1;
    }
    if (!isStill && still >= 0) {
      stills.add(still, decoded, reference);
      still = -1;
      reference = undefined;
    }
  }
  function video(frame, metrics) {
    let { peak = 0, delta = 0, drift = 0, moving = 0 } = metrics ?? {};
    if (!metrics)
      for (let i = 0; i < pixels; i++) {
        peak = Math.max(peak, frame[i]);
        if (previous) delta += Math.abs(frame[i] - previous[i]);
        if (reference) {
          const change = Math.abs(frame[i] - reference[i]);
          drift += change;
          if (change >= 6) moving++;
        }
      }
    const isBlack = peak <= 12;
    const isStill = !isBlack && black < 0 && previous && delta <= 64 && drift <= 128 && moving < 2;
    closeRanges(isBlack, isStill);
    if (isBlack && black < 0) black = decoded;
    if (isStill && still < 0) {
      still = decoded - 1;
      reference = Buffer.from(previous);
    }
    const cut = delta >= pixels * 55;
    if (cut && jump) flag('short_frame', decoded - 1, decoded);
    jump = cut;
    loop(frame, decoded, delta);
    previous = frame;
    decoded++;
  }
  const perFrame = sampleRate / fps;
  let count = 0,
    left = 0,
    right = 0,
    peakStart = -1,
    lastPeak = -1,
    quiet = -1,
    consumed = 0;
  function level() {
    const value = count ? Math.sqrt(Math.max(left, right) / count) / 32768 : 0;
    const index = levels.length;
    levels.push(value);
    if (value < 0.0015) {
      if (quiet < 0) quiet = index;
    } else closeQuiet(index, value);
    count = left = right = 0;
  }
  function closeQuiet(index, next) {
    if (quiet < 0) return;
    const duration = (index - quiet) / fps;
    if (duration >= 2) flag('long_silence', quiet, index);
    else if (duration >= 0.05 && duration <= 0.35 && levels[quiet - 1] >= 0.02 && next >= 0.02)
      flag('audio_drop', quiet, index);
    quiet = -1;
  }
  function audio(data) {
    const limit = Math.min(data.length / 4, samples - consumed, frames * perFrame - delay - consumed);
    let offset = Math.max(0, -delay - consumed);
    while (offset < limit) {
      const position = consumed + offset + delay;
      const index = Math.floor(position / perFrame);
      while (levels.length < index) level();
      const end = Math.min(limit, offset + perFrame - (position % perFrame));
      let clipped = false;
      count += end - offset;
      for (; offset < end; offset++) {
        const l = data.readInt16LE(offset * 4),
          r = data.readInt16LE(offset * 4 + 2);
        left += l * l;
        right += r * r;
        if (l === 32767 || l === -32768 || r === 32767 || r === -32768) clipped = true;
      }
      if (clipped) {
        if (peakStart < 0) peakStart = index;
        else if (index > lastPeak + 1) {
          flag('audio_peak', peakStart, lastPeak + 1, 'warning');
          peakStart = index;
        }
        lastPeak = index;
      }
    }
    consumed += data.length / 4;
  }
  function finish() {
    closeRanges(false, false);
    loop(null, decoded, 0);
    if (sound) {
      while (levels.length < frames) level();
      closeQuiet(frames, 0);
      if (peakStart >= 0) flag('audio_peak', peakStart, lastPeak + 1, 'warning');
    }
    // 最后分配静态名额，避免前段静止挤掉后面的黑场、闪切和音频告警。
    for (const { startFrame, endFrame } of stills.review(frames, levels))
      flag('static_picture', startFrame, endFrame);
    return { checks, issues: issues.sort((a, b) => a.startFrame - b.startFrame), levels, truncated };
  }
  return { video, audio, finish };
}
module.exports = { qualitySignals, createStaticReview, compareStaticPriority };
