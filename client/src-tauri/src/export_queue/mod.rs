//! 本机任务中心。只接收经桌面文件夹选择器批准的多轨批次，工作线程不持有编辑器任务槽。
mod ledger;
mod prepare;
mod runner;
#[cfg(test)]
mod tests;
#[cfg(test)]
use crate::RuntimePaths;
use crate::{
    delivery_profile, local_media::grant::PinnedObject, lock_error, media_sha256, project,
    runtime_paths, storage, AppState,
};
use ledger::{Action, Entry, Ledger, Paths, Running, Scope, Snapshot, Status};
use serde::Deserialize;
#[cfg(test)]
use serde_json::json;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    request_id: Uuid,
    project_id: String,
    revision: String,
    project_name: String,
    items: Vec<prepare::Input>,
}
#[derive(Default)]
struct Core {
    book: Mutex<Option<Ledger>>,
    idle: Condvar,
    closing: AtomicBool,
    choosing: AtomicBool,
}
#[derive(Default, Clone)]
pub(crate) struct Queue(Arc<Core>);
struct Choosing<'a>(&'a AtomicBool);
impl Drop for Choosing<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
const STALE: &str = "工作区已变化，请重新选择导出任务。";
const OUTPUT_ERROR: &str = "输出文件已移动或更改，请核对保存位置。";

fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("请在主窗口管理导出。".into());
    }
    Ok(())
}
fn scope(
    app: &AppHandle,
    current: &crate::workspace_account::WorkspaceAccount,
    config: &storage::StorageConfig,
) -> Result<Scope, String> {
    let root = storage::config_directory(app)?;
    storage::plain_path(&root)?;
    let key = Sha256::digest(format!("{}:{}", current.owner, config.active_root));
    Ok(Scope {
        session: current.id.clone(),
        file: root.join(format!("export-history-{key:x}.json")),
    })
}
fn context(app: &AppHandle, workspace_id: &str) -> Result<Scope, String> {
    let state = app.state::<storage::StorageState>();
    let current = state.gate.lock().map_err(lock_error)?;
    current.require_session(workspace_id)?;
    scope(app, &current, &storage::config(app)?)
}

impl Queue {
    fn with_book<T>(
        &self,
        scope: &Scope,
        apply: impl FnOnce(&mut Ledger) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut slot = self.0.book.lock().map_err(lock_error)?;
        if self.0.closing.load(Ordering::Acquire) {
            return Err("应用正在退出。".into());
        }
        if slot.as_ref().is_none_or(|q| &q.scope != scope) {
            if slot.as_ref().is_some_and(Ledger::busy) {
                return Err(STALE.into());
            }
            *slot = Some(Ledger::open(scope.clone())?);
        }
        apply(slot.as_mut().ok_or(STALE)?)
    }
    pub fn busy(&self) -> bool {
        self.0
            .book
            .lock()
            .map_or(true, |slot| slot.as_ref().is_some_and(Ledger::busy))
    }
    fn schedule(&self) {
        loop {
            let job = {
                let Ok(mut slot) = self.0.book.lock() else {
                    return;
                };
                if self.0.closing.load(Ordering::Acquire) {
                    return;
                }
                let Some(job) = slot.as_mut().and_then(Ledger::claim) else {
                    return;
                };
                job
            };
            let queue = self.clone();
            let id = job.id;
            if thread::Builder::new()
                .name(format!("export-{}", job.slot))
                .spawn(move || {
                    let result = queue.execute(&job);
                    drop(job);
                    queue.complete(id, result);
                    queue.schedule();
                })
                .is_err()
            {
                self.complete(id, Err("无法启动导出进程。".into()));
            }
        }
    }
    fn execute(&self, task: &Running) -> Result<Value, String> {
        let paths = &task.work.paths;
        paths.folder.check().map_err(|_| OUTPUT_ERROR)?;
        storage::plain_path(&paths.tasks)?;
        storage::plain_path(&paths.cache)?;
        let job = &task.work.job;
        let out = Path::new(job["output"]["path"].as_str().ok_or(OUTPUT_ERROR)?);
        if !matches!(fs::symlink_metadata(out),Err(err) if err.kind()==std::io::ErrorKind::NotFound)
        {
            return Err("目标文件已存在或不可访问，请重新选择导出位置。".into());
        }
        let dir = paths.tasks.join(format!("queue-{}", task.id));
        let result = runner::render(
            &paths.runtime,
            job,
            &dir,
            &paths.cache,
            task.slot,
            &task.stop,
            |event| {
                if let Ok(mut slot) = self.0.book.lock() {
                    if let Some(item) = slot.as_mut().and_then(|book| book.find(task.id).ok()) {
                        item.progress(&event);
                    }
                }
            },
        )?;
        paths.folder.check().map_err(|_| OUTPUT_ERROR)?;
        Ok(result)
    }
    fn complete(&self, id: Uuid, result: Result<Value, String>) {
        if let Ok(mut slot) = self.0.book.lock() {
            if let Some(book) = slot.as_mut() {
                book.finish(id, result);
            }
        }
        self.0.idle.notify_all();
    }
    pub fn shutdown(&self) {
        self.0.closing.store(true, Ordering::Release);
        if let Ok(mut guard) = self.0.book.lock() {
            if let Some(book) = guard.as_mut() {
                book.shutdown();
            }
            // 队列中的任务不会自动重放。允许正在写入的渲染器撤回本次临时文件。
            let _waited = self
                .0
                .idle
                .wait_timeout_while(guard, Duration::from_secs(9), |book| {
                    book.as_ref().is_some_and(Ledger::executing)
                });
        }
    }
}

#[tauri::command]
pub(crate) async fn list_export_queue(
    window: WebviewWindow,
    app: AppHandle,
    workspace_id: String,
) -> Result<Snapshot, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let key = context(&app, &workspace_id)?;
        app.state::<Queue>().with_book(&key, |q| Ok(q.snapshot()))
    })
    .await
    .map_err(|_| "无法读取本机任务。".to_owned())?
}
#[tauri::command]
pub(crate) async fn enqueue_exports(
    window: WebviewWindow,
    app: AppHandle,
    workspace_id: String,
    request: Request,
) -> Result<Option<Snapshot>, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || enqueue(&app, &workspace_id, request))
        .await
        .map_err(|_| "导出提交结果未知，请刷新队列。".to_owned())?
}
fn enqueue(
    app: &AppHandle,
    workspace_id: &str,
    request: Request,
) -> Result<Option<Snapshot>, String> {
    let queue = app.state::<Queue>();
    if queue.0.choosing.swap(true, Ordering::AcqRel) {
        return Err("已有一批任务正在准备。".into());
    }
    let _chooser = Choosing(&queue.0.choosing);
    let state = app.state::<storage::StorageState>();
    let media = Arc::new(storage::media_lease(app, true)?);
    let (key, cfg, media_ids, approved) = {
        let current = state.gate.lock().map_err(lock_error)?;
        current.require_session(workspace_id)?;
        let cfg = storage::config(app)?;
        let key = scope(app, &current, &cfg)?;
        if let Some(snapshot) = queue.with_book(&key, |q| {
            if q.entries
                .iter()
                .any(|e| e.row.batch_id == request.request_id)
            {
                return Ok(Some(q.snapshot()));
            }
            if !(1..=24).contains(&request.items.len()) {
                return Err("每批请选择 1 至 24 个导出任务。".into());
            }
            q.ensure_capacity(request.items.len())?;
            Ok(None)
        })? {
            return Ok(Some(snapshot));
        }
        project::require_revision(
            app,
            &current.owner,
            Some(&request.project_id),
            Some(&request.revision),
        )?;
        let media_ids = state.media_ids.lock().map_err(lock_error)?.clone();
        let approved = app
            .state::<AppState>()
            .inputs
            .lock()
            .map_err(lock_error)?
            .clone();
        (key, cfg, media_ids, approved)
    };
    let name = request.project_name.trim();
    if name.is_empty() || name.chars().count() > 180 || name.chars().any(char::is_control) {
        return Err("请检查工程名称。".into());
    }
    let Some(selected) = app
        .dialog()
        .file()
        .set_title("选择后台导出文件夹")
        .blocking_pick_folder()
    else {
        return Ok(None);
    };
    let folder = selected
        .into_path()
        .map_err(|_| OUTPUT_ERROR)?
        .canonicalize()
        .map_err(|_| OUTPUT_ERROR)?;
    let pinned = PinnedObject::pin(&folder, true)?;
    let prepared = prepare::prepare(request.items, &cfg, &media_ids, &approved)?;
    let tasks = storage::directory(&cfg, "tasks")?;
    let cache = storage::directory(&cfg, "cache")?.join("media-prepared");
    fs::create_dir_all(&cache).map_err(|_| "无法准备媒体缓存。")?;
    storage::plain_path(&cache)?;
    let paths = Arc::new(Paths {
        runtime: runtime_paths(app)?,
        folder: pinned,
        cache,
        tasks,
    });
    let mut entries = Vec::new();
    for input in prepared {
        let path = prepare::destination(&folder, name, &input.label, Uuid::new_v4())?
            .with_extension(&input.extension);
        if !matches!(fs::symlink_metadata(&path),Err(e) if e.kind()==std::io::ErrorKind::NotFound) {
            return Err(OUTPUT_ERROR.into());
        }
        entries.push(Entry::new(
            request.request_id,
            name,
            &input.label,
            path,
            paths.clone(),
            input.job,
            media.clone(),
        ));
    }
    let current = state.gate.lock().map_err(lock_error)?;
    current.require_session(workspace_id)?;
    if storage::config(app)? != cfg {
        return Err(STALE.into());
    }
    let operation = storage::operation_lease(app)?;
    project::check_revision_with_operation_lease(
        app,
        &current.owner,
        Some(&request.project_id),
        Some(&request.revision),
    )?;
    paths.folder.check()?;
    queue.with_book(&key, |q| q.add(entries))?;
    drop(operation);
    drop(current);
    queue.schedule();
    queue.with_book(&key, |q| Ok(Some(q.snapshot())))
}
#[tauri::command]
pub(crate) async fn control_export_queue(
    window: WebviewWindow,
    app: AppHandle,
    workspace_id: String,
    action: Action,
    id: Option<Uuid>,
) -> Result<Snapshot, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let queue = app.state::<Queue>();
        let state = app.state::<storage::StorageState>();
        let current = state.gate.lock().map_err(lock_error)?;
        current.require_session(&workspace_id)?;
        let key = scope(&app, &current, &storage::config(&app)?)?;
        if action == Action::Reveal {
            let (path, bytes, hash) = queue.with_book(&key, |q| {
                let item = q.find(id.ok_or(STALE)?)?;
                if item.row.status != Status::Completed {
                    return Err(OUTPUT_ERROR.into());
                }
                Ok((item.path.clone(), item.row.bytes, item.hash.clone()))
            })?;
            drop(current);
            if bytes.is_none()
                || delivery_profile::published_bytes(&path) != bytes
                || media_sha256(&path)? != hash.ok_or(OUTPUT_ERROR)?
            {
                return Err(OUTPUT_ERROR.into());
            }
            if context(&app, &workspace_id)? != key {
                return Err(STALE.into());
            }
            crate::reveal_output(path)?;
        } else {
            let lease = if action == Action::Retry {
                Some(Arc::new(storage::media_lease(&app, true)?))
            } else {
                None
            };
            queue.with_book(&key, |q| q.control(action, id, lease))?;
            drop(current);
            queue.schedule();
        }
        queue.with_book(&key, |q| Ok(q.snapshot()))
    })
    .await
    .map_err(|_| "无法更改导出任务，请刷新队列。".to_owned())?
}

// 前台只登记成功且已核验的成片，不把当前工程或 MCP 权限写进队列快照。
pub(crate) fn foreground(
    app: &AppHandle,
    owner: &crate::workspace_account::WorkspaceAccount,
    cfg: &storage::StorageConfig,
) -> Option<impl FnOnce(&Value, &str, Option<crate::export_quality::QualityReport>) + Send + 'static>
{
    let key = scope(app, owner, cfg).ok()?;
    let queue = app.state::<Queue>().inner().clone();
    let started = ledger::now();
    Some(move |event: &Value, file: &str, quality| {
        let path = PathBuf::from(file);
        let Some(bytes) = event["bytes"].as_u64() else {
            return;
        };
        let Some(hash) = event["verifiedSha256"]
            .as_str()
            .or_else(|| event["sha256"].as_str())
        else {
            return;
        };
        let _ = queue.with_book(&key, |q| {
            let mut entry = Entry::saved("本机导出", path, bytes, Some(hash.into()), started);
            entry.row.quality = quality;
            q.add(vec![entry])
        });
    })
}
