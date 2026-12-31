// 候选表单允许保留未完成的数字与文本。提交前只取当前模式可编辑的字段并校验。
import {
  readInstruction,
  type StoryInstruction,
} from '@/pages/smartEdit/components/LocalEditAssistant/lib/storyInstruction';
export const modeNames = {
  highlights: '高光粗剪',
  broll: '文稿配空镜',
  finish: '包装与调音',
  subject: '抠图与跟踪',
  search: '查找画面',
};
export type StoryForm = {
  mode: keyof typeof modeNames;
  query: string;
  title: string;
  targetSeconds: string;
  shotSeconds: string;
  order: string;
  style: string;
  look: string;
  audio: string;
  ratio: string;
  detector: string;
  pace: string;
  effect: string;
  text: string;
};
export function storyForm(options: StoryInstruction): StoryForm {
  const params = options.mode === 'subject' || options.mode === 'search' ? undefined : options;
  return {
    mode: options.mode,
    query: options.mode === 'search' ? options.query : (params?.query ?? ''),
    title: params?.title ?? '',
    targetSeconds: String(params?.targetSeconds ?? 30),
    shotSeconds: String(
      params?.shotSeconds ?? (params?.style === 'cinema' ? 5 : params?.style === 'lively' ? 2 : 3)
    ),
    order: params?.order ?? 'relevance',
    style: params?.style ?? '',
    look: params?.look ?? '',
    audio: params?.audio ?? '',
    ratio: params?.ratio ?? '',
    detector: params?.detector ?? 'portrait',
    pace: params?.pace ?? 'normal',
    effect: options.mode === 'subject' ? options.effect : 'cutout',
    text: options.mode === 'subject' ? (options.text ?? '') : '',
  };
}
export function submitStoryForm(form: StoryForm) {
  const {
    mode,
    query,
    title,
    order,
    targetSeconds,
    shotSeconds,
    ratio,
    pace,
    detector,
    look,
    style,
    audio,
    effect,
    text,
  } = form;
  if (mode === 'search') return readInstruction({ mode, query: query.trim() });
  if (mode === 'subject')
    return readInstruction({ mode, effect, ...(effect === 'track_label' ? { text: text.trim() } : {}) });
  if (mode === 'finish' && !style && !look && !audio && !ratio && !title.trim())
    throw Error('请选择一种风格、画幅、调色或混音，或填写片头标题。');
  return readInstruction({
    mode,
    ...(mode === 'highlights' ? { order, targetSeconds: Number(targetSeconds) } : {}),
    ...(mode !== 'finish'
      ? { shotSeconds: Number(shotSeconds), ...(query.trim() ? { query: query.trim() } : {}) }
      : {}),
    ...(ratio ? { ratio, detector, pace } : {}),
    ...(look ? { look } : {}),
    ...(title.trim() ? { title: title.trim() } : {}),
    ...(style ? { style } : {}),
    ...(audio ? { audio } : {}),
  });
}
