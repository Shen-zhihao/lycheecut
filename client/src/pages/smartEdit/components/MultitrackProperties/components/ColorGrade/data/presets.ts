// 内置预设采用与本机保存相同的数值契约，可在应用后继续微调。
import type { GradePreset } from '@/pages/smartEdit/components/MultitrackProperties/components/ColorGrade/lib/gradePresets';

export const gradePresets: GradePreset[] = [
  {
    name: '柔和反差',
    values: {
      colorGrade: {
        curves: {
          master: [
            { x: 0, y: 6 },
            { x: 62, y: 49 },
            { x: 128, y: 128 },
            { x: 196, y: 208 },
            { x: 255, y: 250 },
          ],
        },
      },
    },
  },
  {
    name: '冷影暖光',
    values: {
      shadows: '#74848E',
      highlights: '#938474',
      colorGrade: {
        curves: {
          blue: [
            { x: 0, y: 10 },
            { x: 128, y: 128 },
            { x: 255, y: 244 },
          ],
        },
        hsl: { orange: { saturation: 8, lightness: 5 }, blue: { hue: -12, saturation: -10 } },
      },
    },
  },
  {
    name: '晴日人像',
    values: {
      colorGrade: {
        curves: {
          master: [
            { x: 0, y: 4 },
            { x: 90, y: 103 },
            { x: 185, y: 196 },
            { x: 255, y: 255 },
          ],
        },
        hsl: { red: { saturation: -8 }, orange: { lightness: 10 }, green: { saturation: -14 } },
      },
    },
  },
];
