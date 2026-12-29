import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { machoArchitectures } from './native-architecture.mjs';
// 优先使用明确指定的 MLT 前缀，开发环境可复用项目内已重定位的组件。
export function prepareMacMlt(root, destination) {
  if (process.platform !== 'darwin' || !['x64', 'arm64'].includes(process.arch))
    throw Error('需在对应Mac原生构建机准备MLT');
  const prefix =
    process.env.LIKEAI_MLT_SOURCE || path.join(root, 'runtime/toolchain/mlt', 'mlt-7.42.0-' + process.arch);
  if (!fs.existsSync(prefix)) throw Error('请提供已重定位且附许可资料的原生 LIKEAI_MLT_SOURCE 前缀。');
  const source = fs.realpathSync(prefix),
    target = path.join(destination, 'mlt'),
    modules = ['core', 'avformat', 'xml', 'plus', 'normalize', 'resample', 'rubberband'];
  const repo = ['lib/mlt-7', 'lib/mlt'].find((p) => fs.existsSync(path.join(source, p)));
  if (!repo || !fs.existsSync(path.join(source, 'bin/melt'))) throw Error('原生MLT前缀缺少melt或模块目录');
  const required = ['bin/melt', ...modules.map((name) => path.join(repo, 'libmlt' + name + '.dylib'))],
    queue = [...required],
    done = new Set(),
    records = [];
  while (queue.length) {
    const relative = queue.pop();
    if (done.has(relative)) continue;
    done.add(relative);
    const file = path.join(source, relative),
      resolved = fs.realpathSync(file);
    if (!resolved.startsWith(source + path.sep)) throw Error('MLT原生依赖越界');
    const bytes = fs.readFileSync(file);
    if (!machoArchitectures(bytes).includes(process.arch)) throw Error('MLT组件架构不匹配：' + relative);
    const result = spawnSync('/usr/bin/otool', ['-L', file], { encoding: 'utf8' });
    if (result.status !== 0) throw Error('无法检查MLT动态依赖');
    for (const line of result.stdout.split('\n').slice(1)) {
      const dep = line.trim().split(' (')[0];
      if (!dep || dep.startsWith('/usr/lib/') || dep.startsWith('/System/Library/')) continue;
      let local;
      if (dep.startsWith('@loader_path/')) local = path.resolve(path.dirname(file), dep.slice(13));
      else if (dep.startsWith('@executable_path/')) local = path.join(source, 'bin', dep.slice(17));
      else if (dep.startsWith('@rpath/')) {
        const tail = dep.slice(7);
        local = [path.join(source, 'lib', tail), path.join(source, tail)].find((p) => fs.existsSync(p));
      } else throw Error('原生MLT仍引用外部绝对路径，请先重定位：' + path.basename(dep));
      if (!local || !fs.existsSync(local)) throw Error('MLT动态依赖未随前缀提供：' + path.basename(dep));
      const real = fs.realpathSync(local);
      if (!real.startsWith(source + path.sep)) throw Error('原生MLT动态库越界');
      queue.push(path.relative(source, local));
    }
    fs.mkdirSync(path.dirname(path.join(target, relative)), { recursive: true });
    fs.copyFileSync(file, path.join(target, relative));
    fs.chmodSync(path.join(target, relative), 0o755);
    records.push({ path: relative, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
  }
  const data = ['share/mlt-7', 'share/mlt'].find((p) => fs.existsSync(path.join(source, p)));
  if (!data || !fs.existsSync(path.join(source, 'licenses'))) throw Error('MLT原生数据或许可/来源资料缺失');
  fs.cpSync(path.join(source, data), path.join(target, data), { recursive: true, dereference: false });
  fs.cpSync(path.join(source, 'licenses'), path.join(target, 'licenses'), {
    recursive: true,
    dereference: false,
  });
  return {
    distribution: 'native MLT prefix',
    platform: 'darwin',
    arch: process.arch,
    modules,
    files: records.length,
    native_files: records,
    verification: 'architecture and dependency layout only; signing and runtime require Mac validation',
  };
}
