const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { hashFile } = require('./media-cache.cjs');

async function decode(media, start, frames, options, signal) {
  const { stdout } = await promisify(execFile)(process.env.LIKEAI_FFMPEG || 'ffmpeg', [
    '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file', '-ss', String(start / 30),
    '-i', media.path, '-t', String(frames / 30), ...options, 'pipe:1',
  ], { signal, timeout: 120000, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 });
  return stdout;
}

async function inspect({ media }, args, signal) {
  if (!media.sha256 || await hashFile(media.path, signal) !== media.sha256) throw Error('snapshot_stale');
  const { startFrame, endFrame, pictureFrame } = args;
  const length = endFrame - startFrame;
  if (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame) || startFrame < 0 || length <= 0 || length > 108000)
    throw Error('invalid_input');
  const items = [];
  let truncated = false;
  const add = (kind, start, end) => {
    if (items.length >= 1000) truncated = true;
    else items.push({ kind, startFrame: start, endFrame: end });
  };
  const spans = new Map();
  function mark(kind, active, frame, minimum) {
    if (active && !spans.has(kind)) spans.set(kind, frame);
    if (!active && spans.has(kind)) {
      const begin = spans.get(kind);
      if (frame - begin >= minimum) add(kind, begin, frame);
      spans.delete(kind);
    }
  }
  let previous;
  let stillReference;
  let previousLevel;
  let firstPicture = null;
  let firstSound = null;
  let videoFrames = 0;
  let audioFrames = 0;
  for (let start = startFrame; start < endFrame; start += 3600) {
    const count = Math.min(3600, endFrame - start);
    const gray = await decode(media, start, count, ['-an', '-vf', 'fps=30,scale=16:16', '-pix_fmt', 'gray', '-f', 'rawvideo'], signal);
    const pcm = media.has_audio ? await decode(media, start, count, ['-map','0:a:0','-vn', '-af','aresample=12000:async=1:first_pts=0','-ac', '2', '-ar', '12000', '-f', 's16le'], signal) : Buffer.alloc(0);
    const covered = Math.min(count, Math.floor(gray.length / 256));
    const audible = Math.min(count, Math.floor(pcm.length / 1600));
    videoFrames += covered;
    audioFrames += audible;
    if (covered < count) truncated = true;
    for (let index = 0; index < covered; index++) {
      const frame = start + index;
      const pixels = gray.subarray(index * 256, (index + 1) * 256);
      let dark = 0, white = 0, delta = 0, drift = 0;
      for (const [position, value] of pixels.entries()) {
        if (value < 19) dark++;
        if (value > 238) white++;
        if (previous) delta += Math.abs(value - previous[position]);
        if (stillReference) drift += Math.abs(value - stillReference[position]);
      }
      if (dark < 250 && white < 250 && firstPicture === null) firstPicture = frame;
      mark('black', dark >= 250, frame, 2);
      mark('white', white >= 250, frame, 2);
      const still = previous && delta < 256 && drift < 512 && dark < 250 && white < 250;
      stillReference = still ? stillReference || previous : undefined;
      mark('still', still, frame, 30);
      if (delta > 256 * 40) add('scene', frame, frame + 1);
      previous = pixels;
      if (index < audible) {
        let power = 0;
        for (let sample = index * 1600; sample < (index + 1) * 1600; sample += 2)
          power += (pcm.readInt16LE(sample) / 32768) ** 2;
        const level = Math.sqrt(power / 800);
        if (level > 0.003 && firstSound === null) firstSound = frame;
        if (previousLevel !== undefined && Math.abs(previousLevel - level) > 0.18) add('volumeJump', frame, frame + 1);
        mark('quiet', level < 0.003, frame, 9);
        previousLevel = level;
      } else mark('quiet', false, frame, 9);
    }
  }
  for (const kind of spans.keys()) mark(kind, false, endFrame, kind === 'still' ? 30 : kind === 'quiet' ? 9 : 2);
  if (media.has_audio && (Math.abs(videoFrames - audioFrames) > 1 || Math.abs(args.audioOffset || 0) > 1/30)) add('audioCoverage', startFrame, endFrame);
  if (args.cuts) {
    const windows = [
      ['opening', 0, Math.min(endFrame, 300)],
      ...args.cuts.map(at => ['cut', Math.max(0, at - 15), Math.min(endFrame, at + 15), at]),
      ['ending', Math.max(0, endFrame - 150), endFrame],
    ];
    const checks = windows.map(([section, from, to, at]) => ({
      kind: 'window', section, startFrame: from, endFrame: to,
      ...(at === undefined ? {} : { at }),
      findings: items.filter(item => item.startFrame < to && item.endFrame > from).length,
      complete: !truncated && videoFrames === length && (!media.has_audio || audioFrames >= length - 1),
      width: args.width, height: args.height,
    }));
    items.unshift(...checks);
  }
  if (pictureFrame !== undefined) {
    const picture = await decode(media, pictureFrame, 2, ['-an', '-frames:v', '1', '-vf',
      'scale=150:150:force_original_aspect_ratio=decrease', '-c:v', 'mjpeg', '-q:v', '7', '-f', 'image2pipe'], signal);
    if (!picture.length || picture.length > 22000) throw Error('not_ready');
    items.unshift({ kind: 'picture', startFrame: pictureFrame, endFrame: pictureFrame + 1, jpeg: picture.toString('base64') });
  }
  if (await hashFile(media.path, signal) !== media.sha256) throw Error('snapshot_stale');
  items.unshift({ kind: 'coverage', startFrame, endFrame, firstPicture, firstSound, videoFrames, audioFrames, truncated });
  return { items };
}

module.exports = { inspect };
