// 将来源画面与逐帧透明度绘制为复查画面，不修改素材或工程。
import { decodeSubjectFrame, type SubjectMask } from '@/domain/timeline';

// 用三次滑动平均近似高斯羽化。按原遮罩尺寸处理，画面边缘延展最近像素，避免四周变暗。
function soften(alpha: Uint8Array, width: number, height: number, feather: number) {
  const sigma = (Math.min(width, height) * feather) / 1200;
  if (!sigma) return;
  const scratch = new Uint8Array(alpha.length);
  function pass(
    input: Uint8Array,
    output: Uint8Array,
    rows: number,
    columns: number,
    stride: number,
    step: number,
    radius: number
  ) {
    const size = 2 * radius + 1;
    for (let row = 0; row < rows; row++) {
      const start = row * stride;
      let sum = input[start] * (radius + 1);
      for (let i = 1; i <= radius; i++) sum += input[start + Math.min(columns - 1, i) * step];
      for (let column = 0; column < columns; column++) {
        output[start + column * step] = Math.round(sum / size);
        sum +=
          input[start + Math.min(columns - 1, column + radius + 1) * step] -
          input[start + Math.max(0, column - radius) * step];
      }
    }
  }
  const ideal = (Math.sqrt(1 + 4 * sigma * sigma) - 1) / 2;
  const lower = Math.floor(ideal);
  const larger = Math.round(3 * (ideal - lower));
  for (let index = 0; index < 3; index++) {
    const radius = lower + Number(index < larger);
    if (!radius) continue;
    pass(alpha, scratch, height, width, width, 1, radius);
    pass(scratch, alpha, width, height, 1, width, radius);
  }
}

// 复用已解码的来源画面。浏览器只绘制当前蒙版帧，保存时保留原始压缩透明度。
export function paintMask(
  target: HTMLCanvasElement,
  source: HTMLCanvasElement,
  mask: SubjectMask,
  encoded: string,
  view: 'result' | 'mask' | 'original' = 'result'
) {
  target.width = source.width;
  target.height = source.height;
  const { width, height } = target;
  const output = target.getContext('2d');
  if (!output || !width || !height) throw Error('无法显示主体蒙版。');
  if (view === 'original') {
    output.drawImage(source, 0, 0);
    return;
  }
  const alpha = decodeSubjectFrame(encoded, mask.width, mask.height);
  soften(alpha, mask.width, mask.height, mask.feather);
  const matte = target.ownerDocument.createElement('canvas');
  matte.width = mask.width;
  matte.height = mask.height;
  const matteContext = matte.getContext('2d');
  if (!matteContext) throw Error('无法显示主体蒙版。');
  const image = matteContext.createImageData(mask.width, mask.height);
  for (let pixel = 0; pixel < alpha.length; pixel++) {
    image.data[pixel * 4 + 3] = mask.inverted ? 255 - alpha[pixel] : alpha[pixel];
  }
  matteContext.putImageData(image, 0, 0);
  if (view === 'mask') {
    output.fillStyle = '#fff';
    output.fillRect(0, 0, width, height);
    output.globalCompositeOperation = 'destination-in';
    output.drawImage(matte, 0, 0, width, height);
    output.globalCompositeOperation = 'destination-over';
    output.fillStyle = '#000';
    output.fillRect(0, 0, width, height);
    output.globalCompositeOperation = 'source-over';
    return;
  }
  const effect = mask.mode === 'blur' ? target.ownerDocument.createElement('canvas') : target;
  const context = effect.getContext('2d');
  if (!context) throw Error('无法显示主体蒙版。');
  const supportsFilter = typeof context.filter === 'string';
  if (effect !== target) {
    effect.width = width;
    effect.height = height;
    if (supportsFilter) {
      context.filter = 'blur(8px)';
      context.drawImage(source, 0, 0);
    } else {
      // 某些 WebView 不提供画布滤镜，通过面积缩小并平滑放大近似预览。
      const reduced = target.ownerDocument.createElement('canvas');
      reduced.width = Math.max(1, Math.round(width / 16));
      reduced.height = Math.max(1, Math.round(height / 16));
      const small = reduced.getContext('2d');
      if (!small) throw Error('无法显示局部模糊效果。');
      small.imageSmoothingQuality = 'high';
      small.drawImage(source, 0, 0, reduced.width, reduced.height);
      context.drawImage(reduced, 0, 0, width, height);
    }
  } else context.drawImage(source, 0, 0);
  context.globalCompositeOperation = 'destination-in';
  if (supportsFilter) context.filter = 'none';
  context.drawImage(matte, 0, 0, width, height);
  context.globalCompositeOperation = 'source-over';
  if (effect !== target) {
    output.drawImage(source, 0, 0);
    output.drawImage(effect, 0, 0);
  }
}
