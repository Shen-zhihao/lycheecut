//! 保存与重开可编辑工程，核对成片来源，工程仅记录托管素材引用。
use crate::movie_receipt::{self, matches_movie};
use crate::{clean_path, lock_error, media_sha256, storage, SelectedAsset};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

pub(crate) const LIMIT: u64 = 32 * 1024 * 1024;
pub mod archive;
#[cfg(target_os = "macos")]
pub(crate) mod background;
mod backup;
mod catalog;
mod compositing;
pub(crate) mod graphics;
mod relink;
pub(crate) mod sequences;
mod subject_matte;
pub(crate) mod visual_effects;
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ProjectAsset {
    pub asset_id: String,
    pub(crate) name: String,
    pub(crate) kind: String,
    pub(crate) duration: Option<f64>,
    pub(crate) has_audio: Option<bool>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SourceAsset {
    cloud_asset_id: String,
    name: String,
    kind: String,
    sha256: String,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SmartEditSource {
    job_id: String,
    api_base: String,
    assets: BTreeMap<String, SourceAsset>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ProjectDraft {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    editing: Option<serde_json::Value>,
    #[serde(default = "default_chosen")]
    template_chosen: bool,
    #[serde(default)]
    template_states: BTreeMap<String, TemplateState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    timeline_active: Option<bool>,
    // 仅由无界面新工程写入。桌面旧工程和手动设置的画布保持不变。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    follow_first_video: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    timeline: Option<serde_json::Value>,
    // The active timeline stays in the legacy fields for desktop and headless MCP.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    timeline_book: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    media_catalog: Option<serde_json::Value>,
    #[serde(default = "default_template")]
    template_id: String,
    #[serde(default)]
    template_hash: String,
    #[serde(default)]
    template_manifest: Option<serde_json::Value>,
    name: String,
    assets: BTreeMap<String, ProjectAsset>,
    transcript: String,
    params_text: String,
    subtitles: bool,
    profile: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ai_source: Option<SmartEditSource>,
}
fn default_chosen() -> bool {
    true
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct TemplateState {
    template: SavedTemplate,
    params_text: String,
    bindings: BTreeMap<String, String>,
    #[serde(default)]
    ai_source: Option<SmartEditSource>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SavedTemplate {
    id: String,
    #[serde(default)]
    hash: String,
    manifest: serde_json::Value,
}
fn default_template() -> String {
    "pip-lineart".into()
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct StoredProject {
    #[serde(default)]
    owner_scope: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    unlinked_media: Vec<String>,
    format: String,
    schema_version: u32,
    id: String,
    template_id: String,
    renderer_version: String,
    updated_at: u64,
    draft: ProjectDraft,
}
#[derive(Serialize, PartialEq, Eq)]
pub struct ProjectSummary {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) revision: String,
    pub(crate) updated_at: u64,
}
#[derive(Serialize, PartialEq, Eq)]
pub struct ProjectList {
    pub(crate) items: Vec<ProjectSummary>,
    pub(crate) unavailable_roots: usize,
    pub(crate) unreadable_files: usize,
}
#[derive(Serialize)]
pub struct SavedProject {
    id: String,
    revision: String,
    updated_at: u64,
    speech_incomplete: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpSaveScope {
    pub(crate) session_id: uuid::Uuid,
    pub(crate) snapshot_id: uuid::Uuid,
}
#[derive(Serialize)]
pub struct OpenedProject {
    id: String,
    revision: String,
    draft: ProjectDraft,
    assets: BTreeMap<String, SelectedAsset>,
    missing_slots: Vec<String>,
    saved_movie: Option<movie_receipt::Evidence>,
    speech: BTreeMap<String, serde_json::Value>,
    speech_incomplete: bool,
}
#[derive(Default, Serialize)]
pub struct RelinkReport {
    assets: BTreeMap<String, SelectedAsset>,
    missing_slots: Vec<String>,
    ambiguous_slots: Vec<String>,
    invalid_slots: Vec<String>,
}
pub fn valid_project_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id)
}
fn valid_source_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}
fn validate_timeline(
    timeline: &serde_json::Value,
    matches_kind: impl Fn(&str, &str) -> bool,
) -> Result<u64, String> {
    let invalid = "工程时间线的帧率、轨道、片段数量或时长无效。";
    let fields = timeline.as_object().ok_or(invalid)?;
    let fps = match fields.get("fps") {
        None => 30,
        Some(value) => value
            .as_u64()
            .filter(|fps| matches!(fps, 24 | 25 | 30 | 50 | 60))
            .ok_or(invalid)?,
    };
    if let Some(layers) = fields.get("graphics") {
        graphics::validate(layers, fps, |slot| matches_kind(slot, "image"))?;
    }
    if let Some(tracks) = fields.get("tracks") {
        let tracks = tracks
            .as_array()
            .filter(|items| items.len() <= 24)
            .ok_or(invalid)?;
        for track in tracks {
            graphics::reject_binding(track)?;
            if track
                .get("syncLocked")
                .is_some_and(|flag| !flag.is_boolean())
            {
                return Err(invalid.into());
            }
        }
    }
    if let Some(clips) = fields.get("clips") {
        let clips = clips.as_array().ok_or(invalid)?;
        if clips.len() > 1000 {
            return Err(invalid.into());
        }
        for clip in clips {
            graphics::reject_binding(clip)?;
            let start = match clip.get("start") {
                Some(value) => value.as_u64().ok_or(invalid)?,
                None => 0,
            };
            let duration = clip["duration"].as_u64().ok_or(invalid)?;
            if let Some(effects) = clip.get("effects") {
                compositing::validate(effects)?;
                visual_effects::validate(effects, duration)?;
                if let Some(focus) = effects.get("reframe") {
                    let slot = clip["asset"].as_str().ok_or(invalid)?;
                    if !(matches_kind(slot, "video") || matches_kind(slot, "image"))
                        || !timeline["tracks"].as_array().is_some_and(|rows| {
                            rows.iter().any(|row| {
                                row["id"].is_string()
                                    && row["id"] == clip["track"]
                                    && row["kind"] == "video"
                            })
                        })
                        || !visual_effects::valid_framing(focus, fps)
                    {
                        return Err("智能构图轨迹无效，请重新分析。".into());
                    }
                }
                if let Some(mask) = effects.get("subjectMask") {
                    if !matches_kind(clip["asset"].as_str().ok_or(invalid)?, "video") {
                        return Err("主体遮罩只能用于视频片段。".into());
                    }
                    subject_matte::validate(mask, clip, timeline, fps)?;
                }
            }
            if duration == 0
                || start
                    .checked_add(duration)
                    .is_none_or(|end| end > 7200 * fps)
            {
                return Err(invalid.into());
            }
        }
    }
    if let Some(layers) = fields.get("adjustments") {
        for layer in layers.as_array().ok_or(invalid)? {
            graphics::reject_binding(layer)?;
            if layer["effects"].get("reframe").is_some() {
                return Err("调整图层不能使用智能构图。".into());
            }
            if layer["effects"].get("subjectMask").is_some() {
                return Err("主体遮罩只能用于视频片段。".into());
            }
            compositing::validate(&layer["effects"])?;
        }
    }
    Ok(fps)
}

fn validate(draft: &ProjectDraft) -> Result<(), String> {
    if let Some(raw) = &draft.media_catalog {
        catalog::validate(raw, &draft.assets)?;
    }
    sequences::validate_project(draft)?;
    if draft.template_states.len() > 60 {
        return Err("工程中模板版本过多，请另存工程。".into());
    }
    for (key, state) in &draft.template_states {
        if key != &format!("{}:{}", state.template.id, state.template.hash)
            || !crate::templates::valid_id(&state.template.id)
            || state.template.manifest["id"] != state.template.id
            || state.params_text.len() > 2 * 1024 * 1024
            || (!state.template.hash.is_empty()
                && (state.template.hash.len() != 64
                    || !state.template.hash.bytes().all(|b| b.is_ascii_hexdigit())))
            || state.bindings.len() > 16
            || state.bindings.iter().any(|(slot, id)| {
                !crate::templates::valid_slot(slot) || !storage::valid_media_id(id)
            })
        {
            return Err("工程模板草稿无效。".into());
        }
    }
    if !crate::templates::valid_id(&draft.template_id)
        || (!draft.template_hash.is_empty()
            && (draft.template_hash.len() != 64
                || !draft.template_hash.bytes().all(|c| c.is_ascii_hexdigit())))
    {
        return Err("工程模板版本无效。".into());
    }
    if let Some(manifest) = &draft.template_manifest {
        if manifest["id"] != draft.template_id {
            return Err("工程模板清单与标识不匹配。".into());
        }
    }
    if draft.name.trim().is_empty() || draft.name.chars().count() > 120 {
        return Err("工程名称须为 1 至 120 个字符。".into());
    }
    if draft.transcript.len() > 1024 * 1024 || draft.params_text.len() > 2 * 1024 * 1024 {
        return Err("工程文案或参数过大，请缩小后保存。".into());
    }
    // Bindings and the persistent local media library share path-free asset references.
    if !["light", "balanced", "fast"].contains(&draft.profile.as_str()) || draft.assets.len() > 1024
    {
        return Err("工程设置不支持或素材数量过多。".into());
    }
    if let Some(source) = &draft.ai_source {
        let url = tauri::Url::parse(&source.api_base).map_err(|_| "方案服务地址无效。")?;
        if !valid_source_id(&source.job_id)
            || source.api_base.len() > 2048
            || !["http", "https"].contains(&url.scheme())
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || source.assets.len() > 16
        {
            return Err("工程方案来源无效。".into());
        }
        for (slot, asset) in &source.assets {
            if !crate::templates::valid_slot(slot)
                || !valid_source_id(&asset.cloud_asset_id)
                || asset.name.chars().count() > 512
                || !["video", "image", "audio"].contains(&asset.kind.as_str())
                || (slot == "main" && asset.kind != "video")
                || asset.sha256.len() != 64
                || !asset
                    .sha256
                    .bytes()
                    .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
            {
                return Err("工程方案素材关联无效。".into());
            }
        }
    }
    for (slot, asset) in &draft.assets {
        if !crate::templates::valid_slot(slot) {
            return Err("工程素材槽位不支持。".into());
        }
        if !storage::valid_media_id(&asset.asset_id)
            || !["video", "image", "audio"].contains(&asset.kind.as_str())
            || asset.name.chars().count() > 512
        {
            return Err("工程素材信息不支持，请重新导入。".into());
        }
        let image = ["png", "jpg", "jpeg", "webp"]
            .contains(&asset.asset_id.split('.').nth(1).unwrap_or(""));
        if image != (asset.kind == "image")
            || (slot == "main" && image)
            || asset
                .duration
                .is_some_and(|seconds| !crate::media_duration::valid_asset_seconds(seconds))
        {
            return Err("工程素材类型或时长无效。".into());
        }
    }
    Ok(())
}
fn locate(cfg: &storage::StorageConfig, id: &str) -> Result<PathBuf, String> {
    if !valid_project_id(id) {
        return Err("工程标识无效。".into());
    }
    for root in cfg.roots() {
        let root = Path::new(root);
        if !root.exists() {
            continue;
        }
        storage::check_root(root)?;
        let dir = root.join("projects");
        storage::plain_path(&dir)?;
        let path = dir.join(format!("{id}.json"));
        // 失效链接也占用当前盘的工程位置，不能回退到旧盘后再覆盖它。
        match fs::symlink_metadata(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err("无法核对工程文件，请检查工作磁盘。".into()),
            Ok(_) => {
                storage::plain_path(&path)?;
                return Ok(path);
            }
        }
    }
    Err("工程文件不存在，请连接原工作磁盘。".into())
}
fn project_bytes(path: &Path) -> Result<Vec<u8>, String> {
    use std::io::Read;
    storage::plain_path(path)?;
    let file = crate::local_media::grant::open_storage_file(path)?;
    let metadata = file.metadata().map_err(|_| "无法读取工程。")?;
    if !metadata.is_file() || metadata.len() > LIMIT {
        return Err("工程文件过大，无法打开。".into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取工程。")?;
    if bytes.len() as u64 > LIMIT {
        return Err("工程文件过大，无法打开。".into());
    }
    Ok(bytes)
}

fn read_file(path: &Path) -> Result<(StoredProject, String), String> {
    let bytes = project_bytes(path)?;
    let revision = format!("{:x}", Sha256::digest(&bytes));
    let mut project: StoredProject =
        serde_json::from_slice(&bytes).map_err(|_| "工程文件格式不支持或已损坏。")?;
    if project.format != "likeai-editor-project"
        || !valid_project_id(&project.id)
        || !matches!(
            (project.schema_version, project.owner_scope.as_deref()),
            (1, None) | (2, Some(_))
        )
        || !crate::templates::valid_id(&project.template_id)
        || project.renderer_version != "0.1.0"
    {
        return Err("此工程版本不受当前客户端支持。".into());
    }
    validate(&project.draft)?;
    // 仅补齐旧工程缺省的帧率，不改变磁盘字节及其修订摘要。
    if let Some(timeline) = project
        .draft
        .timeline
        .as_mut()
        .and_then(|t| t.as_object_mut())
    {
        timeline.entry("fps").or_insert(30.into());
    }
    if let Some(tabs) = project
        .draft
        .timeline_book
        .as_mut()
        .and_then(|book| book["tabs"].as_array_mut())
    {
        for tab in tabs {
            if let Some(timeline) = tab
                .pointer_mut("/draft/timeline")
                .and_then(|t| t.as_object_mut())
            {
                timeline.entry("fps").or_insert(30.into());
            }
        }
    }
    Ok((project, revision))
}
fn read(path: &Path, id: &str, owner: &str) -> Result<(StoredProject, String), String> {
    let (project, revision) = read_file(path)?;
    if project.id != id || project.owner_scope.as_deref() != Some(owner) || owner.is_empty() {
        return Err("当前工作区没有此工程。".into());
    }
    Ok((project, revision))
}

fn persist(cfg: &storage::StorageConfig, project: &StoredProject) -> Result<SavedProject, String> {
    let bytes = serde_json::to_vec_pretty(project).map_err(|_| "无法保存工程。")?;
    persist_encoded(cfg, project, bytes)
}

fn persist_encoded(
    cfg: &storage::StorageConfig,
    project: &StoredProject,
    bytes: Vec<u8>,
) -> Result<SavedProject, String> {
    validate(&project.draft)?;
    if bytes.len() as u64 > LIMIT {
        return Err("工程文件过大，无法保存。".into());
    }
    let revision = format!("{:x}", Sha256::digest(&bytes));
    backup::publish(cfg, project, &bytes, &revision)?;
    Ok(SavedProject {
        id: project.id.clone(),
        revision,
        updated_at: project.updated_at,
        speech_incomplete: false,
    })
}

fn now_millis() -> Result<u64, String> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "系统时间无效。")?
        .as_millis() as u64)
}

fn legacy_copy(path: &Path, owner: &str) -> Result<StoredProject, String> {
    let (mut project, _) = read_file(path)?;
    if project.schema_version != 1 || project.owner_scope.is_some() {
        return Err("只能导入未关联账号的旧版工程。".into());
    }
    project.id = uuid::Uuid::new_v4().to_string();
    project.schema_version = 2;
    project.owner_scope = Some(owner.to_owned());
    project.updated_at = now_millis()?;
    // 旧文件没有可信账号，不能从其中的摘要、云端引用恢复素材访问权。
    project.draft.ai_source = None;
    for state in project.draft.template_states.values_mut() {
        state.ai_source = None;
    }
    project.unlinked_media = project
        .draft
        .assets
        .values()
        .map(|asset| asset.asset_id.clone())
        .collect();
    Ok(project)
}

#[tauri::command]
pub async fn import_legacy_editor_project(
    app: tauri::AppHandle,
    workspace_id: String,
) -> Result<Option<SavedProject>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .set_title("选择要导入的旧工程")
            .add_filter("旧版剪辑工程", &["json"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = file.into_path().map_err(|_| "请选择本机工程文件。")?;
        let state = app.state::<storage::StorageState>();
        let workspace = state.lock()?;
        workspace.require_session(&workspace_id)?;
        let _lease = storage::operation_lease(&app)?;
        let copy = legacy_copy(&path, &workspace.owner)?;
        persist(&storage::config(&app)?, &copy).map(Some)
    })
    .await
    .map_err(|_| "旧工程导入失败。".to_string())?
}

// 与本地素材选择保持相同的窗口、来源和页面边界，包括再次确认后返回的页面。
fn project_page(actual: &tauri::Url, expected: &tauri::Url) -> bool {
    actual.scheme() == expected.scheme()
        && actual.host_str() == expected.host_str()
        && actual.port_or_known_default() == expected.port_or_known_default()
        && actual.path().strip_prefix('/').unwrap_or(actual.path())
            == expected.path().strip_prefix('/').unwrap_or(expected.path())
        && actual.username().is_empty()
        && actual.password().is_none()
        && actual.query().is_none()
        && actual.fragment().is_none()
}

fn require_project_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    let invalid = "请在工程主窗口进行此操作。";
    if window.label() != "main" {
        return Err(invalid.into());
    }
    let config = window.app_handle().config();
    let expected = if tauri::is_dev() {
        config.build.dev_url.clone().ok_or(invalid)?
    } else {
        let origin = if cfg!(windows) {
            let main = config
                .app
                .windows
                .iter()
                .find(|item| item.label == "main")
                .ok_or(invalid)?;
            if main.use_https_scheme {
                "https://tauri.localhost"
            } else {
                "http://tauri.localhost"
            }
        } else {
            "tauri://localhost"
        };
        tauri::Url::parse(origin).map_err(|_| invalid)?
    };
    if !project_page(&window.url().map_err(|_| invalid)?, &expected) {
        return Err(invalid.into());
    }
    Ok(())
}

#[tauri::command]
pub async fn list_editor_project_backups(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    workspace_id: String,
) -> Result<ProjectList, String> {
    require_project_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<storage::StorageState>();
        let workspace = state.lock()?;
        workspace.require_session(&workspace_id)?;
        let _lease = storage::operation_lease(&app)?;
        Ok(backup::catalog(&storage::config(&app)?, &workspace.owner))
    })
    .await
    .map_err(|_| "工程备份列表读取失败。".to_string())?
}

#[tauri::command]
pub async fn restore_editor_project_backup(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    workspace_id: String,
    id: String,
    revision: String,
) -> Result<SavedProject, String> {
    require_project_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<storage::StorageState>();
        let workspace = state.lock()?;
        workspace.require_session(&workspace_id)?;
        let _lease = storage::operation_lease(&app)?;
        backup::restore(&storage::config(&app)?, &workspace.owner, &id, &revision)
    })
    .await
    .map_err(|_| "恢复结果未确认，请刷新工程列表核对。".to_string())?
}

#[tauri::command]
pub async fn list_editor_projects(
    app: tauri::AppHandle,
    workspace_id: String,
) -> Result<ProjectList, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<storage::StorageState>();
        let workspace = state.lock()?;
        workspace.require_session(&workspace_id)?;
        let _lease = storage::operation_lease(&app)?;
        let cfg = storage::config(&app)?;
        Ok(project_catalog(&cfg, &workspace.owner, false))
    })
    .await
    .map_err(|_| "工程列表读取失败。".to_string())?
}

pub(crate) fn project_catalog(
    cfg: &storage::StorageConfig,
    owner: &str,
    multitrack_only: bool,
) -> ProjectList {
    let mut seen = std::collections::HashSet::new();
    let mut result = ProjectList {
        items: vec![],
        unavailable_roots: 0,
        unreadable_files: 0,
    };
    for root in cfg.roots() {
        let root = Path::new(root);
        let dir = root.join("projects");
        if storage::check_root(root).is_err() || storage::plain_path(&dir).is_err() {
            result.unavailable_roots += 1;
            continue;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            result.unavailable_roots += 1;
            continue;
        };
        for entry in entries {
            let Ok(entry) = entry else {
                result.unreadable_files += 1;
                continue;
            };
            let path = entry.path();
            let Some(id) = path
                .file_name()
                .and_then(|v| v.to_str())
                .and_then(|v| v.strip_suffix(".json"))
                .filter(|v| valid_project_id(v))
            else {
                continue;
            };
            if !seen.insert(id.to_string()) {
                continue;
            }
            match read_file(&path) {
                Ok((project, _))
                    if project.owner_scope.as_deref() != Some(owner)
                        || (multitrack_only
                            && !project
                                .draft
                                .timeline_active
                                .unwrap_or(project.draft.timeline.is_some())) =>
                {
                    continue
                }
                Ok((project, revision)) if project.id == id => result.items.push(ProjectSummary {
                    id: project.id,
                    name: project.draft.name,
                    revision,
                    updated_at: project.updated_at,
                }),
                _ => result.unreadable_files += 1,
            }
        }
    }
    result.items.sort_by(|left, right| {
        right
            .updated_at
            .cmp(&left.updated_at)
            .then_with(|| left.id.cmp(&right.id))
    });
    result
}
#[cfg(target_os = "macos")]
pub(crate) fn check_desktop_target(
    config: &storage::StorageConfig,
    owner: &str,
    id: &str,
    revision: &str,
) -> Result<(), &'static str> {
    let file = locate(config, id).map_err(|_| "snapshot_stale")?;
    let (project, current) = read(&file, id, owner).map_err(|_| "snapshot_stale")?;
    if current != revision
        || !project
            .draft
            .timeline_active
            .unwrap_or(project.draft.timeline.is_some())
    {
        return Err("snapshot_stale");
    }
    Ok(())
}

pub(crate) fn require_revision(
    app: &tauri::AppHandle,
    owner: &str,
    id: Option<&str>,
    revision: Option<&str>,
) -> Result<(), String> {
    if let Some(id) = id {
        let _lease = storage::operation_lease(app)?;
        check_revision_with_operation_lease(app, owner, Some(id), revision)?;
    }
    Ok(())
}

// The caller holds operation_lease. This lets a multi-phase local import verify
// the saved project revision without attempting to acquire the same OS lease twice.
pub(crate) fn check_revision_with_operation_lease(
    app: &tauri::AppHandle,
    owner: &str,
    id: Option<&str>,
    revision: Option<&str>,
) -> Result<(), String> {
    if let Some(id) = id {
        let path = locate(&storage::config(app)?, id)?;
        verify_saved_revision(&path, id, owner, revision)?;
    }
    Ok(())
}
fn verify_saved_revision(
    path: &Path,
    id: &str,
    owner: &str,
    revision: Option<&str>,
) -> Result<(), String> {
    let (_, actual) = read(path, id, owner)?;
    if revision != Some(&actual) {
        return Err("工程已在其他窗口更改，请重新打开后操作。".into());
    }
    Ok(())
}

// 工作目录切换时可能留下同一工程的旧版。先移走旧版，避免它重新出现在列表中。
fn delete_saved_project(
    cfg: &storage::StorageConfig,
    owner: &str,
    id: &str,
    revision: &str,
) -> Result<(), String> {
    let current = locate(cfg, id)?;
    verify_saved_revision(&current, id, owner, Some(revision))?;
    let mut files = vec![current];
    for root in cfg.roots() {
        let root = Path::new(root);
        let projects = root.join("projects");
        let path = projects.join(format!("{id}.json"));
        if files.contains(&path)
            || !path
                .try_exists()
                .map_err(|_| "无法核对旧工作目录中的工程。")?
        {
            continue;
        }
        storage::check_root(root)?;
        storage::plain_path(&projects)?;
        let (project, _) = read_file(&path)?;
        if project.id == id && project.owner_scope.as_deref() == Some(owner) {
            files.push(path);
        }
    }
    let mut moves = Vec::new();
    for path in &files {
        let deleted = path.with_file_name("已删除");
        if !deleted.exists() {
            fs::create_dir(&deleted).map_err(|_| "无法创建已删除目录，请检查工作磁盘权限。")?;
        }
        storage::plain_path(&deleted)?;
        let folder = deleted.join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&folder).map_err(|_| "无法准备删除工程，请检查工作磁盘权限。")?;
        moves.push((path, folder.join(format!("{id}.json"))));
    }
    for (index, (path, destination)) in moves.iter().enumerate().rev() {
        if fs::rename(path, destination).is_err() {
            for (original, moved) in &moves[index + 1..] {
                if !matches!(original.try_exists(), Ok(false))
                    || fs::rename(moved, original).is_err()
                {
                    return Err("部分旧版工程已移入已删除目录，请刷新列表并核对工作磁盘。".into());
                }
            }
            return Err("工程未能移入已删除目录，请检查文件是否被占用。".into());
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn delete_editor_project(
    app: tauri::AppHandle,
    workspace_id: String,
    id: String,
    revision: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<storage::StorageState>();
        let workspace = state.lock()?;
        workspace.require_session(&workspace_id)?;
        let _lease = storage::operation_lease(&app)?;
        delete_saved_project(&storage::config(&app)?, &workspace.owner, &id, &revision)?;
        Ok(id)
    })
    .await
    .map_err(|_| "无法确认工程是否已删除，请刷新列表核对。".to_string())?
}

// 在启动渲染前持有的工程操作租约内核对，不能把未保存的预览绑定到上次落盘修订。
pub(crate) fn check_movie_source(
    app: &tauri::AppHandle,
    owner: &str,
    id: &str,
    revision: &str,
    job: &serde_json::Value,
) -> Result<(), String> {
    let path = locate(&storage::config(app)?, id)?;
    let (project, actual) = read(&path, id, owner)?;
    if revision != actual || !same_movie_source(&project.draft, job) {
        return Err("当前工程与已保存版本不一致，请核对后导出。".into());
    }
    Ok(())
}
fn same_movie_source(draft: &ProjectDraft, job: &serde_json::Value) -> bool {
    let Some(timeline) = draft.timeline.as_ref() else {
        return false;
    };
    draft.timeline_active != Some(false)
        && job["kind"] == "timeline"
        && job.get("delivery").is_none()
        && job["verifyMovie"] == true
        && job["subtitles"] == draft.subtitles
        && draft.editing.as_ref() == Some(&job["editing"])
        && sequences::matches_saved(draft, timeline, job)
}

#[tauri::command]
pub async fn verify_editor_movie(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    workspace_id: String,
    id: Option<String>,
    revision: Option<String>,
    path: String,
    expected: String,
) -> Result<bool, String> {
    let file = PathBuf::from(path);
    if window.label() != "main" || expected.len() != 64 {
        return Err("请核对本次导出记录。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let check = || {
            let state = app.state::<storage::StorageState>();
            let workspace = state.lock()?;
            workspace.require_session(&workspace_id)?;
            if !app
                .state::<crate::AppState>()
                .completed
                .lock()
                .map_err(lock_error)?
                .contains(&file)
            {
                return Err("请核对本次导出记录。".to_string());
            }
            require_revision(&app, &workspace.owner, id.as_deref(), revision.as_deref())
        };
        check()?;
        let matches = matches_movie(&file, &expected)?;
        check()?;
        Ok(matches)
    })
    .await
    .map_err(|_| "成片校验未完成。".to_string())?
}

#[tauri::command]
pub async fn check_editor_revision(
    app: tauri::AppHandle,
    workspace_id: String,
    id: Option<String>,
    revision: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<storage::StorageState>();
        let workspace = state.lock()?;
        workspace.require_session(&workspace_id)?;
        require_revision(&app, &workspace.owner, id.as_deref(), revision.as_deref())
    })
    .await
    .map_err(|_| "工程版本核对失败。".to_string())?
}

#[tauri::command]
pub async fn save_editor_project(
    app: tauri::AppHandle,
    workspace_id: String,
    id: Option<String>,
    revision: Option<String>,
    mut draft: ProjectDraft,
    speech: Option<BTreeMap<String, serde_json::Value>>,
    mcp_scope: Option<McpSaveScope>,
    save_copy: Option<bool>,
) -> Result<SavedProject, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<storage::StorageState>();
        let workspace = state.lock()?;
        workspace.require_session(&workspace_id)?;
        let save_copy = save_copy == Some(true);
        #[cfg(target_os = "macos")]
        let record_mcp_save = match mcp_scope.as_ref() {
            Some(scope) if save_copy => {
                scope.check_copy(&app, &workspace_id, id.as_deref(), revision.as_deref())?;
                None
            }
            Some(scope) => {
                Some(scope.authorize(&app, &workspace_id, id.as_deref(), revision.as_deref())?)
            }
            None => None,
        };
        #[cfg(target_os = "windows")]
        if let Some(scope) = &mcp_scope {
            crate::mcp_windows::check_scope(
                scope.session_id,
                scope.snapshot_id,
                &workspace_id,
                id.as_deref(),
                revision.as_deref(),
            )?;
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        if let Some(McpSaveScope {
            session_id,
            snapshot_id,
        }) = mcp_scope
        {
            let _ = (session_id, snapshot_id);
            return Err("此平台不支持本机 MCP 共享。".into());
        }
        let _lease = storage::operation_lease(&app)?;
        validate(&draft)?;
        let cfg = storage::config(&app)?;
        let existing = if let Some(ref id) = id {
            let path = locate(&cfg, id)?;
            let (project, actual_revision) = read(&path, id, &workspace.owner)?;
            if revision.as_deref() != Some(&actual_revision) {
                return Err(
                    "工程文件已被其他窗口修改，请重新打开后编辑。当前内容尚未覆盖。".into(),
                );
            }
            Some(project)
        } else {
            None
        };
        let granted = state.media_ids.lock().map_err(lock_error)?;
        for asset in draft.assets.values() {
            // Missing references from an opened project may be preserved, never replaced by arbitrary IDs.
            let unchanged = existing.as_ref().is_some_and(|p| {
                p.draft
                    .assets
                    .values()
                    .any(|old| old.asset_id == asset.asset_id)
            });
            if !granted.contains(&asset.asset_id) && !unchanged {
                return Err("请先在应用内导入素材，再保存工程。".into());
            }
        }
        let unlinked_media = draft
            .assets
            .values()
            .filter(|asset| {
                !granted.contains(&asset.asset_id)
                    && existing
                        .as_ref()
                        .is_some_and(|old| old.unlinked_media.contains(&asset.asset_id))
            })
            .map(|asset| asset.asset_id.clone())
            .collect();
        let mut speech_incomplete = false;
        if let Some(timeline) = draft
            .timeline
            .as_mut()
            .and_then(|value| value.as_object_mut())
        {
            // 清单只从同一账号、同一修订的磁盘工程读取。
            timeline.remove("speechCache");
            let previous = existing
                .as_ref()
                .and_then(|project| project.draft.timeline.as_ref())
                .and_then(|timeline| timeline.get("speechCache"));
            let videos = draft.assets.values().filter(|asset| asset.kind == "video");
            let retained = videos.clone().map(|asset| &asset.asset_id[..64]).collect();
            let allowed = videos
                .filter(|asset| granted.contains(&asset.asset_id))
                .map(|asset| &asset.asset_id[..64])
                .collect();
            let (manifest, incomplete) = crate::speech_cache::update(
                storage::directory(&cfg, "cache"),
                &workspace.owner,
                &retained,
                &allowed,
                previous,
                speech.unwrap_or_default(),
            );
            speech_incomplete = incomplete;
            if let Some(manifest) = manifest {
                timeline.insert("speechCache".into(), manifest);
            }
        }
        drop(granted);
        #[cfg(target_os = "windows")]
        if let Some(scope) = &mcp_scope {
            crate::mcp_windows::check_scope(
                scope.session_id,
                scope.snapshot_id,
                &workspace_id,
                id.as_deref(),
                revision.as_deref(),
            )?;
        }
        // 副本继承经核对的素材引用和实录，独立保存且不继承原工程成片回执。
        let id = id
            .filter(|_| !save_copy)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let project = StoredProject {
            format: "likeai-editor-project".into(),
            schema_version: 2,
            owner_scope: Some(workspace.owner.clone()),
            unlinked_media,
            id: id.clone(),
            template_id: draft.template_id.clone(),
            renderer_version: "0.1.0".into(),
            updated_at: now_millis()?,
            draft,
        };
        let mut saved = persist(&cfg, &project)?;
        #[cfg(target_os = "macos")]
        if let Some(record) = record_mcp_save {
            record(&saved.id, &saved.revision);
        }
        saved.speech_incomplete = speech_incomplete;
        Ok(saved)
    })
    .await
    .map_err(|_| "工程保存未完成。".to_string())?
}
#[tauri::command]
pub async fn relink_editor_project_assets(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    workspace_id: String,
    id: String,
    revision: String,
) -> Result<Option<RelinkReport>, String> {
    use crate::local_media::grant;
    use tauri_plugin_dialog::{MessageDialogButtons, MessageDialogKind};
    require_project_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<storage::StorageState>();
        let (initial, root) = {
            let workspace = state.lock()?;
            workspace.require_session(&workspace_id)?;
            let _lease = storage::operation_lease(&app)?;
            let cfg = storage::config(&app)?;
            verify_saved_revision(&locate(&cfg, &id)?, &id, &workspace.owner, Some(&revision))?;
            let root = grant::workspace_identity(Path::new(&cfg.active_root))?;
            (cfg, root)
        };
        let Some(path) = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("选择缺失素材所在的文件夹")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let path = path.into_path().map_err(|_| "请选择本机文件夹。")?;
        let source = grant::PinnedObject::pin(&path, true)?;
        let config_dir = storage::config_directory(&app)?;
        if source.has_ancestor_identity(&grant::workspace_identity(&config_dir)?) {
            return Err("请选择工作区和配置目录以外的素材文件夹。".into());
        }
        let message = format!(
            concat!(
                "仅本次读取以下文件夹内的视频、图片和音频，不含子文件夹和隐藏文件。",
                "最多 {} 个文件、共 {} GiB。\n",
                "文件将临时复制到工作目录校验，仅保留内容唯一匹配的缺失素材。原文件保持不变。\n\n{}"
            ),
            grant::MAX_FILES,
            grant::MAX_BYTES / (1024 * 1024 * 1024),
            clean_path(&path)
        );
        let confirmed = app
            .dialog()
            .message(message)
            .title("批量重新关联素材")
            .parent(&window)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                "确认重连".into(),
                "取消".into(),
            ))
            .blocking_show();
        if !confirmed {
            return Ok(None);
        }
        require_project_window(&window)?;
        let workspace = state.lock()?;
        workspace.require_session(&workspace_id)?;
        let _lease = storage::operation_lease(&app)?;
        let _media = storage::media_lease(&app, true)?;
        let cfg = storage::config(&app)?;
        if cfg != initial || grant::workspace_identity(Path::new(&cfg.active_root))? != root {
            return Err("工作目录已变化，请重新选择素材。".into());
        }
        let probe = crate::runtime_paths(&app)?
            .ffprobe
            .unwrap_or_else(|| PathBuf::from("ffprobe"));
        let result = relink::run(
            &cfg,
            &workspace_id,
            &workspace.owner,
            &id,
            &revision,
            source,
            &probe,
        )?;
        require_project_window(&window)?;
        let mut ids = state.media_ids.lock().map_err(lock_error)?;
        // 与打开工程一致，仅登记已核验的托管素材 ID，不给源目录或路径增加授权。
        for asset in result.assets.values() {
            if let Some(id) = &asset.asset_id {
                ids.insert(id.clone());
            }
        }
        Ok(Some(result))
    })
    .await
    .map_err(|_| "素材重连未完成，请重新核对工程。".to_string())?
}

#[tauri::command]
pub async fn open_editor_project(
    app: tauri::AppHandle,
    workspace_id: String,
    id: String,
) -> Result<OpenedProject, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<storage::StorageState>();
        let workspace = state.lock()?;
        workspace.require_session(&workspace_id)?;
        let _lease = storage::operation_lease(&app)?;
        let cfg = storage::config(&app)?;
        let path = locate(&cfg, &id)?;
        let (mut project, revision) = read(&path, &id, &workspace.owner)?;
        let mut assets = BTreeMap::new();
        let mut missing_slots = vec![];
        let mut resolved_media: BTreeMap<String, Result<PathBuf, String>> = BTreeMap::new();
        for (slot, asset) in &project.draft.assets {
            let resolved = resolved_media
                .entry(asset.asset_id.clone())
                .or_insert_with(|| {
                    if project.unlinked_media.contains(&asset.asset_id) {
                        return Err("请重新关联旧工程素材。".into());
                    }
                    storage::resolve_media(&cfg, &asset.asset_id).and_then(|path| {
                        if media_sha256(&path)? != asset.asset_id[..64] {
                            return Err("素材校验失败。".into());
                        }
                        Ok(path)
                    })
                })
                .clone();
            let path = match resolved {
                Ok(path) => {
                    state
                        .media_ids
                        .lock()
                        .map_err(lock_error)?
                        .insert(asset.asset_id.clone());
                    Some(path)
                }
                Err(_) => {
                    missing_slots.push(slot.clone());
                    None
                }
            };
            assets.insert(
                slot.clone(),
                SelectedAsset {
                    path: path.as_ref().map(|p| clean_path(p)).unwrap_or_default(),
                    name: asset.name.clone(),
                    kind: asset.kind.clone(),
                    sha256: Some(asset.asset_id[..64].to_string()),
                    duration: asset.duration,
                    has_audio: asset.has_audio,
                    asset_id: Some(asset.asset_id.clone()),
                    missing: path.is_none(),
                },
            );
        }
        let manifest = project
            .draft
            .timeline
            .as_mut()
            .and_then(|value| value.as_object_mut())
            .and_then(|timeline| timeline.remove("speechCache"))
            .unwrap_or_default();
        let allowed = assets
            .values()
            .filter(|asset| !asset.missing && asset.kind == "video")
            .filter_map(|asset| asset.sha256.as_deref())
            .collect();
        let (speech, speech_incomplete) = match storage::directory(&cfg, "cache") {
            Ok(cache) => crate::speech_cache::load(&cache, &workspace.owner, &allowed, &manifest),
            Err(_) => (BTreeMap::new(), !manifest.is_null()),
        };
        Ok(OpenedProject {
            saved_movie: movie_receipt::latest(&app, &workspace.owner, &id, &revision),
            speech,
            speech_incomplete,
            id,
            revision,
            draft: project.draft,
            assets,
            missing_slots,
        })
    })
    .await
    .map_err(|_| "工程打开未完成。".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn legacy(id: &str) -> serde_json::Value {
        json!({"format":"likeai-editor-project","schema_version":1,"id":id,"template_id":"pip-lineart",
            "renderer_version":"0.1.0","updated_at":1,"draft":{"name":"本机草稿","assets":{},
            "transcript":"私有文稿","params_text":"{}","subtitles":false,"profile":"balanced"}})
    }

    #[test]
    fn timeline_book_survives_a_native_round_trip_and_is_optional() {
        let mut value = legacy(&uuid::Uuid::new_v4().to_string());
        let old: StoredProject = serde_json::from_value(value.clone()).unwrap();
        assert!(serde_json::to_value(old).unwrap()["draft"]
            .get("timeline_book")
            .is_none());
        value["draft"]["timeline_book"] = json!({"activeId":"b","tabs":[{"id":"main","draft":{"timeline":{"width":1080}}},{"id":"b"}]});
        let next: StoredProject = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(
            serde_json::to_value(next).unwrap()["draft"]["timeline_book"],
            value["draft"]["timeline_book"]
        );
    }

    fn nested_project() -> serde_json::Value {
        let mut draft = legacy("test")["draft"].clone();
        draft["assets"]["lib_shot"] =
            json!({"asset_id":format!("{}.mp4", "a".repeat(64)),"name":"素材","kind":"video"});
        draft["editing"] = json!({"captions":[]});
        let mut source = json!({"version":1,"fps":30,"width":640,"height":360,"clips":[],
            "tracks":[{"id":"v","kind":"video","muted":false,"hidden":false,"name":"画面"}]});
        draft["timeline"] = source.clone();
        draft["timeline"]["markers"] = json!([]);
        draft["timeline"]["nested"] =
            json!([{"id":"entry","sourceId":"sub","start":0,"in":5,"duration":10,"volumeDb":-1.5}]);
        source["clips"] = json!([{"id":"shot","track":"v","asset":"lib_shot","in":0,"start":0,"duration":30,"fade_in":0,"fade_out":0,"volume_db":0}]);
        source["markers"] = json!([{"id":"m","frame":1,"label":"记号","color":"#ffffff"}]);
        draft["timeline_book"] = json!({"activeId":"main","tabs":[
            {"id":"main","name":"主线","purpose":"当前"},
            {"id":"sub","name":"子线","purpose":"画面","draft":{"timeline":source,"subtitles":true,
                "editing":{"captions":[],"automation":{"version":1,"points":[{"at":0,"speed":2,"gain":1}]}}}}
        ]});
        draft
    }

    #[test]
    fn nested_project_checks_instances_and_constant_output_frames() {
        let draft = nested_project();
        let valid = |value| validate(&serde_json::from_value(value).unwrap()).is_ok();
        assert!(valid(draft.clone()));
        for (key, bad) in [
            ("id", json!("")),
            ("id", json!("a".repeat(65))),
            ("sourceId", json!("main")),
            ("sourceId", json!("missing")),
            ("sourceId", json!("../sub")),
            ("start", json!(216000)),
            ("start", json!(-1)),
            ("in", json!(6)),
            ("in", json!(u64::MAX)),
            ("duration", json!(0)),
            ("duration", json!(1.5)),
            ("volumeDb", json!(-61)),
            ("volumeDb", json!(13)),
            ("disabled", json!(0)),
            ("muted", json!(null)),
            ("extra", json!(false)),
        ] {
            let mut invalid = draft.clone();
            invalid["timeline"]["nested"][0][key] = bad;
            assert!(!valid(invalid), "{key}");
        }
        for (pointer, bad) in [
            ("/timeline/nested", json!(null)),
            ("/timeline_book", json!(null)),
            ("/timeline_book/activeId", json!("missing")),
            ("/timeline_book/tabs/1/id", json!("main")),
            ("/timeline_book/tabs/0/name", json!(" ")),
            ("/timeline_book/tabs/1/purpose", json!(false)),
            ("/timeline_book/tabs/1/draft/timeline/fps", json!(25)),
            (
                "/timeline_book/tabs/1/draft/timeline/clips/0/asset",
                json!("other"),
            ),
            (
                "/timeline_book/tabs/1/draft/editing/automation/points/0/speed",
                json!(0),
            ),
        ] {
            let mut invalid = draft.clone();
            *invalid.pointer_mut(pointer).unwrap() = bad;
            assert!(!valid(invalid), "{pointer}");
        }
        let mut slow = draft;
        slow["timeline_book"]["tabs"][1]["draft"]["editing"]["automation"]["points"][0]["speed"] =
            json!(0.5);
        slow["timeline"]["nested"][0]["in"] = json!(50);
        assert!(valid(slow.clone()));
        slow["timeline"]["nested"][0]["in"] = json!(51);
        assert!(!valid(slow));
    }

    #[test]
    fn nested_project_checks_all_tabs_shared_depth_and_disabled_instances() {
        let mut draft = nested_project();
        let valid = |value| validate(&serde_json::from_value(value).unwrap()).is_ok();
        let mut parent = draft["timeline"].clone();
        parent["nested"][0] =
            json!({"id":"item","sourceId":"sub","disabled":true,"in":0,"start":10,"duration":5});
        for id in ["two", "three", "four", "five"] {
            draft["timeline_book"]["tabs"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id":id,"name":id,"purpose":"备选",
                "draft":{"timeline":parent,"editing":{},"subtitles":false}}));
            parent["nested"][0]["sourceId"] = json!(id);
            parent["nested"][0]["in"] = json!(10);
        }
        assert!(valid(draft.clone()));
        draft["timeline"]["nested"][0]["sourceId"] = json!("five");
        assert!(!valid(draft.clone()));
        draft["timeline"]["nested"][0]["sourceId"] = json!("sub");
        draft["timeline_book"]["tabs"][2]["draft"]["timeline"]["nested"][0]["sourceId"] =
            json!("five");
        assert!(!valid(draft));
    }

    #[test]
    fn nested_project_rejects_snapshots_paths_and_duplicate_or_excess_instances() {
        let mut draft = nested_project();
        let valid = |value| validate(&serde_json::from_value(value).unwrap()).is_ok();
        for (pointer, key) in [
            ("/timeline", "sequenceSources"),
            ("/timeline_book/tabs/1/draft/timeline", "sequenceSources"),
            ("/timeline_book/tabs/1/draft/timeline", "speechCache"),
            ("/timeline_book/tabs/1/draft/timeline/clips/0", "proxyPath"),
            ("/timeline_book/tabs/1/draft/editing", "assets"),
        ] {
            let mut bad = draft.clone();
            bad.pointer_mut(pointer).unwrap()[key] = json!({});
            assert!(!valid(bad), "{pointer} {key}");
        }
        let instances = draft["timeline"]["nested"].as_array_mut().unwrap();
        instances.push(instances[0].clone());
        assert!(!valid(draft.clone()));
        draft["timeline"]["nested"] = json!((0..64)
            .map(|i| json!({"id":format!("n{i}"),"sourceId":"sub","start":i,"in":0,"duration":1}))
            .collect::<Vec<_>>());
        assert!(valid(draft.clone()));
        draft["timeline"]["nested"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"extra","sourceId":"sub","start":0,"in":0,"duration":1}));
        assert!(!valid(draft));
    }

    #[test]
    fn nested_project_preserves_legacy_source_without_ambiguous_aliases() {
        let mut draft = nested_project();
        draft["timeline_book"]["tabs"][1]["draft"]["timeline"]["clips"][0]["asset"] = json!("main");
        draft["assets"]["source_main"] = draft["assets"]["lib_shot"].clone();
        draft["timeline"]["speechCache"] = json!({"references":{}});
        assert!(validate(&serde_json::from_value(draft.clone()).unwrap()).is_ok());
        draft["assets"]["main"] =
            json!({"kind":"video","name":"另一条","asset_id":format!("{}.mp4","c".repeat(64))});
        assert!(validate(&serde_json::from_value(draft).unwrap()).is_err());
    }

    #[test]
    fn nested_movie_accepts_empty_instances_as_legacy_without_sources() {
        let mut draft = nested_project();
        let clips = draft["timeline_book"]["tabs"][1]["draft"]["timeline"]["clips"].clone();
        draft["timeline"]["clips"] = clips;
        draft["timeline"]["nested"] = json!([]);
        let mut job = json!({"kind":"timeline","verifyMovie":true,"subtitles":false,"editing":draft["editing"],
            "timeline":draft["timeline"], "assets":{"lib_shot":{"kind":"video","asset_id":draft["assets"]["lib_shot"]["asset_id"]}}});
        let saved: ProjectDraft = serde_json::from_value(draft).unwrap();
        let root = job["timeline"].as_object_mut().unwrap();
        root.remove("nested");
        root.remove("markers");
        assert!(same_movie_source(&saved, &job));
        job["timeline"]["sequenceSources"] = json!({});
        assert!(!same_movie_source(&saved, &job));
    }

    fn nested_job(draft: &serde_json::Value) -> serde_json::Value {
        let mut job = json!({"schema_version":1,"kind":"timeline","verifyMovie":true,"timeline":draft["timeline"],"assets":{"lib_shot":{
            "asset_id":draft["assets"]["lib_shot"]["asset_id"],"kind":"video"}},"editing":draft["editing"],"subtitles":false});
        job["timeline"].as_object_mut().unwrap().remove("markers");
        job["timeline"]["sequenceSources"] =
            json!({"sub":draft["timeline_book"]["tabs"][1]["draft"]});
        job
    }

    #[test]
    fn nested_movie_matches_full_reachable_drafts_and_bound_media_only() {
        let draft = nested_project();
        let saved: ProjectDraft = serde_json::from_value(draft.clone()).unwrap();
        let mut job = nested_job(&draft);
        assert!(same_movie_source(&saved, &job));
        let mut changed = job.clone();
        changed["assets"]["lib_shot"]["proxyPath"] = json!("other.mp4");
        assert!(!same_movie_source(&saved, &changed));
        changed = job.clone();
        changed["assets"]["lib_shot"]["sha256"] = json!("b".repeat(64));
        assert!(!same_movie_source(&saved, &changed));
        changed = job.clone();
        changed["assets"]["extra"] = job["assets"]["lib_shot"].clone();
        assert!(!same_movie_source(&saved, &changed));
        for (pointer, bad) in [
            ("/timeline/nested/0/start", json!(1)),
            ("/timeline/sequenceSources", json!({})),
            ("/timeline/sequenceSources/sub/subtitles", json!(false)),
            ("/timeline/sequenceSources/sub/timeline/markers", json!([])),
            (
                "/timeline/sequenceSources/sub/timeline/clips/0/in",
                json!(1),
            ),
            (
                "/timeline/sequenceSources/sub/editing/captions",
                json!([{"text":"修改"}]),
            ),
            ("/assets/lib_shot/asset_id", json!("another")),
            ("/assets", json!({})),
        ] {
            let mut changed = job.clone();
            *changed.pointer_mut(pointer).unwrap() = bad;
            assert!(!same_movie_source(&saved, &changed), "{pointer}");
        }
        job["timeline"]["sequenceSources"]["extra"] =
            job["timeline"]["sequenceSources"]["sub"].clone();
        assert!(!same_movie_source(&saved, &job));
    }

    #[test]
    fn delete_saved_project_checks_owner_revision_and_keeps_other_files() {
        let parent = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let active = parent.join("active");
        let previous = parent.join("previous");
        for root in [&active, &previous] {
            fs::create_dir_all(root.join("projects")).unwrap();
            fs::write(
                root.join(".likeai-workspace.json"),
                "lycheecut-workspace-v1",
            )
            .unwrap();
        }
        let cfg: storage::StorageConfig = serde_json::from_value(json!({
            "schema_version":1, "active_root":active, "previous_roots":[previous]
        }))
        .unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let other = uuid::Uuid::new_v4().to_string();
        let mut doc = legacy(&id);
        doc["schema_version"] = json!(2);
        doc["owner_scope"] = json!("alice");
        let file = previous.join("projects").join(format!("{id}.json"));
        let original = serde_json::to_vec(&doc).unwrap();
        fs::write(&file, &original).unwrap();
        doc["id"] = json!(other);
        let sibling = active.join("projects").join(format!("{other}.json"));
        fs::write(&sibling, doc.to_string()).unwrap();
        let movie = previous.join("projects/finished");
        fs::create_dir(&movie).unwrap();
        fs::write(movie.join("export.mp4"), "keep").unwrap();
        let (_, revision) = read(&file, &id, "alice").unwrap();
        assert!(delete_saved_project(&cfg, "bob", &id, &revision).is_err());
        assert!(delete_saved_project(&cfg, "alice", "../projects", &revision).is_err());
        assert!(delete_saved_project(&cfg, "alice", &id, "old").is_err());
        assert_eq!(fs::read(&file).unwrap(), original);
        delete_saved_project(&cfg, "alice", &id, &revision).unwrap();
        assert!(locate(&cfg, &id).is_err());
        assert_eq!(
            read(&sibling, &other, "alice").unwrap().0.draft.name,
            "本机草稿"
        );
        assert_eq!(fs::read(movie.join("export.mp4")).unwrap(), b"keep");
        let deleted = previous.join("projects/已删除");
        let archived = fs::read_dir(&deleted)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert_eq!(
            fs::read(archived.join(format!("{id}.json"))).unwrap(),
            original
        );
        assert!(delete_saved_project(&cfg, "alice", &id, &revision).is_err());
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn delete_saved_project_removes_old_versions_only_for_the_same_owner_and_id() {
        let parent = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let active = parent.join("active");
        let previous = parent.join("previous");
        let foreign = parent.join("foreign");
        let id = uuid::Uuid::new_v4().to_string();
        let name = format!("{id}.json");
        for (root, owner) in [(&active, "alice"), (&previous, "alice"), (&foreign, "bob")] {
            fs::create_dir_all(root.join("projects")).unwrap();
            fs::write(
                root.join(".likeai-workspace.json"),
                "lycheecut-workspace-v1",
            )
            .unwrap();
            let mut doc = legacy(&id);
            doc["schema_version"] = json!(2);
            doc["owner_scope"] = json!(owner);
            doc["draft"]["name"] = json!(root.file_name().unwrap().to_str().unwrap());
            fs::write(root.join("projects").join(&name), doc.to_string()).unwrap();
        }
        let cfg: storage::StorageConfig = serde_json::from_value(json!({
            "schema_version":1, "active_root":active, "previous_roots":[previous,foreign]
        }))
        .unwrap();
        let (_, revision) = read(&locate(&cfg, &id).unwrap(), &id, "alice").unwrap();
        #[cfg(unix)]
        {
            let link = active.join("projects/已删除");
            std::os::unix::fs::symlink(&foreign, &link).unwrap();
            assert!(delete_saved_project(&cfg, "alice", &id, &revision).is_err());
            assert!(active.join("projects").join(&name).exists());
            assert!(previous.join("projects").join(&name).exists());
            fs::remove_file(link).unwrap();
        }
        delete_saved_project(&cfg, "alice", &id, &revision).unwrap();
        assert!(!active.join("projects").join(&name).exists());
        assert!(!previous.join("projects").join(&name).exists());
        assert!(read(&locate(&cfg, &id).unwrap(), &id, "bob").is_ok());
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn local_media_import_rechecks_the_revision_after_another_instance_saves() {
        let id = uuid::Uuid::new_v4().to_string();
        let path = std::env::temp_dir().join(format!("{id}.json"));
        let mut project = legacy(&id);
        project["schema_version"] = json!(2);
        project["owner_scope"] = json!("alice");
        fs::write(&path, project.to_string()).unwrap();
        let (_, revision) = read(&path, &id, "alice").unwrap();
        verify_saved_revision(&path, &id, "alice", Some(&revision)).unwrap();
        project["draft"]["name"] = json!("另一个窗口保存的版本");
        fs::write(&path, project.to_string()).unwrap();
        assert!(verify_saved_revision(&path, &id, "alice", Some(&revision)).is_err());
        assert!(verify_saved_revision(&path, &id, "bob", Some(&revision)).is_err());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn partial_speech_save_keeps_offline_sources_and_updates_online_sources() {
        use crate::speech_cache::{load, update};
        use std::collections::HashSet;
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        let first = "a".repeat(64);
        let second = "b".repeat(64);
        let both = HashSet::from([first.as_str(), second.as_str()]);
        let online = HashSet::from([first.as_str()]);
        let previous = update(
            Ok(dir.clone()),
            "alice",
            &both,
            &both,
            None,
            BTreeMap::from([
                (first.clone(), json!("初稿")),
                (second.clone(), json!("离线实录")),
            ]),
        )
        .0
        .unwrap();
        let (mut partial, incomplete) = load(&dir, "alice", &online, &previous);
        assert!(!incomplete);
        assert_eq!(partial.len(), 1);
        partial.insert(first.clone(), json!("重新识别"));
        let (saved, incomplete) = update(
            Ok(dir.clone()),
            "alice",
            &both,
            &online,
            Some(&previous),
            partial,
        );
        assert!(!incomplete);
        let saved = saved.unwrap();
        let (restored, incomplete) = load(&dir, "alice", &both, &saved);
        assert!(!incomplete);
        assert_eq!(restored[&first], "重新识别");
        assert_eq!(restored[&second], "离线实录");
        assert!(load(&dir, "bob", &both, &saved).0.is_empty());

        let (unchanged, incomplete) = update(
            Ok(dir.clone()),
            "alice",
            &both,
            &online,
            Some(&saved),
            BTreeMap::new(),
        );
        assert!(!incomplete);
        assert_eq!(unchanged.as_ref(), Some(&saved));
        let (fallback, incomplete) = update(
            Err("缓存不可写".into()),
            "alice",
            &both,
            &online,
            Some(&saved),
            restored,
        );
        assert!(incomplete);
        assert_eq!(fallback.as_ref(), Some(&saved));
        let (pruned, _) = update(
            Ok(dir.clone()),
            "alice",
            &online,
            &online,
            Some(&saved),
            BTreeMap::new(),
        );
        assert_eq!(load(&dir, "alice", &both, &pruned.unwrap()).0.len(), 1);
        let stale = json!({"version":"old","references":saved["references"]});
        assert!(update(
            Ok(dir.clone()),
            "alice",
            &both,
            &both,
            Some(&stale),
            BTreeMap::new()
        )
        .0
        .is_none());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn saved_review_roundtrips_independent_text_and_clip_ranges() {
        let id = uuid::Uuid::new_v4().to_string();
        let mut project = legacy(&id);
        project["schema_version"] = json!(2);
        project["owner_scope"] = json!("alice");
        project["draft"]["timeline"] = json!({
            "originals":[{"text":"三十","versionId":"v1","slot":"asset_1"}],
            "clips":[{"in":30,"duration":96,"asset":"asset_1"},{"in":0,"duration":96,"asset":"asset_music"}],
            "speechCache":{"version":"fixture","references":{}}
        });
        project["draft"]["editing"] = json!({"captions":[{"text":"人工校正"}]});
        let file = std::env::temp_dir().join(format!("{id}.json"));
        fs::write(&file, serde_json::to_vec_pretty(&project).unwrap()).unwrap();
        let (restored, revision) = read(&file, &id, "alice").unwrap();
        let mut expected = project["draft"]["timeline"].clone();
        expected["fps"] = json!(30);
        assert_eq!(restored.draft.timeline.unwrap(), expected);
        assert_eq!(restored.draft.editing.unwrap(), project["draft"]["editing"]);
        assert!(read(&file, &id, "bob").is_err());
        project["draft"]["subtitles"] = json!(true);
        fs::write(&file, serde_json::to_vec_pretty(&project).unwrap()).unwrap();
        assert_ne!(read(&file, &id, "alice").unwrap().1, revision);
        fs::remove_file(file).unwrap();
    }

    #[test]
    fn saved_movie_must_match_tracks_assets_and_caption_state() {
        let mut draft = legacy("test")["draft"].clone();
        let asset = format!("{}.mp4", "a".repeat(64));
        draft["assets"]["asset_1"] = json!({"asset_id":asset,"name":"样片","kind":"video"});
        draft["timeline"] = json!({"version":1,"fps":30,"width":480,"height":270,"tracks":[{"id":"v1"}],"clips":[{"asset":"asset_1","in":30,"duration":75,"start":0}]});
        draft["editing"] = json!({"captions":[{"text":"校正"}]});
        let current = json!({"kind":"timeline","timeline":draft["timeline"],"editing":draft["editing"],"assets":{"asset_1":{"asset_id":asset,"kind":"video"}},"subtitles":false,"verifyMovie":true});
        let saved: ProjectDraft = serde_json::from_value(draft).unwrap();
        assert!(same_movie_source(&saved, &current));
        let mut graded = current.clone();
        graded["timeline"]["adjustments"] =
            json!([{"start":0,"duration":75,"effects":{"exposure":1}}]);
        assert!(!same_movie_source(&saved, &graded));
        let mut mixed = current.clone();
        mixed["timeline"]["master"] = json!({"gainDb":-3});
        assert!(!same_movie_source(&saved, &mixed));
        for (pointer, replacement) in [
            ("/timeline/clips/0/in", json!(31)),
            ("/timeline/tracks/0/id", json!("v2")),
            ("/editing/captions/0/text", json!("另一版")),
            ("/assets/asset_1/asset_id", json!("other")),
            ("/subtitles", json!(true)),
            ("/verifyMovie", json!(false)),
        ] {
            let mut changed = current.clone();
            *changed.pointer_mut(pointer).unwrap() = replacement;
            assert!(!same_movie_source(&saved, &changed), "{pointer}");
        }
    }

    #[test]
    fn changed_or_deleted_export_has_no_current_receipt() {
        let file = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("{}.mp4", uuid::Uuid::new_v4()));
        fs::write(&file, b"original").unwrap();
        let hash = media_sha256(&file).unwrap();
        assert!(matches_movie(&file, &hash).unwrap());
        fs::write(&file, b"replaced").unwrap();
        assert!(!matches_movie(&file, &hash).unwrap());
        fs::remove_file(&file).unwrap();
        assert!(!matches_movie(&file, &hash).unwrap());
    }

    #[test]
    fn native_project_has_separate_media_and_file_limits() {
        let mut draft: ProjectDraft =
            serde_json::from_value(legacy("test")["draft"].clone()).unwrap();
        let asset = ProjectAsset {
            asset_id: format!("{}.mp4", "a".repeat(64)),
            name: "画面".into(),
            kind: "video".into(),
            duration: Some(1.0),
            has_audio: None,
        };
        for i in 0..1024 {
            draft.assets.insert(format!("lib_{i}"), asset.clone());
        }
        assert!(validate(&draft).is_ok());
        draft.assets.insert("overflow".into(), asset);
        assert!(validate(&draft).is_err());
        assert_eq!(LIMIT, 32 * 1024 * 1024);
    }

    #[test]
    fn project_clocks_accept_five_integer_rates_and_enforce_limits_in_all_tabs() {
        let mut draft: ProjectDraft =
            serde_json::from_value(legacy("test")["draft"].clone()).unwrap();
        for fps in [24, 25, 30, 50, 60] {
            let clip = json!({"start":7200*fps-1,"duration":1});
            draft.timeline =
                Some(json!({"fps":fps,"tracks":vec![json!({});24],"clips":vec![clip;1000]}));
            assert!(validate(&draft).is_ok());
            draft.timeline.as_mut().unwrap()["clips"][0]["duration"] = json!(2);
            assert!(validate(&draft).is_err());
        }
        for bad in [
            json!({"fps":null}),
            json!({"fps":"30"}),
            json!({"fps":29.97}),
            json!({"fps":30.0}),
            json!({"fps":48}),
            json!({"tracks":vec![json!({});25]}),
            json!({"tracks":[{"syncLocked": "false"}]}),
            json!({"clips":vec![json!({"duration":1});1001]}),
            json!({"clips":[{"start":216000,"duration":1}]}),
            json!({"clips":[{"start":u64::MAX,"duration":1}]}),
        ] {
            draft.timeline = None;
            draft.timeline_book = Some(json!({"tabs":[{"draft":{"timeline":bad}}]}));
            assert!(validate(&draft).is_err());
        }
    }

    #[test]
    fn compositing_checks_optional_effects_in_active_inactive_and_nested_timelines() {
        let mut draft = nested_project();
        let source = "/timeline_book/tabs/1/draft/timeline";
        let valid = |data: &serde_json::Value| {
            validate(&serde_json::from_value(data.clone()).unwrap()).is_ok()
        };
        for blend in [
            "normal",
            "screen",
            "multiply",
            "overlay",
            "darken",
            "lighten",
            "addition",
            "difference",
            "softlight",
            "hardlight",
            "exclusion",
        ] {
            let clip = &mut draft.pointer_mut(source).unwrap()["clips"][0];
            clip["effects"] = json!({"blend":blend,"similarity":1,"chroma":"#aA00Ff",
                "chromaSoftness":0,"spillSuppression":100,"invertKey":false,"alphaMode":"premultiplied"});
            assert!(valid(&draft), "{blend}");
            assert!(crate::validate_render_input(&nested_job(&draft)).is_ok());
        }
        for effects in [
            json!({"similarity":100}),
            json!({"alphaMode":"straight","blend":"normal"}),
            json!({"alphaMode":"opaque","chroma":"#00ff00","similarity":12.5,
                "chromaSoftness":100,"spillSuppression":0,"invertKey":true}),
        ] {
            draft.pointer_mut(source).unwrap()["clips"][0]["effects"] = effects;
            assert!(valid(&draft));
        }
        for effects in [
            json!(null),
            json!([]),
            json!("../source.mov"),
            json!({"chroma":"#abc"}),
            json!({"chroma":"#aabbccdd"}),
            json!({"chroma":"#00g000"}),
            json!({"chroma":"file:///input"}),
            json!({"chroma":null}),
            json!({"similarity":0}),
            json!({"similarity":100.01}),
            json!({"similarity":"25"}),
            json!({"chromaSoftness":-0.1}),
            json!({"chromaSoftness":101}),
            json!({"spillSuppression":-1}),
            json!({"spillSuppression":100.01}),
            json!({"invertKey":1}),
            json!({"invertKey":"false"}),
            json!({"alphaMode":null}),
            json!({"alphaMode":"Premultiplied"}),
            json!({"alphaMode":"../opaque"}),
            json!({"blend":"normal,scale=2"}),
            json!({"blend":"softLight"}),
            json!({"blend":[]}),
            json!({"disabled":true,"chromaSoftness":false}),
        ] {
            let mut bad = draft.clone();
            bad.pointer_mut(source).unwrap()["clips"][0]["effects"] = effects.clone();
            assert!(!valid(&bad), "nested draft {effects}");
            let mut job = nested_job(&bad);
            for kind in ["timeline", "review-timeline"] {
                job["kind"] = json!(kind);
                assert!(
                    crate::validate_render_input(&job).is_err(),
                    "{kind} {effects}"
                );
            }
            bad["timeline"]["nested"] = json!([]);
            assert!(!valid(&bad), "inactive {effects}");
            bad["timeline"] = bad.pointer(source).unwrap().clone();
            bad.as_object_mut().unwrap().remove("timeline_book");
            job["timeline"] = bad["timeline"].clone();
            assert!(!valid(&bad), "active {effects}");
            assert!(sequences::validate_job(&job).is_err(), "flat {effects}");
        }
    }

    #[test]
    fn compositing_adjustments_do_not_bypass_effect_checks_when_disabled() {
        let mut draft = nested_project();
        let source = "/timeline_book/tabs/1/draft/timeline";
        draft.pointer_mut(source).unwrap()["adjustments"] = json!([{"id":"grade","name":"调色",
            "start":0,"duration":10,"disabled":true,"effects":{"exposure":1}}]);
        assert!(sequences::validate_job(&nested_job(&draft)).is_ok());
        draft.pointer_mut(source).unwrap()["adjustments"][0]["effects"]["blend"] =
            json!("../../input");
        assert!(sequences::validate_job(&nested_job(&draft)).is_err());
        assert!(validate(&serde_json::from_value(draft).unwrap()).is_err());
    }

    #[test]
    fn reframe_tracks_in_nested_projects_are_checked_before_use() {
        let mut draft = nested_project();
        let pointer = "/timeline_book/tabs/1/draft/timeline/clips/0/effects";
        draft
            .pointer_mut("/timeline_book/tabs/1/draft/timeline/clips/0")
            .unwrap()["effects"] = json!({"reframe":{"points":[{"frame":0,"x":0.25,"y":0.5},{"frame":10,"x":0.6,"y":0.5,"cut":true}]}});
        let valid = |value: &serde_json::Value| {
            validate(&serde_json::from_value(value.clone()).unwrap()).is_ok()
        };
        assert!(valid(&draft));
        for bad in [
            json!({"x":1.1,"y":0.5,"frame":1}),
            json!({"x":0.8,"y":0.2,"frame":0}),
            json!({"x":0.8,"y":0.2,"frame":1,"path":"x"}),
            json!({"x":0.8,"y":0.2,"frame":1,"cut":false}),
        ] {
            let mut wrong = draft.clone();
            wrong.pointer_mut(pointer).unwrap()["reframe"]["points"][1] = bad;
            assert!(!valid(&wrong));
            assert!(crate::validate_render_input(&nested_job(&wrong)).is_err());
        }
    }

    #[test]
    fn subject_frames_are_bounded_and_portable_in_nested_jobs_and_legacy_projects() {
        use base64::{engine::general_purpose::URL_SAFE, Engine};
        let source = "/timeline_book/tabs/1/draft/timeline";
        let mut draft = nested_project();
        let valid = |data: &serde_json::Value| {
            validate(&serde_json::from_value(data.clone()).unwrap()).is_ok()
        };
        assert!(valid(&draft));
        let frame = URL_SAFE.encode([255, 0, 1, 0, 135]);
        let mask = json!({"version":1,"width":16,"height":16,"frames":vec![frame.clone();30],"mode":"cutout","start":0,"inverted":false,"feather":1.5});
        draft.pointer_mut(source).unwrap()["clips"][0]["effects"] = json!({"subjectMask":mask});
        assert!(valid(&draft));
        assert!(crate::validate_render_input(&nested_job(&draft)).is_ok());
        for kind in ["image", "audio"] {
            let mut wrong = draft.clone();
            wrong["assets"]["lib_shot"]["kind"] = json!(kind);
            assert!(!valid(&wrong), "accepted a subject mask for {kind}");
            let mut job = nested_job(&draft);
            job["assets"]["lib_shot"]["kind"] = json!(kind);
            assert!(crate::validate_render_input(&job).is_err());
        }
        for (key, invalid) in [
            ("version", json!(0)),
            ("height", json!(0)),
            ("width", json!(512)),
            ("start", json!(1)),
            ("frames", json!(vec![frame.clone(); 29])),
            ("frames", json!(vec![frame.clone(); 361])),
            ("frames", json!(vec!["AAAA"; 30])),
            ("frames", json!(vec!["/wABAIM="; 30])),
            (
                "frames",
                json!(vec![URL_SAFE.encode([255, 255, 255, 255, 0]); 30]),
            ),
            (
                "frames",
                json!(vec![URL_SAFE.encode([255, 0, 1, 0, 0, 0]); 30]),
            ),
            ("feather", json!(101)),
            ("mode", json!("copy")),
            ("inverted", json!(0)),
            ("filename", json!("file.mov")),
        ] {
            let mut bad = draft.clone();
            bad.pointer_mut(source).unwrap()["clips"][0]["effects"]["subjectMask"][key] = invalid;
            assert!(!valid(&bad), "accepted {key}");
            assert!(
                crate::validate_render_input(&nested_job(&bad)).is_err(),
                "job accepted {key}"
            );
        }
        draft.pointer_mut(source).unwrap()["clips"][0]["sourceDuration"] = json!(31);
        assert!(!valid(&draft));
    }

    #[test]
    fn visual_effects_validate_shape_in_all_saved_timelines() {
        let mut d = legacy("test")["draft"].clone();
        let mask = json!({"points":[{"x":20,"y":30},{"x":30,"y":20},{"x":60,"y":50}],"mode":"blur","feather":10,"blur":35,"inverted":false});
        let grade = json!({"curves":{"master":[{"x":0,"y":5},{"x":255,"y":255}]},"hsl":{"blue":{"hue":30,"saturation":15}}});
        let fx = json!({"regionMask":mask,"colorGrade":grade,"speedRamp":[{"at":0,"speed":1},{"at":1,"speed":2}]});
        d["timeline"] = json!({"fps":30,"clips":[{"duration":90,"effects":fx}]});
        assert!(validate(&serde_json::from_value(d.clone()).unwrap()).is_ok());
        for (key, bad) in [
            ("/regionMask/points/0/x", json!(101)),
            ("/speedRamp/1/at", json!(0)),
            ("/speedRamp/0/speed", json!(-1)),
            ("/colorGrade/curves/master/1/x", json!(257)),
            ("/colorGrade/hsl/blue/hue", json!(360)),
        ] {
            let mut invalid = fx.clone();
            *invalid.pointer_mut(key).unwrap() = bad;
            d["timeline_book"] = json!({"tabs":[{"draft":{"timeline":{"fps":30,"clips":[{"duration":90,"effects":invalid}]}}}]});
            assert!(
                validate(&serde_json::from_value(d.clone()).unwrap()).is_err(),
                "accepted {key}"
            );
        }
    }

    fn graphic_chain(edges: usize) -> serde_json::Value {
        let mut layers = vec![];
        for index in 0..=edges {
            let mut layer = json!({"id":format!("G{index}"),"kind":"shape","shape":"ellipse",
                "color":"#aabbcc","start":0,"duration":30,"x":50,"y":50,"width":10,"height":10,"opacity":100});
            if index < edges {
                layer["parentId"] = json!(format!("G{}", index + 1));
                layer["parentAnchor"] = json!({"x":-1800,"y":1800});
            }
            layers.push(layer);
        }
        json!(layers)
    }

    #[test]
    fn compositing_graphics_check_every_edge_and_preserve_motion_limits() {
        let valid = |layers: &serde_json::Value| graphics::validate(layers, 30, |_| false).is_ok();
        let mut layers = graphic_chain(8);
        layers[1]["disabled"] = json!(true);
        layers[1]["parentAnchor"] = json!({"x":-120.5,"y":0.125});
        layers[0]["motionPath"] = json!((0..32)
            .map(|frame| json!({"frame":frame,"x":-100,"y":100}))
            .collect::<Vec<_>>());
        assert!(valid(&layers));
        assert!(!valid(&graphic_chain(9)));
        let mut reversed = graphic_chain(9);
        reversed.as_array_mut().unwrap().reverse();
        assert!(!valid(&reversed));
        for (key, value) in [
            ("parentId", json!(null)),
            ("parentId", json!("G0")),
            ("parentId", json!("g1")),
            ("parentId", json!("../G1")),
            ("parentId", json!("")),
            ("parentId", json!(1)),
            ("parentAnchor", json!(null)),
            ("parentAnchor", json!([0, 1])),
            ("parentAnchor", json!({"x":1})),
            ("parentAnchor", json!({"x":-1800.01,"y":0})),
            ("parentAnchor", json!({"x":0,"y":1801})),
            ("parentAnchor", json!({"x":0,"y":"1"})),
            ("parentAnchor", json!({"x":0,"y":0,"z":0})),
            ("motionPath", json!("file:///input")),
            (
                "motionPath",
                json!([{"x":0,"y":0,"frame":0,"path":"../input"}]),
            ),
            (
                "motionPath",
                json!([{"x":0,"y":0,"frame":1},{"x":1,"y":1,"frame":1}]),
            ),
        ] {
            let mut bad = layers.clone();
            bad[0][key] = value.clone();
            assert!(!valid(&bad), "{key} {value}");
        }
        for key in ["parentId", "parentAnchor"] {
            let mut bad = layers.clone();
            bad[0].as_object_mut().unwrap().remove(key);
            assert!(!valid(&bad), "missing {key}");
        }
        let mut cycle = layers.clone();
        cycle[2]["parentId"] = json!("G1");
        assert!(!valid(&cycle));
        layers[0]["motionPath"]
            .as_array_mut()
            .unwrap()
            .push(json!({"frame":32,"x":0,"y":0}));
        assert!(!valid(&layers));
    }

    #[test]
    fn compositing_only_allows_graphic_layers_to_bind_to_a_parent() {
        let mut draft = nested_project();
        let source = "/timeline_book/tabs/1/draft/timeline";
        let timeline = draft.pointer_mut(source).unwrap();
        timeline["graphics"] = graphic_chain(1);
        timeline["adjustments"] =
            json!([{"id":"grade","name":"调色","start":0,"duration":30,"effects":{}}]);
        assert!(crate::validate_render_input(&nested_job(&draft)).is_ok());
        for key in ["tracks", "clips", "adjustments"] {
            let mut bad = draft.clone();
            let layer = &mut bad.pointer_mut(source).unwrap()[key][0];
            layer["parentId"] = json!("G1");
            layer["parentAnchor"] = json!({"x":10,"y":20});
            assert!(
                crate::validate_render_input(&nested_job(&bad)).is_err(),
                "{key}"
            );
            assert!(
                validate(&serde_json::from_value(bad).unwrap()).is_err(),
                "{key}"
            );
        }
    }

    #[test]
    fn compositing_nested_parents_are_local_even_when_disabled() {
        let mut draft = nested_project();
        draft["timeline"]["graphics"] = graphic_chain(2);
        draft["timeline"]["nested"][0]["disabled"] = json!(true);
        let source = "/timeline_book/tabs/1/draft/timeline";
        draft.pointer_mut(source).unwrap()["graphics"] = graphic_chain(1);
        let saved: ProjectDraft = serde_json::from_value(draft.clone()).unwrap();
        assert!(validate(&saved).is_ok());
        assert!(same_movie_source(&saved, &nested_job(&draft)));
        for parent in ["G2", "shot", "v", "sub", "../G1"] {
            draft.pointer_mut(source).unwrap()["graphics"][0]["parentId"] = json!(parent);
            assert!(
                validate(&serde_json::from_value(draft.clone()).unwrap()).is_err(),
                "{parent}"
            );
            assert!(
                sequences::validate_job(&nested_job(&draft)).is_err(),
                "{parent}"
            );
        }
    }

    #[test]
    fn graphics_round_trip_rejects_bad_time_ranges_and_unknown_image_slots() {
        let mut draft = legacy("test")["draft"].clone();
        draft["timeline"] = json!({"fps":25,"graphics":[
            {"id":"title_1","kind":"text","text":"影片标题\n01","color":"#F3F2EE","fontSize":8,"align":"center","start":0,"duration":75,"x":50,"y":35,"width":80,"height":22,"opacity":100,"entrance":"fade","motionFrames":12},
            {"id":"logo","kind":"image","asset":"lib_logo","start":25,"duration":75,"x":90,"y":90,"width":12,"height":12,"opacity":40}
        ]});
        draft["assets"]["lib_logo"] =
            json!({"name":"图标.png","asset_id":format!("{}.png","d".repeat(64)),"kind":"image"});
        let original: ProjectDraft = serde_json::from_value(draft.clone()).unwrap();
        assert!(validate(&original).is_ok());
        assert_eq!(
            serde_json::to_value(&original).unwrap()["timeline"]["graphics"],
            draft["timeline"]["graphics"]
        );
        for (at, value) in [
            ("/graphics/0/duration", json!(0)),
            ("/graphics/0/start", json!(180000)),
            ("/graphics/0/id", json!("logo")),
            ("/graphics/0/color", json!("#09000000")),
            ("/graphics/0/align", json!(["left"])),
            ("/graphics/0/motionFrames", json!(76)),
            ("/graphics/1/asset", json!("../outside.png")),
            ("/graphics/1/x", json!(101)),
        ] {
            let mut invalid = draft.clone();
            *invalid["timeline"].pointer_mut(at).unwrap() = value;
            assert!(
                validate(&serde_json::from_value(invalid).unwrap()).is_err(),
                "accepted {at}"
            );
        }
        let mut missing = draft.clone();
        missing["assets"] = json!({});
        assert!(validate(&serde_json::from_value(missing).unwrap()).is_err());
        draft["timeline_book"] =
            json!({"tabs":[{"draft":{"timeline":{"graphics":[{"path":"/outside"}]}}}]});
        assert!(validate(&serde_json::from_value(draft).unwrap()).is_err());
    }

    #[test]
    fn media_catalog_is_optional_and_rejects_unsafe_portable_metadata() {
        let mut value = legacy("test")["draft"].clone();
        assert!(!serde_json::to_value(
            serde_json::from_value::<ProjectDraft>(value.clone()).unwrap()
        )
        .unwrap()
        .as_object()
        .unwrap()
        .contains_key("media_catalog"));
        let id = format!("{}.mp4", "b".repeat(64));
        value["assets"]["main"] =
            json!({"name":"源素材.mp4", "asset_id":id, "kind":"video","duration":30});
        value["media_catalog"] = json!({
            "bins":[{"id":"raw","parentId":null,"name":"原片"},{"id":"take","parentId":"raw","name":"第二机位"}],
            "entries":{(&id):{"binId":"take","tags":["采访"],"favorite":true}},
            "collections":[{"id":"saved","name":"精选","filter":{"query":"","kind":"video","status":"ready","onTimeline":"all","binId":"raw","tag":"采访","favorite":true}}]
        });
        let draft: ProjectDraft = serde_json::from_value(value.clone()).unwrap();
        assert!(validate(&draft).is_ok());
        assert_eq!(
            serde_json::to_value(draft).unwrap()["media_catalog"],
            value["media_catalog"]
        );
        for (path, item) in [
            ("/bins/0/parentId".to_string(), json!("take")),
            ("/bins/0/name".to_string(), json!("../../etc")),
            (format!("/entries/{id}/binId"), json!("missing")),
            (
                "/collections/0/filter/query".to_string(),
                json!("C:\\source"),
            ),
            ("/collections/0/filter/status".to_string(), json!("remote")),
            (
                format!("/entries/{id}"),
                json!({"binId":null,"tags":[],"favorite":true,"path":"secret"}),
            ),
        ] {
            let mut bad = value.clone();
            *bad["media_catalog"].pointer_mut(&path).unwrap() = item;
            let parsed: ProjectDraft = serde_json::from_value(bad).unwrap();
            assert!(validate(&parsed).is_err(), "accepted {path}");
        }
        value["assets"] = json!({});
        assert!(validate(&serde_json::from_value(value).unwrap()).is_err());
    }

    #[test]
    fn duration_limit_matches_the_native_picker() {
        let mut draft = legacy("test")["draft"].clone();
        let probe = json!({"format":{"duration":"3600.2"},"streams":[{"codec_type":"video","duration":"3600"}]});
        let (seconds, _) = crate::media_duration::selected_media_info(&probe, false).unwrap();
        draft["assets"]["main"] = json!({"name":"口播.mp4","asset_id":format!("{}.mp4","a".repeat(64)),"kind":"video","duration":seconds});
        let mut parsed: ProjectDraft = serde_json::from_value(draft).unwrap();
        assert!(validate(&parsed).is_ok());
        parsed.assets.get_mut("main").unwrap().duration = Some(108001.0 / 30.0);
        assert!(validate(&parsed).is_err());
    }

    #[test]
    fn legacy_requires_explicit_import() {
        let id = uuid::Uuid::new_v4().to_string();
        let path = std::env::temp_dir().join(format!("{id}.json"));
        let original = serde_json::to_vec(&legacy(&id)).unwrap();
        fs::write(&path, &original).unwrap();
        let visible = read(&path, &id, "alice").is_ok();
        let project = legacy_copy(&path, "alice").unwrap();
        assert_ne!(project.id, id);
        assert_eq!(project.draft.transcript, "私有文稿");
        assert_eq!(fs::read(&path).unwrap(), original);
        fs::remove_file(path).unwrap();
        assert!(!visible, "无归属工程不能作为当前账号的工程打开");
        let path = std::env::temp_dir().join(format!("{}.json", project.id));
        fs::write(&path, serde_json::to_vec(&project).unwrap()).unwrap();
        assert!(read(&path, &project.id, "alice").is_ok());
        assert!(read(&path, &project.id, "bob").is_err());
        assert!(legacy_copy(&path, "bob").is_err());
        fs::remove_file(path).unwrap();
    }
}
