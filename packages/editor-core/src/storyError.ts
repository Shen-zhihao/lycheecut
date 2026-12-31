// 本地助手展示具体的修正建议，无界面调用只接收可公开的失败分类。
export class StoryEditError extends Error {
  readonly code: 'not_ready' | 'snapshot_stale' | 'no_changes';

  constructor(message: string, code: StoryEditError['code'] = 'not_ready') {
    super(message);
    this.name = 'StoryEditError';
    this.code = code;
  }
}
