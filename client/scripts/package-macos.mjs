// Mac 打包先校验应用身份，再归档磁盘映像。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { prepareResources } from './prepare-resources.mjs';
import { appIdentifier, developmentIdentity, verifyDevelopmentApp } from './macosSigning.mjs';

export async function packageMac(root) {
  if (process.env.LIKEAI_CARGO)
    process.env.PATH =
      path.dirname(path.resolve(process.env.LIKEAI_CARGO)) + path.delimiter + (process.env.PATH || '');
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch))
    throw Error('需在对应架构的 Mac 上构建');
  const client = path.join(root, 'client');
  const require = createRequire(path.join(client, 'package.json'));
  const config = JSON.parse(fs.readFileSync(path.join(client, 'src-tauri/tauri.conf.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(client, 'package.json'), 'utf8'));
  if (config.version !== pkg.version || config.identifier !== appIdentifier)
    throw Error('客户端版本或应用标识不一致。');
  const target = process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  const targetRoot = path.resolve(client, process.env.CARGO_TARGET_DIR || 'src-tauri/target');
  const bundle = path.join(targetRoot, target, 'release/bundle');
  const output = path.join(root, 'releases/client', config.version, 'macos-' + process.arch);
  const name = config.productName + '_' + config.version + '_macos-' + process.arch + '.dmg';
  const file = path.join(output, name);
  if (fs.existsSync(file)) throw Error('当前版本安装包已存在，请先更新版本号。');

  // 正式分发仍由 Tauri 处理 Developer ID 签名和公证。内测包仅在封装后签署外层，保留随包工具的摘要。
  const configured = process.env.APPLE_SIGNING_IDENTITY?.trim();
  if (configured && !configured.startsWith('Developer ID Application: ')) {
    throw Error('正式分发请指定 Developer ID Application 身份。内测请使用项目固定的开发签名。');
  }
  const identity = configured ? null : developmentIdentity();
  await prepareResources({ nodeDelivery: 'bundled' });
  const cli = require.resolve('@tauri-apps/cli/tauri.js');
  execFileSync(
    process.execPath,
    [cli, 'build', '--target', target, '--bundles', ...(identity ? ['app', '--no-sign'] : ['dmg'])],
    {
      cwd: client,
      stdio: 'inherit',
      env: {
        CARGO_PROFILE_RELEASE_STRIP: 'none',
        CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_DEBUG: 'true',
        ...process.env,
      },
    }
  );
  const app = path.join(bundle, 'macos', config.productName + '.app');
  const manifest = path.join(app, 'Contents/Resources/resources/resource-manifest.json');
  const directory = fs.mkdtempSync(path.join(bundle, 'lycheecut-package-'));
  try {
    let image;
    if (identity) {
      execFileSync(
        '/usr/bin/codesign',
        ['--force', '--sign', identity, '--timestamp=none', '--options', 'runtime', app],
        { stdio: 'inherit' }
      );
      verifyDevelopmentApp(app);
      const staging = path.join(directory, 'volume');
      fs.mkdirSync(staging);
      execFileSync('/usr/bin/ditto', [app, path.join(staging, path.basename(app))]);
      fs.symlinkSync('/Applications', path.join(staging, 'Applications'));
      image = path.join(directory, name);
      execFileSync(
        '/usr/bin/hdiutil',
        ['create', '-volname', config.productName, '-srcfolder', staging, '-format', 'UDZO', image],
        { stdio: 'inherit' }
      );
    } else {
      const images = fs.readdirSync(path.join(bundle, 'dmg')).filter((item) => item.endsWith('.dmg'));
      if (images.length !== 1) throw Error('未找到唯一 Mac 安装包。');
      image = path.join(bundle, 'dmg', images[0]);
    }
    execFileSync('/usr/bin/hdiutil', ['verify', image], { stdio: 'ignore' });
    const mount = path.join(directory, 'mounted');
    fs.mkdirSync(mount);
    execFileSync('/usr/bin/hdiutil', [
      'attach',
      '-quiet',
      '-readonly',
      '-nobrowse',
      '-mountpoint',
      mount,
      image,
    ]);
    try {
      const packaged = path.join(mount, path.basename(app));
      if (identity) {
        verifyDevelopmentApp(packaged);
      } else {
        execFileSync('/usr/bin/codesign', [
          '--verify',
          '--strict',
          '-R',
          `=identifier "${appIdentifier}" and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`,
          packaged,
        ]);
      }
      const resources = path.join(packaged, 'Contents/Resources/resources');
      const bundled = fs.readFileSync(path.join(resources, 'resource-manifest.json'));
      if (!bundled.equals(fs.readFileSync(manifest))) throw Error('安装包与当前构建的资源清单不一致。');
      for (const item of JSON.parse(bundled).files) {
        const bytes = fs.readFileSync(path.join(resources, item.path));
        if (
          bytes.length !== item.bytes ||
          crypto.createHash('sha256').update(bytes).digest('hex') !== item.sha256
        ) {
          throw Error('安装包随包组件不匹配，请检查签名和资源准备顺序。');
        }
      }
    } finally {
      execFileSync('/usr/bin/hdiutil', ['detach', mount]);
    }
    fs.mkdirSync(output, { recursive: true });
    fs.copyFileSync(image, file, fs.constants.COPYFILE_EXCL);
    fs.copyFileSync(manifest, path.join(output, 'resource-manifest.json'));
    const hash = crypto.createHash('sha256');
    for await (const part of fs.createReadStream(file)) hash.update(part);
    fs.writeFileSync(path.join(output, 'SHA256SUMS.txt'), hash.digest('hex') + '  ' + name + '\n');
    console.log('Mac 构建产物：' + file + (identity ? '（开发签名，仅供内部测试）' : '（请核对公证状态）'));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
