// 本地 CPU 推理。索引按工作区和授权区间复用，图像与检索词不发给模型服务。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { installedVision, ensureVision } = require('./visionModels.cjs');
const { decodeFeature } = require('./headlessCore.cjs').shared('visualEdits');
const { isolateSubject } = require('./runtime/subjectTracking.js');
const { refinePortrait } = require('./portraitRefinement.cjs');

const categories = [
  '人物特写',
  '多人合影',
  '室内对话',
  '讲课演讲',
  '办公室电脑',
  '麦克风录音',
  '字幕画面',
  '镜头口播',
  '室内人物',
  '厨房做饭',
  '餐厅美食',
  '咖啡饮料',
  '产品展示',
  '服装穿搭',
  '商场购物',
  '儿童玩耍',
  '宠物猫',
  '宠物狗',
  '野生动物',
  '体育运动',
  '跑步健身',
  '舞台表演',
  '婚礼现场',
  '演唱会',
  '城市街道',
  '高楼建筑',
  '汽车公路',
  '道路交通',
  '火车车站',
  '飞机机场',
  '海边沙滩',
  '日落晚霞',
  '大海波浪',
  '蓝天白云',
  '夜景灯光',
  '雪山风光',
  '森林树木',
  '公园草地',
  '鲜花植物',
  '湖泊河流',
  '乡村田野',
  '旅行风景',
  '动画插画',
  '游戏画面',
  '乐器演奏',
  '拍照摄影',
  '手持手机',
  '书本文具',
];
// 复合概念各用两个短句描述，避免单个词形支配零样本分类。
const prompts = new Map([
  ['办公室电脑', ['坐在电脑前的人', '房间里有电脑显示器和办公桌']],
  ['镜头口播', ['主播面对镜头讲话', '一个人在室内对着摄像机说话']],
  ['室内人物', ['房间里坐在椅子上的人', '室内人物采访']],
  ['乐器演奏', ['钢琴键盘和弹琴的手', '乐手弹奏乐器']],
  ['麦克风录音', ['用麦克风录音', '戴耳机使用麦克风']],
  ['字幕画面', ['屏幕上的大标题文字', '有很多文字的屏幕截图']],
  ['手持手机', ['手持手机', '使用手机屏幕的手指']],
  ['海边沙滩', ['海边和沙滩', '沙滩上的人群']],
  ['动画插画', ['手绘卡通插画', '二次元动漫角色']],
  ['日落晚霞', ['海边日落', '日落晚霞']],
  ['游戏画面', ['游戏角色和界面', '电子游戏截图']],
]);
function tokens(text, vocabulary) {
  if (typeof text !== 'string' || !text.trim() || [...text].length > 120 || /\p{Cc}/u.test(text))
    throw Error('invalid_input');
  const words =
    text
      .normalize('NFKC')
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .match(/[a-z0-9]+|[^\s]/gu) ?? [];
  const ids = [vocabulary.get('[CLS]')];
  for (const word of words) {
    const parts = [];
    let first = 0;
    while (first < word.length) {
      let end = word.length;
      while (end > first) {
        const token = (first ? '##' : '') + word.slice(first, end);
        if (vocabulary.has(token)) {
          parts.push(vocabulary.get(token));
          break;
        }
        end--;
      }
      if (end === first) {
        parts.splice(0, parts.length, vocabulary.get('[UNK]'));
        break;
      }
      first = end;
    }
    ids.push(...parts);
  }
  if (ids.length === 1 || ids.slice(1).every((id) => id === vocabulary.get('[UNK]')))
    throw Error('invalid_input');
  if (ids.length > 511) throw Error('invalid_input');
  return [...ids, vocabulary.get('[SEP]')];
}

function meanFeature(features) {
  const result = new Float32Array(512);
  for (const vector of features) {
    const norm = Math.hypot(...vector);
    if (vector.length !== 512 || !Number.isFinite(norm) || norm < 1e-8) throw Error('invalid_input');
    for (let i = 0; i < result.length; i++) result[i] += vector[i] / norm / features.length;
  }
  return result;
}
function encodeFeature(values) {
  const norm = Math.hypot(...values);
  if (values.length !== 512 || !Number.isFinite(norm) || norm < 1e-8) throw Error('invalid_input');
  const bytes = Buffer.alloc(2048);
  for (let i = 0; i < values.length; i++) bytes.writeFloatLE(values[i] / norm, i * 4);
  return bytes.toString('base64');
}
function cosine(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return Math.min(1, Math.max(-1, Math.round(sum * 10000) / 10000));
}
function imageTensor(ort, rgb, width, height, mean, std, side) {
  const w = side ?? width,
    h = side ?? height;
  const padX = Math.floor((w - width) / 2),
    padY = Math.floor((h - height) / 2);
  const plane = w * h;
  const pixels = new Float32Array(3 * plane);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const target = (y + padY) * w + x + padX,
        source = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) pixels[target + c * plane] = (rgb[source + c] / 255 - mean[c]) / std[c];
    }
  return new ort.Tensor('float32', pixels, [1, 3, h, w]);
}
// 短语缺少画面上下文时，原词占双倍权重，避免补充句主导查询。分类词表仍按原文计算。
async function queryEmbeddings(words, embedText) {
  const values = await embedText(words);
  const phrases = words.flatMap((word, index) => {
    const text = word.trim();
    if (!/^[\p{Script=Han}]{1,8}的人$/u.test(text) || /视频|画面|照片|没有|并非|不是|无人/u.test(text))
      return [];
    return [{ index, text: '视频中有' + text }];
  });
  if (!phrases.length) return values;
  const contexts = await embedText(phrases.map((phrase) => phrase.text));
  const results = values.slice();
  for (const [i, { index }] of phrases.entries()) {
    const primary = decodeFeature(values[index]);
    results[index] = encodeFeature(meanFeature([primary, primary, decodeFeature(contexts[i])]));
  }
  return results;
}
async function openVision(root, id, signal, download) {
  const folder = download
    ? await ensureVision(root, id, signal, download)
    : await installedVision(root, id, signal);
  signal.throwIfAborted();
  const ort = require('onnxruntime-node');
  const session = await ort.InferenceSession.create(path.join(folder, 'model.onnx'), {
    executionProviders: ['cpu'],
    intraOpNumThreads: 3,
    interOpNumThreads: 1,
    logSeverityLevel: 3,
  });
  const close = () => session.release();
  if (id !== 'vision-scenes') {
    const portrait = id === 'vision-portrait';
    async function inferMask(rgb, width, height) {
      signal.throwIfAborted();
      const pixels = portrait
        ? imageTensor(ort, rgb, width, height, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5])
        : imageTensor(ort, rgb, width, height, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225], 320);
      const output = session.outputNames[0];
      const alpha = (await session.run({ [session.inputNames[0]]: pixels }, [output]))[output].data;
      signal.throwIfAborted();
      const result = new Uint8Array(width * height);
      const stride = portrait ? width : 320;
      const offset = portrait ? 0 : Math.floor((320 - height) / 2) * 320 + Math.floor((320 - width) / 2);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const value = alpha[offset + y * stride + x];
          if (!Number.isFinite(value)) throw Error('not_ready');
          // 压平量化噪点，保留发丝和半透明边缘的灰阶。
          result[y * width + x] = value <= 0.03 ? 0 : value >= 0.97 ? 255 : Math.round(value * 255);
        }
      return result;
    }
    async function segment(rgb, width, height, region) {
      const alpha = await inferMask(rgb, width, height);
      const result = portrait ? await refinePortrait(rgb, width, height, alpha, inferMask) : alpha;
      return region ? isolateSubject(result, width, height, region) : result;
    }
    return { segment, close };
  }
  const vocabulary = new Map(
    fs
      .readFileSync(path.join(folder, 'vocab.txt'), 'utf8')
      .split(/\r?\n/)
      .map((word, i) => [word, i])
  );
  function textBatch(words) {
    const rows = words.map((word) => tokens(word, vocabulary));
    const length = Math.max(...rows.map((row) => row.length));
    const ids = new BigInt64Array(rows.length * length),
      mask = new BigInt64Array(ids.length);
    rows.forEach((row, i) =>
      row.forEach((value, j) => {
        ids[i * length + j] = BigInt(value);
        mask[i * length + j] = 1n;
      })
    );
    const shape = [rows.length, length];
    return {
      input_ids: new ort.Tensor('int64', ids, shape),
      attention_mask: new ort.Tensor('int64', mask, shape),
    };
  }
  async function embedText(words) {
    signal.throwIfAborted();
    const batch = textBatch(words);
    const pixel_values = new ort.Tensor('float32', new Float32Array(3 * 224 * 224), [1, 3, 224, 224]);
    const { text_embeds } = await session.run({ ...batch, pixel_values }, ['text_embeds']);
    return words.map((_, i) => encodeFeature(text_embeds.data.subarray(i * 512, (i + 1) * 512)));
  }
  let dictionary;
  const emptyText = textBatch(['图片']);
  async function describe(images) {
    if (!dictionary) {
      dictionary = [];
      const descriptions = categories.flatMap(
        (label) => prompts.get(label) ?? [label, '一张' + label + '的照片']
      );
      for (let i = 0; i < descriptions.length; i += 12) {
        const features = await embedText(descriptions.slice(i, i + 12));
        for (let j = 0; j < features.length; j += 2) {
          dictionary.push({
            label: categories[(i + j) / 2],
            values: meanFeature([decodeFeature(features[j]), decodeFeature(features[j + 1])]),
          });
        }
      }
    }
    const vectors = [];
    for (const rgb of images) {
      signal.throwIfAborted();
      const pixel_values = imageTensor(
        ort,
        rgb,
        224,
        224,
        [0.48145466, 0.4578275, 0.40821073],
        [0.26862954, 0.26130258, 0.27577711]
      );
      const { image_embeds } = await session.run({ ...emptyText, pixel_values }, ['image_embeds']);
      vectors.push(image_embeds.data);
    }
    const values = meanFeature(vectors);
    const ordered = dictionary
      .map((item) => ({ label: item.label, score: cosine(item.values, values) }))
      .sort((a, b) => b.score - a.score);
    const labels = ordered
      .slice(0, 2)
      .filter((row, index) => row.score >= Math.max(index ? 0.4 : 0.35, ordered[0].score - 0.018))
      .map((row) => row.label);
    return { feature: encodeFeature(values), labels };
  }
  return { describe, embedText: (words) => queryEmbeddings(words, embedText), close };
}
module.exports = { openVision, encodeFeature, tokens, meanFeature, queryEmbeddings };
