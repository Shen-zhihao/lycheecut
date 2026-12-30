// 仅操作模板素材槽，替换或解除关联时保留素材库与多轨引用。
import { BusyButton } from '@/components/Loading';
import { Button, OptionSelect } from '@/components/ui';
import { accepts, libraryAssets, relinkLibraryAsset, retainMedia } from '@/lib/editorMedia';
import { isDesktop } from '@/native';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { matchesSource } from '@/smartEditResult';

const kindLabels = {
  video: '视频',
  audio: '音频',
  image: '图片',
  media: '图片或视频',
};

export default function TemplateMedia({ app, locked }: { app: EditorController; locked: boolean }) {
  const library = libraryAssets(app.assets);
  const { slots } = app.template.manifest;
  return (
    <>
      {!slots.some((slot) => !slot.optional) && <p className="helper">素材均为可选，可直接编辑参数。</p>}
      {slots.map((slot) => {
        const file = app.assets[slot.id];
        const expected = app.aiSource?.assets[slot.id];
        const choices = library.filter(
          (asset) =>
            asset.asset_id &&
            asset.path &&
            !asset.missing &&
            accepts(slot.kind, asset) &&
            (!expected || matchesSource(asset, expected))
        );
        return (
          <article key={slot.id} className="flow-media-card">
            <h3>
              {slot.label} · {slot.optional ? '可选' : '必需'}
            </h3>
            {file && <p>{file.name}</p>}
            {file?.missing || (expected && !matchesSource(file, expected)) ? (
              <p className="notice warn" role="status">
                请重新关联原始素材。
              </p>
            ) : (
              <small>
                {kindLabels[slot.kind]}
                {file?.duration ? ' · ' + file.duration.toFixed(2) + ' 秒' : ''}
              </small>
            )}
            <div className="button-row">
              <BusyButton
                className="button small secondary"
                disabled={locked || !isDesktop}
                onClick={() => app.run(() => app.choose(slot.id))}
              >
                {file ? '重新导入' : '导入素材'}
              </BusyButton>
              {file && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={locked}
                  onClick={() =>
                    void app.run(async () => {
                      const next = retainMedia(app.assets, app.timeline);
                      delete next[slot.id];
                      if (app.renderMode === 'preview') await app.closePreview(true);
                      app.setAssets(next);
                    })
                  }
                >
                  解除关联
                </Button>
              )}
            </div>
            {choices.length > 0 && (
              <OptionSelect
                aria-label={slot.label + ' · 从素材库选择'}
                value={choices.find((item) => item.asset_id === file?.asset_id)?.asset_id ?? ''}
                disabled={locked}
                onChange={(id) =>
                  void app.run(async () => {
                    const selected = choices.find((item) => item.asset_id === id);
                    if (!selected) throw Error('该素材已不可用，请重新选择。');
                    app.setAssets(
                      relinkLibraryAsset(app.assets, slot.id, selected, app.timeline, app.timelineBook)
                    );
                  })
                }
              >
                <option value="" disabled>
                  从素材库选择
                </option>
                {choices.map((item) => (
                  <option key={item.asset_id} value={item.asset_id}>
                    {item.name}
                  </option>
                ))}
              </OptionSelect>
            )}
          </article>
        );
      })}
    </>
  );
}
