use crate::{lock_error, runtime_paths, storage};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::Manager;

#[derive(Default)]
pub struct VisualState {
    active: Mutex<Option<(String, Arc<AtomicBool>)>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    id: String,
    asset_id: String,
    kind: String,
    mode: String,
    start: f64,
    end: f64,
    count: u32,
    stem: Option<String>,
    #[serde(default)]
    poster: bool,
}
#[tauri::command]
pub fn cancel_media_visuals(
    state: tauri::State<'_, VisualState>,
    id: String,
) -> Result<(), String> {
    if let Some((active, flag)) = state.active.lock().map_err(lock_error)?.as_ref() {
        if active == &id {
            flag.store(true, Ordering::Relaxed);
        }
    }
    Ok(())
}
fn valid_visual_options(kind: &str, mode: &str, start: f64, end: f64, count: u32) -> bool {
    if !matches!(kind, "video" | "image" | "audio")
        || !start.is_finite()
        || !end.is_finite()
        || start < 0.0
        || end <= start
        || (mode != "scenes" && end - start > 3600.0)
        || count == 0
    {
        return false;
    }
    match mode {
        "waveform" => count <= 512,
        "thumbnails" => count <= 16,
        "peak" => kind != "image" && count == 1,
        "scenes" => {
            // 素材入点和时间线时长各最多 108000 帧。
            let first = (start * 30.0).round();
            let last = (end * 30.0).round();
            kind == "video"
                && count == 1
                && last <= 216000.0
                && (2.0..=108000.0).contains(&(last - first))
                && (start * 30.0 - first).abs() <= 1e-6
                && (end * 30.0 - last).abs() <= 1e-6
        }
        _ => false,
    }
}

fn valid_stem(mode: &str, stem: Option<&str>) -> bool {
    match stem {
        None => true,
        Some("voice" | "background") => matches!(mode, "peak" | "waveform"),
        _ => false,
    }
}

#[tauri::command]
pub async fn media_visuals(app: tauri::AppHandle, request: Request) -> Result<Value, String> {
    if uuid::Uuid::parse_str(&request.id).is_err()
        || !storage::valid_media_id(&request.asset_id)
        || (request.poster && (request.mode != "thumbnails" || request.count != 1))
        || !valid_stem(&request.mode, request.stem.as_deref())
        || !valid_visual_options(
            &request.kind,
            &request.mode,
            request.start,
            request.end,
            request.count,
        )
    {
        return Err("素材预览或分析参数无效。".into());
    }
    let flag = Arc::new(AtomicBool::new(false));
    {
        let state = app.state::<VisualState>();
        let mut active = state.active.lock().map_err(lock_error)?;
        if active.is_some() {
            return Err("素材预览正在处理中，请稍后重试。".into());
        }
        *active = Some((request.id.clone(), flag.clone()));
    }
    let cleanup = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || run(&app, request, flag))
        .await
        .map_err(|_| "素材预览进程异常。".to_string());
    *cleanup
        .state::<VisualState>()
        .active
        .lock()
        .map_err(lock_error)? = None;
    result?
}
fn run(app: &tauri::AppHandle, r: Request, flag: Arc<AtomicBool>) -> Result<Value, String> {
    let state = app.state::<storage::StorageState>();
    let (path, cache, _lease) = {
        let _guard = state.lock()?;
        let _operation = storage::operation_lease(app)?;
        let lease = storage::media_lease(app, true)?;
        let cfg = storage::config(app)?;
        let path = storage::resolve_media(&cfg, &r.asset_id)?;
        if !state
            .media_ids
            .lock()
            .map_err(lock_error)?
            .contains(&r.asset_id)
        {
            return Err("请先导入或打开工程素材。".into());
        }
        let cache = storage::directory(&cfg, "cache")?.join("media-visuals");
        if !cache.exists() {
            fs::create_dir(&cache).map_err(|_| "无法创建素材预览缓存。")?;
        }
        storage::plain_path(&cache)?;
        (path, cache, lease)
    };
    if flag.load(Ordering::Relaxed) {
        return Err("素材预览已取消。".into());
    }
    let runtime = runtime_paths(app)?;
    let mut command = Command::new(&runtime.node);
    command
        .arg(runtime.root.join("packages/renderer/media-visuals.cjs"))
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(ffmpeg) = runtime.ffmpeg {
        command.env("LIKEAI_FFMPEG", ffmpeg);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08004000);
    }
    let mut child = command.spawn().map_err(|_| "无法启动素材预览组件。")?;
    let mut input = child.stdin.take().ok_or("无法连接素材预览组件。")?;
    let payload = json!({"path":path,"cache":cache,"hash":r.asset_id.split('.').next(),"kind":r.kind,"mode":r.mode,"start":r.start,"end":r.end,"count":r.count,"stem":r.stem,"poster":r.poster});
    if writeln!(input, "{payload}").is_err() {
        let _ = child.kill();
        let _ = child.wait();
        return Err("素材预览组件不可用。".into());
    }
    let stdout = child.stdout.take().ok_or("无法读取素材预览。")?;
    let reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout.take(4 * 1024 * 1024 + 1).read_to_end(&mut bytes);
        (result, bytes)
    });
    let started = Instant::now();
    let mut cancelled = None;
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|_| "素材预览组件异常。")? {
            break status;
        }
        if (flag.load(Ordering::Relaxed) || started.elapsed() > Duration::from_secs(90))
            && cancelled.is_none()
        {
            let _ = writeln!(input, "{{\"cancel\":true}}");
            cancelled = Some(Instant::now());
        }
        if cancelled.is_some_and(|when| when.elapsed() > Duration::from_secs(2)) {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                let _ = Command::new("taskkill")
                    .args(["/PID", &child.id().to_string(), "/T", "/F"])
                    .creation_flags(0x08000000)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
            let _ = child.kill();
            break child.wait().map_err(|_| "素材预览停止失败。")?;
        }
        thread::sleep(Duration::from_millis(25));
    };
    let (read, bytes) = reader.join().map_err(|_| "素材预览读取失败。")?;
    if cancelled.is_some() || flag.load(Ordering::Relaxed) {
        return Err("素材预览已取消或超时。".into());
    }
    if !status.success() || read.is_err() || bytes.len() > 4 * 1024 * 1024 {
        return Err("无法读取预览或分析数据，请检查素材。".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "素材预览数据无效。".into())
}

#[cfg(test)]
mod tests {
    use super::{valid_stem, valid_visual_options};
    #[test]
    fn isolate_only_audio_measurements() {
        assert!(valid_stem("thumbnails", None));
        assert!(valid_stem("waveform", Some("voice")));
        assert!(valid_stem("peak", Some("background")));
        assert!(!valid_stem("scenes", Some("voice")));
        assert!(!valid_stem("peak", Some("other")));
    }

    #[test]
    fn scene_windows_are_video_only_and_frame_aligned() {
        let valid =
            |kind, start, end, count| valid_visual_options(kind, "scenes", start, end, count);
        assert!(valid("video", 29.0 / 30.0, 31.0 / 30.0, 1));
        assert!(valid("video", 6600.0, 7200.0, 1));
        assert!(valid("video", 12724.0 / 30.0, 30724.0 / 30.0, 1));
        assert!(!valid("image", 0.0, 1.0, 1));
        assert!(!valid("audio", 0.0, 1.0, 1));
        assert!(!valid("video", 0.0, 1.0, 2));
        for (start, end) in [
            (-1.0, 1.0),
            (0.0, 1.0 / 30.0),
            (0.001, 1.0),
            (0.0, 1.001),
            (0.0, 3601.0),
            (7199.0, 7201.0),
            (f64::NAN, 1.0),
            (0.0, f64::INFINITY),
        ] {
            assert!(!valid("video", start, end, 1));
        }
    }

    #[test]
    fn keeps_peak_and_preview_limits() {
        assert!(valid_visual_options("audio", "peak", 1.1, 1.9, 1));
        assert!(!valid_visual_options("video", "peak", 0.0, 2.0, 2));
        assert!(!valid_visual_options("image", "peak", 0.0, 2.0, 1));
        assert!(valid_visual_options("audio", "waveform", 0.0, 1.0, 512));
        assert!(valid_visual_options("video", "thumbnails", 0.0, 1.0, 16));
        assert!(!valid_visual_options("video", "unknown", 0.0, 1.0, 1));
    }
}
