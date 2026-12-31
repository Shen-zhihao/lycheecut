// 按原时码逐处对照，修改勾选后重新渲染整个组合。
import { useMemo } from 'react';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { reviewLines } from '@/domain/editReview';
import { mapFrameAcrossRanges } from '@/domain/speechSelection';
import { isDesktop } from '@/native';
import { safeMessage } from '@/api';
import { Button, Input, Selector } from '@/components/ui';
import type { WholeEditor } from '@/pages/smartEdit/hooks/useWholeEdit';
import './style.css';

export default function WholeEdit({
  editor,
  app,
  onCaption,
  busy,
  back,
}: {
  editor: WholeEditor;
  app: EditorController;
  onCaption: (id: string) => void;
  busy: boolean;
  back: () => void;
}) {
  const fps = app.timeline?.fps ?? 30;
  const { result, active, progress, error } = editor;
  const { savedMovie, recheckMovie } = app.editorProject;
  const { excluded, selectionChanged } = editor;
  const local = result?.localCleanup;
  const speech = local?.speech ?? app.speech;
  const { lines, segments, compared } = useMemo(
    () => reviewLines(app.timeline, app.assets, app.editing.captions, speech, Boolean(app.captionProblem)),
    [app.timeline, app.assets, app.editing.captions, speech, app.captionProblem]
  );
  const issues = lines.filter((row) => row.kind);
  const unchecked = segments.filter((item) => item.kind === 'script_unchecked').length;
  const flagged =
    issues.length + segments.filter((item) => item.kind && item.kind !== 'script_unchecked').length;
  function listen(from: number, to: number, candidate = Boolean(result?.plan && !result.changes)) {
    if (to <= from) return;
    return (
      <div className="review-actions">
        <Button
          size="sm"
          label="循环原片"
          disabled={busy || !editor.canListen}
          onClick={() => editor.listen(from, to, false)}
        />
        {candidate && (
          <Button
            size="sm"
            label="循环候选"
            disabled={busy || !editor.canListen || selectionChanged}
            onClick={() => editor.listen(from, to, true)}
          />
        )}
      </div>
    );
  }
  const accepted =
    result?.rows.filter((row) => row.status !== 'preserved' && !excluded.includes(row.index)) ?? [];
  function start(indices?: number[]) {
    void editor.start(editor.keep, indices).catch((reason) => editor.setError(safeMessage(reason)));
  }
  return (
    <div className="transcript-panel whole-review">
      <div className="transcript-heading">
        <strong>审片</strong>
        {editor.looping && <Button size="sm" label="停止循环" onClick={editor.stopLoop} />}
        <Button
          size="sm"
          variant="ghost"
          label="返回"
          disabled={!!progress}
          onClick={() => {
            editor.discard();
            back();
          }}
        />
      </div>
      {!progress && !result && (app.editorProject.confirmedId || app.output) && (
        <div className="review-phrase" role="status">
          {app.editorProject.confirmedId && (
            <strong>{app.editorProject.dirty ? '候选已应用 · 待保存' : '候选已应用 · 工程已保存'}</strong>
          )}
          {app.movieReview ? (
            <>
              {app.movieReview.confirmed && <p>本次导出与确认的候选一致。</p>}
              <p>
                {app.movieReview.checked ? '上次文件核验通过' : '文件待核验'} · {app.movieReview.frames} 帧 ·{' '}
                {app.movieReview.subtitles ? '已烧录字幕，遮挡需人工核对' : '未烧录字幕'}
              </p>
              <Button
                label="重新核验成片"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void app.run(async () => {
                    if (!app.movieReview || !(await app.exportReceipt(app.movieReview.outputId)))
                      throw Error('文件或工程已变化，请检查原成片。');
                  })
                }
              />
            </>
          ) : (
            app.output && <p>当前版本没有可用的成片核验记录。</p>
          )}
        </div>
      )}
      {!progress && !result && !app.output && savedMovie && (
        <div className="review-phrase" role="status">
          <strong>{savedMovie.checked ? '本次文件复查通过' : '同版成片 · 待复查'}</strong>
          <p>
            {savedMovie.evidence.frames} 帧 ·{' '}
            {savedMovie.evidence.subtitles ? '已烧录字幕，遮挡需人工核对' : '未烧录字幕'}
          </p>
          <Button
            label="复查已保存的成片"
            size="sm"
            disabled={busy}
            onClick={() => void app.run(recheckMovie)}
          />
        </div>
      )}
      {app.editorProject.speechIncomplete && (
        <p className="notice warn">实录缓存不完整，需重新识别或保存。原稿和字幕已保留。</p>
      )}
      {!progress && (
        <details className="review-text" open={!result && (!!flagged || !!unchecked)}>
          <summary>
            核对台词 · {!speech ? '待识别' : flagged + ' 处疑点'}
            {unchecked > 0 && ` · ${unchecked} 段未检查`}
          </summary>
          <p className="helper">
            实录与字幕已比对 {compared} 句。
            {segments.length
              ? `原稿 ${segments.length} 段，${unchecked} 段未核对。`
              : '没有可定位的分段原稿。'}
          </p>
          {!segments.length && app.transcript && (
            <details>
              <summary>查看未分段文案</summary>
              <p>{app.transcript}</p>
            </details>
          )}
          {!speech && (
            <p className="helper">
              {app.canTranscribe ? '尚未核对原声。识别只更新实录，保留当前字幕。' : '主轨没有可识别的原声。'}
            </p>
          )}
          {app.speechError && <p className="notice warn">{app.speechError}</p>}
          {app.captionProblem && <p className="notice warn">{app.captionProblem}</p>}
          {app.transcribing && (
            <p className="helper" role="status">
              {app.speechProgress || '正在识别原声…'}
            </p>
          )}
          {app.transcribing ? (
            <Button size="sm" label="取消识别" onClick={app.cancelTranscription} />
          ) : (
            !result &&
            app.canTranscribe && (
              <Button
                size="sm"
                label={app.speech ? '重新识别原声' : '识别原声'}
                disabled={busy || !isDesktop}
                onClick={() =>
                  void app.run(async () => {
                    await app.analyzeSpeech(true);
                  })
                }
              />
            )
          )}
          {speech?.unverified.map((span, index) => (
            <div className="review-phrase" key={index}>
              <small>
                {(span.start / fps).toFixed(2)} 秒 ·{' '}
                {span.reason === 'alignment_unchecked'
                  ? '识别时码不确定，请试听核对'
                  : span.reason === 'no_speech'
                    ? '未识别到台词'
                    : '未检查原声'}
              </small>
              {listen(span.start, span.end)}
            </div>
          ))}
          {segments.map(({ original, kind, linked, spoken, subtitles, startFrame, endFrame }) => (
            <article className="review-phrase" key={original.slot}>
              <strong>
                第 {original.number} 段 ·{' '}
                {kind === 'script_unchecked'
                  ? '未核对'
                  : kind === 'script_number_difference'
                    ? '原声数字疑点'
                    : kind
                      ? '原声措辞疑点'
                      : '原稿与实录一致'}
              </strong>
              <p>原稿　{original.text}</p>
              <p>实录　{spoken || (linked ? '待识别' : '素材或区间已变化')}</p>
              <p>字幕　{linked ? subtitles.map((row) => row.text).join('') || '暂无' : '需重新关联'}</p>
              {listen(startFrame, endFrame)}
              {linked && !result && subtitles.length === 1 && (
                <Button
                  size="sm"
                  variant="ghost"
                  label="校正字幕"
                  onClick={() => onCaption(subtitles[0].id)}
                />
              )}
            </article>
          ))}
          {(segments.length ? issues : lines).map((row, index) => (
            <article className="review-phrase" key={index}>
              <strong>
                {(row.startFrame / fps).toFixed(2)} 秒 ·{' '}
                {row.kind === 'alignment_unchecked'
                  ? '时码待核对'
                  : row.kind === 'missing_caption'
                    ? '缺少字幕'
                    : row.kind === 'number_difference'
                      ? '字幕数字疑点'
                      : row.kind
                        ? '字幕措辞疑点'
                        : '字幕与实录一致'}
              </strong>
              <p>实录　{row.spoken}</p>
              <p>字幕　{row.caption?.text || '暂无'}</p>
              {listen(row.startFrame, row.endFrame)}
              {!result && row.caption && (
                <Button
                  size="sm"
                  variant="ghost"
                  label="校正字幕"
                  onClick={() => row.caption && onCaption(row.caption.id)}
                />
              )}
            </article>
          ))}
        </details>
      )}
      {progress ? (
        <>
          <p role="status" className="helper">
            {progress}
          </p>
          <Button label="取消精剪" onClick={editor.cancel} />
        </>
      ) : !result ? (
        <>
          <section className="review-semantic" aria-label="口播语义剪辑">
            <Button
              label="本地语义试剪"
              disabled={
                !editor.canStartLocalCleanup ||
                !isDesktop ||
                !app.timeline?.clips.length ||
                (!app.canTranscribe && !app.speech?.words.length)
              }
              onClick={() => void editor.startLocalCleanup()}
            />
            <p className="helper">
              在本机识别口癖、重复和重说，不调用外部模型。保护数字、金额和否定词，缺少原声证据时保留。确认前只改副本。
            </p>
          </section>
          <Selector
            label="压缩停顿 · 句间留白"
            value={String(editor.keep)}
            onChange={(value) => editor.setKeep(Number(value))}
            options={[
              { value: '8', label: '紧凑 · 0.27 秒' },
              { value: '12', label: '自然 · 0.40 秒' },
              { value: '18', label: '舒缓 · 0.60 秒' },
            ]}
          />
          <p className="helper">
            按当前字幕压缩停顿。没有字幕时先在本机转写。支持连续原速视频和配乐，修改只在确认后生效。
          </p>
          <Button
            label="开始自动剪辑"
            variant="primary"
            disabled={busy || !isDesktop || !app.timeline?.clips.length}
            onClick={() => start()}
          />
        </>
      ) : (
        <>
          {local ? (
            <div className="review-semantic" role="status">
              <strong>
                本地语义试剪 · 已选 {result.semanticCuts?.length ?? 0} / {result.semanticProposals?.length} 处
              </strong>
              <p className="helper">
                {result.semanticCuts?.length
                  ? '副本缩短 ' +
                    ((result.sourceFrames - result.frames) / fps).toFixed(2) +
                    ' 秒。请逐处试听，取消勾选可保留原片。'
                  : '未勾选任何剪点，已保留原片。勾选后可试听副本。'}
              </p>
              <p className="helper">
                保护数字、金额和否定词，题外话仅提示。
                {!!local.protectedCount && `跳过 ${local.protectedCount} 处受保护或过短的内容。`}
                {!!local.tangentCount && `保留 ${local.tangentCount} 处疑似题外话。`}
                {!!local.preserved.length && `另有 ${local.preserved.length} 处切点不安全，已保留原片。`}
                {!!speech?.unverified.length && '时码待核对的区间已保留。'}
              </p>
              {result.aligned && <p className="helper">确认后将按本次实录补充字幕，原稿不变。</p>}
            </div>
          ) : result.semanticProposals ? (
            <p className="notice warn">
              外部提出 {result.semanticProposals.length} 处语义剪辑，当前勾选{' '}
              {result.semanticCuts?.length ?? 0}{' '}
              处。改动仅作用于副本，请逐刀试听，确认不会误删人名、主动留白或有意重复后再应用。
            </p>
          ) : result.mode === 'quality' ? (
            <p className="notice warn">
              成片质检提出局部修复建议。请核对预览中的声音、字幕和画面，确认后再应用。应用后需要重新导出并再次核验。
            </p>
          ) : result.mode === 'caption_style' ? (
            <p className="notice warn">外部提出字幕样式或显隐修改。请核对预览和应用确认，不读取正文。</p>
          ) : result.mode === 'transcript' ? (
            <p className="notice warn">
              外部请求用本轮本地实录更新工程字幕，共 {result.plan?.editing.captions.length ?? 0}{' '}
              句。该候选不改变原稿，请先核对预览再应用。
            </p>
          ) : result.changes ? (
            <p className="notice warn">
              外部提出 {result.changes.length} 项修改。请对照原片逐项核对，未进行自动停顿复核。
            </p>
          ) : (
            <p role="status" className="helper">
              共 {result.rows.length} 处，修正 {result.rows.filter((row) => row.status === 'repaired').length}{' '}
              处，保留原片 {result.rows.filter((row) => row.status === 'preserved').length} 处。候选缩短{' '}
              {((result.sourceFrames - result.frames) / fps).toFixed(2)} 秒。
            </p>
          )}
          {!!result.skipped && (
            <p className="helper">另保留 {result.skipped} 处，涉及识别台词、缺少语音证据或已达到片段上限。</p>
          )}
          {!result.changes && !result.semanticProposals && (
            <p className="helper">已检查字幕时码。烧录位置和遮挡请对照预览核对。</p>
          )}
          {!local && result.aligned && (
            <p className="helper">候选使用本机实录新增或调整字幕时间。请在应用前核对。</p>
          )}
          {result.music === 'continuous' && (
            <p className="helper">配乐未检出连续 0.2 秒低音量，混音接点已检查。</p>
          )}
          {result.music === 'gaps' && (
            <p className="notice warn">配乐中有低音量或留白，请核对是否符合预期。</p>
          )}
          {result.visualTruncated && (
            <p className="notice warn">画面疑点超过 200 处，仅列出 200 处。请分段复核。</p>
          )}
          <div className="transcript-lines" aria-label="整片复核结果">
            {result.omitted?.map((row) => (
              <div className="review-phrase" key={'skip-' + row.index}>
                <strong>第 {row.index + 1} 句后 · 保留原片</strong>
                <small>
                  {(row.start / fps).toFixed(2)}–{(row.end / fps).toFixed(2)} 秒 ·{' '}
                  {row.reason === 'speech'
                    ? '有识别台词'
                    : row.reason === 'capacity'
                      ? '达到片段上限'
                      : row.reason === 'excluded'
                        ? '未勾选'
                        : '原声未检查'}
                </small>
                {listen(row.start, row.end)}
              </div>
            ))}
            {result.changes?.map((change, index) => {
              const story = result.shots !== undefined;
              // 既有审片候选已提供原片的播放帧。只有智能成片同时记录源时间线与候选时间线的帧。
              const previewingStory = story && active;
              const frame = previewingStory ? change.frame : (change.originalFrame ?? change.frame);
              const map = previewingStory && result.plan ? result.plan.timeMap : app.timeMap;
              const seconds = story ? map.toOutput(frame / fps) : frame / fps;
              const reordered = story && result.changes?.[0]?.kind === 'highlights';
              const unmapped = reordered && !active && change.originalFrame === undefined;
              return (
                <Button
                  key={index}
                  variant="bare"
                  disabled={busy || (!story && active) || unmapped}
                  onClick={() => editor.locate(Math.round(seconds * fps))}
                >
                  {unmapped
                    ? '切至候选定位'
                    : (previewingStory ? '候选 ' : '原片 ') + seconds.toFixed(2) + ' 秒'}{' '}
                  · {change.label}
                </Button>
              );
            })}
            {result.semanticProposals?.map((cut, position) => {
              const number = (local ? position : cut.index) + 1;
              const checked = !excluded.includes(cut.index);
              const reason =
                cut.reason === 'filler'
                  ? '口癖'
                  : cut.reason === 'retake'
                    ? '重说'
                    : cut.reason === 'repetition'
                      ? '重复'
                      : '跑题';
              return (
                <div className="transcript-line" data-local-cut={local ? true : undefined} key={cut.index}>
                  <Input
                    type="checkbox"
                    aria-label={'采用第 ' + number + ' 处语义剪辑'}
                    disabled={busy}
                    checked={checked}
                    onChange={() => editor.toggleCut(cut.index)}
                  />
                  <Button
                    variant="bare"
                    disabled={busy}
                    onClick={() =>
                      editor.locate(
                        active ? mapFrameAcrossRanges(cut.start, result.semanticCuts ?? []) : cut.start
                      )
                    }
                  >
                    <small>
                      {!local && `第 ${number} 处 · `}
                      {reason} · 原片 {(cut.start / fps).toFixed(2)}–{(cut.end / fps).toFixed(2)} 秒
                    </small>
                    <span>{cut.text}</span>
                    <small>
                      {checked ? '将删除 ' + ((cut.end - cut.start) / fps).toFixed(2) + ' 秒' : '保留原片'}
                    </small>
                  </Button>
                  {listen(cut.start, cut.end, checked)}
                </div>
              );
            })}
            {local?.preserved.map((item) => (
              <div className="review-phrase" key={'kept-' + item.start}>
                <small>
                  原片 {(item.start / fps).toFixed(2)}–{(item.end / fps).toFixed(2)} 秒
                </small>
                <p>
                  保留「{item.text}」 · {item.reason === 'boundary' ? '原声边界证据不足' : '与相邻切点过近'}
                </p>
                {listen(item.start, item.end, false)}
              </div>
            ))}
            {(active || !result.plan) &&
              result.visual.map((issue) => (
                <Button
                  variant="bare"
                  key={issue.kind + issue.startFrame}
                  disabled={busy}
                  onClick={() => editor.locate(issue.startFrame)}
                >
                  {(issue.startFrame / fps).toFixed(2)} 秒 ·{' '}
                  {issue.kind === 'scene_change'
                    ? '疑似镜头切换'
                    : issue.kind === 'static_picture'
                      ? '长时间静止，请核对'
                      : issue.kind === 'cut_jump'
                        ? '切点画面跳变，请核对'
                        : issue.kind === 'short_frame'
                          ? '疑似短残帧，请核对'
                          : '疑似黑场，请核对'}
                </Button>
              ))}
            {result.rows.map((row) => {
              const last = row.attempts[row.attempts.length - 1];
              const reason =
                row.reason ?? (last.head === 'unknown' || last.tail === 'unknown' ? 'unverified' : 'clipped');
              const kept =
                reason === 'unverified'
                  ? '原声证据不足'
                  : reason === 'audio_content'
                    ? '含背景声或配乐'
                    : reason === 'short_pause'
                      ? '可剪静音不足'
                      : '仍有截音风险';
              return (
                <div className="transcript-line" key={row.index}>
                  <Input
                    type="checkbox"
                    aria-label={'采用第 ' + (row.index + 1) + ' 句后的修改'}
                    disabled={busy || row.status === 'preserved'}
                    checked={row.status !== 'preserved' && !excluded.includes(row.index)}
                    onChange={() => editor.toggleCut(row.index)}
                  />
                  <Button
                    variant="bare"
                    disabled={busy}
                    onClick={() => editor.locate(active ? row.outputFrame : row.start)}
                  >
                    <small>
                      第 {row.index + 1} 句后 · {(row.start / fps).toFixed(2)} 秒
                    </small>
                    <span>
                      {row.status === 'preserved'
                        ? '保留原片，需试听'
                        : row.status === 'repaired'
                          ? '修正后通过'
                          : '初剪通过'}
                    </span>
                    <small>
                      {row.status === 'preserved'
                        ? kept
                        : '缩短 ' + ((last.end - last.start) / fps).toFixed(2) + ' 秒'}
                    </small>
                  </Button>
                  {listen(last.start, last.end)}
                </div>
              );
            })}
          </div>
          <div className="transcript-heading">
            {result.plan && (
              <Button
                size="sm"
                label={active ? '对照原片' : '试听候选'}
                disabled={
                  busy ||
                  selectionChanged ||
                  (Boolean(result.semanticProposals) && !result.semanticCuts?.length)
                }
                onClick={editor.toggle}
              />
            )}
            <Button size="sm" label="重新选择" disabled={busy} onClick={editor.discard} />
          </div>
          {selectionChanged && (
            <p role="status" className="notice warn">
              选择已变化，需重新复核后才能应用。
            </p>
          )}
          {selectionChanged ? (
            <Button
              label="重新复核勾选项"
              disabled={busy || !accepted.length}
              onClick={() => start(accepted.map((row) => row.index))}
            />
          ) : (
            (result.plan || local) && (
              <Button
                variant="primary"
                label={
                  result.semanticProposals
                    ? '应用所选语义剪辑'
                    : result.mode === 'quality'
                      ? '应用质检修复'
                      : result.mode === 'caption_style'
                        ? '应用字幕样式修改'
                        : result.mode === 'transcript'
                          ? '应用本地转写字幕'
                          : '应用整片精剪'
                }
                disabled={!editor.ready}
                onClick={() =>
                  void editor.apply(result.id).catch((reason) => editor.setError(safeMessage(reason)))
                }
              />
            )
          )}
        </>
      )}
      {error && (
        <p className="notice err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
