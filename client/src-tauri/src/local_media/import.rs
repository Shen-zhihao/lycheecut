//! 扫描不读取媒体字节。通过整批预检后，只复制已固定的对象并探测本批暂存文件。
use super::{
    grant::{self, BatchAccess, Caller, Kind, ObjectId},
    scan::{self, ScanCandidate, ScanResult},
    LocalMediaState, INVALID,
};
use crate::{clean_path, lock_error, project, storage, AppState, SelectedAsset};
use serde::Serialize;
use std::{
    collections::HashSet,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager, WebviewWindow};
use uuid::Uuid;
#[cfg(target_os = "macos")]
pub(crate) mod background;

const UNREADABLE: &str = "无法读取这份素材，请检查文件内容或磁盘连接。";

pub(super) struct Copy {
    pub path: PathBuf,
    _owner: storage::OwnedMediaTemporary,
    write: storage::VerifiedMediaWrite,
}

pub(super) fn copy_source(
    access: &BatchAccess,
    item: &ScanCandidate,
    staging: &Path,
    mut after_chunk: impl FnMut(),
    mut before_read: impl FnMut() -> Result<(), String>,
) -> Result<Copy, storage::WriteError> {
    access.check()?;
    item.source.check()?;
    let path = staging.join(format!("{}.part", Uuid::new_v4()));
    let mut writer = storage::MediaWriter::new(&path, item.size)?;
    let owner = writer.owner()?;
    let mut buffer = vec![0; 1024 * 1024];
    let mut offset = 0;
    access.check()?;
    // Even empty sources count only once a source read is attempted.
    if item.size == 0 {
        let _ = access.read_chunk(&item.source, 0, &mut buffer[..1], &mut before_read)?;
    }
    while offset < item.size {
        let len = (item.size - offset).min(buffer.len() as u64) as usize;
        let count =
            access.read_chunk(&item.source, offset, &mut buffer[..len], &mut before_read)?;
        if count == 0 {
            return Err(UNREADABLE.into());
        }
        writer.append(&buffer[..count])?;
        offset += count as u64;
        after_chunk();
    }
    item.source.check()?;
    let write = writer.verify_checked(&path, || access.check())?;
    item.source.check()?;
    Ok(Copy {
        path,
        _owner: owner,
        write,
    })
}

struct VideoInfo {
    #[cfg(target_os = "macos")]
    multiple_audio: bool,
    size: (u64, u64),
    #[cfg(target_os = "macos")]
    timing: serde_json::Value,
}

fn probe_file(
    program: &Path,
    path: &Path,
    identity: &ObjectId,
    extension: &str,
    kind: Kind,
    check: impl Fn() -> Result<(), String>,
) -> Result<(Option<f64>, Option<bool>, Option<VideoInfo>), String> {
    check()?;
    let file = grant::open_storage_file(path)?;
    if &grant::storage_identity_file(&file)? != identity {
        return Err(UNREADABLE.into());
    }
    let formats = match extension {
        "mp4" | "mov" | "m4v" | "m4a" => "mov,mp4,m4a,3gp,3g2,mj2",
        "mkv" | "webm" => "matroska,webm",
        "png" => "png_pipe",
        "jpg" | "jpeg" => "jpeg_pipe",
        "webp" => "webp_pipe",
        "wav" | "flac" | "ogg" | "mp3" | "aac" => extension,
        _ => return Err(UNREADABLE.into()),
    };
    // 子进程只继承已核对的标准输入。不给它目录、网络或引用其它文件的协议。
    let mut command = Command::new(program);
    command.args([
        "-v",
        "error",
        "-protocol_whitelist",
        "fd",
        "-format_whitelist",
        formats,
        "-max_alloc",
        "134217728",
        "-threads",
        "1",
    ]);
    if kind == Kind::Image {
        command.args([
            "-read_intervals",
            "%+#1",
            "-show_frames",
            "-show_entries",
            "frame=width,height,media_type",
        ]);
    } else {
        command.args(["-show_entries","format=duration:stream=codec_type,duration,start_time,width,height,r_frame_rate,avg_frame_rate,time_base:stream_disposition=attached_pic:stream_side_data=rotation"]);
    }
    command
        .args(["-of", "json", "-fd", "0", "-i", "fd:"])
        .stdin(Stdio::from(file))
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .spawn()
        .map_err(|_| "本机媒体组件不可用，请检查安装。")?;
    let start = Instant::now();
    let stdout = child.stdout.take().ok_or(UNREADABLE)?;
    let reader = thread::spawn(move || {
        let mut buf = Vec::new();
        stdout.take(65537).read_to_end(&mut buf).map(|_| buf)
    });
    let status = loop {
        if let Err(error) = check().and_then(|_| {
            if start.elapsed() >= Duration::from_secs(20) {
                Err("读取素材信息超时。".to_string())
            } else {
                Ok(())
            }
        }) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = reader.join();
            return Err(error);
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => thread::sleep(Duration::from_millis(20)),
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(UNREADABLE.into());
            }
        }
    };
    let bytes = reader
        .join()
        .map_err(|_| UNREADABLE)?
        .map_err(|_| UNREADABLE)?;
    check()?;
    if !status.success() || bytes.len() > 65536 || grant::storage_identity_path(path)? != *identity
    {
        return Err(UNREADABLE.into());
    }
    let mut info: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| UNREADABLE)?;
    if kind == Kind::Image {
        let frame = &info["frames"][0];
        if frame["media_type"] != "video"
            || ["width", "height"]
                .iter()
                .any(|key| frame[*key].as_u64().unwrap_or(0) == 0)
        {
            return Err(UNREADABLE.into());
        }
        return Ok((None, None, None));
    }
    let streams = info["streams"].as_array_mut().ok_or(UNREADABLE)?;
    streams.retain(|stream| stream["disposition"]["attached_pic"] != 1);
    if kind == Kind::Audio && streams.iter().any(|s| s["codec_type"] == "video") {
        return Err(UNREADABLE.into());
    }
    let size = streams
        .iter()
        .find(|stream| stream["codec_type"] == "video")
        .and_then(|video| {
            let width = video["width"].as_u64()?;
            let height = video["height"].as_u64()?;
            let rotated = video["side_data_list"].as_array().is_some_and(|rows| {
                rows.iter().any(|row| {
                    row["rotation"]
                        .as_i64()
                        .is_some_and(|angle| angle.rem_euclid(180) == 90)
                })
            });
            Some(VideoInfo {
                #[cfg(target_os = "macos")]
                multiple_audio: streams.iter().filter(|stream|stream["codec_type"]=="audio").nth(1).is_some(),
                size: if rotated { (height, width) } else { (width, height) },
                #[cfg(target_os = "macos")]
                timing: {
                    let seconds=|value:&serde_json::Value|value.as_str()?.parse::<f64>().ok().filter(|number|number.is_finite());
                    let audio=streams.iter().find(|stream|stream["codec_type"]=="audio");
                    let offset=audio.and_then(|stream|Some(seconds(&stream["start_time"])?-seconds(&video["start_time"])?));
                    let duration=audio.and_then(|stream|seconds(&stream["duration"]));
                    serde_json::json!({"rate":video["avg_frame_rate"],"nominalRate":video["r_frame_rate"],"timeBase":video["time_base"],"audioOffset":offset,"audioDuration":duration})
                },
            })
        });
    let (seconds, audio) = crate::media_duration::selected_media_info(&info, kind == Kind::Audio)?;
    Ok((Some(seconds), Some(audio), size))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Candidate {
    pub candidate_id: Uuid,
    pub name: String,
    pub relative_path: String,
    pub kind: Kind,
    pub size_bytes: u64,
    pub sha256: String,
    pub duration: Option<f64>,
    pub has_audio: Option<bool>,
}
struct PreparedFile {
    #[cfg(target_os = "macos")]
    video_size: Option<VideoInfo>,
    source: grant::PinnedObject,
    candidate: Candidate,
    copy: Copy,
    extension: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportFailure {
    pub candidate_id: Uuid,
    pub name: String,
    pub message: String,
}

pub(super) struct Prepared {
    pub id: Uuid,
    pub context_id: Uuid,
    pub access: BatchAccess,
    items: Vec<PreparedFile>,
    staging: PathBuf,
    staging_identity: ObjectId,
    media: storage::ManagedDirectory,
    total: usize,
    inspected: usize,
    ignored: usize,
    failures: Vec<ImportFailure>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preparation {
    batch_id: Uuid,
    candidates: Vec<Candidate>,
    failures: Vec<ImportFailure>,
    total: usize,
    inspected: usize,
    ignored: usize,
}
impl Prepared {
    pub fn check(&self) -> Result<(), String> {
        self.access.check()?;
        if grant::workspace_identity(&self.staging)? != self.staging_identity {
            return Err(INVALID.into());
        }
        self.media.check()?;
        Ok(())
    }
    fn response(&self) -> Preparation {
        Preparation {
            batch_id: self.id,
            candidates: self
                .items
                .iter()
                .map(|item| item.candidate.clone())
                .collect(),
            failures: self.failures.clone(),
            total: self.total,
            inspected: self.inspected,
            ignored: self.ignored,
        }
    }
}

fn emit(app: &tauri::AppHandle, operation: Uuid, stage: &str, completed: usize, total: usize) {
    let _=app.emit_to("main","local-media-progress",serde_json::json!({"operationId":operation,"stage":stage,"completed":completed,"total":total}));
}

fn prepare_files(
    context_id: Uuid,
    access: BatchAccess,
    scan: ScanResult,
    staging: PathBuf,
    media: PathBuf,
    probe: &Path,
    progress: impl Fn(&str, usize, usize),
) -> Result<Prepared, String> {
    let mut prepared = Prepared {
        id: Uuid::new_v4(),
        context_id,
        access,
        staging_identity: grant::workspace_identity(&staging)?,
        staging,
        media: storage::ManagedDirectory::open(&media)?,
        total: scan.candidates.len(),
        inspected: scan.inspected,
        ignored: scan.skipped,
        items: Vec::new(),
        failures: Vec::new(),
    };
    if prepared.total > 0 {
        prepared.media.check_publication()?;
    }
    let sizes = scan
        .candidates
        .iter()
        .map(|item| item.size)
        .collect::<Vec<_>>();
    let mut reservation = scan::preflight(
        &prepared.access,
        &sizes,
        Some(storage::available_space(&prepared.staging)?),
    )?;
    for (index, item) in scan.candidates.into_iter().enumerate() {
        prepared.check()?;
        let candidate_id = Uuid::new_v4();
        progress("copying", index, prepared.total);
        let copied = copy_source(
            &prepared.access,
            &item,
            &prepared.staging,
            || {},
            || reservation.start(index),
        );
        let result = copied.and_then(|copy| {
            progress("checking", index, prepared.total);
            let (duration, has_audio, _video_size) = probe_file(
                probe,
                &copy.path,
                &copy.write.identity,
                &item.extension,
                item.kind,
                || prepared.check(),
            )?;
            Ok(PreparedFile {
                #[cfg(target_os = "macos")]
                video_size: _video_size,
                source: item.source.clone(),
                candidate: Candidate {
                    candidate_id,
                    name: item.name.clone(),
                    relative_path: item.relative_path.clone(),
                    kind: item.kind,
                    size_bytes: item.size,
                    sha256: copy.write.sha256.clone(),
                    duration,
                    has_audio,
                },
                copy,
                extension: item.extension,
            })
        });
        match result {
            Ok(item) => prepared.items.push(item),
            Err(error) => {
                prepared.check()?;
                if matches!(error, storage::WriteError::Full) {
                    return Err(error.into());
                }
                prepared
                    .access
                    .remember_failure(candidate_id, &item.source)?;
                prepared.failures.push(ImportFailure {
                    candidate_id,
                    name: item.name,
                    message: error.into(),
                });
            }
        }
    }
    prepared.check()?;
    progress("prepared", prepared.total, prepared.total);
    Ok(prepared)
}

#[tauri::command]
pub(crate) async fn prepare_local_media(
    window: WebviewWindow,
    app: tauri::AppHandle,
    context_id: Uuid,
    grant_id: Uuid,
    operation_id: Uuid,
    kinds: Vec<Kind>,
    retry_ids: Option<Vec<Uuid>>,
    mcp_scope: Option<super::McpScope>,
) -> Result<Preparation, String> {
    let context = super::checked_context(&window, &app, context_id)?;
    let connection = super::external_source(&app, &context, mcp_scope.as_ref(), true)?;
    let caller = connection
        .as_ref()
        .map_or(Caller::Local, |lease| lease.caller.clone());
    if connection.is_some() && retry_ids.is_some() {
        return Err(INVALID.into());
    }
    let mut access = {
        let state = app.state::<LocalMediaState>();
        let mut inner = state.inner.lock().map_err(lock_error)?;
        inner.reap();
        if inner.prepared.is_some() {
            return Err("仍有一批素材等待处理。".into());
        }
        inner
            .grants
            .begin(grant_id, &context, &caller, operation_id, &kinds)?
    };
    access.connection = connection;
    let result = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        move || {
            emit(&app, operation_id, "scanning", 0, 0);
            let config = storage::config(&app)?;
            let exclusions = config
                .roots()
                .filter_map(|root| grant::workspace_identity(Path::new(root)).ok())
                .collect::<Vec<_>>();
            if !exclusions.contains(&access.context.root) {
                return Err(INVALID.into());
            }
            let scan = match retry_ids {
                Some(ids) => scan::scan_sources(&access, &exclusions, access.retry_sources(&ids)?)?,
                None => scan::scan_local_media(&access, &exclusions)?,
            };
            let workspace_state = app.state::<storage::StorageState>();
            let workspace = workspace_state.lock()?;
            workspace.require_session(&access.context.workspace)?;
            let operation = storage::operation_lease(&app)?;
            project::check_revision_with_operation_lease(
                &app,
                &workspace.owner,
                access.context.project.as_deref(),
                access.context.revision.as_deref(),
            )?;
            let media_lease = storage::media_lease(&app, true)?;
            let locked_config = storage::config(&app)?;
            if locked_config.active_root != config.active_root
                || locked_config.previous_roots != config.previous_roots
            {
                return Err(INVALID.into());
            }
            let staging = storage::directory(&config, "staging")?;
            let media = storage::directory(&config, "media")?;
            access.check()?;
            drop(operation);
            drop(workspace);
            let probe = crate::runtime_paths(&app)?
                .ffprobe
                .unwrap_or_else(|| PathBuf::from("ffprobe"));
            let prepared = prepare_files(
                context_id,
                access,
                scan,
                staging,
                media,
                &probe,
                |stage, completed, total| emit(&app, operation_id, stage, completed, total),
            )?;
            drop(media_lease);
            let current = super::checked_context(&window, &app, context_id)?;
            if current != prepared.access.context {
                return Err(INVALID.into());
            }
            let response = prepared.response();
            let state = app.state::<LocalMediaState>();
            let mut inner = state.inner.lock().map_err(lock_error)?;
            prepared.check()?;
            if !inner
                .bound
                .as_ref()
                .is_some_and(|bound| bound.id == context_id && bound.context == current)
            {
                return Err(INVALID.into());
            }
            inner.prepared = Some(prepared);
            Ok(response)
        }
    })
    .await
    .map_err(|_| "本批素材准备失败，请重新扫描。".to_string())
    .and_then(|result| result);
    if result.is_err() {
        app.state::<LocalMediaState>()
            .inner
            .lock()
            .map_err(lock_error)?
            .grants
            .finish_operation(grant_id, operation_id);
    }
    result
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CommittedFile {
    candidate_id: Uuid,
    asset: SelectedAsset,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Committed {
    files: Vec<CommittedFile>,
    failures: Vec<ImportFailure>,
}

#[tauri::command]
pub(crate) async fn commit_local_media(
    window: WebviewWindow,
    app: tauri::AppHandle,
    context_id: Uuid,
    batch_id: Uuid,
    candidate_ids: Vec<Uuid>,
) -> Result<Committed, String> {
    super::require_main(&window, &app)?;
    let prepared = {
        let state = app.state::<LocalMediaState>();
        let mut inner = state.inner.lock().map_err(lock_error)?;
        inner.reap();
        let pending = inner.prepared.as_ref().ok_or(INVALID)?;
        if pending.id != batch_id
            || pending.context_id != context_id
            || !inner.bound.as_ref().is_some_and(|bound| {
                bound.id == context_id && bound.context == pending.access.context
            })
            || candidate_ids.iter().collect::<HashSet<_>>().len() != candidate_ids.len()
            || candidate_ids.iter().any(|id| {
                !pending
                    .items
                    .iter()
                    .any(|item| item.candidate.candidate_id == *id)
            })
        {
            return Err("本批素材选择无效，请重新扫描。".into());
        }
        inner.prepared.take().ok_or(INVALID)?
    };
    let access = prepared.access.clone();
    let context = access.context.clone();
    let result = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        move || {
            if super::checked_context(&window, &app, context_id)? != context {
                return Err(INVALID.into());
            }
            let state = app.state::<storage::StorageState>();
            let workspace = state.lock()?;
            workspace.require_session(&context.workspace)?;
            let _operation = storage::operation_lease(&app)?;
            project::check_revision_with_operation_lease(
                &app,
                &workspace.owner,
                context.project.as_deref(),
                context.revision.as_deref(),
            )?;
            let _media = storage::media_lease(&app, true)?;
            if grant::workspace_identity(Path::new(&storage::config(&app)?.active_root))?
                != context.root
            {
                return Err(INVALID.into());
            }
            prepared.check()?;
            let mut result = Committed {
                files: Vec::new(),
                failures: Vec::new(),
            };
            for item in &prepared.items {
                if !candidate_ids.contains(&item.candidate.candidate_id) {
                    continue;
                }
                prepared.check()?;
                emit(
                    &app,
                    prepared.access.operation,
                    "committing",
                    result.files.len() + result.failures.len(),
                    candidate_ids.len(),
                );
                let published = storage::publish_verified_media(
                    &item.copy.write,
                    &prepared.media,
                    &item.extension,
                    || prepared.check(),
                );
                match published {
                    Ok(file) => {
                        prepared.check()?;
                        if grant::storage_identity_path(&file.path)? != file.identity {
                            return Err("托管素材已变化，请核对本批结果。".into());
                        }
                        let mut ids = state.media_ids.lock().map_err(lock_error)?;
                        let app_state = app.state::<AppState>();
                        let mut inputs = app_state.inputs.lock().map_err(lock_error)?;
                        prepared.check()?;
                        ids.insert(file.asset_id.clone());
                        inputs.insert(file.path.clone());
                        result.files.push(CommittedFile {
                            candidate_id: item.candidate.candidate_id,
                            asset: SelectedAsset {
                                path: clean_path(&file.path),
                                name: item.candidate.name.clone(),
                                kind: match item.candidate.kind {
                                    Kind::Video => "video",
                                    Kind::Image => "image",
                                    Kind::Audio => "audio",
                                }
                                .into(),
                                asset_id: Some(file.asset_id),
                                sha256: Some(file.sha256),
                                missing: false,
                                duration: item.candidate.duration,
                                has_audio: item.candidate.has_audio,
                            },
                        });
                    }
                    Err(error) => {
                        prepared.check()?;
                        if matches!(error, storage::WriteError::Full) {
                            return Err("工作磁盘空间不足，本轮已停止。请核对已登记的托管副本，工程草稿尚未更新。".into());
                        }
                        prepared.access.remember_failure(item.candidate.candidate_id,&item.source)?;
                        result.failures.push(ImportFailure {
                            candidate_id: item.candidate.candidate_id,
                            name: item.candidate.name.clone(),
                            message: error.into(),
                        });
                    }
                }
            }
            prepared.access.retain_failures(&prepared.failures.iter().chain(result.failures.iter()).map(|row|row.candidate_id).collect())?;
            Ok(result)
        }
    })
    .await
    .map_err(|_| "本批素材入库结果需要核对，请查看当前工程。".to_string())
    .and_then(|result| result);
    app.state::<LocalMediaState>()
        .inner
        .lock()
        .map_err(lock_error)?
        .grants
        .finish_operation(access.grant_id, access.operation);
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn probe_rejects_fake_images_and_wrong_tracks_and_decodes_real_media() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        std::fs::create_dir(&root).unwrap();
        let path = root.join("asset.part");
        let probe = |ext: &str, kind| {
            let identity = grant::storage_identity_path(&path).unwrap();
            probe_file(Path::new("ffprobe"), &path, &identity, ext, kind, || Ok(()))
        };
        std::fs::write(&path, b"not a PNG").unwrap();
        assert!(probe("png", Kind::Image).is_err());
        for (ext, source) in [
            ("png", "color=s=32x32:d=0.1"),
            ("mp4", "color=s=32x32:d=1"),
            ("wav", "sine=d=1"),
        ] {
            let media = root.join(format!("input.{ext}"));
            assert!(Command::new("ffmpeg")
                .args([
                    "-nostdin",
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    source,
                    "-frames:v",
                    "1"
                ])
                .arg(&media)
                .status()
                .unwrap()
                .success());
            std::fs::copy(media, &path).unwrap();
            let kind = match ext {
                "png" => Kind::Image,
                "mp4" => Kind::Video,
                _ => Kind::Audio,
            };
            let info = probe(ext, kind).unwrap();
            assert_eq!(info.0.is_some(), kind != Kind::Image);
            assert!(probe("jpg", Kind::Image).is_err());
        }
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn preparing_copies_only_matching_media_preserves_originals_and_cleans_all_parts() {
        use super::super::grant::{Context, Grants, Lifetime, Scope};
        let root = PathBuf::from("/private/tmp").join(format!("native-import-{}", Uuid::new_v4()));
        #[cfg(windows)]
        let root = std::env::temp_dir().join(format!("native-import-{}", Uuid::new_v4()));
        let source = root.join("source");
        let staging = root.join("staging");
        let media = root.join("media");
        for path in [&source, &staging, &media] {
            std::fs::create_dir_all(path).unwrap();
        }
        let video = source.join("01.mp4");
        assert!(Command::new("ffmpeg")
            .args(["-v", "error", "-f", "lavfi", "-i", "color=s=32x32:d=1"])
            .arg(&video)
            .status()
            .unwrap()
            .success());
        std::fs::copy(&video, source.join("02.mp4")).unwrap();
        std::fs::write(source.join("03.mp4"), b"corrupt").unwrap();
        std::fs::write(source.join("hidden.txt"), b"ignored").unwrap();
        let before = std::fs::read(&video).unwrap();
        let context = Context {
            workspace: "offline".into(),
            document: Uuid::new_v4(),
            draft: Uuid::new_v4(),
            generation: 1,
            project: None,
            revision: None,
            root: grant::workspace_identity(&root).unwrap(),
        };
        let mut grants = Grants::default();
        let operation = Uuid::new_v4();
        let select = grants
            .choose(
                context.clone(),
                Caller::Local,
                source.clone(),
                true,
                Scope {
                    kinds: vec![Kind::Video],
                    recursive: false,
                    max_files: 100,
                    max_bytes: 1024 * 1024,
                },
            )
            .unwrap();
        let grant = grants
            .approve(
                select,
                &context,
                &Caller::Local,
                Lifetime::Once,
                operation,
                None,
            )
            .unwrap();
        let access = grants
            .begin(grant, &context, &Caller::Local, operation, &[Kind::Video])
            .unwrap();
        let scan = scan::scan_local_media(&access, &[]).unwrap();
        let prepared = prepare_files(
            Uuid::new_v4(),
            access,
            scan,
            staging.clone(),
            media.clone(),
            Path::new("ffprobe"),
            |_, _, _| {},
        )
        .unwrap();
        assert_eq!(prepared.total, 3);
        assert_eq!(prepared.items.len(), 2);
        assert_eq!(prepared.failures.len(), 1);
        assert_eq!(
            prepared.items[0].candidate.sha256,
            prepared.items[1].candidate.sha256
        );
        assert_eq!(std::fs::read(&video).unwrap(), before);
        assert_eq!(std::fs::read_dir(&media).unwrap().count(), 0);
        let retry_id = prepared.failures[0].candidate_id;
        assert!(prepared
            .access
            .retry_sources(&[prepared.items[0].candidate.candidate_id])
            .is_err());
        let retry = prepared.access.retry_sources(&[retry_id]).unwrap();
        assert_eq!(retry.len(), 1);
        assert_eq!(retry[0].display().file_name().unwrap(), "03.mp4");
        assert_eq!(prepared.access.retry_sources(&[retry_id]).unwrap().len(), 1);
        prepared.access.retain_failures(&HashSet::new()).unwrap();
        assert!(prepared.access.retry_sources(&[retry_id]).is_err());
        let first = &prepared.items[0];
        let published =
            storage::publish_verified_media(&first.copy.write, &prepared.media, "mp4", || {
                prepared.check()
            })
            .unwrap();
        assert_eq!(std::fs::read(published.path).unwrap(), before);
        grants.stop(grant);
        assert!(prepared.check().is_err());
        drop(prepared);
        assert_eq!(std::fs::read_dir(staging).unwrap().count(), 0);
        assert_eq!(std::fs::read_dir(&media).unwrap().count(), 1);
        std::fs::remove_dir_all(root).unwrap();
    }
}
