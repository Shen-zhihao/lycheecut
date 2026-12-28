use super::{
    access::bundled_tool,
    media::{self, Runtime},
};
use crate::{
    local_media::{
        grant::{ObjectId, PinnedObject},
        import::background::Batch,
    },
    project::background::Document,
    session::platform,
    storage::{self, StorageConfig, StorageState},
    AppState,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{Emitter, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

const KEY: &[u8] = b"chat.episode-join.1";
const DENIED: &str = "请在 AI 对话中重新授权素材和输出目录。";
const STOPPED: &str = "拼接已停止，已保存的工程会保留。";
const BUSY: &str = "本机正在处理文件，请稍后重试。";
const UNKNOWN: &str = "结果待核对，请先检查工程和目标目录。";

#[derive(Serialize, Deserialize, PartialEq)]
struct Access {
    #[serde(default)]
    phone: Option<Uuid>,
    owner: String,
    roots: Vec<String>,
    source: PathBuf,
    source_id: ObjectId,
    output: PathBuf,
    output_id: ObjectId,
    generation: Uuid,
}

pub(crate) fn revoke() -> Result<(), String> {
    platform::delete_item(KEY).map_err(|_| "未能撤销本机拼接授权。".to_owned())
}

impl Access {
    fn read() -> Result<Option<Self>, String> {
        platform::read_item(KEY)
            .map_err(|_| DENIED)?
            .map(|raw| serde_json::from_slice(&raw).map_err(|_| DENIED.to_string()))
            .transpose()
    }

    fn matches(&self, owner: &str, config: &StorageConfig) -> bool {
        self.owner == owner && config.roots().eq(self.roots.iter().map(String::as_str))
    }

    fn view(&self) -> Value {
        json!({"source":self.source,"output":self.output,"generation":self.generation,"phone":self.phone})
    }

    fn folder(&self) -> Result<PinnedObject, String> {
        let folder = PinnedObject::pin(&self.source, true)?;
        if folder.identity() != &self.source_id {
            return Err(DENIED.into());
        }
        Ok(folder)
    }
}

#[derive(Default)]
pub(crate) struct Jobs(Mutex<Option<(Uuid, Arc<AtomicBool>)>>);

#[derive(Default)]
pub(crate) struct PhoneChecks(Mutex<Option<(Uuid, std::sync::mpsc::Sender<bool>)>>);

impl PhoneChecks {
    fn verify(&self, app: &tauri::AppHandle, operation: Uuid) -> Result<(), &'static str> {
        let challenge = Uuid::new_v4();
        let (sender, receiver) = std::sync::mpsc::channel();
        *self.0.lock().map_err(|_| BUSY)? = Some((challenge, sender));
        let verified = app
            .emit_to(
                tauri::EventTarget::webview_window("main"),
                "episode-join-check",
                json!({"operationId":operation,"challenge":challenge}),
            )
            .is_ok()
            && receiver.recv_timeout(std::time::Duration::from_secs(15)) == Ok(true);
        self.0.lock().map_err(|_| BUSY)?.take();
        if verified {
            Ok(())
        } else {
            Err(STOPPED)
        }
    }
}

#[tauri::command]
pub(crate) fn confirm_episode_join(
    window: WebviewWindow,
    challenge: Uuid,
    allowed: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err(DENIED.into());
    }
    let checks = window.state::<PhoneChecks>();
    let mut pending = checks.0.lock().map_err(|_| BUSY)?;
    if pending.as_ref().is_some_and(|(id, _)| *id == challenge) {
        let (_, sender) = pending.take().ok_or(STOPPED)?;
        sender.send(allowed).map_err(|_| STOPPED)?;
    }
    Ok(())
}

impl Jobs {
    pub fn stop(&self) {
        if let Ok(job) = self.0.lock() {
            if let Some((_, stop)) = job.as_ref() {
                stop.store(true, Ordering::Release);
            }
        }
    }
}

fn workspace(window: &WebviewWindow, id: &str) -> Result<String, String> {
    if window.label() != "main" {
        return Err(DENIED.into());
    }
    let state = window.state::<StorageState>();
    let current = state.lock()?;
    current.require_session(id)?;
    current.require_signed_in()?;
    Ok(current.owner.clone())
}

#[tauri::command]
pub(crate) async fn episode_access(
    window: WebviewWindow,
    workspace_id: String,
    action: String,
    device_id: Option<Uuid>,
    generation: Option<Uuid>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let owner = workspace(&window, &workspace_id)?;
        let app = window.app_handle();
        let config = storage::config(app)?;
        match action.as_str() {
            "status" => Ok(Access::read()?
                .filter(|item| item.matches(&owner, &config))
                .map_or(Value::Null, |item| item.view())),
            "allowPhone" | "stopPhone" => {
                let state = app.state::<StorageState>();
                let guard = state.lock()?;
                guard.require_session(&workspace_id)?;
                let mut access = Access::read()?
                    .filter(|item| {
                        item.matches(&owner, &config) && Some(item.generation) == generation
                    })
                    .ok_or(DENIED)?;
                access.phone = if action == "allowPhone" {
                    Some(device_id.filter(|id| !id.is_nil()).ok_or(DENIED)?)
                } else {
                    None
                };
                access.generation = Uuid::new_v4();
                app.state::<Jobs>().stop();
                platform::write_item(KEY, &serde_json::to_vec(&access).map_err(|_| DENIED)?)
                    .map_err(|_| DENIED)?;
                Ok(access.view())
            }
            "revoke" => {
                let state = app.state::<StorageState>();
                let guard = state.lock()?;
                guard.require_session(&workspace_id)?;
                app.state::<Jobs>().stop();
                revoke()?;
                Ok(Value::Null)
            }
            "choose" => {
                let Some(folder) = app
                    .dialog()
                    .file()
                    .set_title("授权 AI 对话读取分集视频所在文件夹")
                    .blocking_pick_folder()
                else {
                    return Ok(Value::Null);
                };
                let source = folder.into_path().map_err(|_| DENIED)?;
                let parent = source.parent().ok_or(DENIED)?;
                let input = PinnedObject::pin(&source, true)?;
                let Some(folder) = app
                    .dialog()
                    .file()
                    .set_directory(parent)
                    .set_title("授权创建新 MP4，默认位于素材文件夹的上层")
                    .blocking_pick_folder()
                else {
                    return Ok(Value::Null);
                };
                let output = folder.into_path().map_err(|_| DENIED)?;
                let target = PinnedObject::pin(&output, true)?;
                if output.parent().is_none()
                    || config
                        .roots()
                        .any(|root| source.starts_with(root) || output.starts_with(root))
                {
                    return Err("请选择工作目录以外的具体文件夹。".into());
                }
                input.check()?;
                let access = Access {
                    phone: None,
                    owner,
                    roots: config.roots().map(str::to_owned).collect(),
                    source,
                    source_id: input.identity().clone(),
                    output,
                    output_id: target.identity().clone(),
                    generation: Uuid::new_v4(),
                };
                let state = app.state::<StorageState>();
                let guard = state.lock()?;
                guard.require_session(&workspace_id)?;
                if config != storage::config(app)? {
                    return Err(DENIED.into());
                }
                app.state::<Jobs>().stop();
                platform::write_item(KEY, &serde_json::to_vec(&access).map_err(|_| DENIED)?)
                    .map_err(|_| DENIED)?;
                Ok(access.view())
            }
            _ => Err(DENIED.into()),
        }
    })
    .await
    .map_err(|_| UNKNOWN.to_owned())?
}

fn episode_number(stem: &str) -> Option<u32> {
    let digits = stem
        .rsplit_once('第')
        .and_then(|(_, tail)| tail.split_once('集').map(|(number, _)| number))
        .unwrap_or(stem)
        .trim();
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

fn episodes(folder: &PinnedObject, first: u32, last: u32) -> Result<Vec<PathBuf>, String> {
    if first == 0 || last <= first || last > 9999 || last - first >= 100 {
        return Err("请指定连续的 2 至 100 集。".into());
    }
    let mut files = BTreeMap::new();
    for name in folder.episode_names()? {
        let path = folder.display().join(name);
        let Some(stem) = path.file_stem().and_then(|name| name.to_str()) else {
            continue;
        };
        if stem.starts_with('.') || crate::media_extension(&path, crate::VIDEO_EXTENSIONS).is_err()
        {
            continue;
        }
        let Some(number) = episode_number(stem).filter(|number| (first..=last).contains(number))
        else {
            continue;
        };
        if files.insert(number, path).is_some() {
            return Err(format!("第 {number} 集有多个版本，请先整理素材目录。"));
        }
    }
    (first..=last)
        .map(|number| {
            files
                .remove(&number)
                .ok_or_else(|| format!("缺少第 {number} 集，请检查素材目录和文件名。"))
        })
        .collect()
}

fn canvas(size: Option<(u64, u64)>) -> Result<(u64, u64), String> {
    let (width, height) = size
        .filter(|(width, height)| *width > 0 && *height > 0)
        .ok_or("无法判断视频画幅。")?;
    for (target_width, target_height) in [(1080, 1920), (1920, 1080), (1080, 1440), (1440, 1080)] {
        if (width as f64 / height as f64 - target_width as f64 / target_height as f64).abs() < 0.003
        {
            return Ok((target_width, target_height));
        }
    }
    Err("暂不支持该画幅，请在智能剪辑中选择画布。".into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Join {
    device_id: Option<Uuid>,
    operation_id: Uuid,
    generation: Uuid,
    first: u32,
    last: u32,
    parent: bool,
    same_folder: bool,
}

fn execute<Guard>(
    config: &StorageConfig,
    access: &Access,
    request: &Join,
    live: impl Fn() -> bool + Clone + Send + Sync + 'static,
    stopped: impl Fn() -> bool,
    acquire: impl Fn() -> Result<Guard, &'static str>,
    progress: impl Fn(&str),
) -> Result<Value, String> {
    let check = || if live() { Ok(()) } else { Err(STOPPED) };
    check()?;
    if request.device_id.is_some() && request.device_id != access.phone {
        return Err(DENIED.into());
    }
    if request.generation != access.generation
        || (request.same_folder && access.source_id != access.output_id)
        || (request.parent && access.source.parent() != Some(access.output.as_path()))
    {
        return Err("输出目录与指令不符，请重新选择素材目录和上层输出目录。".into());
    }
    progress("正在核对集数");
    let folder = access.folder()?;
    let paths = episodes(&folder, request.first, request.last)?;
    let title: String = access
        .source
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("视频")
        .chars()
        .take(35)
        .collect();
    let name = format!("{}-第{:02}-{:02}集合辑", title, request.first, request.last);
    let path = access
        .output
        .join(format!("{}-{}.mp4", name, request.operation_id.simple()));
    media::checked_folder(&path, &access.output_id, config).map_err(|_| DENIED)?;
    let root =
        crate::local_media::grant::workspace_identity(std::path::Path::new(&config.active_root))?;
    if !root.same_volume(&access.output_id) {
        return Err("请将输出目录选在与工作目录相同的磁盘。".into());
    }
    if path.try_exists().map_err(|_| DENIED)? {
        return Err("成片已存在，请核对原任务。".into());
    }
    let runtime = Runtime::resolve(config).map_err(|_| "本机渲染组件未就绪。")?;
    if !runtime.rendering() {
        return Err("本机渲染组件未就绪。".into());
    }
    progress("正在导入并校验原片");
    let running = live.clone();
    let batch = Batch::prepare(
        config,
        &access.source_id,
        paths,
        request.operation_id,
        &bundled_tool("ffprobe").map_err(|_| "视频读取组件不可用。")?,
        move || {
            if running() {
                Ok(())
            } else {
                Err(STOPPED.into())
            }
        },
    )
    .map_err(|_| {
        if live() {
            "素材导入失败，请检查文件、时长和磁盘空间。"
        } else {
            STOPPED
        }
    })?;
    let mut sizes = batch.video_sizes().map(canvas);
    let (width, height) = sizes.next().ok_or("没有可拼接的视频。")??;
    for size in sizes {
        if size? != (width, height) {
            return Err("素材画幅不一致，请在智能剪辑中确认取景。".into());
        }
    }
    let mut document = Document::blank(&access.owner, &name).map_err(|_| "无法创建工程。")?;
    document.set_canvas(width, height)?;
    for file in batch.files() {
        if file.kind != "video" {
            return Err("请检查视频格式。".into());
        }
        document
            .append(file)
            .map_err(|_| "无法加入时间线，请检查片段数量和总时长。")?;
    }
    let timeline = document.timeline()?;
    let clip = timeline["clips"]
        .as_array()
        .and_then(|clips| clips.last())
        .ok_or(UNKNOWN)?;
    let frames =
        clip["start"].as_u64().ok_or(UNKNOWN)? + clip["duration"].as_u64().ok_or(UNKNOWN)?;
    check()?;
    progress("正在保存新工程");
    let guard = acquire()?;
    let copies = batch.publish(|| {
        if stopped() {
            Err(STOPPED.into())
        } else {
            Ok(())
        }
    })?;
    if let Err(reason) = document.save(config, &access.owner, || {
        if stopped() {
            Err(STOPPED)
        } else {
            Ok(())
        }
    }) {
        if reason == STOPPED {
            return Err(STOPPED.into());
        }
        if reason == "operation_unconfirmed" {
            copies.commit();
            return Err(UNKNOWN.into());
        }
        return Err("工程保存失败，请检查工作目录。".into());
    }
    copies.commit();
    drop(guard);
    drop(batch);
    check()?;
    progress("工程已保存，正在导出并完整解码");
    let source = document.source(config).map_err(|_| "工程素材已变化。")?;
    let product = runtime
        .run(
            config,
            json!({"action":"request_export","source":source,"args":{}}),
            &live,
        )
        .map_err(|_| {
            if live() {
                "工程已保存，导出失败，请核对素材与本机渲染组件。"
            } else {
                STOPPED
            }
        })?;
    if product.evidence().map_err(|_| UNKNOWN)?.frames != frames {
        return Err("导出帧数与时间线不一致。".into());
    }
    progress("正在核对文件并保存成片");
    document
        .require_current(config, &access.owner)
        .map_err(|_| "工程已变化，已停止导出。")?;
    let evidence = media::publish_to(&product, &path, &access.output_id, config, || {
        let guard = acquire()?;
        document.require_current(config, &access.owner)?;
        Ok(guard)
    })
    .map_err(|reason| match reason {
        STOPPED => STOPPED,
        "operation_unconfirmed" => UNKNOWN,
        _ => "工程已保存，成片写入失败，请检查导出目录和同盘空间。",
    })?;
    Ok(
        json!({"id":document.id(),"revision":document.revision,"path":path,"frames":evidence.frames,"width":width,"height":height,"fullDecode":true,"name":name}),
    )
}

#[tauri::command]
pub(crate) fn cancel_episode_join(window: WebviewWindow, operation_id: Uuid) -> Result<(), String> {
    if window.label() != "main" {
        return Err(DENIED.into());
    }
    if let Some((id, stop)) = window.state::<Jobs>().0.lock().map_err(|_| BUSY)?.as_ref() {
        if *id == operation_id {
            stop.store(true, Ordering::Release);
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn join_episodes(
    window: WebviewWindow,
    workspace_id: String,
    request: Join,
) -> Result<Value, String> {
    let owner = workspace(&window, &workspace_id)?;
    let stop = Arc::new(AtomicBool::new(false));
    let operation = request.operation_id;
    let app = window.app_handle().clone();
    {
        let jobs = app.state::<Jobs>();
        let mut current = jobs.0.lock().map_err(|_| BUSY)?;
        if current.is_some() {
            return Err(BUSY.into());
        }
        *current = Some((operation, stop.clone()));
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _media = storage::media_lease(&app, true)?;
        let config = storage::config(&app)?;
        let access = Access::read()?
            .filter(|item| item.matches(&owner, &config))
            .ok_or(DENIED)?;
        let handle = app.clone();
        let session = workspace_id.clone();
        let cancelled = stop.clone();
        let state = app.state::<StorageState>();
        let authorize = || {
            let login = super::access::saved_login().map_err(|_| "请重新登录再拼接。")?;
            let verified = crate::workspace_account::WorkspaceAccount::from_saved(
                &bundled_tool("node")?,
                &login,
            )
            .map_err(|_| "无法核实登录状态，请检查网络或重新登录。")?;
            if verified.owner != owner {
                return Err(DENIED);
            }
            Ok(login)
        };
        authorize()?;
        let live = move || {
            !stop.load(Ordering::Acquire)
                && handle
                    .state::<StorageState>()
                    .gate
                    .lock()
                    .is_ok_and(|account| account.id == session)
        };
        let reply = execute(
            &config,
            &access,
            &request,
            live,
            || cancelled.load(Ordering::Acquire),
            || {
                let login = authorize()?;
                if request.device_id.is_some() {
                    app.state::<PhoneChecks>().verify(&app, operation)?;
                }
                let guard = state.lock().map_err(|_| BUSY)?;
                guard
                    .require_login(&login.base, &login.token)
                    .map_err(|_| DENIED)?;
                let lease = storage::operation_lease(&app).map_err(|_| BUSY)?;
                if guard.id != workspace_id
                    || cancelled.load(Ordering::Acquire)
                    || !storage::config(&app).is_ok_and(|current| current == config)
                    || !Access::read().is_ok_and(|current| current.as_ref() == Some(&access))
                {
                    return Err(STOPPED);
                }
                Ok((guard, lease))
            },
            |stage| {
                let _ = app.emit_to(
                    tauri::EventTarget::webview_window("main"),
                    "episode-join-progress",
                    json!({"operationId":operation,"stage":stage}),
                );
            },
        )?;
        let state = app.state::<StorageState>();
        let guard = state.lock()?;
        guard.require_session(&workspace_id)?;
        let file = PathBuf::from(reply["path"].as_str().ok_or(UNKNOWN)?);
        app.state::<AppState>()
            .completed
            .lock()
            .map_err(|_| UNKNOWN)?
            .insert(file);
        Ok(reply)
    })
    .await;
    window.state::<Jobs>().0.lock().map_err(|_| UNKNOWN)?.take();
    result.map_err(|_| UNKNOWN.to_string())?
}

#[cfg(test)]
mod tests;
