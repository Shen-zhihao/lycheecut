export type Scene = Record<string, unknown> & {
  type: string;
  start: number;
  end: number;
};

export const sceneTypes: Record<string, string> = { single: '概念', compare: '对比', steps: '步骤', stat: '数字', cause: '因果', list: '列表', quote: '金句', sketch: '线稿', headline: '新闻标题', media: '素材展示', opinion: '观点', chapter: '章节' };
