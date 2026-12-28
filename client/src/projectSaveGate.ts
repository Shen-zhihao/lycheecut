export interface SavedProjectIdentity { id: string; revision: number }

// 多个提交入口共享一次保存；未取得服务端项目身份时，调用方不得继续创建模型任务。
export function createProjectSaveGate<P extends SavedProjectIdentity>() {
  let pending: Promise<P> | undefined;
  return (save: () => Promise<P | undefined>): Promise<P> => {
    if (pending) return pending;
    const operation = Promise.resolve().then(save).then(project => {
      if (!project?.id || !Number.isInteger(project.revision) || project.revision < 1) throw Error('项目尚未保存成功，未提交模型任务。');
      return project;
    });
    pending = operation;
    void operation.finally(() => { if (pending === operation) pending = undefined; }).catch(() => {});
    return operation;
  };
}
