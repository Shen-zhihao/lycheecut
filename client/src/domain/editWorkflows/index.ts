// AI 剪辑 Skill 卡片的纯目录和上下文检查，不自动提交模型请求。
export type EditWorkflowContext = {
  hasVideo: boolean;
  hasCaptions: boolean;
  selectedClip: boolean;
  selectedCaption: boolean;
};

export type EditWorkflow = {
  id: string;
  label: string;
  description: string;
  requiredContext: keyof EditWorkflowContext | 'none';
  promptTemplate: string;
};

export const editWorkflows: readonly EditWorkflow[] = [
  { id: 'cleanup-pauses', label: '清理停顿', description: '找出明显空档，先生成可试听候选。', requiredContext: 'hasVideo', promptTemplate: '清理明显停顿和开头空白，保留原声和画面顺序。' },
  { id: 'filler-cleanup', label: '口头禅清理', description: '识别重复口头禅，逐项列出候选。', requiredContext: 'hasCaptions', promptTemplate: '清理不影响语义的口头禅和重复句，先列候选并保留人工确认。' },
  { id: 'caption-proofread', label: '字幕校对', description: '修正错字和标点，不移动音画。', requiredContext: 'hasCaptions', promptTemplate: '校对字幕错字、标点和断句，不改变音画时间。' },
  { id: 'short-version', label: '剪成短版', description: '根据重点生成一版短时长候选。', requiredContext: 'hasCaptions', promptTemplate: '保留核心观点和完整结论，剪成更紧凑的短版，先说明取舍。' },
  { id: 'vertical-short', label: '平台竖屏版', description: '创建竖屏交付候选，保留主叙事。', requiredContext: 'hasVideo', promptTemplate: '创建适合竖屏发布的候选版本，保留主体和关键字幕，不新增生成素材。' },
  { id: 'selected-edit', label: '编辑当前选区', description: '只处理当前片段、字幕和引用素材。', requiredContext: 'selectedClip', promptTemplate: '只处理当前选区，严格引用已选片段、字幕和素材。' },
];

export function availableEditWorkflows(context: EditWorkflowContext) {
  return editWorkflows.filter((workflow) => workflow.requiredContext === 'none' || context[workflow.requiredContext]);
}

export function buildWorkflowPrompt(workflow: EditWorkflow, refs: { clipIds: string[]; captionIds: string[]; assetIds: string[] }) {
  return [workflow.promptTemplate,
    `片段编号：${refs.clipIds.length ? refs.clipIds.join(', ') : '无'}`,
    `字幕编号：${refs.captionIds.length ? refs.captionIds.join(', ') : '无'}`,
    `素材编号：${refs.assetIds.length ? refs.assetIds.join(', ') : '无'}`,
    '请先生成可预览候选，不要直接写入工程。',
  ].join('\n');
}

export function assertWorkflowRevision(expected: string, actual: string) {
  if (expected !== actual) throw Error('snapshot_stale');
}

export function changedTracks(changes: { track: string }[]) {
  return [...new Set(changes.map((change) => change.track))].sort();
}
