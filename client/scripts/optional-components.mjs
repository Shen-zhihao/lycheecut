// 按构建使用的浏览器与字体锁定下载内容，运行时只接受本版清单指定的文件。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const archives = {
  arm64: [99275008, 'cb46a336dbe3d6f1339c5039c3083e4e5dd8e4379710790e34f8f4a865e2452d'],
  x64: [103580477, '608e2b5b1815b45e8bf59c9a381412b62df3ce36f2c182bc04e22fcf04ad53ea'],
};
const revision = '772b44c018bdabd505ab23230dad53ed41975b9f';
const fonts = [
  [
    'mono',
    '_shared/fonts/NotoSansMonoCJKsc-Variable.ttf',
    '9fe57a71eb48e50cccb77903123d08857edefcf289c7b309462c4c3d82208126',
  ],
  [
    'emoji',
    'talking-card/assets/fonts/NotoColorEmoji.ttf',
    '15671215ab769fdc7162a045d56fd7d7e477c51b04e6b3c761d914d8fdd6cc44',
  ],
];

export function optionalComponents(templates, shell, browserFiles) {
  const platform = 'mac-' + process.arch;
  const folder = 'chrome-headless-shell-' + platform;
  if (
    shell.browserVersion !== '151.0.7922.34' ||
    shell.revision !== '1234' ||
    !Object.hasOwn(archives, process.arch)
  )
    throw Error('请先更新对应平台的浏览器组件版本和归档摘要。');
  const [downloadBytes, sha256] = archives[process.arch];
  const urlPath = `${shell.browserVersion}/${platform}/${folder}.zip`;
  const files = browserFiles.filter((f) => f.path.startsWith(folder + '/'));
  if (!files.some((file) => file.path === folder + '/chrome-headless-shell'))
    throw Error('构建机渲染组件不完整。');
  const chromium = {
    id: 'chromium',
    version: shell.browserVersion,
    downloadBytes,
    sha256,
    files,
    urls: [
      'https://cdn.playwright.dev/builds/cft/',
      'https://registry.npmmirror.com/-/binary/chrome-for-testing/',
    ].map((base) => base + urlPath),
  };
  const entries = fonts.map(([id, relative, expected]) => {
    const source = path.join(templates, relative);
    const data = fs.readFileSync(source);
    const digest = createHash('sha256').update(data).digest('hex');
    if (digest !== expected) throw Error('字体已更新，请同步字体下载版本。');
    const name = path.basename(source);
    const usedBy = fs.readdirSync(templates).filter((template) => {
      const css = path.join(templates, template, 'template.css');
      return fs.existsSync(css) && fs.readFileSync(css, 'utf8').includes(name);
    });
    if (!usedBy.length) throw Error('无法定位可选字体的引用模板。');
    fs.unlinkSync(source);
    return {
      id,
      version: revision.slice(0, 7),
      downloadBytes: data.length,
      sha256: digest,
      urls: [
        `https://raw.githubusercontent.com/Shen-zhihao/lycheecut/${revision}/packages/templates/${relative}`,
      ],
      files: [{ path: name, bytes: data.length, sha256: digest }],
      usedBy,
    };
  });
  return [chromium, ...entries];
}
