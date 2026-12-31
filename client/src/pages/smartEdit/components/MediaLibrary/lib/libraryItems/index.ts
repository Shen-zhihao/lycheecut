// 按工程媒体标识合并引用，只检索当前工程已投影的原声转写。
import {
  filterMediaLibrary,
  normalizeMediaLibrary,
  type MediaLibraryFilter,
  type MediaLibraryItem,
} from '@/domain/mediaLibrary';
import type { TimelineSpeech } from '@/domain/timelineSpeech';
import type { LocalAsset } from '@/native';
import type { EditorController } from '@/pages/smartEdit/lib/editorController';
import { sourceFrames } from '@/pages/smartEdit/components/MediaLibrary/lib/sourceRange';

export function availableMedia(asset?: LocalAsset): asset is LocalAsset & { asset_id: string } {
  return Boolean(asset?.asset_id && asset.path && !asset.missing);
}

export function libraryItems(assets: EditorController['assets'], timeline: EditorController['timeline']) {
  const groups = new Map<string, MediaLibraryItem>();
  for (const item of normalizeMediaLibrary(assets, timeline, [], [])) {
    if (!availableMedia(assets[item.id])) item.status = 'missing';
    const key = item.assetId || 'slot:' + item.id;
    const previous = groups.get(key);
    // captureTimeline 为每个文件分配第一个可用槽位的临时编号，引用必须与它一致。
    const current =
      previous && previous.status === 'ready' && sourceFrames(assets[previous.id], timeline?.fps)
        ? previous
        : item;
    const usageCount = (previous?.usageCount ?? 0) + item.usageCount;
    groups.set(key, { ...current, usageCount, onTimeline: usageCount > 0 });
  }
  return [...groups.values()];
}

export type SpeechMatch = { frame: number; text: string };

const normalized = (text: string) => text.normalize('NFKC').replace(/\s+/gu, '').toLocaleLowerCase();

function speechMatches(words: TimelineSpeech['words'], phrase: string, fps: number) {
  const found = new Map<number, SpeechMatch>();
  let first = 0;
  let text = '';
  for (const [index, word] of words.entries()) {
    const previous = words[index - 1];
    // 跳过剪掉的内容和重复使用时的回跳，避免拼出原素材里不存在的句子。
    if (
      previous &&
      (word.sourceStart < previous.sourceStart ||
        (word.sourceRange !== undefined && previous.sourceRange !== undefined
          ? word.sourceRange !== previous.sourceRange
          : Math.abs(word.sourceStart - previous.sourceStart - (word.start - previous.start)) > 1e-6))
    ) {
      first = index;
      text = '';
    }
    text += normalized(word.text);
    while (first <= index && text.length >= phrase.length) {
      const length = normalized(words[first].text).length;
      const offset = text.indexOf(phrase);
      if (offset >= 0 && offset < length) {
        const frame = Math.floor(words[first].sourceStart * fps + 1e-8);
        if (!found.has(frame))
          found.set(frame, {
            frame,
            text: words
              .slice(first, index + 1)
              .map((part) => part.text)
              .join('')
              .trim(),
          });
      }
      if (text.length - length < phrase.length - 1) break;
      text = text.slice(length);
      first++;
    }
  }
  return [...found.values()].sort((left, right) => left.frame - right.frame);
}

export function searchLibrary(
  items: MediaLibraryItem[],
  filter: MediaLibraryFilter,
  assets: EditorController['assets'],
  words?: TimelineSpeech['words'],
  fps = 30
) {
  const quoted = /["“]([^"”]+)["”]?/u.exec(filter.query);
  const phrase = normalized(quoted?.[1] ?? filter.query);
  const query = quoted ? filter.query.replace(quoted[0], '').trim() : '';
  const byMedia = new Map<string, TimelineSpeech['words']>();
  if (phrase && words) {
    for (const word of words) {
      const asset = assets[word.asset];
      if (!availableMedia(asset)) continue;
      const group = byMedia.get(asset.asset_id) ?? [];
      group.push(word);
      byMedia.set(asset.asset_id, group);
    }
  }
  return filterMediaLibrary(items, { ...filter, query }).flatMap((item) => {
    const group = item.assetId && byMedia.get(item.assetId);
    const matches = group ? speechMatches(group, phrase, fps) : [];
    if (!matches.length && (quoted || !normalized(item.name).includes(phrase))) return [];
    return [{ item, matches }];
  });
}
