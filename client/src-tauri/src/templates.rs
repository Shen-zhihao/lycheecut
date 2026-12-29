use crate::{runtime_paths, storage};
use serde_json::Value;
use std::{
    fs,
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tauri::Manager;

pub fn valid_id(id: &str) -> bool {
    (2..=64).contains(&id.len())
        && id.as_bytes()[0].is_ascii_lowercase()
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}
pub fn valid_slot(id: &str) -> bool {
    (1..=32).contains(&id.len())
        && id.as_bytes()[0].is_ascii_lowercase()
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
}
fn helper(
    app: &tauri::AppHandle,
    cfg: &storage::StorageConfig,
    mode: &str,
    id: &str,
    hash: &str,
    bundle: Option<String>,
) -> Result<Value, String> {
    let cache = storage::directory(cfg, "cache")?.join("templates");
    fs::create_dir_all(&cache).map_err(|_| "无法建立模板缓存")?;
    let runtime = runtime_paths(app)?;
    let mut command = Command::new(runtime.node);
    crate::optional_components::configure(app, &mut command)?;
    command.env_remove("NODE_OPTIONS").env_remove("NODE_PATH");
    command
        .arg(runtime.root.join("packages/renderer/template-install.cjs"))
        .arg(mode)
        .arg(&cache)
        .arg(id)
        .arg(hash)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(|_| "无法启动模板组件")?;
    if let Some(data) = bundle {
        if child
            .stdin
            .take()
            .ok_or("模板输入不可用")?
            .write_all(data.as_bytes())
            .is_err()
        {
            let _ = child.kill();
            let _ = child.wait();
            return Err("模板包写入失败".into());
        }
    } else {
        drop(child.stdin.take());
    }
    let start = Instant::now();
    loop {
        if child.try_wait().map_err(|_| "模板组件不可用")?.is_some() {
            break;
        }
        if start.elapsed() > Duration::from_secs(60) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("模板处理超时".into());
        }
        thread::sleep(Duration::from_millis(30));
    }
    let output = child.wait_with_output().map_err(|_| "模板组件未正常结束")?;
    if !output.status.success() {
        return Err("缺少模板版本或资源校验失败，请登录并同步此模板版本。".into());
    }
    let value: Value = serde_json::from_slice(&output.stdout).map_err(|_| "模板结果无效")?;
    let directory = PathBuf::from(value["directory"].as_str().ok_or("模板目录无效")?)
        .canonicalize()
        .map_err(|_| "模板目录不存在")?;
    if !directory.starts_with(cache.canonicalize().map_err(|_| "模板缓存不可用")?) {
        return Err("模板目录超出工作目录".into());
    }
    Ok(value)
}
pub fn resolve(
    app: &tauri::AppHandle,
    cfg: &storage::StorageConfig,
    id: &str,
    hash: &str,
) -> Result<Value, String> {
    if !valid_id(id)
        || (!hash.is_empty() && (hash.len() != 64 || !hash.bytes().all(|c| c.is_ascii_hexdigit())))
    {
        return Err("模板版本无效".into());
    }
    helper(app, cfg, "--resolve", id, hash, None)
}
#[tauri::command]
pub async fn install_template(app: tauri::AppHandle, bundle: String) -> Result<Value, String> {
    if bundle.len() > 150 * 1024 * 1024 {
        return Err("模板包过大".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<storage::StorageState>();
        let _guard = state.lock()?;
        let _lease = storage::operation_lease(&app)?;
        let cfg = storage::config(&app)?;
        helper(&app, &cfg, "--install", "", "", Some(bundle))
    })
    .await
    .map_err(|_| "模板同步未完成".to_string())?
}
