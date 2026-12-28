// 在非 Windows 主机上静态检查 Windows 条件代码，不执行资源链接或模型。
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const target = 'x86_64-pc-windows-msvc';
const cargoTarget = await mkdtemp(join(tmpdir(), 'lycheecut-windows-static-target.'));
try {
  const result = spawnSync(
    'cargo',
    ['check', '--manifest-path', 'client/src-tauri/Cargo.toml', '--target', target, '--offline'],
    {
      env: { ...process.env, LYCHEECUT_WINDOWS_STATIC_CHECK: '1', CARGO_TARGET_DIR: cargoTarget },
      stdio: 'inherit',
    }
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(cargoTarget, { recursive: true, force: true });
}
