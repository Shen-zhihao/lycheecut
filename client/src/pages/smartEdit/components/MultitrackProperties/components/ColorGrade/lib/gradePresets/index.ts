// 本机调色预设只含曲线、分区 HSL 和三段色轮，不保存素材、文件路径或导入的 LUT。
import { validateColorGrade, type ClipEffects } from '@/domain/timeline';

export type PresetValues = Pick<ClipEffects, 'colorGrade' | 'shadows' | 'midtones' | 'highlights'>;
export type GradePreset = { name: string; values: PresetValues };
export const presetKey = 'lycheecut.color-grade-presets.v1';
export const maxPresetName = 32;
export const maxPresets = 32;

export function presetValues(effects: ClipEffects = {}): PresetValues {
  const { colorGrade, shadows, midtones, highlights } = effects;
  return { colorGrade, shadows, midtones, highlights };
}

export function validName(input: unknown): input is string {
  return (
    typeof input === 'string' &&
    !!input &&
    input === input.trim() &&
    input.length <= maxPresetName &&
    !/[\p{Cc}\p{Cs}]/u.test(input)
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function readPresets(raw: string | null): GradePreset[] {
  if (raw === null) return [];
  const entries: unknown = JSON.parse(raw);
  if (!Array.isArray(entries) || entries.length > maxPresets) throw Error('本机调色预设列表无效。');
  const names = new Set<string>();
  return entries.map((entry: unknown) => {
    if (
      !record(entry) ||
      Object.keys(entry).length !== 2 ||
      !validName(entry.name) ||
      names.has(entry.name) ||
      !record(entry.values)
    ) {
      throw Error('本机调色预设格式或名称无效。');
    }
    names.add(entry.name);
    const values: PresetValues = {};
    for (const [key, value] of Object.entries(entry.values)) {
      if (key === 'colorGrade') values.colorGrade = validateColorGrade(value);
      else if (
        (key === 'shadows' || key === 'midtones' || key === 'highlights') &&
        typeof value === 'string' &&
        /^#[0-9a-f]{6}$/i.test(value)
      )
        values[key] = value;
      else throw Error('本机调色预设参数无效。');
    }
    if (!Object.keys(values).length) throw Error('本机调色预设中没有参数。');
    return { name: entry.name, values };
  });
}
