//! 本机媒体的选择、确认与有界读取授权。
pub(crate) mod grant;
pub(crate) mod import;
mod scan;

use crate::{clean_path, project, storage};
use grant::{Caller, Context, Grants, Kind, Lifetime, ObjectId, PinnedObject, Scope};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use uuid::Uuid;

const INVALID: &str = "本地素材授权已失效，请重新选择并确认。";

#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct McpScope {
    pub session_id: Uuid,
    pub snapshot_id: Uuid,
}
fn external_source(
    app: &tauri::AppHandle,
    context: &Context,
    scope: Option<&McpScope>,
    batch: bool,
) -> Result<Option<grant::SourceLease>, String> {
    let Some(scope) = scope else {
        return Ok(None);
    };
    #[cfg(target_os = "macos")]
    {
        crate::mcp::commands::media_source(app, context, scope, batch).map(Some)
    }
    #[cfg(target_os = "windows")]
    {
        let _ = (app, batch);
        let session = scope.session_id;
        let snapshot = scope.snapshot_id;
        let current = context.clone();
        let validate = move || {
            crate::mcp_windows::check_scope(
                session,
                snapshot,
                &current.workspace,
                current.project.as_deref(),
                current.revision.as_deref(),
            )
        };
        validate()?;
        Ok(Some(grant::SourceLease::new(
            Caller::Mcp(session),
            "本机 MCP 连接".into(),
            None,
            validate,
        )))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, context, scope.session_id, scope.snapshot_id, batch);
        Err(INVALID.into())
    }
}
#[cfg(target_os = "macos")]
pub(crate) fn disconnect(app: &tauri::AppHandle, id: Uuid) {
    let state = app.state::<LocalMediaState>();
    if let Ok(mut inner) = state.inner.lock() {
        inner.grants.revoke_caller(&Caller::Mcp(id));
        inner.reap();
    };
}

struct BoundContext {
    id: Uuid,
    context: Context,
}

struct Inner {
    document: Uuid,
    bound: Option<BoundContext>,
    grants: Grants,
    prepared: Option<import::Prepared>,
    epoch: Arc<AtomicU64>,
}

impl Default for Inner {
    fn default() -> Self {
        Self {
            document: Uuid::new_v4(),
            bound: None,
            grants: Grants::default(),
            prepared: None,
            epoch: Arc::new(AtomicU64::new(0)),
        }
    }
}

impl Inner {
    fn reap(&mut self) {
        self.grants.reap();
        if self
            .prepared
            .as_ref()
            .is_some_and(|batch| batch.check().is_err())
        {
            if let Some(batch) = self.prepared.take() {
                self.grants
                    .finish_operation(batch.access.grant_id, batch.access.operation);
            }
        }
    }
    fn bind(&mut self, context: Context) -> Result<Uuid, String> {
        if let Some(bound) = &self.bound {
            if bound.context == context {
                return Ok(bound.id);
            }
            if bound.context.workspace == context.workspace
                && bound.context.document == context.document
                && context.generation < bound.context.generation
            {
                return Err(INVALID.into());
            }
        }
        self.prepared = None;
        self.grants.invalidate();
        self.epoch.fetch_add(1, Ordering::AcqRel);
        let id = Uuid::new_v4();
        self.bound = Some(BoundContext { id, context });
        Ok(id)
    }

    fn clear(&mut self, id: Uuid) {
        if self.bound.as_ref().is_some_and(|bound| bound.id == id) {
            self.bound = None;
            self.prepared = None;
            self.grants.invalidate();
            self.epoch.fetch_add(1, Ordering::AcqRel);
        }
    }

    fn document_started(&mut self) {
        self.document = Uuid::new_v4();
        self.bound = None;
        self.prepared = None;
        self.grants.invalidate();
        self.epoch.fetch_add(1, Ordering::AcqRel);
    }

    fn invalidate(&mut self) {
        self.bound = None;
        self.prepared = None;
        self.grants.invalidate();
        self.epoch.fetch_add(1, Ordering::AcqRel);
    }
}

pub(crate) struct LocalMediaState {
    inner: Mutex<Inner>,
}

impl Default for LocalMediaState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(Inner::default()),
        }
    }
}

pub(crate) fn maintain(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(1));
        let state = app.state::<LocalMediaState>();
        if let Ok(mut inner) = state.inner.try_lock() {
            inner.reap();
        };
    });
}

pub(crate) fn invalidate(app: &tauri::AppHandle) {
    if let Ok(mut inner) = app.state::<LocalMediaState>().inner.lock() {
        inner.invalidate();
    }
}

pub(crate) fn document_started(app: &tauri::AppHandle) {
    if let Ok(mut inner) = app.state::<LocalMediaState>().inner.lock() {
        inner.document_started();
    }
}

fn require_main(window: &WebviewWindow, app: &tauri::AppHandle) -> Result<(), String> {
    if window.label() != "main" {
        return Err(INVALID.into());
    }
    let actual = window.url().map_err(|_| INVALID)?;
    let expected = if tauri::is_dev() {
        app.config()
            .build
            .dev_url
            .as_ref()
            .cloned()
            .ok_or(INVALID)?
    } else {
        let main = app
            .config()
            .app
            .windows
            .iter()
            .find(|config| config.label == "main")
            .ok_or(INVALID)?;
        let value = if cfg!(windows) {
            if main.use_https_scheme {
                "https://tauri.localhost"
            } else {
                "http://tauri.localhost"
            }
        } else {
            "tauri://localhost"
        };
        tauri::Url::parse(value).map_err(|_| INVALID)?
    };
    if !trusted_application_url(&actual, &expected) {
        return Err(INVALID.into());
    }
    Ok(())
}

fn trusted_application_url(actual: &tauri::Url, expected: &tauri::Url) -> bool {
    let actual_path = if actual.path().is_empty() {
        "/"
    } else {
        actual.path()
    };
    let expected_path = if expected.path().is_empty() {
        "/"
    } else {
        expected.path()
    };
    actual.scheme() == expected.scheme()
        && actual.host_str() == expected.host_str()
        && actual.port_or_known_default() == expected.port_or_known_default()
        && actual_path == expected_path
        && actual.username().is_empty()
        && actual.password().is_none()
        && actual.query().is_none()
        && actual.fragment().is_none()
}

fn build_context(
    app: &tauri::AppHandle,
    document: Uuid,
    workspace_id: &str,
    draft_id: Uuid,
    generation: u64,
    project_id: Option<&str>,
    revision: Option<&str>,
) -> Result<Context, String> {
    if project_id.is_some() != revision.is_some() {
        return Err("工程修订信息不完整，请重新打开工程。".into());
    }
    let workspace_state = app.state::<storage::StorageState>();
    let workspace = workspace_state.lock()?;
    workspace.require_session(workspace_id)?;
    let owner = workspace.owner.clone();
    let config = storage::config(app)?;
    let root = grant::workspace_identity(Path::new(&config.active_root))?;
    project::require_revision(app, &owner, project_id, revision)?;
    Ok(Context {
        workspace: workspace_id.to_owned(),
        document,
        draft: draft_id,
        generation,
        project: project_id.map(str::to_owned),
        revision: revision.map(str::to_owned),
        root,
    })
}

fn validate_bound_context(
    app: &tauri::AppHandle,
    context_id: Uuid,
    document: &Context,
) -> Result<(), String> {
    let workspace_state = app.state::<storage::StorageState>();
    let workspace = workspace_state.lock()?;
    workspace.require_session(&document.workspace)?;
    let owner = workspace.owner.clone();
    let config = storage::config(app)?;
    let root = grant::workspace_identity(Path::new(&config.active_root))?;
    if root != document.root {
        return Err(INVALID.into());
    }
    project::require_revision(
        app,
        &owner,
        document.project.as_deref(),
        document.revision.as_deref(),
    )?;
    let state = app.state::<LocalMediaState>();
    let inner = state.inner.lock().map_err(crate::lock_error)?;
    if inner.document != document.document
        || !inner
            .bound
            .as_ref()
            .is_some_and(|bound| bound.id == context_id && &bound.context == document)
    {
        return Err(INVALID.into());
    }
    Ok(())
}

fn checked_context(
    window: &WebviewWindow,
    app: &tauri::AppHandle,
    context_id: Uuid,
) -> Result<Context, String> {
    require_main(window, app)?;
    let state = app.state::<LocalMediaState>();
    let document = {
        let inner = state.inner.lock().map_err(crate::lock_error)?;
        let bound = inner.bound.as_ref().ok_or(INVALID)?;
        if bound.id != context_id || bound.context.document != inner.document {
            return Err(INVALID.into());
        }
        bound.context.clone()
    };
    validate_bound_context(app, context_id, &document)?;
    Ok(document)
}

fn local_source_lease(
    epoch: Arc<AtomicU64>,
    expected_epoch: u64,
    workspace_root: PathBuf,
    expected_root: ObjectId,
) -> grant::SourceLease {
    grant::SourceLease::new(Caller::Local, "本机操作".into(), None, move || {
        if epoch.load(Ordering::Acquire) != expected_epoch
            || grant::workspace_identity(&workspace_root)? != expected_root
        {
            return Err(INVALID.into());
        }
        Ok(())
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LocalMediaSelection {
    selection_id: Uuid,
    locations: Vec<String>,
    kinds: Vec<Kind>,
    recursive: bool,
    max_files: u32,
    max_bytes: u64,
}

fn selection_result(selection_id: Uuid, paths: Vec<PathBuf>, scope: Scope) -> LocalMediaSelection {
    LocalMediaSelection {
        selection_id,
        locations: paths.iter().map(|path| clean_path(path)).collect(),
        kinds: scope.kinds,
        recursive: scope.recursive,
        max_files: scope.max_files,
        max_bytes: scope.max_bytes,
    }
}

#[tauri::command]
pub(crate) async fn bind_local_media_context(
    window: WebviewWindow,
    app: tauri::AppHandle,
    workspace_id: String,
    draft_id: Uuid,
    generation: u64,
    project_id: Option<String>,
    revision: Option<String>,
) -> Result<Uuid, String> {
    require_main(&window, &app)?;
    let document = app
        .state::<LocalMediaState>()
        .inner
        .lock()
        .map_err(crate::lock_error)?
        .document;
    let context_app = app.clone();
    let context = tauri::async_runtime::spawn_blocking(move || {
        build_context(
            &context_app,
            document,
            &workspace_id,
            draft_id,
            generation,
            project_id.as_deref(),
            revision.as_deref(),
        )
    })
    .await
    .map_err(|_| INVALID.to_string())??;
    let state = app.state::<LocalMediaState>();
    let mut inner = state.inner.lock().map_err(crate::lock_error)?;
    if inner.document != document {
        return Err(INVALID.into());
    }
    inner.bind(context)
}

#[tauri::command]
pub(crate) async fn clear_local_media_context(
    window: WebviewWindow,
    app: tauri::AppHandle,
    context_id: Uuid,
) -> Result<(), String> {
    require_main(&window, &app)?;
    let state = app.state::<LocalMediaState>();
    let mut inner = state.inner.lock().map_err(crate::lock_error)?;
    inner.clear(context_id);
    Ok(())
}

#[tauri::command]
pub(crate) async fn select_local_media(
    window: WebviewWindow,
    app: tauri::AppHandle,
    context_id: Uuid,
    directory: bool,
    scope: Scope,
    mcp_scope: Option<McpScope>,
) -> Result<Option<LocalMediaSelection>, String> {
    let initial = checked_context(&window, &app, context_id)?;
    let connection = external_source(&app, &initial, mcp_scope.as_ref(), false)?;
    scope.validate()?;
    if !directory && scope.recursive {
        return Err("仅选择文件夹时可以包含子文件夹。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let paths = if directory {
            let Some(path) = app
                .dialog()
                .file()
                .set_parent(&window)
                .set_title("选择本地素材文件夹")
                .blocking_pick_folder()
            else {
                return Ok(None);
            };
            vec![path.into_path().map_err(|_| "所选目录不可用。")?]
        } else {
            let mut extensions = Vec::new();
            if scope.kinds.contains(&Kind::Video) {
                extensions.extend(["mp4", "mov", "mkv", "webm", "m4v"]);
            }
            if scope.kinds.contains(&Kind::Image) {
                extensions.extend(["png", "jpg", "jpeg", "webp"]);
            }
            if scope.kinds.contains(&Kind::Audio) {
                extensions.extend(["mp3", "wav", "m4a", "flac", "ogg", "aac"]);
            }
            let Some(paths) = app
                .dialog()
                .file()
                .set_parent(&window)
                .set_title("选择本地媒体文件")
                .add_filter("授权类型内的媒体", extensions.as_slice())
                .blocking_pick_files()
            else {
                return Ok(None);
            };
            paths
                .into_iter()
                .map(|path| path.into_path().map_err(|_| "所选文件不可用。".to_string()))
                .collect::<Result<Vec<_>, _>>()?
        };
        if paths.is_empty() || paths.len() > scope.max_files as usize {
            return Err("所选文件数量超过本次授权上限，请重新选择。".into());
        }
        if checked_context(&window, &app, context_id)? != initial {
            return Err(INVALID.into());
        }
        let picker_source = external_source(&app, &initial, mcp_scope.as_ref(), true)?;
        let mut pinned = Vec::with_capacity(paths.len());
        let mut identities = Vec::with_capacity(paths.len());
        for path in &paths {
            if let Some(source) = &picker_source {
                source.check(std::time::Instant::now())?;
            }
            let object = PinnedObject::pin(path, directory)?;
            if identities
                .iter()
                .any(|identity| identity == object.identity())
            {
                return Err("所选范围包含重复对象，请重新选择。".into());
            }
            identities.push(object.identity().clone());
            pinned.push(object);
        }
        let context = checked_context(&window, &app, context_id)?;
        if initial != context {
            return Err(INVALID.into());
        }
        external_source(&app, &context, mcp_scope.as_ref(), true)?;
        let config = storage::config(&app)?;
        let workspace_root = PathBuf::from(&config.active_root);
        let root = grant::workspace_identity(&workspace_root)?;
        if root != context.root {
            return Err(INVALID.into());
        }
        let state = app.state::<LocalMediaState>();
        let mut inner = state.inner.lock().map_err(crate::lock_error)?;
        if inner.document != context.document
            || !inner
                .bound
                .as_ref()
                .is_some_and(|bound| bound.id == context_id && bound.context == context)
        {
            return Err(INVALID.into());
        }
        let state_epoch = inner.epoch.clone();
        let expected_epoch = state_epoch.load(Ordering::Acquire);
        let local = local_source_lease(
            state_epoch,
            expected_epoch,
            workspace_root,
            context.root.clone(),
        );
        let source = match connection {
            Some(connection) => grant::SourceLease::new(
                connection.caller.clone(),
                connection.label.clone(),
                connection.until,
                move || {
                    let now = std::time::Instant::now();
                    connection.check(now)?;
                    local.check(now)
                },
            ),
            None => local,
        };
        let caller = source.caller.clone();
        let selection_id =
            inner
                .grants
                .selected(context.clone(), source, pinned, directory, scope.clone())?;
        let (locations, scope) = inner
            .grants
            .selection_summary(selection_id, &context, &caller)?;
        Ok(Some(selection_result(selection_id, locations, scope)))
    })
    .await
    .map_err(|_| "本地选择器未能返回结果。".to_string())?
}

#[tauri::command]
pub(crate) fn cancel_local_media_selection(
    window: WebviewWindow,
    app: tauri::AppHandle,
    context_id: Uuid,
    selection_id: Uuid,
) -> Result<(), String> {
    require_main(&window, &app)?;
    let state = app.state::<LocalMediaState>();
    let mut inner = state.inner.lock().map_err(crate::lock_error)?;
    if inner
        .bound
        .as_ref()
        .is_some_and(|bound| bound.id == context_id)
    {
        inner.grants.cancel_selection(selection_id);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn approve_local_media(
    window: WebviewWindow,
    app: tauri::AppHandle,
    context_id: Uuid,
    selection_id: Uuid,
    operation_id: Uuid,
    lifetime: String,
    mcp_scope: Option<McpScope>,
) -> Result<Option<Uuid>, String> {
    let context = checked_context(&window, &app, context_id)?;
    let source = external_source(&app, &context, mcp_scope.as_ref(), true)?;
    let caller = source
        .as_ref()
        .map_or(Caller::Local, |lease| lease.caller.clone());
    let lifetime = match lifetime.as_str() {
        "once" => Lifetime::Once,
        "session" => Lifetime::Session,
        "permanent" => Lifetime::Permanent,
        _ => return Err("请选择有效的授权期限。".into()),
    };
    let state = app.state::<LocalMediaState>();
    let (locations, scope) = {
        let mut inner = state.inner.lock().map_err(crate::lock_error)?;
        inner
            .grants
            .selection_summary(selection_id, &context, &caller)?
    };
    let mut description = format!(
        "发起方为{}。\n位置\n{}\n\n媒体类型：{}\n子文件夹：{}\n文件上限：{}\n源文件总量上限：{} 字节\n期限：{}\n\n只读原文件，副本仅加入当前工程素材库。目录许可包含之后新增的匹配文件。",
        source.as_ref().map_or("本机操作",|lease|lease.label.as_str()),
        locations
            .iter()
            .map(|path| clean_path(path))
            .collect::<Vec<_>>()
            .join("\n"),
        scope
            .kinds
            .iter()
            .map(|kind| match kind {
                Kind::Video => "视频",
                Kind::Image => "图片",
                Kind::Audio => "音频",
            })
            .collect::<Vec<_>>()
            .join("、"),
        if scope.recursive { "包含" } else { "不包含" },
        scope.max_files,
        scope.max_bytes,
        match lifetime {
            Lifetime::Once => "仅限这一次操作",
            Lifetime::Session => "本次会话内，最长 30 分钟",
            Lifetime::Permanent => "永久有效，直到手动撤销或工程/账号权限发生变化",
        },
    );
    description.push_str("\n\n确认授权？");
    let confirmed = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        let window = window.clone();
        move || {
            app.dialog()
                .message(description)
                .title("确认本地素材读取范围")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::YesNoCancelCustom(
                    "确认授权".into(),
                    "拒绝".into(),
                    "取消".into(),
                ))
                .parent(&window)
                .blocking_show()
        }
    })
    .await
    .map_err(|_| "本地素材授权确认未完成。".to_string())?;
    if !confirmed {
        let mut inner = state.inner.lock().map_err(crate::lock_error)?;
        inner.grants.cancel_selection(selection_id);
        return Ok(None);
    }
    let context = checked_context(&window, &app, context_id)?;
    let source = external_source(&app, &context, mcp_scope.as_ref(), true)?;
    let caller = source
        .as_ref()
        .map_or(Caller::Local, |lease| lease.caller.clone());
    let mut inner = state.inner.lock().map_err(crate::lock_error)?;
    inner
        .grants
        .approve(
            selection_id,
            &context,
            &caller,
            lifetime,
            operation_id,
            source.and_then(|value| value.until),
        )
        .map(Some)
}

#[tauri::command]
pub(crate) async fn local_media_grant_status(
    window: WebviewWindow,
    app: tauri::AppHandle,
    context_id: Uuid,
    grant_id: Uuid,
    mcp_scope: Option<McpScope>,
) -> Result<grant::GrantStatus, String> {
    let context = checked_context(&window, &app, context_id)?;
    let source = external_source(&app, &context, mcp_scope.as_ref(), true)?;
    let caller = source
        .as_ref()
        .map_or(Caller::Local, |lease| lease.caller.clone());
    app.state::<LocalMediaState>()
        .inner
        .lock()
        .map_err(crate::lock_error)?
        .grants
        .status(grant_id, &context, &caller)
}

#[tauri::command]
pub(crate) async fn stop_local_media_batch(
    window: WebviewWindow,
    app: tauri::AppHandle,
    context_id: Uuid,
    grant_id: Uuid,
) -> Result<(), String> {
    require_main(&window, &app)?;
    let state = app.state::<LocalMediaState>();
    let mut inner = state.inner.lock().map_err(crate::lock_error)?;
    if !inner
        .bound
        .as_ref()
        .is_some_and(|bound| bound.id == context_id)
    {
        return Err(INVALID.into());
    }
    inner.grants.stop(grant_id);
    if inner
        .prepared
        .as_ref()
        .is_some_and(|batch| batch.access.grant_id == grant_id)
    {
        inner.prepared = None;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn revoke_local_media_grant(
    window: WebviewWindow,
    app: tauri::AppHandle,
    context_id: Uuid,
    grant_id: Uuid,
) -> Result<(), String> {
    require_main(&window, &app)?;
    let state = app.state::<LocalMediaState>();
    let mut inner = state.inner.lock().map_err(crate::lock_error)?;
    if !inner
        .bound
        .as_ref()
        .is_some_and(|bound| bound.id == context_id)
    {
        return Err(INVALID.into());
    }
    inner.grants.revoke(grant_id);
    if inner
        .prepared
        .as_ref()
        .is_some_and(|batch| batch.access.grant_id == grant_id)
    {
        inner.prepared = None;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        sync::{atomic::AtomicU64, Arc},
    };

    #[test]
    fn trusted_application_url_rejects_origin_path_and_query_changes() {
        let expected = tauri::Url::parse("http://127.0.0.1:1420/").unwrap();

        assert!(trusted_application_url(
            &tauri::Url::parse("http://127.0.0.1:1420/").unwrap(),
            &expected
        ));
        assert!(!trusted_application_url(
            &tauri::Url::parse("http://127.0.0.1:1421/").unwrap(),
            &expected
        ));
        assert!(!trusted_application_url(
            &tauri::Url::parse("http://127.0.0.1:1420/other").unwrap(),
            &expected
        ));
        assert!(!trusted_application_url(
            &tauri::Url::parse("http://127.0.0.1:1420/?window=workspace").unwrap(),
            &expected
        ));
        let production = tauri::Url::parse("tauri://localhost").unwrap();
        assert!(trusted_application_url(
            &tauri::Url::parse("tauri://localhost/").unwrap(),
            &production
        ));
        assert!(!trusted_application_url(
            &tauri::Url::parse("tauri://localhost/index.html").unwrap(),
            &production
        ));
    }

    #[test]
    fn a_late_binding_cannot_replace_a_newer_editor_generation() {
        let root = std::env::temp_dir().join(format!("local-media-generation-{}", Uuid::new_v4()));
        #[cfg(target_os = "macos")]
        let root = PathBuf::from("/private/tmp").join(root.file_name().unwrap());
        fs::create_dir_all(&root).unwrap();
        let root_identity = grant::workspace_identity(&root).unwrap();
        let mut inner = Inner::default();
        let newer = Context {
            workspace: "offline-workspace".into(),
            document: inner.document,
            draft: Uuid::new_v4(),
            generation: 8,
            project: None,
            revision: None,
            root: root_identity.clone(),
        };
        let newer_id = inner.bind(newer).unwrap();
        let older = Context {
            workspace: "offline-workspace".into(),
            document: inner.document,
            draft: Uuid::new_v4(),
            generation: 7,
            project: None,
            revision: None,
            root: root_identity,
        };

        assert!(inner.bind(older).is_err());
        assert_eq!(inner.bound.as_ref().map(|bound| bound.id), Some(newer_id));

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn starting_a_new_main_document_invalidates_pending_selection() {
        let root = std::env::temp_dir().join(format!("local-media-document-{}", Uuid::new_v4()));
        #[cfg(target_os = "macos")]
        let root = PathBuf::from("/private/tmp").join(root.file_name().unwrap());
        fs::create_dir_all(&root).unwrap();
        let file = root.join("source.mp4");
        fs::write(&file, b"source").unwrap();
        let mut inner = Inner::default();
        let context = Context {
            workspace: "offline-workspace".into(),
            document: inner.document,
            draft: Uuid::new_v4(),
            generation: 1,
            project: None,
            revision: None,
            root: grant::workspace_identity(&root).unwrap(),
        };
        inner.bind(context.clone()).unwrap();
        let selection = inner
            .grants
            .choose(
                context.clone(),
                Caller::Local,
                file,
                false,
                Scope {
                    kinds: vec![Kind::Video],
                    recursive: false,
                    max_files: 1,
                    max_bytes: 1024,
                },
            )
            .unwrap();
        let previous_document = inner.document;
        inner.document_started();

        assert_ne!(inner.document, previous_document);
        assert!(inner.bound.is_none());
        assert!(inner
            .grants
            .approve(
                selection,
                &context,
                &Caller::Local,
                Lifetime::Once,
                Uuid::new_v4(),
                None
            )
            .is_err());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn source_lease_stops_when_the_workspace_root_is_replaced_mid_batch() {
        let root = std::env::temp_dir().join(format!("local-media-live-root-{}", Uuid::new_v4()));
        #[cfg(target_os = "macos")]
        let root = PathBuf::from("/private/tmp").join(root.file_name().unwrap());
        fs::create_dir_all(&root).unwrap();
        let expected = grant::workspace_identity(&root).unwrap();
        let epoch = Arc::new(AtomicU64::new(4));
        let source = local_source_lease(epoch, 4, root.clone(), expected);
        source.check(std::time::Instant::now()).unwrap();

        let previous = root.with_extension("old");
        fs::rename(&root, &previous).unwrap();
        fs::create_dir(&root).unwrap();

        assert!(source.check(std::time::Instant::now()).is_err());

        fs::remove_dir(&root).unwrap();
        fs::rename(previous, root).unwrap();
    }

    #[test]
    fn replacing_the_bound_editor_context_revokes_its_file_grants() {
        let root = std::env::temp_dir().join(format!("local-media-context-{}", Uuid::new_v4()));
        #[cfg(target_os = "macos")]
        let root = PathBuf::from("/private/tmp").join(root.file_name().unwrap());
        fs::create_dir_all(&root).unwrap();
        let file = root.join("source.mp4");
        fs::write(&file, b"source").unwrap();
        let root_identity = grant::workspace_identity(&root).unwrap();
        let context = Context {
            workspace: "offline-workspace".into(),
            document: Uuid::new_v4(),
            draft: Uuid::new_v4(),
            generation: 1,
            project: None,
            revision: None,
            root: root_identity,
        };
        let mut inner = Inner::default();
        let old_context_id = inner.bind(context.clone()).unwrap();
        let selection = inner
            .grants
            .choose(
                context.clone(),
                Caller::Local,
                file,
                false,
                Scope {
                    kinds: vec![Kind::Video],
                    recursive: false,
                    max_files: 10,
                    max_bytes: 1024,
                },
            )
            .unwrap();
        let operation = Uuid::new_v4();
        let grant_id = inner
            .grants
            .approve(
                selection,
                &context,
                &Caller::Local,
                Lifetime::Session,
                operation,
                None,
            )
            .unwrap();
        let mut next_context = context.clone();
        next_context.draft = Uuid::new_v4();
        let new_context_id = inner.bind(next_context).unwrap();

        assert_ne!(old_context_id, new_context_id);
        assert!(inner
            .grants
            .begin(
                grant_id,
                &context,
                &Caller::Local,
                operation,
                &[Kind::Video]
            )
            .is_err());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn stale_context_cleanup_cannot_clear_a_newer_editor_binding() {
        let root = std::env::temp_dir().join(format!("local-media-cleanup-{}", Uuid::new_v4()));
        #[cfg(target_os = "macos")]
        let root = PathBuf::from("/private/tmp").join(root.file_name().unwrap());
        fs::create_dir_all(&root).unwrap();
        let root_identity = grant::workspace_identity(&root).unwrap();
        let mut inner = Inner::default();
        let first = Context {
            workspace: "offline-workspace".into(),
            document: inner.document,
            draft: Uuid::new_v4(),
            generation: 1,
            project: None,
            revision: None,
            root: root_identity.clone(),
        };
        let old_id = inner.bind(first).unwrap();
        let next = Context {
            workspace: "offline-workspace".into(),
            document: inner.document,
            draft: Uuid::new_v4(),
            generation: 2,
            project: None,
            revision: None,
            root: root_identity,
        };
        let current_id = inner.bind(next).unwrap();
        inner.clear(old_id);

        assert_eq!(inner.bound.as_ref().map(|bound| bound.id), Some(current_id));

        fs::remove_dir_all(root).unwrap();
    }
}
