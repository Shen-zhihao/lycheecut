// 在本机收集单声道 PCM，停止后生成内存 WAV，录制过程不保存文件。
export type VoiceoverProgress = { stop: () => void; seconds: number; peak: number };

function releaseStream(stream: MediaStream) {
  for (const track of stream.getTracks()) {
    track.onended = null;
    track.stop();
  }
}

function waveFile(chunks: ArrayBuffer[], samples: number, sampleRate: number) {
  const header = new DataView(new ArrayBuffer(44));
  header.setUint32(0, 0x52494646); // RIFF
  header.setUint32(4, 36 + samples * 2, true);
  header.setUint32(8, 0x57415645); // WAVE
  header.setUint32(12, 0x666d7420); // fmt
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461); // data
  header.setUint32(40, samples * 2, true);
  const time = new Date().toTimeString().slice(0, 8).replaceAll(':', '-');
  return new File([header.buffer, ...chunks], '旁白 ' + time + '.wav', { type: 'audio/wav' });
}

export async function recordVoiceover(
  frames: number,
  signal: AbortSignal,
  progress: (value: VoiceoverProgress) => void,
  fps = 30
) {
  if (signal.aborted) return;
  if (!Number.isSafeInteger(frames) || frames < 1 || frames > fps * 600)
    throw Error('录制时长超出可用范围。');
  const context = new AudioContext();
  const limit = Math.floor((frames * context.sampleRate) / fps);
  const chunks: ArrayBuffer[] = [];
  let samples = 0;
  let closed = false;
  let stream: MediaStream | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let processor: ScriptProcessorNode | undefined;
  let cancel: (() => void) | undefined;
  const stopped = new Promise<void>((resolve) => {
    cancel = () => resolve();
    signal.addEventListener('abort', cancel, { once: true });
  });

  try {
    // 系统授权框无法主动关闭。即使弹窗已卸载，迟到的音频流也必须停止。
    const permission = navigator.mediaDevices.getUserMedia({ audio: true, video: false }).then((audio) => {
      if (closed) releaseStream(audio);
      else stream = audio;
      return audio;
    });
    const ready = await Promise.race([stopped, Promise.all([permission, context.resume()])]);
    const stop = cancel;
    if (!ready || !stop || signal.aborted) return;
    const [audio] = ready;
    const [track] = audio.getAudioTracks();
    if (!track || track.readyState === 'ended' || context.state !== 'running')
      throw new DOMException('无法启动麦克风。', 'NotReadableError');
    track.onended = stop;
    context.onstatechange = () => {
      if (context.state !== 'running') stop();
    };
    source = context.createMediaStreamSource(audio);
    // 输出缓冲区保持静音，避免监听回授，也不需要放宽脚本加载权限。
    processor = context.createScriptProcessor(2048, 1, 1);
    processor.onaudioprocess = ({ inputBuffer }) => {
      const input = inputBuffer.getChannelData(0);
      const count = Math.min(input.length, limit - samples);
      const bytes = new DataView(new ArrayBuffer(count * 2));
      let peak = 0;
      for (let index = 0; index < count; index++) {
        const value = Math.max(-1, Math.min(1, input[index]));
        peak = Math.max(peak, Math.abs(value));
        bytes.setInt16(index * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
      }
      chunks.push(bytes.buffer);
      samples += count;
      progress({ seconds: samples / context.sampleRate, peak, stop });
      if (samples === limit) stop();
    };
    source.connect(processor);
    processor.connect(context.destination);
    progress({ seconds: 0, peak: 0, stop });
    await stopped;
    if (signal.aborted) return;
    if (track.readyState !== 'live' || context.state !== 'running')
      throw new DOMException('录音中断。', 'NotReadableError');
    if (samples < Math.floor(context.sampleRate / fps)) throw new DOMException('录音不足一帧。', 'DataError');
    return waveFile(chunks, samples, context.sampleRate);
  } finally {
    closed = true;
    if (cancel) signal.removeEventListener('abort', cancel);
    if (stream) releaseStream(stream);
    if (processor) {
      processor.onaudioprocess = null;
      processor.disconnect();
    }
    source?.disconnect();
    context.onstatechange = null;
    if (context.state !== 'closed') await context.close();
  }
}
