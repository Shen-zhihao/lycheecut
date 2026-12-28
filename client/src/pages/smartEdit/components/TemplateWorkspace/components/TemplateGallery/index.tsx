// 浏览随软件提供的模板，确认使用时才更改当前工程。
import { useState } from 'react';
import { BusyButton } from '@/components/Loading';
import TemplatePicker, { TemplateCover } from '@/components/TemplatePicker';
import { Button } from '@/components/ui';
import { templateKey } from '@/domain/templateDrafts';
import { localTemplates } from '@/pages/smartEdit/components/TemplateWorkspace/lib/templateSession';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { templatePresentation } from '@/templates';

export default function TemplateGallery({
  app,
  locked,
  edit,
}: {
  app: EditorController;
  locked: boolean;
  edit: () => void;
}) {
  const [candidate, setCandidate] = useState(
    () =>
      localTemplates.find((entry) => templateKey(entry) === templateKey(app.template)) ?? localTemplates[0]
  );
  if (!candidate) {
    return (
      <p className="notice warn" role="status">
        没有可用的本地模板，请返回多轨剪辑。
      </p>
    );
  }

  const { name, description } = templatePresentation(candidate.manifest);
  const required = candidate.manifest.slots.filter((slot) => !slot.optional);
  const current = app.templateChosen && templateKey(candidate) === templateKey(app.template);

  return (
    <div className="workbench-panels">
      <section className="workbench-scroll template-gallery" aria-label="本地模板">
        <h2>选择模板</h2>
        <TemplatePicker
          entries={localTemplates}
          current={app.template}
          candidate={candidate}
          first
          disabled={locked}
          browse={setCandidate}
        />
      </section>
      <aside className="workbench-properties" aria-label="模板详情">
        <div className="workbench-scroll" key={templateKey(candidate)}>
          <TemplateCover entry={candidate} />
          <h2>{name}</h2>
          {description && <p>{description}</p>}
          <p className="helper">
            {required.length
              ? '需要导入' + required.map((slot) => slot.label).join('、')
              : '可直接编辑和预览，无需导入素材。'}
          </p>
          {current && <span className="tag">当前模板</span>}
          {!current && app.templateDrafts[templateKey(candidate)] && (
            <p className="helper">将恢复上次编辑的参数和素材关联。</p>
          )}
        </div>
        <footer className="flow-footer">
          {app.templateChosen && !current && (
            <Button disabled={locked} onClick={edit}>
              返回当前模板
            </Button>
          )}
          <BusyButton
            className="button primary"
            disabled={locked}
            onClick={() =>
              app.run(async () => {
                if (!current) await app.selectTemplate(candidate);
                edit();
              })
            }
          >
            {current ? '继续编辑' : '使用此模板'}
          </BusyButton>
        </footer>
      </aside>
    </div>
  );
}
