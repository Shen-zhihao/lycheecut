// 从自由输入识别整批上轨要求，在本机按导入编号构造可预览的时间线副本。
import { planTrackAppend } from '@/domain/timeline';
import { mediaKey } from '@/lib/editorMedia';
import type { TimelinePlan } from '@/pages/smartEdit/lib/editProposal';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { createTimeMap } from '../../../../../../packages/renderer/runtime/automation.js';
import { validClipOverlaps } from '../../../../../../packages/renderer/runtime/timelineBounds.js';

export function isOrderedAppend(input: string) {
  const text = input.normalize('NFKC').replace(/[\s,。!、]/gu, '');
  if (!text.includes('素材')) return false;
  // 只处理完整的整批追加指令。保留否定、疑问、指定范围或其他排序要求给原对话。
  const action =
    /(?:添加|加入|追加|加|放入|放置|放|拖入|拖|排|铺)(?:到|进|在|至|上)?(?:时间线|时间轴|轨道)(?:末尾|最后|上|里)?|上轨(?:道)?/u;
  const request = text
    .replace(/已(?:经)?导入/gu, '导入')
    .replace(/(?:还没|尚未|未)上轨(?:的)?/gu, '')
    .replace(/(?:按(?:照)?)?(?:(?:导入|添加|原来|原有)的?)?(?:先后)?顺序|依次|逐个|顺次|一个接一个/gu, '')
    .replace(/(?:先给我|先让我|先看|先|给我)?预览(?:一下)?(?:确认后再应用)?$/u, '');
  if (!action.test(request)) return false;
  const rest = request
    .replace(action, '')
    .replace(
      /麻烦|请你?|帮我|给我|我|把|将|当前|本次|刚刚|刚|导入|进来|工程|素材库|里面|里|中的|所有|全部|全都|全|都|这些|那些|的|素材|一下|吧|谢谢/gu,
      ''
    );
  return !rest;
}

type Source = Pick<EditorController, 'timeline' | 'assets' | 'editing' | 'subtitles'>;

export function planOrderedAppend({ timeline, assets, editing, subtitles }: Source) {
  if (!timeline || !Object.keys(assets).length) throw Error('请先把素材导入当前工程。');
  const used = new Set(
    timeline.clips.map((clip) => {
      const file = assets[clip.asset];
      if (!file?.path || file.missing) throw Error('轨道上有素材缺失，请先重新关联。');
      return mediaKey(file);
    })
  );
  if (!validClipOverlaps(timeline.clips)) throw Error('同轨叠化无效，请先检查原有片段。');

  // 保存的工程按槽位字符串排序，lib_10 会排在 lib_2 前。旧工程其余素材沿用素材库顺序。
  const entries = Object.entries(assets)
    .map(([slot, file]) => ({
      slot,
      file,
      order: /^lib_\d+$/.test(slot) ? Number(slot.slice(4)) : Number.MAX_SAFE_INTEGER,
    }))
    .sort((left, right) => left.order - right.order);
  const seen = new Set<string>();
  const next = { ...timeline, clips: [...timeline.clips] };
  const items: { name: string; track: string; start: number; duration: number }[] = [];
  for (const { slot, file } of entries) {
    const key = mediaKey(file);
    if (seen.has(key)) continue;
    seen.add(key);
    if (used.has(key)) continue;
    if (!file.path || file.missing) throw Error('工程素材缺失，请先重新关联后再上轨。');
    const { track, start, duration } = planTrackAppend(next, file);
    next.clips.push({
      id: crypto.randomUUID(),
      asset: slot,
      track: track.id,
      start,
      in: 0,
      duration,
      volume_db: 0,
      fade_in: 0,
      fade_out: 0,
    });
    items.push({ name: file.name, track: track.name, start, duration });
  }
  if (!items.length) throw Error('素材已全部上轨，无需重复添加。');
  const sourceDuration = Math.max(...next.clips.map((clip) => clip.start + clip.duration)) / next.fps;
  const plan: TimelinePlan = {
    timeline: next,
    editing,
    subtitles,
    sourceDuration,
    timeMap: createTimeMap(editing.automation, sourceDuration),
  };
  return { plan, items, skipped: used.size };
}
