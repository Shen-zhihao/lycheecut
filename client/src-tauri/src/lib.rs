//! 桌面原生入口，管理工程、授权素材和本机媒体任务。
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod agent_connections;
mod llm_usage;
mod optional_components;
mod templates;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
mod audio_workbench;
mod cache;
mod delivery_profile;
mod export_quality;
mod export_queue;
mod framing;
mod install_settings;
mod llm;
mod local_media;
#[cfg(target_os = "macos")]
mod macos_menu;
#[cfg(target_os = "macos")]
mod mcp;
#[path = "mcp/export.rs"]
mod mcp_export;
#[cfg(target_os = "windows")]
mod mcp_windows;
mod media_duration;
mod movie_receipt;
mod output_preview;
mod project;
mod session;
mod source_monitor;
mod speech_cache;
mod storage;
mod subject_mask;
mod ui_diagnostics;
mod visuals;
mod workspace_account;
mod workspace_windows;

#[derive(Default)]
struct AppState {
    inputs: Mutex<HashSet<PathBuf>>,
    outputs: Mutex<HashSet<PathBuf>>,
    task: Mutex<Option<Task>>,
    completed: Mutex<HashSet<PathBuf>>,
}
struct Task {
    id: String,
    request_key: Option<String>,
    child: Arc<Mutex<Child>>,
}

#[derive(Serialize)]
struct SelectedAsset {
    path: String,
    name: String,
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    asset_id: Option<String>,
    missing: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    has_audio: Option<bool>,
}

fn media_sha256(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|_| "无法读取片段，请重新选择文件。")?;
    let mut hash = Sha256::new();
    let mut chunk = [0u8; 65536];
    loop {
        let count = file
            .read(&mut chunk)
            .map_err(|_| "无法校验片段，请重新选择文件。")?;
        if count == 0 {
            break;
        }
        hash.update(&chunk[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn lock_error<T>(_: std::sync::PoisonError<T>) -> String {
    "任务状态不可用，请重新启动应用。".into()
}

fn is_clip_slot(slot: &str) -> bool {
    slot.strip_prefix("clip")
        .and_then(|n| n.parse::<u16>().ok())
        .map(|n| (1..=100).contains(&n) && slot == format!("clip{n}"))
        .unwrap_or(false)
}
fn validate_concat_slots(
    assets: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), String> {
    if assets.is_empty() || assets.len() > 100 {
        return Err("拼接需要 1 至 100 个口播片段。".into());
    }
    if !(1..=assets.len()).all(|n| assets.contains_key(&format!("clip{n}"))) {
        return Err("拼接清单的片段编号不连续，请重新生成成片。".into());
    }
    Ok(())
}

const VIDEO_EXTENSIONS: &[&str] = &["mp4", "mov", "mkv", "webm", "m4v"];
const MEDIA_EXTENSIONS: &[&str] = &[
    "mp4", "mov", "mkv", "webm", "m4v", "png", "jpg", "jpeg", "webp", "mp3", "wav", "m4a", "flac",
    "ogg", "aac",
];

fn media_extension(path: &Path, extensions: &[&str]) -> Result<String, String> {
    let extension = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !extensions.contains(&extension.as_str()) {
        return Err("请选择支持的本地媒体文件。".into());
    }
    Ok(extension)
}

enum MediaSource {
    Picked(PathBuf),
    Dropped(storage::DroppedMedia),
}

#[tauri::command]
async fn choose_media(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    slot: String,
    drop_id: Option<u32>,
) -> Result<Option<SelectedAsset>, String> {
    if !templates::valid_slot(&slot) || (drop_id.is_some() && slot != "library") {
        return Err("无效素材槽位。".into());
    }
    let dropped = drop_id
        .map(|id| {
            let file = webview
                .resources_table()
                .take::<storage::DroppedMedia>(id)
                .map_err(|_| "素材导入已结束。")?;
            Arc::try_unwrap(file).map_err(|_| "素材尚未写入完成。")
        })
        .transpose()?;
    let workspace_id = app.state::<storage::StorageState>().lock()?.id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let extensions = if slot == "main" || is_clip_slot(&slot) {
            VIDEO_EXTENSIONS
        } else {
            MEDIA_EXTENSIONS
        };
        let (name, source) = if let Some(file) = dropped {
            (file.name.clone(), MediaSource::Dropped(file))
        } else {
            let selected = app
                .dialog()
                .file()
                .set_title("选择口播素材")
                .add_filter("视频与图片", extensions)
                .blocking_pick_file();
            let Some(selected) = selected else {
                return Ok(None);
            };
            let path = selected
                .into_path()
                .map_err(|_| "无法打开所选文件。")?
                .canonicalize()
                .map_err(|_| "素材文件不存在或不可读。")?;
            if path.to_str().is_none() {
                return Err("素材路径包含无法编码的字符，请重命名后选择。".into());
            }
            if !path.is_file() {
                return Err("请选择支持的本地媒体文件。".into());
            }
            let name = path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            (name, MediaSource::Picked(path))
        };
        let extension = media_extension(Path::new(&name), extensions)?;
        let storage_state = app.state::<storage::StorageState>();
        let workspace = storage_state.lock()?;
        workspace.require_session(&workspace_id)?;
        let _lease;
        let (path, asset_id, sha256) = match source {
            MediaSource::Picked(path) => {
                _lease = storage::operation_lease(&app)?;
                storage::import_media(&app, &path)?
            }
            MediaSource::Dropped(file) => {
                workspace.require_session(&file.workspace_id)?;
                file.finish(&app, &extension)?
            }
        };
        selected_asset_from_path(&app, path, name, extension, asset_id, sha256).map(Some)
    })
    .await
    .map_err(|_| "文件选择器运行失败。".to_string())?
}

fn selected_asset_from_path(
    app: &tauri::AppHandle,
    path: PathBuf,
    name: String,
    extension: String,
    asset_id: String,
    sha256: String,
) -> Result<SelectedAsset, String> {
    let is_audio = ["mp3", "wav", "m4a", "flac", "ogg", "aac"].contains(&extension.as_str());
    let (duration, has_audio) = if !["png", "jpg", "jpeg", "webp"].contains(&extension.as_str()) {
        let runtime = runtime_paths(app)?;
        let mut command = Command::new(runtime.ffprobe.unwrap_or_else(|| PathBuf::from("ffprobe")));
        command
            .args([
                "-v",
                "error",
                "-show_entries",
                "format=duration:stream=codec_type,duration",
                "-of",
                "json",
            ])
            .arg(&path)
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            .spawn()
            .map_err(|_| "无法读取视频信息，请检查媒体组件。")?;
        let started = Instant::now();
        loop {
            if child
                .try_wait()
                .map_err(|_| "视频信息读取失败。")?
                .is_some()
            {
                break;
            }
            if started.elapsed() > Duration::from_secs(20) {
                let _ = child.kill();
                let _ = child.wait();
                return Err("读取视频信息超时，请检查文件后重试。".into());
            }
            thread::sleep(Duration::from_millis(50));
        }
        let output = child.wait_with_output().map_err(|_| "无法读取视频信息。")?;
        let info: Value = serde_json::from_slice(&output.stdout)
            .map_err(|_| "无法识别此视频，请选择有效视频。")?;
        let (seconds, has_audio) = media_duration::selected_media_info(&info, is_audio)?;
        (Some(seconds), Some(has_audio))
    } else {
        (None, None)
    };
    app.state::<AppState>()
        .inputs
        .lock()
        .map_err(lock_error)?
        .insert(path.clone());
    Ok(SelectedAsset {
        sha256: Some(sha256),
        asset_id: Some(asset_id),
        missing: false,
        duration,
        has_audio,
        name,
        path: clean_path(&path),
        kind: if ["png", "jpg", "jpeg", "webp"].contains(&extension.as_str()) {
            "image"
        } else if is_audio {
            "audio"
        } else {
            "video"
        }
        .into(),
    })
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[tauri::command]
async fn choose_library_media_files(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    session_id: uuid::Uuid,
    snapshot_id: uuid::Uuid,
) -> Result<Option<Vec<SelectedAsset>>, String> {
    if window.label() != "main" {
        return Err("请在剪辑工作区选择素材。".into());
    }
    let workspace_id = app.state::<storage::StorageState>().lock()?.id.clone();
    #[cfg(target_os = "macos")]
    mcp::commands::check_media_selection(&app, &workspace_id, session_id, snapshot_id)?;
    #[cfg(target_os = "windows")]
    mcp_windows::check_media_selection(&workspace_id, session_id, snapshot_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let selected = app
            .dialog()
            .file()
            .set_title("选择本地素材")
            .add_filter("视频、图片与音频", MEDIA_EXTENSIONS)
            .blocking_pick_files();
        let Some(selected) = selected else {
            return Ok(None);
        };
        if selected.is_empty() {
            return Ok(Some(Vec::new()));
        }
        if selected.len() > 100 {
            return Err("一次最多导入 100 个素材。".into());
        }
        let paths = selected
            .into_iter()
            .map(|file| file.into_path().map_err(|_| "无法打开所选文件。"))
            .collect::<Result<Vec<_>, _>>()?;
        import_library_media_paths(app, workspace_id, session_id, snapshot_id, paths).map(Some)
    })
    .await
    .map_err(|_| "文件选择器运行失败。".to_string())?
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[tauri::command]
async fn import_library_media_files(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    session_id: uuid::Uuid,
    snapshot_id: uuid::Uuid,
    file_paths: Vec<String>,
) -> Result<Vec<SelectedAsset>, String> {
    if window.label() != "main" {
        return Err("请在剪辑工作区导入素材。".into());
    }
    if file_paths.is_empty() || file_paths.len() > 100 {
        return Err("一次最多导入 100 个素材。".into());
    }
    let workspace_id = app.state::<storage::StorageState>().lock()?.id.clone();
    let paths = file_paths
        .into_iter()
        .map(PathBuf::from)
        .collect::<Vec<_>>();
    tauri::async_runtime::spawn_blocking(move || {
        import_library_media_paths(app, workspace_id, session_id, snapshot_id, paths)
    })
    .await
    .map_err(|_| "素材导入进程运行失败。".to_string())?
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn import_library_media_paths(
    app: tauri::AppHandle,
    workspace_id: String,
    session_id: uuid::Uuid,
    snapshot_id: uuid::Uuid,
    paths: Vec<PathBuf>,
) -> Result<Vec<SelectedAsset>, String> {
    if paths.is_empty() || paths.len() > 100 {
        return Err("一次最多导入 100 个素材。".into());
    }
    let mut entries = Vec::with_capacity(paths.len());
    for path in paths {
        let path = path
            .canonicalize()
            .map_err(|_| "素材文件不存在或不可读。")?;
        if path.to_str().is_none() {
            return Err("素材路径包含无法编码的字符，请重命名后选择。".into());
        }
        if !path.is_file() {
            return Err("请选择支持的本地媒体文件。".into());
        }
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let extension = media_extension(&path, MEDIA_EXTENSIONS)?;
        entries.push((path, name, extension));
    }
    let storage_state = app.state::<storage::StorageState>();
    let workspace = storage_state.lock()?;
    workspace.require_session(&workspace_id)?;
    #[cfg(target_os = "macos")]
    mcp::commands::check_media_selection(&app, &workspace_id, session_id, snapshot_id)?;
    #[cfg(target_os = "windows")]
    mcp_windows::check_media_selection(&workspace_id, session_id, snapshot_id)?;
    let _lease = storage::operation_lease(&app)?;
    let mut assets = Vec::with_capacity(entries.len());
    for (path, name, extension) in entries {
        let (path, asset_id, sha256) = storage::import_media(&app, &path)?;
        assets.push(selected_asset_from_path(
            &app, path, name, extension, asset_id, sha256,
        )?);
    }
    Ok(assets)
}

fn clean_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(unc) = value.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{unc}");
        }
        if let Some(drive) = value.strip_prefix(r"\\?\") {
            return drive.to_string();
        }
    }
    value.into_owned()
}

fn check_output_name(path: &Path) -> Result<(), String> {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("输出文件名无效。")?;
    if name.is_empty()
        || name.ends_with(' ')
        || name.ends_with('.')
        || name.encode_utf16().count() > 255
        || name.chars().any(|ch| {
            ch < ' ' || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
        })
    {
        return Err("请使用兼容 Windows/macOS 的文件名，避免特殊符号、末尾空格或句点。".into());
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    let numbered_device = ["COM", "LPT"].iter().any(|&prefix| {
        stem.strip_prefix(prefix)
            .map(|suffix| {
                matches!(
                    suffix,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
            .unwrap_or(false)
    });
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || numbered_device
    {
        return Err("该文件名为系统保留名称，请换一个名称。".into());
    }
    Ok(())
}

#[tauri::command]
async fn choose_output(
    app: tauri::AppHandle,
    extension: Option<String>,
) -> Result<Option<String>, String> {
    let format = delivery_profile::output_format(extension.as_deref())?;
    let workspace_id = app.state::<storage::StorageState>().lock()?.id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let name = format!(
            "lycheecut-{}.{}",
            &uuid::Uuid::new_v4().to_string()[..8],
            format.extension
        );
        let selected = app
            .dialog()
            .file()
            .set_title(format.title)
            .set_file_name(name)
            .add_filter(format.filter, &[format.extension])
            .blocking_save_file();
        let Some(selected) = selected else {
            return Ok(None);
        };
        let path = selected.into_path().map_err(|_| "无法保存到所选位置。")?;
        let path = delivery_profile::selected_path(path, format.extension)?;
        let state = app.state::<storage::StorageState>();
        let workspace = state.lock()?;
        workspace.require_session(&workspace_id)?;
        app.state::<AppState>()
            .outputs
            .lock()
            .map_err(lock_error)?
            .insert(path.clone());
        Ok(Some(clean_path(&path)))
    })
    .await
    .map_err(|_| "保存位置选择器运行失败。".to_string())?
}

struct RuntimePaths {
    root: PathBuf,
    node: PathBuf,
    ffmpeg: Option<PathBuf>,
    ffprobe: Option<PathBuf>,
    chromium: Option<PathBuf>,
    mlt_root: Option<PathBuf>,
    whisper_bin: Option<PathBuf>,
    whisper_model: Option<PathBuf>,
}

fn mlt_root(root: &Path, debug: bool) -> Option<PathBuf> {
    let candidates: Vec<PathBuf> = if debug {
        vec![
            root.join("runtime/toolchain/mlt/26.9.27/Shotcut"),
            root.join("runtime/toolchain/mlt/26.9.27-arm64-prefix"),
            root.join("client/build/resources/mlt"),
        ]
    } else {
        vec![root.join("mlt")]
    };
    candidates.into_iter().find(|path| {
        ["bin/melt", "bin/melt.exe", "melt", "melt.exe"]
            .iter()
            .any(|name| path.join(name).is_file())
    })
}

fn whisper_paths(base: &Path, model: &Path) -> (Option<PathBuf>, Option<PathBuf>) {
    let bin = base.join("bin").join(if cfg!(windows) {
        "whisper-cli.exe"
    } else {
        "whisper-cli"
    });
    if bin.is_file() {
        (Some(bin), model.is_file().then(|| model.to_path_buf()))
    } else {
        (None, None)
    }
}

fn verify_node(root: &Path, node: &Path) -> Result<(), String> {
    let fail = || "Node 运行组件缺失或校验不通过，请重新运行安装包修复。".to_string();
    let manifest: Value =
        serde_json::from_slice(&fs::read(root.join("resource-manifest.json")).map_err(|_| fail())?)
            .map_err(|_| fail())?;
    let expected_path = if cfg!(windows) {
        "bin/node.exe"
    } else {
        "bin/node"
    };
    let spec = &manifest["node_runtime"];
    let expected = spec["sha256"].as_str().ok_or_else(fail)?;
    if manifest["schema_version"] != 3
        || spec["path"] != expected_path
        || spec["version"] != manifest["node"]
        || expected.len() != 64
        || !expected.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(fail());
    }
    let resolved = node.canonicalize().map_err(|_| fail())?;
    let canonical_root = root.canonicalize().map_err(|_| fail())?;
    if !resolved.starts_with(&canonical_root) {
        return Err(fail());
    }
    let mut file = fs::File::open(resolved).map_err(|_| fail())?;
    if spec["bytes"].as_u64() != Some(file.metadata().map_err(|_| fail())?.len()) {
        return Err(fail());
    }
    let mut hash = Sha256::new();
    let mut chunk = [0u8; 65536];
    loop {
        let count = file.read(&mut chunk).map_err(|_| fail())?;
        if count == 0 {
            break;
        }
        hash.update(&chunk[..count]);
    }
    if format!("{:x}", hash.finalize()) != expected {
        return Err(fail());
    }
    Ok(())
}

fn dev_tool_path(root: &Path, name: &str) -> Option<PathBuf> {
    let executable = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_owned()
    };
    let mut candidates = vec![root.join("client/build/resources/bin").join(&executable)];
    for parent in ["runtime/toolchain/ffmpeg", "runtime/toolchain/mlt"] {
        let Ok(entries) = fs::read_dir(root.join(parent)) else {
            continue;
        };
        let mut variants = entries
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| path.is_dir())
            .collect::<Vec<_>>();
        variants.sort();
        candidates.extend(
            variants
                .into_iter()
                .map(|path| path.join("bin").join(&executable)),
        );
    }
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .map(|path| path.canonicalize().unwrap_or(path))
}

fn runtime_paths(app: &tauri::AppHandle) -> Result<RuntimePaths, String> {
    if cfg!(debug_assertions) {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .canonicalize()
            .map_err(|_| "找不到开发目录。")?;
        let platform = if cfg!(windows) {
            "win32"
        } else if cfg!(target_os = "macos") {
            "darwin"
        } else {
            "linux"
        };
        let arch = if cfg!(target_arch = "aarch64") {
            "arm64"
        } else {
            "x64"
        };
        let whisper = root.join("runtime/toolchain/whisper/v1.9.6");
        let (whisper_bin, whisper_model) = whisper_paths(
            &whisper.join(format!("{platform}-{arch}")),
            &whisper.join("models/ggml-small-q5_1.bin"),
        );
        let mlt_root = mlt_root(&root, true);
        return Ok(RuntimePaths {
            ffmpeg: dev_tool_path(&root, "ffmpeg"),
            ffprobe: dev_tool_path(&root, "ffprobe"),
            root,
            node: PathBuf::from("node"),
            chromium: None,
            mlt_root,
            whisper_bin,
            whisper_model,
        });
    }
    let root = app
        .path()
        .resource_dir()
        .map_err(|_| "无法定位应用资源。")?
        .join("resources");
    let executable = |name: &str| {
        root.join("bin").join(if cfg!(windows) {
            format!("{name}.exe")
        } else {
            name.to_owned()
        })
    };
    let node = executable("node");
    let ffmpeg = executable("ffmpeg");
    let ffprobe = executable("ffprobe");
    verify_node(&root, &node)?;
    for file in [
        &node,
        &ffmpeg,
        &ffprobe,
        &root.join("packages/renderer/cli.cjs"),
        &root.join("resource-manifest.json"),
    ] {
        if !file.is_file() {
            return Err("安装包缺少必要的媒体组件，请重新安装完整版本。".into());
        }
    }
    let chromium = root.join("browsers");
    if !cfg!(target_os = "macos") && !chromium.is_dir() {
        return Err("安装包缺少模板渲染浏览器。".into());
    }
    let (whisper_bin, whisper_model) = whisper_paths(
        &root.join("whisper"),
        &root.join("whisper/models/ggml-small-q5_1.bin"),
    );
    let mlt_root = mlt_root(&root, false);
    Ok(RuntimePaths {
        root,
        node,
        ffmpeg: Some(ffmpeg),
        ffprobe: Some(ffprobe),
        chromium: Some(chromium),
        mlt_root,
        whisper_bin,
        whisper_model,
    })
}

fn validate_render_input(job: &Value) -> Result<(), String> {
    if job["schema_version"] != 1
        || job.get("sequenceSources").is_some()
        || job.get("nested").is_some()
    {
        return Err("合成任务格式不支持。".into());
    }
    match job["kind"].as_str() {
        Some("timeline" | "review-timeline") => project::sequences::validate_job(job),
        // 试剪只重排普通片段，语义核验的原片和候选也都没有独立的子序列授权上下文。
        Some("pause-trial") if !project::sequences::is_flat(&job["timeline"]) => {
            Err("嵌套时间线暂不支持停顿试剪。".into())
        }
        Some("semantic-review")
            if ["source", "candidate"]
                .iter()
                .any(|key| !project::sequences::is_flat(&job[*key]["timeline"])) =>
        {
            Err("嵌套时间线暂不支持语义删减核验。".into())
        }
        _ => Ok(()),
    }
}

#[tauri::command]
async fn start_render(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    job: Value,
    saved_export: Option<movie_receipt::SavedExport>,
    mcp_export: Option<mcp_export::Scope>,
    preview: bool,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        validate_render_input(&job)?;
        let mcp_export = mcp_export
            .map(|scope| scope.claim(&app, window.label(), preview, &job))
            .transpose()?;
        // 下载不占用工作区互斥锁。创建任务时仍按当前工作区重新校验所有素材和输出。
        let media = storage::media_lease(&app, true)?;
        if job.pointer("/delivery/profile").is_none() {
            optional_components::prepare(&app, &job, preview)?;
        }
        let state = app.state::<AppState>();
        start_prepared_render(
            window,
            app.clone(),
            state,
            job,
            saved_export,
            mcp_export,
            preview,
            media,
        )
    })
    .await
    .map_err(|_| "启动媒体任务失败，请重试。".to_owned())?
}

fn start_prepared_render(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    mut job: Value,
    saved_export: Option<movie_receipt::SavedExport>,
    mcp_export: Option<mcp_export::Target>,
    preview: bool,
    media_lease: fs::File,
) -> Result<String, String> {
    let storage_state = app.state::<storage::StorageState>();
    let workspace = storage_state.lock()?;
    let _lease = storage::operation_lease(&app)?;
    let storage_config = storage::config(&app)?;
    let mut active = state.task.lock().map_err(lock_error)?;
    if active.is_some() {
        return Err("已有媒体任务运行，请先关闭预览或等待导出结束。".into());
    }
    let extension =
        delivery_profile::output_extension(&job, window.label(), preview, saved_export.is_some())?;
    let concat = job["kind"] == "talking-concat";
    // 本机媒体任务的进度和终态只发往本轮订阅，不进入导出通道。
    let visual_analysis = job["kind"] == "visual-analysis";
    let pause_trial = job["kind"] == "pause-trial";
    let semantic_review = job["kind"] == "semantic-review";
    let timeline_review = job["kind"] == "review-timeline";
    let transcribe = job["kind"] == "transcribe";
    let (result_kind, key_field) = match job["kind"].as_str() {
        Some("visual-analysis") => ("visual-analysis", "reviewKey"),
        Some("pause-trial") => ("pause-trial", "trialKey"),
        Some("semantic-review") => ("semantic-review", "reviewKey"),
        Some("review-timeline") => ("review-timeline", "reviewKey"),
        Some("transcribe") => ("transcript", "requestId"),
        _ => ("", ""),
    };
    let scoped = !result_kind.is_empty();
    let main_review = scoped && timeline_review && window.label() == "main";
    let framing_requested = main_review && job["framing"] == true;
    let line_limit = if visual_analysis {
        9 * 1024 * 1024
    } else if transcribe {
        8_000_000
    } else if framing_requested {
        5_000_000
    } else {
        1_000_000
    };
    let request_key = job[key_field].as_str().unwrap_or_default().to_owned();
    if scoped {
        uuid::Uuid::parse_str(&request_key).map_err(|_| "媒体任务编号无效。")?;
        workspace.require_session(job["workspaceId"].as_str().unwrap_or_default())?;
        if preview
            || saved_export.is_some()
            || (visual_analysis
                && (window.label() != "main"
                    || !job["allowDownload"].is_boolean()
                    || !job["request"].is_object()
                    || job["assets"].as_object().is_none_or(|assets| {
                        if job["request"]["type"] == "search" {
                            !assets.is_empty()
                        } else {
                            assets.len() != 1 || !assets.contains_key("source")
                        }
                    })))
            || (timeline_review
                && (!job["timeline"].is_object()
                    || !job["coverage"].is_array()
                    || (job.get("framing").is_some() && !framing_requested)
                    || job.get("verifyMovie").is_some()))
            || (pause_trial && (job["reviewed"] != true || !job["scope"].is_object()))
            || (semantic_review
                && (job["reviewed"] != true
                    || !job["source"].is_object()
                    || !job["candidate"].is_object()
                    || !job["cuts"].is_array()))
            || job.get("output").is_some()
            || job.get("resume_from").is_some()
            || job.get("template_id").is_some()
            || job.get("preview_demo").is_some()
        {
            return Err("请在文稿中重新选择媒体任务。".into());
        }
        if let Some(values) = job.as_object_mut() {
            values.remove("workspaceId");
        }
    }
    let timeline = job["kind"] == "timeline"
        || visual_analysis
        || pause_trial
        || semantic_review
        || timeline_review;
    if !concat
        && !timeline
        && !transcribe
        && !templates::valid_id(job["template_id"].as_str().unwrap_or(""))
    {
        return Err("合成任务格式不支持。".into());
    }
    if concat && preview {
        return Err("片段拼接不支持模板预览，请直接合成。".into());
    }
    if transcribe && preview {
        return Err("转写任务不支持预览。".into());
    }
    if job["preview_demo"] == true
        && (!preview || job["assets"].as_object().is_none_or(|a| !a.is_empty()))
    {
        return Err("模板演示仅可独立预览，不能导出或关联用户素材。".into());
    }
    if !scoped && !job["output"].is_object() {
        return Err("合成任务缺少输出设置。".into());
    }
    let receipt = if !preview {
        saved_export
            .map(|scope| scope.bind(&app, &workspace, &job))
            .transpose()?
    } else {
        None
    };
    let inputs = state.inputs.lock().map_err(lock_error)?;
    // 重开的工程按已授权素材编号解析，旧工程仍须通过本次会话的文件选择校验。
    let resolve_input = |asset: &Value| -> Result<PathBuf, String> {
        if let Some(id) = asset["asset_id"].as_str() {
            if !storage_state
                .media_ids
                .lock()
                .map_err(lock_error)?
                .contains(id)
            {
                return Err("请先导入素材或打开对应工程。".into());
            }
            return storage::resolve_media(&storage_config, id);
        }
        let path = Path::new(asset["path"].as_str().ok_or("素材路径无效。")?)
            .canonicalize()
            .map_err(|_| "素材已移动或不存在。")?;
        if !inputs.contains(&path) {
            return Err("请通过应用的文件选择器重新关联素材。".into());
        }
        Ok(path)
    };
    if transcribe {
        let asset = job.get_mut("asset").ok_or("转写任务缺少素材。")?;
        let path = resolve_input(asset)?;
        asset["path"] = json!(clean_path(&path));
        if let Some(value) = asset.as_object_mut() {
            value.remove("asset_id");
        }
    } else {
        let assets = job["assets"].as_object_mut().ok_or("任务缺少素材。")?;
        if concat {
            validate_concat_slots(assets)?;
        } else if assets.len() > (if timeline { 1024 } else { 16 }) {
            return Err("请选择主口播视频，辅助素材最多 6 个。".into());
        }
        for (slot, asset) in assets {
            if !concat && !templates::valid_slot(slot) {
                return Err("无效素材槽位。".into());
            }
            let path = resolve_input(asset)?;
            if visual_analysis {
                if let Some(id) = asset["asset_id"].as_str() {
                    let digest = id
                        .get(..64)
                        .filter(|_| storage::valid_media_id(id))
                        .ok_or("素材标识无效。")?
                        .to_owned();
                    asset["sha256"] = json!(digest);
                }
            }
            if concat {
                let expected = asset["sha256"]
                    .as_str()
                    .ok_or("片段尚未校验，请重新选择本地文件。")?;
                if expected != media_sha256(&path)? {
                    return Err("片段在关联后发生变化，请重新下载并选择原始片段。".into());
                }
            }
            asset["path"] = json!(clean_path(&path));
            if let Some(value) = asset.as_object_mut() {
                value.remove("asset_id");
            }
        }
    }
    drop(inputs);
    if !concat && !timeline && !transcribe {
        let selected = templates::resolve(
            &app,
            &storage_config,
            job["template_id"].as_str().unwrap_or(""),
            job["template_hash"].as_str().unwrap_or(""),
        )?;
        job["template_directory"] = selected["directory"].clone();
    }
    // 续渲只能在同一个任务工作目录内继续；目录由上次失败回执给出，并须属于既有任务。
    let resume_job = job
        .get("resume_from")
        .and_then(|value| value.as_str())
        .map(str::to_owned);
    if resume_job.is_some() && (preview || concat || timeline) {
        return Err("续渲仅支持模板导出。".into());
    }
    let resume_dir = match resume_job.as_deref() {
        Some(value) => {
            let path = Path::new(value)
                .canonicalize()
                .map_err(|_| "上次导出的任务目录已不存在，请重新导出。".to_string())?;
            let jobs_dir = path.parent().ok_or_else(|| "续渲目录无效。".to_string())?;
            let work_dir = jobs_dir
                .parent()
                .ok_or_else(|| "续渲目录无效。".to_string())?;
            let task_dir = work_dir
                .parent()
                .ok_or_else(|| "续渲目录无效。".to_string())?;
            let tasks_root = storage::directory(&storage_config, "tasks")?
                .canonicalize()
                .map_err(|_| "续渲目录无效。".to_string())?;
            if jobs_dir.file_name().and_then(|name| name.to_str()) != Some("jobs")
                || work_dir.file_name().and_then(|name| name.to_str()) != Some("work")
                || !task_dir.starts_with(&tasks_root)
                || fs::read_to_string(task_dir.join("owner")).ok().as_deref()
                    != Some(workspace.owner.as_str())
                || !path.join("resume.json").is_file()
            {
                return Err("上次导出的任务目录不可续渲，请重新导出。".into());
            }
            job["resume_from"] = json!(clean_path(&path));
            Some(path)
        }
        None => None,
    };
    let runtime = runtime_paths(&app)?;
    let id = uuid::Uuid::new_v4().to_string();
    let task_dir = match &resume_dir {
        Some(path) => path
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .map(Path::to_path_buf)
            .ok_or_else(|| "续渲目录无效。".to_string())?,
        None => storage::directory(&storage_config, "tasks")?.join(&id),
    };
    if !preview && !scoped {
        let path = Path::new(job["output"]["path"].as_str().ok_or("请先选择保存位置。")?);
        let output = if let Some(export) = &mcp_export {
            export.check(&app, &workspace)?;
            export.path().to_owned()
        } else {
            let selected = state.outputs.lock().map_err(lock_error)?;
            delivery_profile::authorize_path(path, extension, &selected)?
        };
        let destination = clean_path(&output);
        // 同名旧文件已被用户移走时，新任务不能沿用旧的成功记录。
        state
            .completed
            .lock()
            .map_err(lock_error)?
            .remove(Path::new(&destination));
        job["output"]["path"] = if mcp_export.is_some() {
            // 渲染器只写本次任务目录。直连目的地由原生在成片核验后独占发布。
            json!(clean_path(&task_dir.join("movie.mp4")))
        } else {
            json!(destination)
        };
    }
    let mcp_directory = if mcp_export.is_some() {
        Some(mcp_export::RenderDirectory::create(&task_dir)?)
    } else {
        fs::create_dir_all(&task_dir).map_err(|_| "无法创建任务目录，请检查磁盘空间。")?;
        None
    };
    if resume_dir.is_none() {
        storage::atomic_write(&task_dir.join("owner"), workspace.owner.as_bytes())?;
    }
    if preview {
        job["output"]["path"] = json!(clean_path(&task_dir.join("preview.mp4")));
    }
    let render_path = job["output"]["path"].as_str().unwrap_or("").to_string();
    let output_path = mcp_export
        .as_ref()
        .map_or_else(|| render_path.clone(), |export| clean_path(export.path()));
    let history = if !scoped && !preview && window.label() == "main" && job["kind"] == "timeline" {
        export_queue::foreground(&app, &workspace, &storage_config)
    } else {
        None
    };
    let job_path = task_dir.join("job.json");
    fs::write(
        &job_path,
        serde_json::to_vec(&job).map_err(|_| "合成任务序列化失败。")?,
    )
    .map_err(|_| "无法写入合成任务。")?;
    let quality_job =
        json!({"kind": job["kind"], "delivery": job["delivery"], "output":{"path":output_path}});
    let mut command = Command::new(&runtime.node);
    optional_components::configure(&app, &mut command)?;
    if visual_analysis {
        optional_components::configure_vision(&app, &mut command)?;
        command.env_remove("LYCHEECUT_SCENE_CACHE_DIR");
        if job["request"]["type"] == "scenes" {
            if let Some(directory) = cache::scene_index_directory(&storage_config, &workspace.owner)
            {
                command.env("LYCHEECUT_SCENE_CACHE_DIR", clean_path(&directory));
            }
        }
    }
    if transcribe {
        optional_components::configure_transcription(&app, &mut command)?;
    }
    command
        .env("LIKEAI_MEDIA_EXECUTION", "local")
        .env_remove("LIKEAI_EXPORT_QUEUE_SLOT");
    command.env_remove("NODE_OPTIONS").env_remove("NODE_PATH");
    let temporary = task_dir.join("tmp");
    fs::create_dir_all(&temporary).map_err(|_| "无法创建任务临时目录。")?;
    command
        .env("TEMP", &temporary)
        .env("TMP", &temporary)
        .env("TMPDIR", &temporary);
    command
        .arg(runtime.root.join("packages/renderer/cli.cjs"))
        .arg("--job")
        .arg(&job_path);
    if preview {
        command.arg("--preview");
    }
    command
        .current_dir(&runtime.root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("LIKEAI_WORK_DIR", task_dir.join("work"));
    let media_cache = storage::directory(&storage_config, "cache")?.join("media-prepared");
    fs::create_dir_all(&media_cache).map_err(|_| "无法创建媒体缓存")?;
    storage::plain_path(&media_cache)?;
    command.env("LIKEAI_MEDIA_CACHE_DIR", media_cache);
    if let Some(mlt_root) = runtime.mlt_root {
        command.env("LIKEAI_MLT_ROOT", mlt_root);
    } else {
        command.env_remove("LIKEAI_MLT_ROOT");
    }
    if let Some(path) = runtime.ffmpeg {
        command.env("LIKEAI_FFMPEG", path);
    }
    if let Some(path) = runtime.ffprobe {
        command.env("LIKEAI_FFPROBE", path);
    }
    if let Some(path) = runtime.chromium {
        command
            .env("PLAYWRIGHT_BROWSERS_PATH", path)
            .env(
                "LIKEAI_RESOURCE_MANIFEST",
                runtime.root.join("resource-manifest.json"),
            )
            .env_remove("LIKEAI_CHROMIUM_EXECUTABLE");
    } else {
        // A release manifest inherited from the shell must not affect development runs.
        command.env_remove("LIKEAI_RESOURCE_MANIFEST");
    }
    if transcribe || (cfg!(target_os = "macos") && !cfg!(debug_assertions)) {
        command
            .env_remove("LIKEAI_WHISPER_BIN")
            .env_remove("LIKEAI_WHISPER_MODEL");
    }
    if let Some(path) = runtime.whisper_bin {
        command.env("LIKEAI_WHISPER_BIN", path);
    }
    if let Some(path) = runtime.whisper_model.filter(|_| !transcribe) {
        command.env("LIKEAI_WHISPER_MODEL", path);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .spawn()
        .map_err(|_| "无法启动媒体处理组件，请检查安装是否完整。")?;
    let stdout = child.stdout.take().ok_or("无法读取任务进度。")?;
    let stderr = child.stderr.take().ok_or("无法读取任务状态。")?;
    let child = Arc::new(Mutex::new(child));
    *active = Some(Task {
        id: id.clone(),
        request_key: scoped.then(|| request_key.clone()),
        child: child.clone(),
    });
    drop(active);
    // Stderr is drained but never sent verbatim to the UI or persisted as diagnostics.
    thread::spawn(move || {
        for line in BufReader::new(stderr).lines() {
            if line.is_err() {
                break;
            }
        }
    });
    let event_app = app.clone();
    let event_id = id.clone();
    let workspace_owner = workspace.owner.clone();
    thread::spawn(move || {
        let _media_lease = media_lease;
        let scoped_event = format!("{result_kind}-{request_key}");
        let mut scoped_result = None;
        let mut model_error = None;
        let mut pending_result = None;
        let mut error_or_cancelled = false;
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            if line.len() > line_limit {
                continue;
            }
            if let Ok(mut value) = serde_json::from_str::<Value>(&line) {
                let review_result = main_review && value["type"] == result_kind;
                let keep_quality = value["type"] == "result"
                    || (review_result
                        && value["frames"].as_u64().is_some_and(|frames| {
                            export_quality::validated(&value["quality"], frames).is_some()
                        }));
                let Some(fields) = value.as_object_mut() else {
                    continue;
                };
                fields.insert("task_id".into(), json!(event_id));
                if !keep_quality {
                    fields.remove("quality");
                }
                // 仅本轮取景终态可以暂存样本，进度、其他任务和窗口均不能转发画面。
                if !review_result || !framing_requested {
                    fields.remove("framing");
                }
                if timeline_review {
                    fields.remove("image");
                }
                if scoped {
                    match value["type"].as_str() {
                        Some(kind) if kind == result_kind => scoped_result = Some(value),
                        Some("error") if transcribe || visual_analysis => {
                            // 仅传递模型管理的固定状态，避免暴露本机路径或下载地址。
                            model_error = match value["message"].as_str() {
                                Some("download") => Some("download"),
                                Some("integrity") => Some("integrity"),
                                Some("storage") => Some("storage"),
                                Some("not_ready") if visual_analysis => Some("not_ready"),
                                Some("mask_too_large") if visual_analysis => Some("mask_too_large"),
                                _ => None,
                            };
                        }
                        Some("progress") => {
                            value[key_field] = json!(request_key);
                            let _ = window.emit_to(window.label(), &scoped_event, value);
                        }
                        _ => {}
                    }
                    continue;
                }
                if value["type"] == "result" {
                    pending_result = Some(value);
                    continue;
                }
                if value["type"] == "error" || value["type"] == "cancelled" {
                    error_or_cancelled = true;
                }
                let _ = event_app.emit("render-event", value);
            }
        }
        let success = child
            .lock()
            .ok()
            .and_then(|mut process| process.wait().ok())
            .map(|s| s.success())
            .unwrap_or(false);
        let state = event_app.state::<AppState>();
        let mut published = None;
        let result = pending_result.filter(|event| {
            success
                && !preview
                && !error_or_cancelled
                && delivery_profile::matches_publication(
                    &render_path,
                    event["output_path"].as_str(),
                    event["bytes"].as_u64(),
                )
        });
        // 核对暂存成片时不阻塞取消。最后的写入与取消共用当前任务的互斥锁。
        let publication = mcp_export
            .as_ref()
            .zip(result.as_ref())
            .and_then(|(export, event)| {
                if !mcp_directory.as_ref()?.current() {
                    return None;
                }
                export
                    .prepare(
                        &event_app,
                        &workspace_owner,
                        &event_id,
                        Path::new(&render_path),
                        event,
                    )
                    .ok()
            });
        if let Ok(mut active) = state.task.lock() {
            if active.as_ref().map(|task| task.id.as_str()) == Some(event_id.as_str()) {
                // 只有当前任务正常退出且发布回执和实际文件一致，才能登记和通知界面。
                if let Some(mut value) = result.filter(|event| {
                    mcp_export.as_ref().is_none_or(|export| {
                        publication.as_ref().is_some_and(|(file, _lease)| {
                            export.publish(&event_app, file).is_ok()
                                && delivery_profile::published_bytes(export.path())
                                    == event["bytes"].as_u64()
                        })
                    })
                }) {
                    if let Ok(mut completed) = state.completed.lock() {
                        completed.insert(PathBuf::from(&output_path));
                        value["output_path"] = json!(output_path);
                        value["output"] = json!(output_path);
                        if let Some(binding) = &receipt {
                            value["receiptSaved"] =
                                json!(binding.record(&output_path, &value).is_some());
                        }
                        published = Some(value);
                    }
                }
                *active = None;
            }
        }
        // 先关闭成片句柄并回收直连暂存，避免其他窗口收到终态后仍能看到中间文件。
        drop(publication);
        drop(mcp_directory);
        if scoped {
            // 不向全局导出监听器广播字幕或试剪结果。
            let _ = fs::remove_dir_all(task_dir);
            drop(_media_lease);
            let mut event = scoped_result
                .filter(|_| success)
                .and_then(|mut value| {
                    if framing_requested && !value["framing"].is_null() {
                        let raw = value["framing"].take();
                        value["framing"] = framing::analyze(raw, value["frames"].as_u64()?)?;
                    }
                    Some(value)
                })
                .unwrap_or_else(|| json!({"type":"error","task_id":event_id}));
            if let Some(reason) = model_error.filter(|_| !success) {
                event["modelError"] = json!(reason);
            }
            event[key_field] = json!(request_key);
            let _ = window.emit_to(window.label(), &scoped_event, event);
            return;
        }
        // 已有渲染器错误回执时不覆盖，否则会丢掉续渲所需的 resume_job 和已完成分段数。
        if let Some(mut result) = published {
            let quality = export_quality::sanitize_result(&quality_job, &mut result);
            if let Some(record) = history {
                record(&result, &output_path, quality);
            }
            let _ = event_app.emit("render-event", result);
        } else if !error_or_cancelled && (!success || !preview) {
            let _ = event_app.emit("render-event", json!({"type":"error","task_id":event_id,"message":"媒体处理已停止或失败，请检查素材和参数后重试。"}));
        }
        let _ = event_app.emit("render-event", json!({"type":"exit","task_id":event_id}));
        // Only this task's cache is removed. Original media and saved outputs are never removed.
        // 失败的任务目录保留 completed 分段，供“继续导出”复用；成功或预览结束才清理。
        if (success || preview) && mcp_export.is_none() {
            let _ = fs::remove_dir_all(task_dir);
        }
    });
    Ok(id)
}

fn stop_task(state: &AppState, expected: Option<&str>) -> Result<(), String> {
    let task = {
        let mut active = state.task.lock().map_err(lock_error)?;
        if let Some(key) = expected {
            if active
                .as_ref()
                .and_then(|task| task.request_key.as_deref())
                .unwrap_or_default()
                != key
            {
                return Ok(());
            }
        }
        active.take()
    };
    if let Some(task) = task {
        let mut child = task.child.lock().map_err(lock_error)?;
        if let Some(stdin) = child.stdin.as_mut() {
            let _ = stdin.write_all(b"{\"type\":\"cancel\"}\n");
            let _ = stdin.flush();
        }
        let deadline = Instant::now() + Duration::from_secs(6);
        while Instant::now() < deadline {
            if child
                .try_wait()
                .map_err(|_| "无法查询处理进程。")?
                .is_some()
            {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(80));
        }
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
        #[cfg(not(windows))]
        {
            let _ = child.kill();
        }
        let _ = child.wait();
    }
    Ok(())
}

#[tauri::command]
async fn cancel_render(
    app: tauri::AppHandle,
    trial_key: Option<String>,
    review_key: Option<String>,
    request_id: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let storage_state = app.state::<storage::StorageState>();
        let _guard = storage_state.lock()?;
        stop_task(
            &app.state::<AppState>(),
            Some(
                trial_key
                    .or(review_key)
                    .or(request_id)
                    .as_deref()
                    .unwrap_or_default(),
            ),
        )
    })
    .await
    .map_err(|_| "取消任务失败。".to_string())?
}

#[tauri::command]
fn show_output(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !state.completed.lock().map_err(lock_error)?.contains(&path)
        || delivery_profile::published_bytes(&path).is_none()
    {
        return Err("只能打开本次应用已完成的导出结果。".into());
    }
    reveal_output(path)
}
fn reveal_output(path: PathBuf) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        Command::new("explorer.exe")
            .arg(format!("/select,{}", clean_path(&path)))
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|_| "无法打开文件夹。")?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg("-R")
            .arg(path)
            .spawn()
            .map_err(|_| "无法打开文件夹。")?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(path.parent().ok_or("输出目录无效。")?)
            .spawn()
            .map_err(|_| "无法打开文件夹。")?;
    }
    Ok(())
}

#[cfg(test)]
mod render_input_tests {
    use super::*;

    fn timeline_job() -> Value {
        json!({"schema_version":1,"kind":"timeline","output":{"path":""},"editing":{},"subtitles":false,
            "timeline":{"version":1,"fps":30,"width":320,"height":180,"tracks":[{"id":"v1","kind":"video"}],
                "clips":[{"id":"take","asset":"lib_video","track":"v1","start":0,"in":0,"duration":30,"volume_db":0,"fade_in":0,"fade_out":0}]},
            "assets":{"lib_video":{"kind":"video","path":"fixture.mp4","asset_id":format!("{}.mp4","a".repeat(64))}}})
    }

    fn nest(job: &mut Value) {
        let mut child = job["timeline"].clone();
        child["markers"] = json!([]);
        job["timeline"]["clips"] = json!([]);
        job["timeline"]["nested"] =
            json!([{"id":"take","sourceId":"sub","start":0,"in":0,"duration":30}]);
        job["timeline"]["sequenceSources"] =
            json!({"sub":{"timeline":child,"editing":{"captions":[]},"subtitles":true}});
    }

    fn review_job() -> Value {
        let mut job = timeline_job();
        job.as_object_mut().unwrap().remove("output");
        job.as_object_mut().unwrap().remove("subtitles");
        job["kind"] = json!("review-timeline");
        job["reviewKey"] = json!(uuid::Uuid::new_v4());
        job["workspaceId"] = json!("fixture");
        job["coverage"] = json!([{"startFrame":0,"endFrame":30}]);
        job["editing"] = json!({"automation":{"version":1,"points":[{"at":0,"speed":1,"gain":1}]}});
        job["assets"]["lib_video"]["duration"] = json!(1.0);
        job["assets"]["lib_video"]["has_audio"] = json!(true);
        job
    }

    #[test]
    fn entry_rejects_missing_forged_or_misplaced_sources_for_preview_export_and_review() {
        let mut export = timeline_job();
        export["output"]["path"] = json!("movie.mp4");
        export["verifyMovie"] = json!(true);
        for mut job in [timeline_job(), export, review_job()] {
            assert!(validate_render_input(&job).is_ok());
            nest(&mut job);
            assert!(validate_render_input(&job).is_ok());
            let mut bad = job.clone();
            bad["timeline"]["sequenceSources"]["sub"]["timeline"]["clips"][0]["path"] =
                json!("other.mp4");
            assert!(validate_render_input(&bad).is_err());
            let mut bad = job.clone();
            bad["assets"] = json!({});
            assert!(validate_render_input(&bad).is_err());
            job["sequenceSources"] = job["timeline"]
                .as_object_mut()
                .unwrap()
                .remove("sequenceSources")
                .unwrap();
            assert!(validate_render_input(&job).is_err());
            job.as_object_mut().unwrap().remove("sequenceSources");
            assert!(validate_render_input(&job).is_err());
        }
    }

    #[test]
    fn linear_review_rejects_nested_edits_in_either_version_but_keeps_plain_requests() {
        let mut job = timeline_job();
        let mut plain = job["timeline"].clone();
        plain["nested"] = json!([]);
        nest(&mut job);
        let mut trial = json!({"kind":"pause-trial","schema_version":1,"timeline":plain});
        assert!(validate_render_input(&trial).is_ok());
        trial["timeline"] = job["timeline"].clone();
        assert!(validate_render_input(&trial).is_err());
        let semantic = json!({"kind":"semantic-review","schema_version":1,"source":{"timeline":plain},"candidate":{"timeline":plain}});
        assert!(validate_render_input(&semantic).is_ok());
        for version in ["source", "candidate"] {
            let mut altered = semantic.clone();
            altered[version]["timeline"] = job["timeline"].clone();
            assert!(validate_render_input(&altered).is_err());
            altered[version]["timeline"]["nested"] = json!([]);
            assert!(validate_render_input(&altered).is_err());
        }
    }

    #[test]
    fn preview_and_review_keep_multicam_master_audio_and_image_only_sources() {
        for mut job in [timeline_job(), review_job()] {
            let mut audio = job["timeline"]["clips"][0].clone();
            audio["id"] = json!("master");
            audio["asset"] = json!("lib_master");
            audio["track"] = json!("a1");
            audio["detachedFrom"] = json!(format!("multicam_master_{}", "b".repeat(32)));
            job["assets"]["lib_master"] = job["assets"]["lib_video"].clone();
            job["assets"]["lib_master"]["asset_id"] = json!(format!("{}.mp4", "b".repeat(64)));
            job["timeline"]["tracks"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id":"a1","kind":"audio"}));
            job["timeline"]["clips"][0]["audioMuted"] = json!(true);
            job["timeline"]["clips"].as_array_mut().unwrap().push(audio);
            job["timeline"]["nested"] = json!([]);
            assert!(validate_render_input(&job).is_ok());
            nest(&mut job);
            assert!(validate_render_input(&job).is_ok());
        }
        let mut job = review_job();
        job["assets"] = json!({"lib_image":{"kind":"image","path":"fixture.png"}});
        job["timeline"]["clips"] = json!([]);
        job["timeline"]["graphics"] = json!([{"id":"logo","kind":"image","asset":"lib_image","start":0,"duration":30,"x":50,"y":50,"width":10,"height":10,"opacity":100}]);
        nest(&mut job);
        job["timeline"].as_object_mut().unwrap().remove("graphics");
        assert!(validate_render_input(&job).is_ok());
        job["assets"]["lib_image"]["kind"] = json!("video");
        assert!(validate_render_input(&job).is_err());
    }

    #[test]
    fn review_and_framing_accept_only_checked_media_metadata() {
        let mut job = review_job();
        assert!(project::sequences::validate_job(&job).is_ok());
        nest(&mut job);
        assert!(project::sequences::validate_job(&job).is_ok());
        job["framing"] = json!(true);
        job["axis"] = json!("x");
        job["visible"] = json!(0.5);
        assert!(project::sequences::validate_job(&job).is_ok());
        for (key, bad) in [
            ("has_audio", json!("true")),
            ("duration", json!(0)),
            ("duration", json!(3601)),
            ("duration", json!("1")),
            ("proxyPath", json!("fake.mp4")),
        ] {
            let mut changed = job.clone();
            changed["assets"]["lib_video"][key] = bad;
            assert!(project::sequences::validate_job(&changed).is_err(), "{key}");
        }
        job["kind"] = json!("timeline");
        assert!(project::sequences::validate_job(&job).is_err());
    }
}

#[cfg(test)]
mod runtime_path_tests {
    use super::dev_tool_path;
    use std::fs;

    #[test]
    fn development_media_tool_uses_project_resource_path() {
        let root = std::env::temp_dir().join(format!("lycheecut-runtime-{}", uuid::Uuid::new_v4()));
        let tool = root.join("client/build/resources/bin/ffprobe");
        fs::create_dir_all(tool.parent().unwrap()).unwrap();
        fs::write(&tool, b"fixture").unwrap();

        assert_eq!(
            dev_tool_path(&root, "ffprobe"),
            Some(tool.canonicalize().unwrap()),
        );

        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(lycheecut_windows_static_check)]
pub fn run() {}

#[cfg(not(lycheecut_windows_static_check))]
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if std::env::args_os()
        .skip(1)
        .eq([std::ffi::OsString::from("--disconnect-agents")])
    {
        if agent_connections::uninstall(&context.config().identifier).is_err() {
            std::process::exit(1);
        }
        return;
    }
    #[cfg(target_os = "macos")]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--mcp-local")) {
        if let Err(error) = mcp::headless::local::command(&context.config().identifier) {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    #[cfg(target_os = "macos")]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--stdio")) {
        mcp::stdio(&context.config().identifier);
        return;
    }
    #[cfg(target_os = "macos")]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--mcp-daemon")) {
        mcp::daemon::run(&context.config().identifier);
        return;
    }
    #[cfg(target_os = "windows")]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--mcp-daemon")) {
        mcp_windows::run_daemon(&context.config().identifier);
        return;
    }
    #[cfg(target_os = "windows")]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--stdio")) {
        mcp_windows::run_stdio(&context.config().identifier);
        return;
    }
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(macos_menu::build).on_menu_event(|app, event| {
        if event.id() == macos_menu::QUIT {
            workspace_windows::request_quit(app);
        } else {
            let _ = app.emit("lycheecut-menu", event.id().as_ref());
        }
    });

    builder
        .register_asynchronous_uri_scheme_protocol("talkpreview", |context, request, responder| {
            let app = context.app_handle().clone();
            let webview_label = context.webview_label().to_owned();
            tauri::async_runtime::spawn_blocking(move || {
                let response = if request.uri().path().starts_with("/source/") {
                    source_monitor::serve(&app, &webview_label, request)
                } else {
                    output_preview::serve(&app, request)
                };
                responder.respond(response);
            });
        })
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .manage(export_queue::Queue::default())
        .manage(local_media::LocalMediaState::default())
        .manage(storage::StorageState::default())
        .manage(visuals::VisualState::default())
        .manage(audio_workbench::Jobs::default())
        .setup(|app| {
            #[cfg(target_os = "windows")]
            if install_settings::get_install_preferences(app.handle().clone())
                .is_ok_and(|p| p.mcp_enabled)
            {
                let identifier = app.config().identifier.clone();
                std::thread::spawn(move || mcp_windows::run_daemon(&identifier));
            }
            #[cfg(target_os = "macos")]
            app.manage(mcp::Connections::default());
            #[cfg(target_os = "macos")]
            mcp::headless::desktop::listen(app.handle());
            #[cfg(target_os = "macos")]
            app.manage(mcp::headless::episode_join::Jobs::default());
            #[cfg(target_os = "macos")]
            app.manage(mcp::headless::episode_join::PhoneChecks::default());
            local_media::maintain(app.handle().clone());
            workspace_windows::setup(app)
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            agent_connections::agent_connections,
            #[cfg(target_os = "macos")]
            mcp::headless::desktop::desktop_handoff,
            #[cfg(target_os = "macos")]
            mcp::headless::integration::editing_integration,
            #[cfg(target_os = "macos")]
            mcp::headless::headless_access,
            #[cfg(target_os = "macos")]
            mcp::headless::episode_join::episode_access,
            #[cfg(target_os = "macos")]
            mcp::headless::episode_join::join_episodes,
            #[cfg(target_os = "macos")]
            mcp::headless::episode_join::cancel_episode_join,
            #[cfg(target_os = "macos")]
            mcp::headless::episode_join::confirm_episode_join,
            #[cfg(target_os = "macos")]
            mcp::mcp_config,
            #[cfg(target_os = "macos")]
            mcp::mcp_session_active,
            #[cfg(target_os = "macos")]
            mcp::open_mcp,
            #[cfg(target_os = "macos")]
            mcp::approve_mcp,
            #[cfg(target_os = "macos")]
            mcp::ready_mcp,
            #[cfg(target_os = "macos")]
            mcp::update::begin_mcp_update,
            #[cfg(target_os = "macos")]
            mcp::update::abort_mcp_update,
            #[cfg(target_os = "macos")]
            mcp::update::finish_mcp_update,
            #[cfg(target_os = "macos")]
            mcp::commands::claim_mcp,
            #[cfg(target_os = "macos")]
            mcp::commands::reply_mcp,
            #[cfg(target_os = "macos")]
            mcp::commands::check_mcp,
            project::verify_editor_movie,
            movie_receipt::recheck_saved_movie,
            #[cfg(target_os = "macos")]
            mcp::close_mcp,
            #[cfg(target_os = "windows")]
            mcp_windows::mcp_config,
            #[cfg(target_os = "windows")]
            mcp_windows::bind_mcp_windows,
            #[cfg(target_os = "windows")]
            mcp_windows::unbind_mcp_windows,
            #[cfg(target_os = "windows")]
            mcp_windows::reply_mcp_windows,
            workspace_windows::workspace_windows_state,
            workspace_windows::workspace_window_position,
            workspace_windows::workspace_window_control,
            ui_diagnostics::record_ui_issue,
            storage::begin_media_drop,
            storage::write_media_drop,
            storage::cancel_media_drop,
            choose_media,
            local_media::bind_local_media_context,
            local_media::select_local_media,
            local_media::import::prepare_local_media,
            local_media::import::commit_local_media,
            local_media::approve_local_media,
            local_media::cancel_local_media_selection,
            local_media::local_media_grant_status,
            local_media::stop_local_media_batch,
            local_media::revoke_local_media_grant,
            local_media::clear_local_media_context,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            choose_library_media_files,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            import_library_media_files,
            choose_output,
            export_queue::enqueue_exports,
            export_queue::list_export_queue,
            export_queue::control_export_queue,
            subject_mask::segment_subject,
            start_render,
            cancel_render,
            show_output,
            session::load_login_session,
            session::save_login_session,
            session::clear_login_session,
            templates::install_template,
            optional_components::manage_render_components,
            storage::storage_info,
            storage::choose_work_directory,
            storage::change_work_directory,
            storage::remove_previous_root,
            cache::cache_info,
            cache::clear_cache,
            workspace_account::activate_workspace,
            project::import_legacy_editor_project,
            project::archive::export_editor_archive,
            project::archive::import_editor_archive,
            project::list_editor_projects,
            project::list_editor_project_backups,
            project::restore_editor_project_backup,
            project::relink_editor_project_assets,
            project::delete_editor_project,
            project::save_editor_project,
            project::check_editor_revision,
            project::open_editor_project,
            source_monitor::read_source_monitor_image,
            visuals::media_visuals,
            visuals::cancel_media_visuals,
            audio_workbench::audio_workbench,
            audio_workbench::cancel_audio_workbench,
            llm::list_llm_providers,
            llm::list_llm_models,
            llm::save_llm_provider,
            llm::delete_llm_provider,
            llm::complete_llm_edit,
            llm::test_llm_provider,
            llm_usage::get_llm_usage,
            install_settings::get_install_preferences
        ])
        .build(context)
        .expect("无法初始化 LycheeCut")
        .run(|app, event| {
            if let tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } = &event
            {
                if label == "main" {
                    app.state::<audio_workbench::Jobs>().stop();
                    #[cfg(target_os = "macos")]
                    mcp::headless::desktop::shutdown(app);
                    #[cfg(target_os = "macos")]
                    app.state::<mcp::headless::episode_join::Jobs>().stop();
                    local_media::invalidate(app);
                    #[cfg(target_os = "macos")]
                    app.state::<mcp::Connections>().revoke(None);
                    #[cfg(target_os = "windows")]
                    mcp_windows::disconnect_editor();
                    workspace_windows::close_workspaces(app);
                }
            }
            if let tauri::RunEvent::ExitRequested { .. } = event {
                app.state::<export_queue::Queue>().shutdown();
                app.state::<audio_workbench::Jobs>().stop();
                let _ = stop_task(&app.state::<AppState>(), None);
            }
        });
}
