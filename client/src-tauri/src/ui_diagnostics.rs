use std::{
    fs::{self, OpenOptions},
    io::Write,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

static LOG_LOCK: Mutex<()> = Mutex::new(());

fn valid_frame(frame: &str) -> bool {
    let mut parts = frame.split(':');
    let Some(name) = parts.next().and_then(|value| value.strip_suffix(".js")) else {
        return false;
    };
    let numeric = |value: Option<&str>| {
        value.is_some_and(|s| {
            !s.is_empty() && s.len() <= 10 && s.bytes().all(|b| b.is_ascii_digit())
        })
    };
    !name.is_empty()
        && name.len() <= 80
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        && numeric(parts.next())
        && numeric(parts.next())
        && parts.next().is_none()
}

#[tauri::command]
pub fn record_ui_issue(
    app: tauri::AppHandle,
    category: String,
    frames: Vec<String>,
) -> Result<(), String> {
    if !matches!(
        category.as_str(),
        "response-incomplete"
            | "project-shape"
            | "talking-render"
            | "ai-chat-render"
            | "window-error"
            | "unhandled-rejection"
    ) || frames.len() > 4
        || !frames.iter().all(|frame| valid_frame(frame))
    {
        return Err("诊断信息格式无效".into());
    }
    let _guard = LOG_LOCK.lock().map_err(|_| "本地诊断暂不可用")?;
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "无法定位本地诊断目录")?
        .join("diagnostics");
    fs::create_dir_all(&dir).map_err(|_| "无法创建本地诊断目录")?;
    let log = dir.join("ui-errors.jsonl");
    if fs::metadata(&log)
        .map(|meta| meta.len() >= 128 * 1024)
        .unwrap_or(false)
    {
        let previous = dir.join("ui-errors.previous.jsonl");
        if previous.exists() {
            fs::remove_file(&previous).map_err(|_| "无法轮转本地诊断")?;
        }
        fs::rename(&log, previous).map_err(|_| "无法轮转本地诊断")?;
    }
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "系统时间无效")?
        .as_secs();
    let row = serde_json::json!({"unix_time": time, "version": env!("CARGO_PKG_VERSION"), "category": category, "frames": frames});
    let mut output = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log)
        .map_err(|_| "无法打开本地诊断")?;
    writeln!(output, "{}", row).map_err(|_| "写入本地诊断失败".into())
}
