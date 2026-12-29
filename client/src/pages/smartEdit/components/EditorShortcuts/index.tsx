// 编辑当前工作台的快捷键，保存成功后即时应用到编辑器。
import { useId, useState, type KeyboardEvent } from 'react';
import { Button, FormDialog } from '@/components/ui';
import {
  editorCommands,
  recordedCombo,
  resetEditorBindings,
  saveEditorBinding,
  useBindings,
  type EditorCommand,
} from '@/shortcuts/bindings';
import { formatCombo, isTextInputKey } from '@/shortcuts/keyCombo';
import './style.css';

export function EditorShortcuts({ onClose }: { onClose: () => void }) {
  const bindings = useBindings();
  const helpId = useId();
  const [recording, setRecording] = useState<EditorCommand>();
  const [error, setError] = useState('');

  function cancelRecording() {
    setRecording(undefined);
    setError('');
  }

  function record(event: KeyboardEvent<HTMLButtonElement>, command: EditorCommand) {
    if (isTextInputKey(event)) {
      // 交给输入法处理，避免输入法的 Esc 被弹窗当作关闭。
      event.stopPropagation();
      return;
    }
    if (event.key === 'Tab') return;
    if (event.repeat && (recording === command || ['Escape', ' ', 'Enter'].includes(event.key))) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (recording !== command) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      cancelRecording();
      return;
    }
    try {
      const combo = recordedCombo(event);
      if (!combo) return;
      saveEditorBinding(command, combo);
      cancelRecording();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '快捷键未能保存，请重试。');
    }
  }

  return (
    <FormDialog
      title="编辑器快捷键"
      size="compact"
      className="editor-shortcuts"
      trackChanges={false}
      onClose={onClose}
      feedback={error}
      actions={
        <>
          <Button
            variant="secondary"
            onClick={() => {
              cancelRecording();
              try {
                resetEditorBindings();
              } catch (reason) {
                setError(reason instanceof Error ? reason.message : '快捷键未能恢复，请重试。');
              }
            }}
          >
            恢复默认
          </Button>
          <Button variant="primary" onClick={onClose}>
            完成
          </Button>
        </>
      }
    >
      <div className="editor-shortcuts-body" data-editor-shortcuts="off">
        <p id={helpId} className="editor-shortcuts-help">
          选中一项后按下新组合，保存到本机并立即生效。按 Esc 或再次点击按键取消录入。
        </p>
        <ul className="editor-shortcuts-list" role="list">
          {editorCommands.map(({ id, label }) => {
            const active = recording === id;
            const comboId = helpId + '-' + id;
            return (
              <li className="editor-shortcuts-row" key={id}>
                <span>{label}</span>
                <Button
                  className="editor-shortcuts-key"
                  size="sm"
                  variant={active ? 'primary' : 'secondary'}
                  aria-label={'修改' + label + '快捷键'}
                  aria-pressed={active}
                  aria-describedby={active ? helpId : comboId}
                  onClick={(event) => {
                    if (active) {
                      cancelRecording();
                    } else {
                      event.currentTarget.focus();
                      setRecording(id);
                      setError('');
                    }
                  }}
                  onBlur={() => {
                    // 保留最近一次提示到下一次操作，避免失焦时移动即将点击的控件。
                    if (active) setRecording(undefined);
                  }}
                  onKeyDown={(event) => record(event, id)}
                >
                  {active ? <span>请按下快捷键…</span> : <kbd id={comboId}>{formatCombo(bindings[id])}</kbd>}
                </Button>
              </li>
            );
          })}
        </ul>
      </div>
    </FormDialog>
  );
}

export default EditorShortcuts;
