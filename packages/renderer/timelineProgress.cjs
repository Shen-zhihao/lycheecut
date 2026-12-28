// 帧号、解码数和摘要字节各自从零计。换阶段或编码器时重新采样，不把本阶段估时当成整片剩余时间。
function timelineProgress(stage, total, fps, report, now = () => performance.now()) {
  const samples = [];
  let lastDone = -1, lastTime = -Infinity;
  report({ stage });
  return done => {
    if (!Number.isFinite(done) || done < 0 || done <= lastDone) return;
    const time = now();
    if (time - lastTime < 250 && done < total) return;
    lastTime = time;
    lastDone = done;
    const progress = { stage, percent: Math.min(99.9, done / total * 100) };
    if (fps && done < total) {
      while (samples.length && samples[0].time <= time - 8000) samples.shift();
      const first = samples[0];
      if (first && time - first.time >= 1000) {
        const framesPerSecond = (done - first.done) * 1000 / (time - first.time);
        progress.speed = framesPerSecond / fps;
        progress.remainingSeconds = Math.ceil((total - done) / framesPerSecond);
      }
      samples.push({ time, done });
    }
    report(progress);
  };
}
module.exports = { timelineProgress };
