// 工程以秒保存时长。帧容差只用于比较可用画面，不能放宽一小时的上限。
const maxAssetSeconds = 3600;

export function checkedMediaDuration(container, track, kind) {
  if (!Number.isFinite(container) || container <= 0) throw Error('无法读取文件时长，请重新选择素材。');
  const seconds = track ?? container;
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > maxAssetSeconds) {
    throw Error('素材时长无效或超过一小时，请重新选择素材。');
  }
  if (kind === 'video' && Math.floor(seconds * 30 + 0.01) > Math.floor(container * 30 + 0.01)) {
    throw Error('画面超出文件可用时长，请重新选择素材。');
  }
  return seconds;
}

// FFprobe 可能省略轨道时长或返回 N/A。音频文件的封面视频不参与计时。
export function probeMediaDuration(info, kind) {
  const stream = Array.isArray(info?.streams) && info.streams.find((item) => item?.codec_type === kind);
  if (!stream) throw Error(kind === 'video' ? '素材缺少视频轨道。' : '素材缺少音频轨道。');
  const readSeconds = (value) =>
    typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  const track = readSeconds(stream.duration);
  return checkedMediaDuration(
    readSeconds(info.format?.duration),
    Number.isFinite(track) && track > 0 ? track : undefined,
    kind
  );
}

// 工程入点以视频首帧为零，FFmpeg 的输入定位则以容器起点为零。
export function videoInputOffset(video, format) {
  const offset = Number(video?.start_time) - Number(format?.start_time);
  return Number.isFinite(offset) && offset > 0 ? offset : 0;
}
