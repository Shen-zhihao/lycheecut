// 智能成片先把要求变成可修改的选项，生成同版预览后才允许确认。
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Input, Textarea, Icon } from '@/components/ui';
import { useConfirm } from '@/components/Confirm';
import { safeMessage } from '@/api';
import { invoke } from '@/native';
import type { ProviderSummary } from '@/domain/modelConnection';
import {
  editablePicture,
  framingRatios,
  type IndexedScene,
  type SceneHit,
} from '@/domain/visualIntelligence';
import { frameTime } from '@/hooks/useEditorPlayback';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import type { SourceSelection } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';
import { visualAnalysis } from '@/pages/smartEdit/lib/visualAnalysis';
import type { EditScope, TimelinePlan } from '@/pages/smartEdit/lib/editProposal';
import { useCandidatePreview } from '@/pages/smartEdit/hooks/useCandidatePreview';
import { useVisionTask } from '@/pages/smartEdit/hooks/useVisionTask';
import VisionProgress from '@/pages/smartEdit/components/VisionProgress';
import {
  localInstruction,
  instructionMessages,
  readInstructionReply,
} from '@/pages/smartEdit/components/LocalEditAssistant/lib/storyInstruction';
import {
  createStoryCandidate,
  storySources,
  subjectActions,
} from '@/pages/smartEdit/components/LocalEditAssistant/lib/storyCandidate';
import {
  storyForm,
  submitStoryForm,
  modeNames,
  type StoryForm,
} from '@/pages/smartEdit/components/LocalEditAssistant/components/StoryAssistant/lib/storyForm';
import './style.css';

type Props = {
  app: EditorController;
  initialText: string;
  vertical: boolean;
  active: boolean;
  selection: EditScope;
  onPending: (value: boolean) => void;
  openSource: (source: SourceSelection) => void;
  head: number;
  provider?: ProviderSummary;
  references: string[];
  previewed?: TimelinePlan;
  previewReady: boolean;
  locked: boolean;
  preview: (plan?: TimelinePlan) => void;
  commit: (plan: TimelinePlan, usedRequest?: string) => void;
  close: () => void;
  seek: (frame: number) => void;
};
type Candidate = Awaited<ReturnType<typeof createStoryCandidate>> & {
  selectionKey: string;
  positions: number[];
  omitAutoTitle: boolean;
};
type Choice = 'title' | 'style' | 'look' | 'audio' | 'ratio';
const optionalEdits: Record<Choice, string> = {
  title: '片头标题',
  style: '自动包装',
  look: '调色',
  audio: '混音',
  ratio: '画幅重构',
};
const changes = Object.keys(optionalEdits) as Choice[];
const modes = Object.keys(modeNames) as (keyof typeof modeNames)[];
const examples = [
  '从「海边的日落」剪成 20 秒高光，暖色调',
  '根据台词配空镜，每镜 2 秒',
  '做竖屏版，电影感包装，突出人声',
  '给人物加跟踪标签「主角」',
  '找一下海边大桥的镜头',
];
const reasons = { query: '符合描述', caption: '匹配台词', diversity: '画面差异' };
export default function StoryAssistant({
  app,
  initialText,
  vertical,
  selection,
  onPending,
  openSource,
  head,
  active,
  provider,
  references,
  previewed,
  previewReady,
  locked,
  preview,
  commit,
  close,
  seek,
}: Props) {
  const confirm = useConfirm();
  const [question, setQuestion] = useState(initialText);
  const [form, setForm] = useState(() =>
    storyForm(vertical ? { mode: 'finish', ratio: '9:16' } : { mode: 'highlights' })
  );
  const [unread, setUnread] = useState(!vertical && !!initialText.trim());
  const usedRequest = useRef<string | undefined>(undefined);
  const [notice, setNotice] = useState('');
  const [reading, setReading] = useState(false);
  const reader = useRef<AbortController | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { timeline } = app;
  const clips =
    timeline?.clips.filter(
      (clip) => editablePicture(timeline, clip) && app.assets[clip.asset]?.kind === 'video'
    ) ?? [];
  const currentClip =
    selection.kind === 'clip' ? clips.find((clip) => clip.id === selection.id)?.id : undefined;
  const inferred = currentClip ?? (selection.kind === 'all' && clips.length === 1 ? clips[0].id : '');
  const [clipId, setClipId] = useState(inferred);
  const [results, setResults] = useState<SceneHit[]>();
  const searchIndex = useRef<IndexedScene[] | undefined>(undefined);
  const [limit, setLimit] = useState(6);
  const [order, setOrder] = useState<number[]>([]);
  const [skipped, setSkipped] = useState<number[]>([]);
  const [without, setWithout] = useState<Choice[]>([]);
  const selected = clips.find((clip) => clip.id === clipId);
  const sources = storySources(app, references);
  const selectionKey = JSON.stringify([
    app.timelineBook.activeId,
    references,
    selection,
    form.mode === 'subject' ? clipId : null,
  ]);
  const sourcesKey = JSON.stringify(
    sources.map(({ assetId, asset }) => [assetId, asset.asset_id, asset.sha256, asset.path, asset.duration])
  );
  const { progress, run, cancel, error: analysisError, clearError } = useVisionTask();
  const { project, candidate, showCandidate, ownsPreview, ready, applying, apply, discard, error, setError } =
    useCandidatePreview<Candidate>({
      app,
      busy: locked || !active,
      selectionKey,
      preview,
      previewed,
      previewReady,
    });
  const disabled = locked || !!progress || applying || reading || !!previewed;
  const { mode } = form;
  const fps = timeline?.fps ?? 30;
  const selecting = mode === 'highlights' || mode === 'broll';
  const chosen = order.filter((position) => !skipped.includes(position));
  const changed =
    !!candidate && (without.length > 0 || skipped.length > 0 || order.some((value, i) => value !== i));
  const controls =
    mode === 'subject'
      ? []
      : changes.filter(
          (field) =>
            form[field] || (field === 'title' && candidate?.changes.some((item) => item.kind === 'title'))
        );
  const inProgress = !!progress || reading || applying || !!candidate;
  useLayoutEffect(() => {
    onPending(inProgress);
    return () => onPending(false);
  }, [onPending, inProgress]);
  useLayoutEffect(() => setClipId(inferred), [inferred, project]);
  useLayoutEffect(() => {
    searchIndex.current = undefined;
  }, [project, selectionKey, sourcesKey, mode, active]);
  useLayoutEffect(() => {
    setResults(undefined);
    setLimit(6);
    clearError();
    return () => cancel();
  }, [project, selectionKey, sourcesKey, form.query, mode, active]);
  useLayoutEffect(() => {
    setReading(false);
    return () => {
      reader.current?.abort();
      reader.current = null;
    };
  }, [project, selectionKey, active, provider?.id, provider?.model]);
  useLayoutEffect(() => {
    if (panel.current?.parentElement) panel.current.parentElement.scrollTop = 0;
  }, [candidate, active]);
  function manual() {
    setUnread(false);
    setNotice('已手动调整，预览只使用下方选项。');
    setError('');
    clearError();
  }
  function change(field: keyof Omit<StoryForm, 'mode'>, value: string) {
    setForm((old) => ({ ...old, [field]: value }));
    manual();
  }
  function setMode(mode: StoryForm['mode']) {
    if (mode !== form.mode) usedRequest.current = undefined;
    setForm((old) => ({ ...old, mode }));
    manual();
  }
  function fill(text: string) {
    setError('');
    setNotice('');
    clearError();
    setUnread(true);
    usedRequest.current = undefined;
    try {
      setForm(storyForm(localInstruction(text)));
      usedRequest.current = text;
      setUnread(false);
      setNotice('已在本机填写，请核对下面的选项。');
    } catch (reason) {
      setError(safeMessage(reason));
    }
  }
  async function askModel() {
    if (!provider || reader.current || disabled || !question.trim()) return;
    const request = new AbortController();
    reader.current = request;
    setReading(true);
    setNotice('');
    setError('');
    clearError();
    try {
      if (
        !(await confirm(
          '将这段成片要求发送给当前模型？可能产生费用。不会附加素材、字幕或工程内容。',
          undefined,
          request.signal
        )) ||
        request.signal.aborted
      )
        return;
      setUnread(true);
      usedRequest.current = undefined;
      const id = crypto.randomUUID();
      const reply = await invoke<unknown>('complete_llm_edit', {
        input: {
          provider_id: provider.id,
          expected_model: provider.model,
          messages: instructionMessages(id, question),
        },
      }).finally(() => window.dispatchEvent(new Event('lycheecut-usage-updated')));
      if (request.signal.aborted) return;
      setForm(storyForm(readInstructionReply(reply, id)));
      usedRequest.current = question;
      setUnread(false);
      setNotice('已按模型建议填写，请核对下面的选项。');
    } catch (reason) {
      if (!request.signal.aborted) setError(safeMessage(reason));
    } finally {
      if (reader.current === request) {
        reader.current = null;
        setReading(false);
      }
    }
  }
  function generate() {
    if (
      !active ||
      unread ||
      reading ||
      progress ||
      applying ||
      locked ||
      (candidate ? !changed || !ownsPreview : !!previewed)
    )
      return;
    setNotice('');
    setError('');
    const nextForm = { ...form };
    if (candidate) for (const option of without) nextForm[option] = '';
    if (mode === 'search') {
      void run(
        async (work) => {
          const options = submitStoryForm(nextForm);
          if (options.mode !== 'search' || !sources.length) throw Error('请先导入可供查找的视频或图片。');
          return visualAnalysis(app, work, async (analysis) => {
            const index = searchIndex.current ?? (await analysis.index(sources));
            return { index, hits: await analysis.search(index, options.query) };
          });
        },
        ({ index, hits }) => {
          searchIndex.current = index;
          setResults(hits);
          setLimit(6);
        }
      );
      return;
    }
    const positions = candidate ? chosen.map((position) => candidate.positions[position]) : undefined;
    const omitAutoTitle = !!candidate?.omitAutoTitle || without.includes('title');
    void run(
      async (work) => {
        const options = submitStoryForm(nextForm);
        if (options.mode === 'search') throw Error('请先选择编辑方式。');
        const request =
          omitAutoTitle && options.mode !== 'subject' ? { ...options, autoTitle: false } : options;
        return createStoryCandidate(
          app,
          request,
          sources,
          selected,
          head,
          work,
          candidate ? { index: candidate.index, selection: positions } : undefined
        );
      },
      (result) => {
        const ids = result.shots.map((_, index) => index);
        showCandidate({ ...result, selectionKey, positions: positions ?? ids, omitAutoTitle });
        setOrder(ids);
        setSkipped([]);
        setWithout([]);
        setForm(nextForm);
      }
    );
  }
  function move(position: number, direction: number) {
    const next = [...order];
    const current = next[position];
    next[position] = next[position + direction];
    next[position + direction] = current;
    setOrder(next);
  }
  function select(field: keyof Omit<StoryForm, 'mode'>, label: string, items: Record<string, string>) {
    return (
      <label>
        {label}
        <select
          aria-label={label}
          value={form[field]}
          onChange={(event) => change(field, event.currentTarget.value)}
        >
          {Object.entries(items).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </label>
    );
  }
  const status = error || analysisError;
  const caution =
    mode === 'highlights'
      ? '应用会重排主画面，保留选中区间的原声和完整字幕，独立配乐裁到新片尾。'
      : '本次修改可一步撤销。';
  return (
    <div ref={panel} className="story-assistant" data-editor-shortcuts="off">
      <div className="story-heading">
        <strong>
          <Icon name="spark" size={15} />
          智能成片
        </strong>
        <Button
          size="sm"
          variant="ghost"
          disabled={applying || !!progress}
          onClick={() => {
            discard();
            close();
          }}
        >
          返回对话
        </Button>
      </div>
      {candidate ? (
        <>
          <div className="story-result" role="status">
            <strong>
              {modeNames[mode]} · {candidate.plan.timeMap.duration.toFixed(2)} 秒
            </strong>
            <span>
              {changed
                ? '选项已改变，请重新预览'
                : ready
                  ? '预览已就绪'
                  : ownsPreview
                    ? '等待预览就绪'
                    : '正在预览其他方案'}
            </span>
          </div>
          {mode === 'highlights' && Number(form.targetSeconds) > candidate.plan.sourceDuration + 1 / fps && (
            <p>可用镜头不足 {form.targetSeconds} 秒，已保留去重后的完整片段。</p>
          )}
          {!!candidate.shots.length && (
            <div className="story-shots" aria-label="选镜依据">
              {order.map((position, i) => {
                const shot = candidate.shots[position];
                const frame = Math.round(candidate.plan.timeMap.toOutput(shot.timelineFrame / fps) * fps);
                const cues = app.editing.captions.length ? app.editing.captions : app.speech?.captions;
                const cue =
                  shot.reason === 'caption'
                    ? cues?.find((line) => Math.ceil(line.start * fps - 1e-6) === shot.timelineFrame)?.text
                    : form.query;
                return (
                  <div className="story-selected-shot" key={position}>
                    <button
                      className="story-shot"
                      type="button"
                      aria-label={'查看候选镜头 ' + (i + 1) + ' ' + app.assets[shot.assetId]?.name}
                      disabled={changed || !ready || applying}
                      onClick={() => seek(frame)}
                    >
                      <span>
                        <b>{i + 1}</b> {app.assets[shot.assetId]?.name}
                      </span>
                      <small>
                        {reasons[shot.reason]}
                        {cue ? ' · ' + cue : ''}
                      </small>
                      <small>
                        原片 {frameTime(shot.startFrame, fps)} – {frameTime(shot.endFrame, fps)}
                      </small>
                      {!changed && <small>成片 {frameTime(frame, fps)}</small>}
                    </button>
                    <div className="story-tools">
                      <label>
                        <Input
                          type="checkbox"
                          checked={!skipped.includes(position)}
                          aria-label={'保留镜头 ' + (i + 1)}
                          disabled={!!progress || applying}
                          onChange={() =>
                            setSkipped((old) =>
                              old.includes(position) ? old.filter((n) => n !== position) : [...old, position]
                            )
                          }
                        />
                        保留
                      </label>
                      {mode === 'highlights' && order.length > 1 && (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={!!progress || applying || i === 0}
                            onClick={() => move(i, -1)}
                          >
                            前移
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={!!progress || applying || i === order.length - 1}
                            onClick={() => move(i, 1)}
                          >
                            后移
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {controls.length > 0 && (
            <div className="story-tools" aria-label="取舍成片选项">
              {controls.map((field) => (
                <label key={field}>
                  <Input
                    type="checkbox"
                    aria-label={'保留' + optionalEdits[field]}
                    disabled={!!progress || applying}
                    checked={!without.includes(field)}
                    onChange={() =>
                      setWithout((old) =>
                        old.includes(field) ? old.filter((value) => value !== field) : [...old, field]
                      )
                    }
                  />
                  {optionalEdits[field]}
                </label>
              ))}
            </div>
          )}
          {mode === 'subject' && selected && (
            <p>
              目标片段从 {frameTime(selected.start, fps)} 开始，长度 {selected.duration} 帧。
            </p>
          )}
          {form.audio &&
            !candidate.changes.some((change) => ['duck', 'audio', 'limiter'].includes(change.kind)) && (
              <p>未找到可安全调整的声音，已保留原混音。</p>
            )}
          <ul className="story-details">
            {candidate.changes
              .filter((change) => !['highlights', 'broll'].includes(change.kind))
              .map((change, i) => (
                <li key={i}>{change.label}</li>
              ))}
          </ul>
          <p>{caution}</p>
          {status && (
            <p role="alert" className="notice err">
              {status}
            </p>
          )}
          <div className="story-actions">
            <Button
              size="sm"
              disabled={applying}
              onClick={() => {
                setError('');
                discard();
              }}
            >
              放弃方案
            </Button>
            {changed ? (
              <Button
                size="sm"
                variant="primary"
                disabled={
                  !ownsPreview ||
                  !!progress ||
                  locked ||
                  applying ||
                  (selecting && !chosen.length) ||
                  (mode === 'finish' && controls.every((key) => without.includes(key)))
                }
                onClick={generate}
              >
                重新预览
              </Button>
            ) : (
              <Button
                size="sm"
                variant="primary"
                disabled={!ready || !!progress || applying}
                onClick={() =>
                  void apply('应用已预览的' + modeNames[mode] + '方案？' + caution, (plan) =>
                    commit(plan, usedRequest.current)
                  )
                }
              >
                应用成片方案
              </Button>
            )}
          </div>
        </>
      ) : (
        <>
          <fieldset disabled={disabled}>
            <Textarea
              rows={2}
              aria-label="成片要求"
              maxLength={2000}
              placeholder={examples[modes.indexOf(mode)]}
              value={question}
              onChange={(event) => {
                usedRequest.current = undefined;
                setQuestion(event.target.value);
                setUnread(!!event.target.value.trim());
                setResults(undefined);
                setNotice('');
                setError('');
                clearError();
              }}
            />
            <div className="story-tools">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  const example = examples[modes.indexOf(mode)];
                  setQuestion(example);
                  fill(example);
                }}
              >
                填入示例
              </Button>
              <Button size="sm" disabled={!question.trim()} onClick={() => fill(question)}>
                本机理解
              </Button>
              {provider && (
                <Button
                  size="sm"
                  disabled={!question.trim()}
                  title={'仅发送要求给 ' + provider.name}
                  onClick={() => void askModel()}
                >
                  用模型理解
                </Button>
              )}
            </div>
            <p role="status">
              {notice ||
                (unread
                  ? '文字尚未转为选项，请先点「本机理解」或手动调整下方选项。'
                  : '可用中文填写选项，也可以直接选择。只按下方选项生成预览。')}
            </p>
            <div className="story-modes" role="group" aria-label="成片方式">
              {modes.map((key) => (
                <Button
                  key={key}
                  size="sm"
                  variant={mode === key ? 'secondary' : 'ghost'}
                  aria-pressed={mode === key}
                  onClick={() => setMode(key)}
                >
                  {modeNames[key]}
                </Button>
              ))}
            </div>
            {mode === 'search' ? (
              <>
                <label>
                  画面描述
                  <Input
                    value={form.query}
                    placeholder="如 海边的大桥"
                    onChange={(event) => change('query', event.target.value)}
                  />
                </label>
                <p>仅在本机分析 {sources.length} 项画面。点击匹配结果在源监视器复查，不会更改时间线。</p>
                {results && (
                  <div className="story-shots" aria-label="镜头搜索结果">
                    <strong role="status">
                      {results.length
                        ? '找到 ' + results.length + ' 处匹配'
                        : '没有匹配的画面，试试更具体的描述。'}
                    </strong>
                    {results.slice(0, limit).map((hit) => {
                      const asset = app.assets[hit.assetId];
                      if (!asset?.asset_id || asset.missing) return null;
                      const selection = {
                        slot: hit.assetId,
                        assetId: asset.asset_id,
                        frame: hit.posterFrame,
                        start: hit.startFrame,
                        end: hit.endFrame,
                      };
                      return (
                        <button
                          key={hit.assetId + ':' + hit.startFrame}
                          type="button"
                          className="story-shot"
                          onClick={() => openSource(selection)}
                        >
                          <span>{asset.name}</span>
                          <small>
                            原片 {frameTime(hit.startFrame, fps)} – {frameTime(hit.endFrame, fps)} · 相似度{' '}
                            {hit.score?.toFixed(2)}
                          </small>
                        </button>
                      );
                    })}
                    {limit < results.length && (
                      <Button size="sm" onClick={() => setLimit(limit + 6)}>
                        更多镜头
                      </Button>
                    )}
                  </div>
                )}
              </>
            ) : mode === 'subject' ? (
              <>
                <label>
                  目标视频
                  <select
                    value={clipId}
                    aria-label="目标视频"
                    onChange={(event) => {
                      setClipId(event.currentTarget.value);
                      manual();
                    }}
                  >
                    {!selected && <option value="">请选一个片段</option>}
                    {clips.map((clip, i) => (
                      <option key={clip.id} value={clip.id}>
                        {i + 1} · {app.assets[clip.asset].name} · {frameTime(clip.start, fps)}
                      </option>
                    ))}
                  </select>
                </label>
                {select('effect', '主体处理', subjectActions)}
                {form.effect === 'track_label' && (
                  <label>
                    跟踪文字
                    <Input
                      value={form.text}
                      placeholder="最多 32 字"
                      onChange={(event) => change('text', event.target.value)}
                    />
                  </label>
                )}
                <p>
                  优先使用已存蒙版，否则按播放头或首帧分析全部人物。每段最长 12
                  秒，框选特定主体可先在片段属性中保存蒙版。
                </p>
              </>
            ) : (
              <>
                {selecting && (
                  <>
                    <label>
                      画面描述
                      <Input
                        value={form.query}
                        onChange={(event) => change('query', event.target.value)}
                        placeholder={
                          mode === 'broll' ? '留空按台词匹配，如 海边的晚霞' : '留空按镜头差异选取'
                        }
                      />
                    </label>
                    <div className="story-pair">
                      {mode === 'highlights' && (
                        <label>
                          目标时长（秒）
                          <Input
                            type="number"
                            min={1}
                            max={600}
                            value={form.targetSeconds}
                            onChange={(event) => change('targetSeconds', event.target.value)}
                          />
                        </label>
                      )}
                      <label>
                        每镜上限（秒）
                        <Input
                          type="number"
                          min={1}
                          max={12}
                          value={form.shotSeconds}
                          onChange={(event) => change('shotSeconds', event.target.value)}
                        />
                      </label>
                    </div>
                    {mode === 'highlights' &&
                      select('order', '镜头顺序', { relevance: '相关性与差异优先', source: '素材顺序' })}
                    <p>
                      {references.length ? '仅从已引用的' : '从素材库的'} {sources.length} 项可用画面中选镜。
                      {mode === 'highlights'
                        ? caution
                        : '保留主轨声音，在新增的静音轨上叠加空镜。留空时优先按字幕匹配，其次使用已核实的本轮转写。'}
                    </p>
                  </>
                )}
                <label>
                  片头标题
                  <Input
                    value={form.title}
                    onChange={(event) => change('title', event.target.value)}
                    placeholder="选用包装时可从台词提取"
                  />
                </label>
                <div className="story-pair">
                  {select('style', '自动包装', {
                    '': '保持原样',
                    clean: '简洁',
                    cinema: '电影感',
                    lively: '活泼',
                  })}
                  {select('look', '统一调色', {
                    '': '保持原样',
                    warm: '暖色',
                    cool: '冷色',
                    cinema: '电影',
                    mono: '黑白',
                    neutral: '原色',
                  })}
                  {select('audio', '音频优化', { '': '保持原样', speech: '突出对白', balanced: '均衡混音' })}
                  {select('ratio', '成片画幅', {
                    '': '保持原样',
                    ...Object.fromEntries(Object.keys(framingRatios).map((name) => [name, name])),
                  })}
                  {form.ratio && select('detector', '构图主体', { portrait: '人物', object: '前景物体' })}
                  {form.ratio && select('pace', '跟随速度', { steady: '平稳', normal: '适中', fast: '快速' })}
                </div>
                <p>
                  包装、调色、混音和画幅作用于当前整条时间线的可编辑内容。
                  {form.style ? '包装可能调整字幕显示、片头、运镜和淡变。' : ''}
                </p>
              </>
            )}
          </fieldset>
          {reading && (
            <Button
              size="sm"
              onClick={() => {
                reader.current?.abort();
                reader.current = null;
                setReading(false);
                setNotice('已停止等待模型回复。');
              }}
            >
              取消等待
            </Button>
          )}
          {status && (
            <p role="alert" className="notice err">
              {status}
            </p>
          )}
          <div className="story-actions">
            <small>
              {selecting || form.ratio || mode === 'subject' || mode === 'search'
                ? '本机分析，所需模型按需下载'
                : '本机处理，无需下载模型'}
            </small>
            <Button size="sm" variant="primary" disabled={disabled || unread} onClick={generate}>
              {mode === 'search' ? '查找镜头' : '生成预览'}
            </Button>
          </div>
        </>
      )}
      {progress && <VisionProgress title="正在生成成片候选" progress={progress} onCancel={cancel} />}
    </div>
  );
}
