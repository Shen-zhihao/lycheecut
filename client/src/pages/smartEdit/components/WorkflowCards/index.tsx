// 常用剪辑 Skill 卡片。点击只填入可编辑要求，不会自动调用模型或写入工程。
import {
  availableEditWorkflows,
  buildWorkflowPrompt,
  type EditWorkflowContext,
} from '@/domain/editWorkflows';
import './style.css';

export default function WorkflowCards({
  context,
  refs,
  onPrompt,
}: {
  context: EditWorkflowContext;
  refs: { clipIds: string[]; captionIds: string[]; assetIds: string[] };
  onPrompt: (prompt: string, workflowId: string) => void;
}) {
  return (
    <div className="workflow-cards" aria-label="常用剪辑工作流">
      {availableEditWorkflows(context).map((workflow) => (
        <button
          key={workflow.id}
          type="button"
          className="workflow-card"
          onClick={() => onPrompt(buildWorkflowPrompt(workflow, refs), workflow.id)}
        >
          <strong>{workflow.label}</strong>
          <span>{workflow.description}</span>
        </button>
      ))}
    </div>
  );
}
