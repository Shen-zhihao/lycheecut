/** 自有H.264/MP4输出校验：完整读取包索引/帧数，并真实解码首尾帧。 */
function validateProbe(probe, { width, height, fps, frames, audio }) {
  const video = probe.streams?.find(s => s.codec_type === 'video');
  const [num, den = 1] = String(video?.avg_frame_rate || '').split('/').map(Number);
  const duration = frames / fps;
  if (video?.codec_name !== 'h264' || video.width !== width || video.height !== height || video.pix_fmt !== 'yuv420p' || Math.abs(num / den - fps) > .001 || !Number.isFinite(num / den))
    throw new Error('导出视频编码、画幅或帧率校验失败');
  if (Number(video.nb_read_packets) !== frames || (Number.isFinite(Number(video.nb_frames)) && Number(video.nb_frames) !== frames))
    throw new Error('导出视频帧数校验失败');
  if (!Number.isFinite(Number(probe.format?.duration)) || Math.abs(Number(probe.format.duration) - duration) > Math.max(.1, 2 / fps))
    throw new Error('导出视频时长校验失败');
  if (audio && !probe.streams.some(s => s.codec_type === 'audio')) throw new Error('导出视频缺少预期音轨');
  return video;
}
async function verifyOutput(processes, ffprobe, ffmpeg, file, spec) {
  const probe = JSON.parse(await processes.run(ffprobe, ['-v','error','-count_packets','-show_entries','stream=codec_type,codec_name,width,height,pix_fmt,nb_frames,nb_read_packets,avg_frame_rate:format=duration,size','-of','json',file], 'verify-output'));
  validateProbe(probe, spec);
  const samples = [0, Math.max(0, spec.frames / spec.fps - .5)];
  for (const [index, at] of samples.entries()) {
    const result = await processes.run(ffmpeg, ['-v','error','-xerror','-ss',String(at),'-i',file,'-map','0:v:0','-frames:v','1','-an','-f','framemd5','-'], 'verify-decode-' + index);
    if (!/^0,\s*-?\d+,/m.test(result)) throw new Error('导出视频首尾画面无法解码');
  }
  return { ...probe, validation: { method: 'h264-mp4-packets-and-endpoint-decode', decodedSampleTimes: samples, fullDecode: false } };
}
module.exports = { validateProbe, verifyOutput };
